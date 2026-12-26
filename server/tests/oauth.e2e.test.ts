// oxlint-disable-next-line import/no-unassigned-import
import "reflect-metadata";
// @ts-ignore
import {afterAll, beforeAll, beforeEach, describe, expect, spyOn, test} from "bun:test";
import type {NestFastifyApplication} from "@nestjs/platform-fastify";
import {connectMcpClient} from "@nestjs/mcp/testing";
import {ConfigKey, PrismaClient} from "../prisma/generated/client";
import {PrismaPg} from "@prisma/adapter-pg";
import http, {Server} from "node:http";
import https from "node:https";
import type {AddressInfo} from "node:net";
import request from "supertest";
import {createTestApp, ensureInstanceConfig, registerUser} from "./test-utils";
import {
    clearOAuthAndAudit,
    enableUserMcp,
    obtainTokens,
    pkcePair,
    registerClient,
    setInstanceMcp,
    setPublicUrls,
    startAuthorization,
    TEST_BACKEND_URL,
    TEST_FRONTEND_URL,
    TEST_REDIRECT_URI,
} from "./oauth-test-utils";
import {ClientMetadataFetcher, isPublicAddress} from "../src/modules/auth/oauth/client-metadata.fetcher";
import {OAuthService} from "../src/modules/auth/oauth/oauth.service";
import {AuthService} from "../src/modules/auth/auth.service";
import {UserEntity} from "../src/modules/users/user/models/entities/user.entity";
import {
    displayedRedirect,
    isAcceptableRedirectUri,
    redirectUriMatches,
} from "../src/modules/auth/oauth/oauth-redirect.util";

let app: NestFastifyApplication;
let server: Server;
let prisma: PrismaClient;

async function exchange(body: Record<string, unknown>) {
    return request(server).post("/oauth/token").type("form").send(body);
}

describe("OAuth authorization server (e2e)", () => {
    beforeAll(async () => {
        setPublicUrls();
        prisma = new PrismaClient({adapter: new PrismaPg({connectionString: process.env.DATABASE_URL})});
        await prisma.$connect();
        await ensureInstanceConfig(prisma);
        ({app, server} = await createTestApp());
    });

    beforeEach(async () => {
        await clearOAuthAndAudit(prisma);
        await prisma.transactions.deleteMany();
        await prisma.accounts.deleteMany();
        await prisma.userSettings.deleteMany();
        await prisma.users.deleteMany();
        await setInstanceMcp(prisma, true);
    });

    afterAll(async () => {
        await setInstanceMcp(prisma, false);
        if (app) await app.close();
        await prisma?.$disconnect();
    });

    describe("metadata", () => {
        test("serves the authorization server metadata at the root", async () => {
            const response = await request(server).get("/.well-known/oauth-authorization-server");
            expect(response.status).toBe(200);
            expect(response.headers["access-control-allow-origin"]).toBe("*");
            expect(response.body.issuer).toBe(TEST_BACKEND_URL);
            expect(response.body.token_endpoint).toBe(`${TEST_BACKEND_URL}/oauth/token`);
            expect(response.body.code_challenge_methods_supported).toEqual(["S256"]);
            expect(response.body.client_id_metadata_document_supported).toBe(true);
        });

        test("hides the metadata while MCP is disabled", async () => {
            await setInstanceMcp(prisma, false);
            const response = await request(server).get("/.well-known/oauth-authorization-server");
            expect(response.status).toBe(404);
        });

        test("serves the protected resource metadata of the MCP endpoint", async () => {
            const response = await request(server).get("/.well-known/oauth-protected-resource/mcp");
            expect(response.status).toBe(200);
            expect(response.body.resource).toBe(`${TEST_BACKEND_URL}/mcp`);
            expect(response.body.authorization_servers).toEqual([TEST_BACKEND_URL]);
        });

        test("answers preflights of the token endpoint from any origin, without credentials", async () => {
            const response = await request(server)
                .options("/oauth/token")
                .set("Origin", "https://claude.ai")
                .set("Access-Control-Request-Method", "POST");
            expect(response.status).toBe(204);
            expect(response.headers["access-control-allow-origin"]).toBe("*");
            expect(response.headers["access-control-allow-credentials"]).toBeUndefined();
        });

        test("keeps the regular API restricted to the configured origins", async () => {
            const response = await request(server)
                .options("/account")
                .set("Origin", "https://evil.example")
                .set("Access-Control-Request-Method", "GET");
            expect(response.headers["access-control-allow-origin"]).not.toBe("*");
        });
    });

    describe("dynamic client registration", () => {
        test("registers a public client", async () => {
            const response = await request(server)
                .post("/oauth/register")
                .send({
                    client_name: "Claude",
                    redirect_uris: [TEST_REDIRECT_URI],
                    token_endpoint_auth_method: "client_secret_basic",
                });
            expect(response.status).toBe(201);
            expect(response.body.client_id).toStartWith("flowy_dc_");
            expect(response.body.token_endpoint_auth_method).toBe("none");
            expect(response.body.client_secret).toBeUndefined();
        });

        test("rejects unsafe redirect URIs", async () => {
            for (const uri of ["http://example.com/cb", "javascript:alert(1)", "https://example.com/cb#frag"]) {
                // oxlint-disable-next-line no-await-in-loop
                const response = await request(server)
                    .post("/oauth/register")
                    .send({redirect_uris: [uri]});
                expect(response.status).toBe(400);
                expect(response.body.error).toBe("invalid_redirect_uri");
            }
        });

        test("refuses registrations while MCP is disabled", async () => {
            await setInstanceMcp(prisma, false);
            const response = await request(server)
                .post("/oauth/register")
                .send({redirect_uris: [TEST_REDIRECT_URI]});
            expect(response.status).toBe(403);
        });
    });

    describe("authorization", () => {
        test("sends unknown clients and redirect URIs to the consent page with an error", async () => {
            const {challenge} = pkcePair();
            const unknown = await request(server).get("/oauth/authorize").query({
                response_type: "code",
                client_id: "nope",
                redirect_uri: TEST_REDIRECT_URI,
                code_challenge: challenge,
                code_challenge_method: "S256",
            });
            expect(unknown.status).toBe(302);
            expect(unknown.headers.location).toStartWith(`${TEST_FRONTEND_URL}/oauth/consent#error=invalid_client`);

            const clientId = await registerClient(server);
            const wrongRedirect = await request(server).get("/oauth/authorize").query({
                response_type: "code",
                client_id: clientId,
                redirect_uri: "https://attacker.example/cb",
                code_challenge: challenge,
                code_challenge_method: "S256",
            });
            expect(wrongRedirect.headers.location).toStartWith(
                `${TEST_FRONTEND_URL}/oauth/consent#error=invalid_request`,
            );
        });

        test("returns protocol errors to the client redirect URI", async () => {
            const clientId = await registerClient(server);
            const noPkce = await request(server).get("/oauth/authorize").query({
                response_type: "code",
                client_id: clientId,
                redirect_uri: TEST_REDIRECT_URI,
                state: "xyz",
            });
            const location = new URL(noPkce.headers.location);
            expect(location.origin + location.pathname).toBe(TEST_REDIRECT_URI);
            expect(location.searchParams.get("error")).toBe("invalid_request");
            expect(location.searchParams.get("state")).toBe("xyz");
            expect(location.searchParams.get("iss")).toBe(TEST_BACKEND_URL);

            const {challenge} = pkcePair();
            const wrongResource = await request(server).get("/oauth/authorize").query({
                response_type: "code",
                client_id: clientId,
                redirect_uri: TEST_REDIRECT_URI,
                code_challenge: challenge,
                code_challenge_method: "S256",
                resource: "https://other.example/mcp",
            });
            expect(new URL(wrongResource.headers.location).searchParams.get("error")).toBe("invalid_target");
        });

        test("tolerates a single trailing slash on the resource", async () => {
            const clientId = await registerClient(server);
            const {challenge} = pkcePair();
            const authorize = async (resource: string) => {
                const response = await request(server).get("/oauth/authorize").query({
                    response_type: "code",
                    client_id: clientId,
                    redirect_uri: TEST_REDIRECT_URI,
                    code_challenge: challenge,
                    code_challenge_method: "S256",
                    resource,
                });
                return response.headers.location;
            };
            const consent = `${TEST_FRONTEND_URL}/oauth/consent#request=`;
            expect(await authorize(`${TEST_BACKEND_URL}/mcp`)).toStartWith(consent);
            expect(await authorize(`${TEST_BACKEND_URL}/mcp/`)).toStartWith(consent);
            const refused = new URL(await authorize(`${TEST_BACKEND_URL}/mcp//`));
            expect(refused.searchParams.get("error")).toBe("invalid_target");
        });

        test("accepts another loopback port than the registered one", async () => {
            const clientId = await registerClient(server);
            const {challenge} = pkcePair();
            const id = await startAuthorization(server, clientId, {
                challenge,
                redirectUri: "http://127.0.0.1:50123/callback",
            });
            expect(id.length).toBeGreaterThan(20);
        });

        test("shows the pending request to the signed-in user only", async () => {
            const user = await registerUser(server);
            const clientId = await registerClient(server);
            const {challenge} = pkcePair();
            const id = await startAuthorization(server, clientId, {challenge, scope: "flowy:read offline_access"});

            const anonymous = await request(server).get(`/oauth/requests/${id}`);
            expect(anonymous.status).toBe(401);

            const response = await request(server)
                .get(`/oauth/requests/${id}`)
                .set("Authorization", `Bearer ${user.token}`);
            expect(response.status).toBe(200);
            expect(response.body.clientName).toBe("Test client");
            expect(response.body.redirectHost).toBe("127.0.0.1:33418");
            expect(response.body.scopes).toEqual(["flowy:read"]);
            expect(response.body.mcpEnabled).toBe(false);
        });

        test("requires MCP to be enabled for the user before approving", async () => {
            const user = await registerUser(server);
            const clientId = await registerClient(server);
            const {challenge} = pkcePair();
            const id = await startAuthorization(server, clientId, {challenge});
            const response = await request(server)
                .post(`/oauth/requests/${id}/decision`)
                .set("Authorization", `Bearer ${user.token}`)
                .send({approve: true});
            expect(response.status).toBe(403);
        });

        test("sends access_denied back when the user refuses", async () => {
            const user = await registerUser(server);
            const clientId = await registerClient(server);
            const {challenge} = pkcePair();
            const id = await startAuthorization(server, clientId, {challenge, state: "s1"});
            const response = await request(server)
                .post(`/oauth/requests/${id}/decision`)
                .set("Authorization", `Bearer ${user.token}`)
                .send({approve: false});
            expect(response.status).toBe(200);
            const redirect = new URL(response.body.redirectUrl);
            expect(redirect.searchParams.get("error")).toBe("access_denied");
            expect(redirect.searchParams.get("state")).toBe("s1");
            expect(await prisma.oAuthAuthorizationRequests.count()).toBe(0);
        });
    });

    describe("token endpoint", () => {
        async function approvedCode(userToken: string) {
            const clientId = await registerClient(server);
            const {verifier, challenge} = pkcePair();
            const id = await startAuthorization(server, clientId, {challenge, state: "abc"});
            const decision = await request(server)
                .post(`/oauth/requests/${id}/decision`)
                .set("Authorization", `Bearer ${userToken}`)
                .send({approve: true});
            expect(decision.status).toBe(200);
            const redirect = new URL(decision.body.redirectUrl);
            expect(redirect.searchParams.get("state")).toBe("abc");
            expect(redirect.searchParams.get("iss")).toBe(TEST_BACKEND_URL);
            return {clientId, verifier, code: redirect.searchParams.get("code")!};
        }

        test("exchanges a code once, with the right PKCE verifier", async () => {
            const user = await registerUser(server);
            expect((await enableUserMcp(server, user.token)).status).toBe(200);
            const {clientId, verifier, code} = await approvedCode(user.token);

            const base = {grant_type: "authorization_code", code, redirect_uri: TEST_REDIRECT_URI, client_id: clientId};
            const ok = await exchange({...base, code_verifier: verifier});
            expect(ok.status).toBe(200);
            expect(ok.headers["cache-control"]).toBe("no-store");
            expect(ok.body.token_type).toBe("Bearer");
            expect(ok.body.access_token).toStartWith("flowy_at_");
            expect(ok.body.refresh_token).toStartWith("flowy_rt_");
            expect(ok.body.expires_in).toBe(3600);

            const replay = await exchange({...base, code_verifier: verifier});
            expect(replay.status).toBe(400);
            expect(replay.body.error).toBe("invalid_grant");

            const stored = await prisma.oAuthTokens.findFirstOrThrow();
            expect(stored.access_token_hash).not.toContain(ok.body.access_token);
        });

        test("rejects a wrong verifier, client or redirect URI", async () => {
            const user = await registerUser(server);
            await enableUserMcp(server, user.token);
            for (const tamper of [
                {code_verifier: pkcePair().verifier},
                {client_id: "flowy_dc_other"},
                {redirect_uri: "http://127.0.0.1:1/other"},
            ]) {
                // oxlint-disable-next-line no-await-in-loop
                const {clientId, verifier, code} = await approvedCode(user.token);
                // oxlint-disable-next-line no-await-in-loop
                const response = await exchange({
                    grant_type: "authorization_code",
                    code,
                    code_verifier: verifier,
                    redirect_uri: TEST_REDIRECT_URI,
                    client_id: clientId,
                    ...tamper,
                });
                expect(response.status).toBe(400);
                expect(response.body.error).toBe("invalid_grant");
            }
        });

        test("rotates refresh tokens and revokes the authorization when one is replayed", async () => {
            const user = await registerUser(server);
            await enableUserMcp(server, user.token);
            const first = await obtainTokens(server, user.token);

            const refreshed = await exchange({
                grant_type: "refresh_token",
                refresh_token: first.refresh_token,
                client_id: first.clientId,
            });
            expect(refreshed.status).toBe(200);
            expect(refreshed.body.refresh_token).not.toBe(first.refresh_token);

            const replay = await exchange({
                grant_type: "refresh_token",
                refresh_token: first.refresh_token,
                client_id: first.clientId,
            });
            expect(replay.status).toBe(400);
            expect(replay.body.error).toBe("invalid_grant");
            expect(await prisma.oAuthGrants.count()).toBe(0);

            const audit = await prisma.auditLogs.findFirst({where: {action: "oauth.refresh_reuse"}});
            expect(audit?.account_owner_id).toBe(user.user.id);

            const stale = await exchange({
                grant_type: "refresh_token",
                refresh_token: refreshed.body.refresh_token,
                client_id: first.clientId,
            });
            expect(stale.status).toBe(400);
        });

        test("a refused refresh leaves the token usable", async () => {
            const user = await registerUser(server);
            await enableUserMcp(server, user.token);
            const first = await obtainTokens(server, user.token, {scope: "flowy:read"});
            const base = {grant_type: "refresh_token", refresh_token: first.refresh_token, client_id: first.clientId};

            const wrongResource = await exchange({...base, resource: "https://other.example/mcp"});
            expect(wrongResource.body.error).toBe("invalid_target");
            const wrongScope = await exchange({...base, scope: "flowy:write"});
            expect(wrongScope.body.error).toBe("invalid_scope");

            expect((await exchange(base)).status).toBe(200);
        });

        test("only one of two concurrent refreshes gets tokens", async () => {
            const user = await registerUser(server);
            await enableUserMcp(server, user.token);
            const first = await obtainTokens(server, user.token);
            const base = {grant_type: "refresh_token", refresh_token: first.refresh_token, client_id: first.clientId};
            const statuses = (await Promise.all([exchange(base), exchange(base)])).map((response) => response.status);
            expect(statuses.sort()).toEqual([200, 400]);
        });

        test("refuses unsupported grant types", async () => {
            const response = await exchange({grant_type: "password", username: "a", password: "b"});
            expect(response.status).toBe(400);
            expect(response.body.error).toBe("unsupported_grant_type");
        });

        test("revokes tokens (RFC 7009)", async () => {
            const user = await registerUser(server);
            await enableUserMcp(server, user.token);
            const tokens = await obtainTokens(server, user.token);
            const revoke = await request(server).post("/oauth/revoke").type("form").send({token: tokens.access_token});
            expect(revoke.status).toBe(200);
            expect(await prisma.oAuthTokens.count()).toBe(0);

            const unknown = await request(server).post("/oauth/revoke").type("form").send({token: "whatever"});
            expect(unknown.status).toBe(200);
        });
    });

    describe("grants", () => {
        test("lists and revokes the user's connected clients", async () => {
            const user = await registerUser(server);
            const other = await registerUser(server);
            await enableUserMcp(server, user.token);
            const tokens = await obtainTokens(server, user.token);

            const list = await request(server).get("/oauth/grants").set("Authorization", `Bearer ${user.token}`);
            expect(list.status).toBe(200);
            expect(list.body).toHaveLength(1);
            expect(list.body[0].clientName).toBe("Test client");

            const foreign = await request(server)
                .delete(`/oauth/grants/${list.body[0].id}`)
                .set("Authorization", `Bearer ${other.token}`);
            expect(foreign.status).toBe(404);

            const revoke = await request(server)
                .delete(`/oauth/grants/${list.body[0].id}`)
                .set("Authorization", `Bearer ${user.token}`);
            expect(revoke.status).toBe(204);

            await expect(connectMcpClient(app, {token: tokens.access_token})).rejects.toThrow();
            const audit = await prisma.auditLogs.findFirst({where: {action: "oauth.revoke"}});
            expect(audit?.actor_user_id).toBe(user.user.id);
        });

        test("turning MCP off for the user disconnects their clients", async () => {
            const user = await registerUser(server);
            await enableUserMcp(server, user.token);
            await obtainTokens(server, user.token);
            const off = await enableUserMcp(server, user.token, {enabled: false});
            expect(off.status).toBe(200);
            expect(await prisma.oAuthGrants.count()).toBe(0);
        });

        test("invalidating the user's sessions disconnects MCP clients too", async () => {
            const user = await registerUser(server);
            await enableUserMcp(server, user.token);
            await obtainTokens(server, user.token);
            await app.get(AuthService).invalidateTokens({id: user.user.id} as UserEntity);
            expect(await prisma.oAuthGrants.count()).toBe(0);
        });
    });

    describe("client ID metadata documents", () => {
        const clientId = "https://client.example/oauth/metadata.json";

        test("fetches the document a URL client_id points to", async () => {
            const fetcher = app.get(ClientMetadataFetcher);
            const spy = spyOn(fetcher, "fetch").mockResolvedValue({
                client_id: clientId,
                client_name: "Hosted client",
                redirect_uris: ["https://client.example/callback"],
            });
            try {
                const {challenge} = pkcePair();
                const id = await startAuthorization(server, clientId, {
                    challenge,
                    redirectUri: "https://client.example/callback",
                });
                expect(id.length).toBeGreaterThan(20);
                const stored = await prisma.oAuthClients.findUniqueOrThrow({where: {client_id: clientId}});
                expect(stored.kind).toBe("METADATA_DOCUMENT");
                expect(stored.name).toBe("Hosted client");

                // Cached: a second authorization does not fetch again.
                await startAuthorization(server, clientId, {challenge, redirectUri: "https://client.example/callback"});
                expect(spy).toHaveBeenCalledTimes(1);
            } finally {
                spy.mockRestore();
            }
        });

        test("rejects a document describing another client", async () => {
            const fetcher = app.get(ClientMetadataFetcher);
            const spy = spyOn(fetcher, "fetch").mockResolvedValue({
                client_id: "https://impostor.example/meta",
                redirect_uris: ["https://client.example/callback"],
            });
            try {
                const {challenge} = pkcePair();
                const response = await request(server).get("/oauth/authorize").query({
                    response_type: "code",
                    client_id: clientId,
                    redirect_uri: "https://client.example/callback",
                    code_challenge: challenge,
                    code_challenge_method: "S256",
                });
                expect(response.headers.location).toStartWith(`${TEST_FRONTEND_URL}/oauth/consent#error=invalid_client`);
            } finally {
                spy.mockRestore();
            }
        });

        test("refuses to fetch documents from private addresses", async () => {
            const fetcher = new ClientMetadataFetcher();
            for (const host of ["127.0.0.1", "169.254.169.254", "[::1]", "[::ffff:127.0.0.1]"]) {
                // oxlint-disable-next-line no-await-in-loop
                await expect(fetcher.fetch(new URL(`https://${host}/meta.json`))).rejects.toMatchObject({
                    description: "client_id must not point to a non-public address",
                });
            }
            await expect(fetcher.fetch(new URL("http://client.example/meta.json"))).rejects.toThrow();
        });

        test("bounds the total duration of a download, not only its silences", async () => {
            const slow = http.createServer((_request, response) => {
                response.writeHead(200);
                const timer = setInterval(() => response.write(" "), 50);
                response.on("close", () => clearInterval(timer));
            });
            await new Promise<void>((resolve) => slow.listen(0, "127.0.0.1", resolve));
            const {port} = slow.address() as AddressInfo;
            const spy = spyOn(https, "request").mockImplementation(((
                _url: URL,
                _options: unknown,
                callback: (response: http.IncomingMessage) => void,
            ) => http.request({host: "127.0.0.1", port}, callback)) as never);
            try {
                await expect(
                    new ClientMetadataFetcher().fetch(new URL("https://client.example/meta.json"), 300),
                ).rejects.toMatchObject({description: expect.stringContaining("unavailable")});
            } finally {
                spy.mockRestore();
                slow.closeAllConnections();
                slow.close();
            }
        });
    });

    describe("purge", () => {
        test("removes expired requests and unused clients", async () => {
            const clientId = await registerClient(server);
            const {challenge} = pkcePair();
            await startAuthorization(server, clientId, {challenge});
            const later = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
            await app.get(OAuthService).purgeExpired(later);
            expect(await prisma.oAuthAuthorizationRequests.count()).toBe(0);
            expect(await prisma.oAuthClients.count()).toBe(0);
        });

        test("keeps a client someone authorized, even once disconnected", async () => {
            const user = await registerUser(server);
            await enableUserMcp(server, user.token);
            const {clientId} = await obtainTokens(server, user.token);
            await prisma.oAuthGrants.deleteMany();
            await app.get(OAuthService).purgeExpired(new Date(Date.now() + 2 * 24 * 60 * 60 * 1000));
            expect(await prisma.oAuthClients.count({where: {client_id: clientId}})).toBe(1);
        });
    });

    describe("instance switch", () => {
        test("the instance owner can only enable MCP with public URLs, and disabling revokes everything", async () => {
            const owner = await registerUser(server);
            await prisma.config.upsert({
                where: {key: ConfigKey.INSTANCE_OWNER},
                create: {key: ConfigKey.INSTANCE_OWNER, value: owner.user.id},
                update: {value: owner.user.id},
            });
            await enableUserMcp(server, owner.token);
            await obtainTokens(server, owner.token);

            const saved = process.env.BACKEND_URL;
            delete process.env.BACKEND_URL;
            try {
                const refused = await request(server)
                    .patch("/admin/instance/mcp_enabled")
                    .set("Authorization", `Bearer ${owner.token}`)
                    .send({mcpEnabled: true});
                expect(refused.status).toBe(400);
            } finally {
                process.env.BACKEND_URL = saved;
            }

            const settings = await request(server)
                .get("/admin/instance/settings")
                .set("Authorization", `Bearer ${owner.token}`);
            expect(settings.body.mcpEnabled).toBe(true);
            expect(settings.body.mcpServerUrl).toBe(`${TEST_BACKEND_URL}/mcp`);

            const off = await request(server)
                .patch("/admin/instance/mcp_enabled")
                .set("Authorization", `Bearer ${owner.token}`)
                .send({mcpEnabled: false});
            expect(off.status).toBe(200);
            expect(await prisma.oAuthGrants.count()).toBe(0);
            const audit = await prisma.auditLogs.findFirst({where: {action: "admin.mcp_enabled"}});
            expect(audit?.after).toMatchObject({value: "false"});
        });
    });
});

describe("OAuth helpers", () => {
    test("isPublicAddress blocks private, loopback and link-local ranges", () => {
        for (const address of [
            "127.0.0.1",
            "10.1.2.3",
            "192.168.1.1",
            "172.20.0.1",
            "169.254.169.254",
            "::1",
            "fd00::1",
            "::ffff:127.0.0.1",
            "::127.0.0.1",
            "2002:7f00:1::",
            "2001:0:7f00:1::",
            "64:ff9b:1::7f00:1",
            "fec0::1",
            "not-an-ip",
        ]) {
            expect(isPublicAddress(address)).toBe(false);
        }
        expect(isPublicAddress("1.1.1.1")).toBe(true);
        expect(isPublicAddress("2606:4700:4700::1111")).toBe(true);
        expect(isPublicAddress("2001:4860:4860::8888")).toBe(true);
    });

    test("redirect URI rules", () => {
        expect(isAcceptableRedirectUri("https://claude.ai/api/mcp/auth_callback")).toBe(true);
        expect(isAcceptableRedirectUri("http://localhost:6274/oauth/callback")).toBe(true);
        expect(isAcceptableRedirectUri("cursor://anysphere.cursor-retrieval/oauth/callback")).toBe(true);
        expect(isAcceptableRedirectUri("http://192.168.1.2/cb")).toBe(false);
        expect(isAcceptableRedirectUri("data:text/html,x")).toBe(false);
        expect(redirectUriMatches(["http://localhost:1234/cb"], "http://localhost:9999/cb")).toBe(true);
        expect(redirectUriMatches(["http://localhost:1234/cb"], "http://localhost:9999/other")).toBe(false);
        expect(redirectUriMatches(["https://a.example/cb"], "https://a.example/cb2")).toBe(false);
    });

    test("the displayed redirect does not pass an app scheme off as a website", () => {
        expect(displayedRedirect("https://claude.ai/api/mcp/auth_callback")).toBe("claude.ai");
        expect(displayedRedirect("http://127.0.0.1:33418/callback")).toBe("127.0.0.1:33418");
        expect(displayedRedirect("evil-app://claude.ai/cb?x=1")).toBe("evil-app://claude.ai/cb");
        expect(displayedRedirect("com.example.app:/cb")).toBe("com.example.app:/cb");
    });
});
