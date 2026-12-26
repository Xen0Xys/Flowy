import crypto from "crypto";
import {Injectable, ExecutionContext} from "@nestjs/common";
import {ThrottlerGuard} from "@nestjs/throttler";
import type {FastifyRequest} from "fastify";
import {nodeEnv} from "../helper/app-info";

@Injectable()
export class AppThrottlerGuard extends ThrottlerGuard {
    // Tests generate bursts against these endpoints on purpose; keeping the
    // guard active would flake CI without exercising real rate-limit behavior.
    // MCP calls are already counted on the HTTP request that carries them.
    protected async shouldSkip(context: ExecutionContext): Promise<boolean> {
        return nodeEnv() === "test" || context.getType<string>() === "mcp";
    }

    // Key by authenticated user id when available, otherwise fall back to
    // the client IP. Prevents a single account from being brute-forced from
    // rotating IPs, while still throttling anonymous flood attempts. MCP
    // requests are keyed by their token: hosted connectors share a few IPs
    // between all their users. The token is not verified yet, so this only
    // applies to the matched MCP route: `request.url` can be forged to end with
    // "/mcp" ("/auth/login#/mcp").
    protected async getTracker(req: Record<string, unknown>): Promise<string> {
        const request = req as unknown as FastifyRequest & {user?: {id?: string}};
        const userId = request.user?.id;
        if (typeof userId === "string" && userId.length > 0) return `user:${userId}`;
        const authorization = request.headers?.authorization;
        if (
            request.routeOptions?.url?.endsWith("/mcp") &&
            typeof authorization === "string" &&
            authorization.startsWith("Bearer flowy_at_")
        ) {
            return `mcp:${crypto.createHash("sha256").update(authorization).digest("hex").slice(0, 32)}`;
        }
        return request.ip ?? "anonymous";
    }
}
