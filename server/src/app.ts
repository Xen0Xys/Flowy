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
        new FastifyAdapter({exposeHeadRoutes: true}),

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
