import crypto from "node:crypto";
import {Server} from "node:http";
import request from "supertest";
import {ConfigKey, PrismaClient} from "../prisma/generated/client";

export const TEST_BACKEND_URL = "http://localhost:4000";
export const TEST_FRONTEND_URL = "http://localhost:3000";
export const TEST_REDIRECT_URI = "http://127.0.0.1:33418/callback";

/** MCP needs public URLs; set them before `createTestApp()` so the MCP module picks them up. */
export function setPublicUrls(): void {
    process.env.BACKEND_URL = TEST_BACKEND_URL;
    process.env.FRONTEND_URL = TEST_FRONTEND_URL;
}

export async function setInstanceMcp(prisma: PrismaClient, enabled: boolean): Promise<void> {
    const value = enabled ? "true" : "false";
    await prisma.config.upsert({
        where: {key: ConfigKey.MCP_ENABLED},
        create: {key: ConfigKey.MCP_ENABLED, value},
        update: {value},
    });
}

export async function clearOAuthAndAudit(prisma: PrismaClient): Promise<void> {
    await prisma.oAuthTokens.deleteMany();
    await prisma.oAuthGrants.deleteMany();
    await prisma.oAuthAuthorizationCodes.deleteMany();
    await prisma.oAuthAuthorizationRequests.deleteMany();
    await prisma.oAuthClients.deleteMany();
    await prisma.userMcpAccounts.deleteMany();
    await prisma.auditLogs.deleteMany();
}

export function pkcePair(): {verifier: string; challenge: string} {
    const verifier = crypto.randomBytes(32).toString("base64url");
    return {verifier, challenge: crypto.createHash("sha256").update(verifier).digest("base64url")};
}

export async function registerClient(server: Server, redirectUri = TEST_REDIRECT_URI): Promise<string> {
    const response = await request(server)
        .post("/oauth/register")
        .send({client_name: "Test client", redirect_uris: [redirectUri], token_endpoint_auth_method: "none"});
    if (response.status !== 201) throw new Error(`register failed: ${response.status} ${JSON.stringify(response.body)}`);
    return response.body.client_id;
}

export async function enableUserMcp(
    server: Server,
    userToken: string,
    settings: Record<string, unknown> = {},
): Promise<request.Response> {
    return request(server)
        .patch("/mcp/settings")
        .set("Authorization", `Bearer ${userToken}`)
        .send({enabled: true, ...settings});
}

/** Starts an authorization and returns the pending request id the consent page receives. */
export async function startAuthorization(
    server: Server,
    clientId: string,
    options: {challenge: string; scope?: string; state?: string; redirectUri?: string},
): Promise<string> {
    const response = await request(server)
        .get("/oauth/authorize")
        .query({
            response_type: "code",
            client_id: clientId,
            redirect_uri: options.redirectUri ?? TEST_REDIRECT_URI,
            code_challenge: options.challenge,
            code_challenge_method: "S256",
            resource: `${TEST_BACKEND_URL}/mcp`,
            ...(options.scope !== undefined && {scope: options.scope}),
            ...(options.state !== undefined && {state: options.state}),
        });
    if (response.status !== 302) throw new Error(`authorize failed: ${response.status}`);
    const fragment = new URLSearchParams(new URL(response.headers.location).hash.slice(1));
    const id = fragment.get("request");
    if (!id) throw new Error(`authorize did not reach consent: ${response.headers.location}`);
    return id;
}

/** Runs the whole flow for a user whose MCP access is already on, and returns the token response. */
export async function obtainTokens(
    server: Server,
    userToken: string,
    options: {clientId?: string; scope?: string} = {},
): Promise<{access_token: string; refresh_token: string; scope: string; clientId: string}> {
    const clientId = options.clientId ?? (await registerClient(server));
    const {verifier, challenge} = pkcePair();
    const requestId = await startAuthorization(server, clientId, {challenge, scope: options.scope});
    const decision = await request(server)
        .post(`/oauth/requests/${encodeURIComponent(requestId)}/decision`)
        .set("Authorization", `Bearer ${userToken}`)
        .send({approve: true});
    if (decision.status !== 200) throw new Error(`decision failed: ${decision.status} ${JSON.stringify(decision.body)}`);
    const code = new URL(decision.body.redirectUrl).searchParams.get("code");
    const token = await request(server).post("/oauth/token").type("form").send({
        grant_type: "authorization_code",
        code,
        code_verifier: verifier,
        redirect_uri: TEST_REDIRECT_URI,
        client_id: clientId,
    });
    if (token.status !== 200) throw new Error(`token failed: ${token.status} ${JSON.stringify(token.body)}`);
    return {...token.body, clientId};
}
