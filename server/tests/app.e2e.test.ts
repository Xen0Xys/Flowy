// @ts-ignore
import {afterAll, beforeAll, describe, expect, test} from "bun:test";
import type {NestFastifyApplication} from "@nestjs/platform-fastify";
import {Server} from "node:http";
import request from "supertest";
import {appInfo} from "../src/common/helper/app-info";
import {createTestApp} from "./test-utils";

describe("AppController (e2e)", () => {
    let app: NestFastifyApplication;
    let server: Server;

    beforeAll(async () => {
        ({app, server} = await createTestApp());
    });

    afterAll(async () => {
        await app?.close();
    });

    test("GET /version returns the package.json version", async () => {
        const response = await request(server).get("/version");
        expect(response.status).toBe(200);
        expect(response.body).toEqual({version: appInfo().version});
        expect(response.body.version).not.toBe("unknown");
    });

    test("GET /health answers without touching the database", async () => {
        const response = await request(server).get("/health");
        expect(response.status).toBe(200);
        expect(response.body).toEqual({status: "ok"});
    });

    test("GET /health/ready checks the database", async () => {
        const response = await request(server).get("/health/ready");
        expect(response.status).toBe(200);
        expect(response.body).toEqual({status: "ok"});
    });
});
