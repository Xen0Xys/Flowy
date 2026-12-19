// oxlint-disable-next-line import/no-unassigned-import
import "reflect-metadata";
import {Logger} from "@nestjs/common";
import {ConfigService} from "@nestjs/config";
import {NestFactory} from "@nestjs/core";
import {FastifyAdapter} from "@nestjs/platform-fastify";
import type {NestFastifyApplication} from "@nestjs/platform-fastify";
import {AppModule} from "./app.module";
import {configureApp} from "./app.setup";
import {isDevLike} from "./common/helper/app-info";

async function bootstrap(): Promise<void> {
    const app = await NestFactory.create<NestFastifyApplication>(
        AppModule,
        // Read before ConfigModule boots; validated by env.schema.ts. Only enable it behind a reverse
        // proxy: otherwise clients could spoof X-Forwarded-For and dodge the per-IP throttler.
        new FastifyAdapter({exposeHeadRoutes: true, trustProxy: process.env.TRUST_PROXY?.toLowerCase() === "true"}),
    );
    configureApp(app);

    const config = app.get(ConfigService);
    const port = config.getOrThrow<number>("PORT");
    const host = config.getOrThrow<string>("HOST");
    await app.listen({port, host});

    const logger = new Logger("App");
    logger.log(`Listening on http://${host}:${port}`);
    if (isDevLike()) logger.log(`API documentation available at http://localhost:${port}/api`);
}

bootstrap().catch((err: unknown) => {
    console.error("Fatal bootstrap error:", err);
    process.exit(1);
});
