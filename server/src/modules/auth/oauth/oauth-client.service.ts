import crypto from "node:crypto";
import {HttpStatus, Injectable, Logger} from "@nestjs/common";
import {PrismaService} from "../../helper/prisma.service";
import {OAuthClients} from "../../../../prisma/generated/client";
import {OAuthClientKind} from "../../../../prisma/generated/enums";
import {ClientMetadataFetcher} from "./client-metadata.fetcher";
import {OAUTH_METADATA_DOCUMENT_TTL_MS} from "./oauth.constants";
import {OAuthException} from "./oauth.errors";
import {isAcceptableRedirectUri} from "./oauth-redirect.util";

const MAX_REDIRECT_URIS = 10;

export interface RegisteredClient {
    client_id: string;
    client_id_issued_at: number;
    client_name: string;
    client_uri?: string;
    logo_uri?: string;
    redirect_uris: string[];
    grant_types: string[];
    response_types: string[];
    token_endpoint_auth_method: "none";
}

interface ClientMetadata {
    name: string;
    clientUri: string | null;
    logoUri: string | null;
    redirectUris: string[];
}

function optionalString(value: unknown, max: number): string | null {
    return typeof value === "string" && value.length > 0 && value.length <= max ? value : null;
}

function optionalHttpsUri(value: unknown): string | null {
    const raw = optionalString(value, 512);
    if (!raw) return null;
    try {
        return new URL(raw).protocol === "https:" ? raw : null;
    } catch {
        return null;
    }
}

/** Reads the metadata shared by DCR requests and metadata documents (RFC 7591 §2). */
function parseMetadata(raw: unknown, fallbackName: string): ClientMetadata {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        throw new OAuthException("invalid_client_metadata", "Client metadata must be a JSON object");
    }
    const body = raw as Record<string, unknown>;
    const redirectUris = body.redirect_uris;
    if (
        !Array.isArray(redirectUris) ||
        redirectUris.length === 0 ||
        redirectUris.length > MAX_REDIRECT_URIS ||
        !redirectUris.every((uri) => typeof uri === "string" && isAcceptableRedirectUri(uri))
    ) {
        throw new OAuthException("invalid_redirect_uri", "redirect_uris must list https, loopback or app URIs");
    }
    const grantTypes = body.grant_types;
    if (grantTypes !== undefined) {
        if (!Array.isArray(grantTypes) || !grantTypes.includes("authorization_code")) {
            throw new OAuthException("invalid_client_metadata", "grant_types must include authorization_code");
        }
    }
    const responseTypes = body.response_types;
    if (responseTypes !== undefined && (!Array.isArray(responseTypes) || !responseTypes.includes("code"))) {
        throw new OAuthException("invalid_client_metadata", "response_types must include code");
    }
    return {
        name: optionalString(body.client_name, 255) ?? fallbackName,
        clientUri: optionalHttpsUri(body.client_uri),
        logoUri: optionalHttpsUri(body.logo_uri),
        redirectUris: redirectUris as string[],
    };
}

/**
 * Clients come from Dynamic Client Registration (RFC 7591) or from Client ID Metadata Documents,
 * where the client_id is the https URL of the client's metadata. All clients are public: they prove
 * themselves with PKCE, never with a secret.
 */
@Injectable()
export class OAuthClientService {
    private readonly logger = new Logger(OAuthClientService.name);

    constructor(
        private readonly prisma: PrismaService,
        private readonly fetcher: ClientMetadataFetcher,
    ) {}

    async register(raw: unknown): Promise<RegisteredClient> {
        const metadata = parseMetadata(raw, "MCP client");
        const client = await this.prisma.oAuthClients.create({
            data: {
                client_id: `flowy_dc_${crypto.randomBytes(16).toString("hex")}`,
                kind: OAuthClientKind.DYNAMIC,
                name: metadata.name,
                client_uri: metadata.clientUri,
                logo_uri: metadata.logoUri,
                redirect_uris: metadata.redirectUris,
            },
        });
        this.logger.log(`OAuth client registered client=${client.client_id}`);
        return {
            client_id: client.client_id,
            client_id_issued_at: Math.floor(client.created_at.getTime() / 1000),
            client_name: client.name,
            ...(client.client_uri && {client_uri: client.client_uri}),
            ...(client.logo_uri && {logo_uri: client.logo_uri}),
            redirect_uris: client.redirect_uris,
            grant_types: ["authorization_code", "refresh_token"],
            response_types: ["code"],
            token_endpoint_auth_method: "none",
        };
    }

    /** Finds a registered client, or fetches (and caches) the metadata document a URL client_id points to. */
    async resolve(clientId: string): Promise<OAuthClients> {
        if (!clientId || clientId.length > 512) {
            throw new OAuthException("invalid_client", "Unknown client", HttpStatus.UNAUTHORIZED);
        }
        const existing = await this.prisma.oAuthClients.findUnique({where: {client_id: clientId}});
        const documentUrl = this.metadataDocumentUrl(clientId);
        if (!documentUrl) {
            if (!existing || existing.kind !== OAuthClientKind.DYNAMIC) {
                throw new OAuthException("invalid_client", "Unknown client", HttpStatus.UNAUTHORIZED);
            }
            return existing;
        }
        const fresh =
            existing?.metadata_fetched_at &&
            Date.now() - existing.metadata_fetched_at.getTime() < OAUTH_METADATA_DOCUMENT_TTL_MS;
        if (existing && fresh) return existing;

        const document = await this.fetcher.fetch(documentUrl);
        if ((document as {client_id?: unknown} | null)?.client_id !== clientId) {
            throw new OAuthException("invalid_client", "Client metadata document does not match the client_id");
        }
        const metadata = parseMetadata(document, documentUrl.hostname);
        const data = {
            name: metadata.name,
            client_uri: metadata.clientUri,
            logo_uri: metadata.logoUri,
            redirect_uris: metadata.redirectUris,
            metadata_fetched_at: new Date(),
        };
        return this.prisma.oAuthClients.upsert({
            where: {client_id: clientId},
            create: {client_id: clientId, kind: OAuthClientKind.METADATA_DOCUMENT, ...data},
            update: data,
        });
    }

    /** A URL client_id must be https with a path and nothing that could alias it (draft-ietf-oauth-client-id-metadata-document). */
    private metadataDocumentUrl(clientId: string): URL | null {
        if (!clientId.startsWith("https://")) return null;
        let url: URL;
        try {
            url = new URL(clientId);
        } catch {
            throw new OAuthException("invalid_client", "Invalid client_id URL");
        }
        if (
            url.pathname === "/" ||
            url.hash ||
            url.username ||
            url.password ||
            url.pathname.split("/").some((segment) => segment === "." || segment === "..")
        ) {
            throw new OAuthException("invalid_client", "Invalid client_id URL");
        }
        return url;
    }
}
