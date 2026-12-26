import crypto from "node:crypto";
import {ForbiddenException, HttpStatus, Injectable, Logger, NotFoundException} from "@nestjs/common";
import {Cron, CronExpression} from "@nestjs/schedule";
import {PrismaService, TxClient} from "../../helper/prisma.service";
import {McpConfigService} from "../../helper/mcp-config.service";
import {AuditService} from "../../audit/audit.service";
import {UserEntity} from "../../users/user/models/entities/user.entity";
import {OAuthClients, Prisma} from "../../../../prisma/generated/client";
import {MCP_SCOPES} from "../../mcp/mcp-auth.types";
import {OAuthClientService} from "./oauth-client.service";
import {OAuthException} from "./oauth.errors";
import {redirectUriMatches} from "./oauth-redirect.util";
import {
    OAUTH_ACCESS_TOKEN_PREFIX,
    OAUTH_ACCESS_TOKEN_TTL_MS,
    OAUTH_CODE_TTL_MS,
    OAUTH_REFRESH_TOKEN_PREFIX,
    OAUTH_REFRESH_TOKEN_TTL_MS,
    OAUTH_REQUEST_TTL_MS,
    OAUTH_UNUSED_CLIENT_TTL_MS,
} from "./oauth.constants";
import {OAuthAuthorizationRequestEntity} from "./models/entities/oauth-authorization-request.entity";
import {OAuthGrantEntity} from "./models/entities/oauth-grant.entity";

const PKCE_VERIFIER = /^[A-Za-z0-9\-._~]{43,128}$/;
const PKCE_CHALLENGE = /^[A-Za-z0-9\-_]{43}$/;

export interface TokenResponse {
    access_token: string;
    token_type: "Bearer";
    expires_in: number;
    refresh_token: string;
    scope: string;
}

export type ActiveAccessToken = Prisma.OAuthTokensGetPayload<{
    include: {grant: {include: {client: true; user: true}}};
}>;

export function hashToken(token: string): string {
    return crypto.createHash("sha256").update(token).digest("hex");
}

function randomToken(prefix = ""): string {
    return `${prefix}${crypto.randomBytes(32).toString("base64url")}`;
}

function field(body: Record<string, unknown>, name: string): string | undefined {
    const value = body[name];
    return typeof value === "string" && value.length > 0 ? value : undefined;
}

function withParams(uri: string, params: Record<string, string | undefined>): string {
    const url = new URL(uri);
    for (const [key, value] of Object.entries(params)) {
        if (value !== undefined) url.searchParams.set(key, value);
    }
    return url.toString();
}

/**
 * OAuth 2.1 authorization server for MCP clients: authorization code with PKCE (S256 only), the
 * `resource` indicator of RFC 8707, rotating refresh tokens. Tokens are opaque and stored hashed.
 */
@Injectable()
export class OAuthService {
    private readonly logger = new Logger(OAuthService.name);

    constructor(
        private readonly prisma: PrismaService,
        private readonly clients: OAuthClientService,
        private readonly mcpConfig: McpConfigService,
        private readonly audit: AuditService,
    ) {}

    /** Validates an authorization request and returns where to send the browser. */
    async authorize(query: Record<string, unknown>): Promise<string> {
        const consentError = (error: string, description: string) =>
            this.mcpConfig.frontendUrl(
                `/oauth/consent#${new URLSearchParams({error, error_description: description}).toString()}`,
            );

        if (!(await this.mcpConfig.isEnabled())) {
            return consentError("temporarily_unavailable", "MCP is disabled on this instance");
        }

        let client: OAuthClients;
        try {
            client = await this.clients.resolve(field(query, "client_id") ?? "");
        } catch (error) {
            const description = error instanceof OAuthException ? error.description : "Unknown client";
            return consentError("invalid_client", description);
        }
        const redirectUri = field(query, "redirect_uri");
        if (!redirectUri || !redirectUriMatches(client.redirect_uris, redirectUri)) {
            return consentError("invalid_request", "redirect_uri is not registered for this client");
        }

        const state = field(query, "state");
        const fail = (error: string, description: string) =>
            withParams(redirectUri, {error, error_description: description, state, iss: this.mcpConfig.issuer()});

        if (field(query, "response_type") !== "code") {
            return fail("unsupported_response_type", "response_type must be code");
        }
        const codeChallenge = field(query, "code_challenge");
        if (field(query, "code_challenge_method") !== "S256" || !codeChallenge || !PKCE_CHALLENGE.test(codeChallenge)) {
            return fail("invalid_request", "PKCE with code_challenge_method=S256 is required");
        }
        if (state && state.length > 1024) {
            return fail("invalid_request", "state is too long");
        }
        const scopes = this.parseScopes(field(query, "scope"));
        if (!scopes) {
            return fail("invalid_scope", `Supported scopes: ${MCP_SCOPES.join(" ")}`);
        }
        const resource = this.parseResource(field(query, "resource"));
        if (!resource) {
            return fail("invalid_target", "Unknown resource");
        }

        const id = randomToken();
        await this.prisma.oAuthAuthorizationRequests.create({
            data: {
                id,
                client_ref: client.id,
                redirect_uri: redirectUri,
                code_challenge: codeChallenge,
                scopes,
                state: state ?? null,
                resource,
                expires_at: new Date(Date.now() + OAUTH_REQUEST_TTL_MS),
            },
        });
        // The fragment keeps the request id out of server logs and Referer headers.
        return this.mcpConfig.frontendUrl(`/oauth/consent#request=${encodeURIComponent(id)}`);
    }

    async getRequest(user: UserEntity, id: string): Promise<OAuthAuthorizationRequestEntity> {
        const request = await this.findPendingRequest(id);
        const settings = await this.prisma.userSettings.findUnique({where: {user_id: user.id}});
        return new OAuthAuthorizationRequestEntity({
            id: request.id,
            clientId: request.client.client_id,
            clientName: request.client.name,
            clientUri: request.client.client_uri,
            logoUri: request.client.logo_uri,
            clientKind: request.client.kind,
            redirectHost: new URL(request.redirect_uri).host || request.redirect_uri,
            scopes: request.scopes,
            expiresAt: request.expires_at,
            mcpEnabled: settings?.mcp_enabled ?? false,
            writeEnabled: settings?.mcp_write_enabled ?? false,
        });
    }

    /** Records the user's answer and returns the client redirect carrying the code or the refusal. */
    async decide(user: UserEntity, id: string, approve: boolean): Promise<{redirectUrl: string}> {
        const request = await this.findPendingRequest(id);
        const iss = this.mcpConfig.issuer();
        const state = request.state ?? undefined;

        if (!approve) {
            await this.prisma.oAuthAuthorizationRequests.deleteMany({where: {id}});
            return {
                redirectUrl: withParams(request.redirect_uri, {
                    error: "access_denied",
                    error_description: "The user denied the request",
                    state,
                    iss,
                }),
            };
        }

        await this.assertMcpAllowed(user.id);
        const code = randomToken();
        await this.prisma.$transaction(async (tx) => {
            const {count} = await tx.oAuthAuthorizationRequests.deleteMany({where: {id}});
            if (count === 0) throw new NotFoundException("Authorization request not found");
            await tx.oAuthGrants.upsert({
                where: {user_id_client_ref: {user_id: user.id, client_ref: request.client_ref}},
                create: {user_id: user.id, client_ref: request.client_ref, scopes: request.scopes},
                update: {scopes: request.scopes},
            });
            await tx.oAuthClients.updateMany({
                where: {id: request.client_ref, authorized_at: null},
                data: {authorized_at: new Date()},
            });
            await tx.oAuthAuthorizationCodes.create({
                data: {
                    id: hashToken(code),
                    user_id: user.id,
                    client_ref: request.client_ref,
                    redirect_uri: request.redirect_uri,
                    code_challenge: request.code_challenge,
                    scopes: request.scopes,
                    resource: request.resource,
                    expires_at: new Date(Date.now() + OAUTH_CODE_TTL_MS),
                },
            });
            await this.audit.event(
                "oauth.authorize",
                {
                    entityType: "oauth_grants",
                    accountOwnerId: user.id,
                    metadata: {
                        clientId: request.client.client_id,
                        clientName: request.client.name,
                        scopes: request.scopes,
                    },
                },
                tx,
            );
        });
        this.logger.log(`actor=${user.id} action=oauth.authorize client=${request.client.client_id}`);
        return {redirectUrl: withParams(request.redirect_uri, {code, state, iss})};
    }

    async token(body: Record<string, unknown>): Promise<TokenResponse> {
        if (!(await this.mcpConfig.isEnabled())) {
            throw new OAuthException("temporarily_unavailable", "MCP is disabled on this instance");
        }
        switch (field(body, "grant_type")) {
            case "authorization_code":
                return this.exchangeCode(body);
            case "refresh_token":
                return this.refresh(body);
            default:
                throw new OAuthException("unsupported_grant_type", "Supported: authorization_code, refresh_token");
        }
    }

    /** RFC 7009: unknown tokens are not an error. */
    async revoke(body: Record<string, unknown>): Promise<void> {
        const token = field(body, "token");
        if (!token) throw new OAuthException("invalid_request", "token is required");
        const hash = hashToken(token);
        await this.prisma.oAuthTokens.deleteMany({
            where: {OR: [{access_token_hash: hash}, {refresh_token_hash: hash}]},
        });
    }

    /** Token of an MCP request, when it is live and its grant still stands. */
    async findActiveAccessToken(token: string): Promise<ActiveAccessToken | null> {
        if (!token.startsWith(OAUTH_ACCESS_TOKEN_PREFIX)) return null;
        const row = await this.prisma.oAuthTokens.findUnique({
            where: {access_token_hash: hashToken(token)},
            include: {grant: {include: {client: true, user: true}}},
        });
        if (!row || row.access_expires_at.getTime() <= Date.now()) return null;
        if (!row.grant.last_used_at || Date.now() - row.grant.last_used_at.getTime() > 60_000) {
            await this.prisma.oAuthGrants.updateMany({where: {id: row.grant_id}, data: {last_used_at: new Date()}});
        }
        return row;
    }

    async listGrants(user: UserEntity): Promise<OAuthGrantEntity[]> {
        const grants = await this.prisma.oAuthGrants.findMany({
            where: {user_id: user.id},
            include: {client: true},
            orderBy: {created_at: "desc"},
        });
        return grants.map(
            (grant) =>
                new OAuthGrantEntity({
                    id: grant.id,
                    clientId: grant.client.client_id,
                    clientName: grant.client.name,
                    clientUri: grant.client.client_uri,
                    logoUri: grant.client.logo_uri,
                    clientKind: grant.client.kind,
                    scopes: grant.scopes,
                    lastUsedAt: grant.last_used_at,
                    createdAt: grant.created_at,
                }),
        );
    }

    async revokeGrant(user: UserEntity, grantId: string): Promise<void> {
        const grant = await this.prisma.oAuthGrants.findFirst({
            where: {id: grantId, user_id: user.id},
            include: {client: true},
        });
        if (!grant) throw new NotFoundException("Authorization not found");
        await this.prisma.$transaction(async (tx) => {
            await tx.oAuthGrants.delete({where: {id: grant.id}});
            await this.audit.event(
                "oauth.revoke",
                {
                    entityType: "oauth_grants",
                    entityId: grant.id,
                    accountOwnerId: user.id,
                    metadata: {clientId: grant.client.client_id, clientName: grant.client.name},
                },
                tx,
            );
        });
    }

    /** Revokes every MCP authorization of a user, or of the whole instance without `userId`. */
    async revokeAllGrants(userId?: string): Promise<number> {
        const {count} = await this.prisma.oAuthGrants.deleteMany({where: userId ? {user_id: userId} : {}});
        return count;
    }

    @Cron(CronExpression.EVERY_HOUR)
    async purgeExpired(now: Date = new Date()): Promise<void> {
        await this.prisma.oAuthAuthorizationRequests.deleteMany({where: {expires_at: {lt: now}}});
        await this.prisma.oAuthAuthorizationCodes.deleteMany({where: {expires_at: {lt: now}}});
        await this.prisma.oAuthTokens.deleteMany({where: {refresh_expires_at: {lt: now}}});
        const clients = await this.prisma.oAuthClients.deleteMany({
            where: {
                created_at: {lt: new Date(now.getTime() - OAUTH_UNUSED_CLIENT_TTL_MS)},
                authorized_at: null,
                grants: {none: {}},
                requests: {none: {}},
                codes: {none: {}},
            },
        });
        if (clients.count > 0) this.logger.log(`Purged unused OAuth clients count=${clients.count}`);
    }

    private async exchangeCode(body: Record<string, unknown>): Promise<TokenResponse> {
        const code = field(body, "code");
        const verifier = field(body, "code_verifier");
        if (!code || !verifier || !field(body, "redirect_uri") || !field(body, "client_id")) {
            throw new OAuthException("invalid_request", "code, code_verifier, redirect_uri and client_id are required");
        }
        const id = hashToken(code);
        const row = await this.prisma.oAuthAuthorizationCodes.findUnique({where: {id}, include: {client: true}});
        // Single use: whoever deletes the code first redeems it.
        const {count} = await this.prisma.oAuthAuthorizationCodes.deleteMany({where: {id}});
        if (!row || count === 0 || row.expires_at.getTime() <= Date.now()) {
            throw new OAuthException("invalid_grant", "Invalid or expired authorization code");
        }
        if (row.client.client_id !== field(body, "client_id") || row.redirect_uri !== field(body, "redirect_uri")) {
            throw new OAuthException("invalid_grant", "The code was issued to another client or redirect_uri");
        }
        const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
        if (!PKCE_VERIFIER.test(verifier) || challenge !== row.code_challenge) {
            throw new OAuthException("invalid_grant", "PKCE verification failed");
        }
        const resource = field(body, "resource");
        if (resource !== undefined && this.parseResource(resource) !== row.resource) {
            throw new OAuthException("invalid_target", "resource differs from the authorization request");
        }
        await this.assertMcpAllowedForToken(row.user_id);
        const grant = await this.prisma.oAuthGrants.findUnique({
            where: {user_id_client_ref: {user_id: row.user_id, client_ref: row.client_ref}},
        });
        if (!grant) throw new OAuthException("invalid_grant", "The authorization was revoked");
        return this.issueTokens(grant.id, row.scopes, row.resource);
    }

    private async refresh(body: Record<string, unknown>): Promise<TokenResponse> {
        const refreshToken = field(body, "refresh_token");
        const clientId = field(body, "client_id");
        if (!refreshToken || !clientId) {
            throw new OAuthException("invalid_request", "refresh_token and client_id are required");
        }
        const row = await this.prisma.oAuthTokens.findUnique({
            where: {refresh_token_hash: hashToken(refreshToken)},
            include: {grant: {include: {client: true}}},
        });
        if (!row || row.grant.client.client_id !== clientId) {
            throw new OAuthException("invalid_grant", "Invalid refresh token");
        }
        if (row.refreshed_at) return this.rejectReusedToken(row);
        // Everything is checked before the rotation: a refused request must leave the token usable.
        if (row.refresh_expires_at.getTime() <= Date.now()) {
            throw new OAuthException("invalid_grant", "Expired refresh token");
        }
        let scopes = row.scopes;
        const requested = field(body, "scope");
        if (requested) {
            const narrowed = requested.split(" ").filter(Boolean);
            if (!narrowed.every((scope) => row.scopes.includes(scope))) {
                throw new OAuthException("invalid_scope", "Cannot widen the scopes of a refresh token");
            }
            scopes = narrowed;
        }
        const resource = field(body, "resource");
        if (resource !== undefined && this.parseResource(resource) !== row.resource) {
            throw new OAuthException("invalid_target", "resource differs from the original grant");
        }
        await this.assertMcpAllowedForToken(row.grant.user_id);
        const tokens = await this.prisma.$transaction(async (tx) => {
            const {count} = await tx.oAuthTokens.updateMany({
                where: {id: row.id, refreshed_at: null},
                data: {refreshed_at: new Date()},
            });
            return count === 0 ? null : this.issueTokens(row.grant_id, scopes, row.resource, tx);
        });
        return tokens ?? this.rejectReusedToken(row);
    }

    /** A rotated refresh token came back: it leaked, so the whole authorization goes. */
    private async rejectReusedToken(
        row: Prisma.OAuthTokensGetPayload<{include: {grant: {include: {client: true}}}}>,
    ): Promise<never> {
        await this.prisma.$transaction(async (tx) => {
            await tx.oAuthGrants.deleteMany({where: {id: row.grant_id}});
            await this.audit.event(
                "oauth.refresh_reuse",
                {
                    entityType: "oauth_grants",
                    entityId: row.grant_id,
                    accountOwnerId: row.grant.user_id,
                    metadata: {clientId: row.grant.client.client_id, clientName: row.grant.client.name},
                },
                tx,
            );
        });
        this.logger.warn(`Refresh token reuse, authorization revoked grant=${row.grant_id}`);
        throw new OAuthException("invalid_grant", "Invalid refresh token");
    }

    private async issueTokens(
        grantId: string,
        scopes: string[],
        resource: string,
        tx?: TxClient,
    ): Promise<TokenResponse> {
        const accessToken = randomToken(OAUTH_ACCESS_TOKEN_PREFIX);
        const refreshToken = randomToken(OAUTH_REFRESH_TOKEN_PREFIX);
        const now = Date.now();
        await this.prisma.withTx(tx).oAuthTokens.create({
            data: {
                grant_id: grantId,
                access_token_hash: hashToken(accessToken),
                access_expires_at: new Date(now + OAUTH_ACCESS_TOKEN_TTL_MS),
                refresh_token_hash: hashToken(refreshToken),
                refresh_expires_at: new Date(now + OAUTH_REFRESH_TOKEN_TTL_MS),
                scopes,
                resource,
            },
        });
        return {
            access_token: accessToken,
            token_type: "Bearer",
            expires_in: Math.floor(OAUTH_ACCESS_TOKEN_TTL_MS / 1000),
            refresh_token: refreshToken,
            scope: scopes.join(" "),
        };
    }

    private async findPendingRequest(id: string) {
        const request = await this.prisma.oAuthAuthorizationRequests.findUnique({
            where: {id},
            include: {client: true},
        });
        if (!request || request.expires_at.getTime() <= Date.now()) {
            throw new NotFoundException("Authorization request not found or expired");
        }
        return request;
    }

    private async assertMcpAllowed(userId: string): Promise<void> {
        if (!(await this.mcpConfig.isEnabled())) throw new ForbiddenException("MCP is disabled on this instance");
        const settings = await this.prisma.userSettings.findUnique({where: {user_id: userId}});
        if (!settings?.mcp_enabled) throw new ForbiddenException("MCP is disabled for this account");
    }

    private async assertMcpAllowedForToken(userId: string): Promise<void> {
        const settings = await this.prisma.userSettings.findUnique({where: {user_id: userId}});
        if (!settings?.mcp_enabled) {
            throw new OAuthException("invalid_grant", "MCP is disabled for this account", HttpStatus.BAD_REQUEST);
        }
    }

    /** No scope means every scope; unknown scopes (`offline_access`...) are ignored. */
    private parseScopes(raw: string | undefined): string[] | null {
        const requested = (raw ?? "").split(" ").filter(Boolean);
        if (requested.length === 0) return [...MCP_SCOPES];
        const known = MCP_SCOPES.filter((scope) => requested.includes(scope));
        return known.length > 0 ? known : null;
    }

    private parseResource(raw: string | undefined): string | null {
        const expected = this.mcpConfig.resource();
        if (raw === undefined) return expected;
        return raw === expected || raw === `${expected}/` ? expected : null;
    }
}
