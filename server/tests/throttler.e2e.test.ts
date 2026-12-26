// oxlint-disable-next-line import/no-unassigned-import
import "reflect-metadata";
// @ts-ignore
import {afterAll, beforeAll, describe, expect, test} from "bun:test";
import {connect} from "node:net";
import type {AddressInfo} from "node:net";
import {All, Controller, Module, Post} from "@nestjs/common";
import {APP_GUARD} from "@nestjs/core";
import {FastifyAdapter} from "@nestjs/platform-fastify";
import type {NestFastifyApplication} from "@nestjs/platform-fastify";
import {Test} from "@nestjs/testing";
import {ThrottlerModule} from "@nestjs/throttler";
import {AppThrottlerGuard, MCP_IP_LIMIT_FACTOR, throttlerOptions} from "../src/common/guards/app-throttler.guard";

const LIMIT = 3;

@Controller()
class ProbeController {
    @Post("auth/login")
    login(): string {
        return "ok";
    }

    @All("mcp")
    mcp(): string {
        return "ok";
    }
}

// The guard skips everything when NODE_ENV=test: these tests need it active.
class ActiveThrottlerGuard extends AppThrottlerGuard {
    protected async shouldSkip(): Promise<boolean> {
        return false;
    }
}

@Module({
    imports: [ThrottlerModule.forRoot(throttlerOptions(60_000, LIMIT))],
    controllers: [ProbeController],
    providers: [{provide: APP_GUARD, useClass: ActiveThrottlerGuard}],
})
class ProbeModule {}

describe("AppThrottlerGuard (e2e)", () => {
    let app: NestFastifyApplication;

    beforeAll(async () => {
        const moduleRef = await Test.createTestingModule({imports: [ProbeModule]}).compile();
        app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
        app.setGlobalPrefix("api");
        await app.listen(0, "127.0.0.1");
    });

    afterAll(async () => {
        await app?.close();
    });

    // Raw socket: HTTP clients strip the fragment of a URL before sending it.
    function post(path: string, token: string): Promise<number> {
        const {port} = app.getHttpServer().address() as AddressInfo;
        return new Promise((resolve, reject) => {
            let response = "";
            const socket = connect(port, "127.0.0.1", () => {
                socket.write(
                    `POST ${path} HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer ${token}\r\n` +
                        "Content-Length: 0\r\nConnection: close\r\n\r\n",
                );
            });
            socket.on("data", (chunk) => (response += chunk.toString()));
            socket.on("close", () => resolve(Number(response.split(" ")[1])));
            socket.on("error", reject);
        });
    }

    async function burst(path: string): Promise<number[]> {
        const statuses: number[] = [];
        for (let i = 0; i <= LIMIT; i++) {
            // oxlint-disable-next-line no-await-in-loop
            statuses.push(await post(path, `flowy_at_${path.length}_${i}`));
        }
        return statuses;
    }

    test("forged MCP tokens do not reset the limit of other routes", async () => {
        expect((await burst("/api/auth/login")).at(-1)).toBe(429);
        // Same route, so same counter: already exhausted.
        expect(await burst("/api/auth/login#/mcp")).toEqual(Array(LIMIT + 1).fill(429));
    });

    test("counts MCP requests per token", async () => {
        expect((await burst("/api/mcp")).every((status) => status < 300)).toBe(true);
        for (let i = 0; i < LIMIT; i++) {
            // oxlint-disable-next-line no-await-in-loop
            await post("/api/mcp", "flowy_at_same");
        }
        expect(await post("/api/mcp", "flowy_at_same")).toBe(429);
    });

    test("made-up tokens do not escape the limit of their IP on /mcp", async () => {
        const statuses: number[] = [];
        for (let i = 0; i <= LIMIT * MCP_IP_LIMIT_FACTOR; i++) {
            // oxlint-disable-next-line no-await-in-loop
            statuses.push(await post("/api/mcp", `flowy_at_forged_${i}`));
        }
        expect(statuses[0]).toBeLessThan(300);
        expect(statuses.at(-1)).toBe(429);
    });
});
