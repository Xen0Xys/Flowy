import {ConfigKey, PrismaClient} from "../prisma/generated/client";
import {FastifyAdapter} from "@nestjs/platform-fastify";
import type {NestFastifyApplication} from "@nestjs/platform-fastify";
import {Test} from "@nestjs/testing";
import request from "supertest";
import {Server} from "http";
import crypto from "crypto";
import dotenv from "dotenv";
import {AppModule} from "../src/app.module";
import {configureApp} from "../src/app.setup";

dotenv.config({
    path: ".env",
    quiet: true,
});
dotenv.config({
    path: "server/.env",
    quiet: true,
});

export const PASSWORD_BASE = "uP$awLKjChrA#8N5xop!";

/**
 * Boot the full `AppModule` with the same configuration as production (`configureApp`), on the
 * database of DATABASE_URL. Call once per file in `beforeAll`, close the app in `afterAll`.
 */
export async function createTestApp(): Promise<{app: NestFastifyApplication; server: Server}> {
    const moduleRef = await Test.createTestingModule({imports: [AppModule]}).compile();
    const app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter({exposeHeadRoutes: true}));
    configureApp(app);
    await app.init();
    const instance = app.getHttpAdapter().getInstance();
    await instance.ready();
    return {app, server: instance.server};
}

export function buildRegisterPayload(
    overrides: Partial<{
        username: string;
        email: string;
        password: string;
    }> = {},
) {
    const fallbackPassword = PASSWORD_BASE;
    const unique = crypto.randomUUID();
    return {
        username: overrides.username ?? `user-${unique.slice(0, 8)}`,
        email: overrides.email ?? `user-${unique}@e2e.test`,
        password: overrides.password ?? fallbackPassword,
    };
}

export async function ensureInstanceConfig(prismaClient: PrismaClient) {
    await prismaClient.config.upsert({
        where: {key: ConfigKey.SELF_HOSTED},
        update: {value: "true"},
        create: {key: ConfigKey.SELF_HOSTED, value: "true"},
    });
    await prismaClient.config.upsert({
        where: {key: ConfigKey.REGISTRATION_ENABLED},
        update: {value: "true"},
        create: {key: ConfigKey.REGISTRATION_ENABLED, value: "true"},
    });
}

export interface RegisteredUser {
    token: string;
    password: string;
    user: {
        id: string;
        email: string;
        username: string;
    };
}

export async function createCsrfAgent(server: Server): Promise<ReturnType<typeof request.agent>> {
    return request.agent(server);
}

export async function registerUser(
    server: Server,
    overrides: Partial<{
        username: string;
        email: string;
        password: string;
    }> = {},
): Promise<RegisteredUser> {
    const payload = buildRegisterPayload(overrides);
    const agent = await createCsrfAgent(server);
    const response = await agent.post("/auth/register").send(payload);

    if (response.status !== 201 || typeof response.body?.token !== "string") {
        throw new Error(`Failed to register test user: status=${response.status}`);
    }

    return {...response.body, password: payload.password};
}
