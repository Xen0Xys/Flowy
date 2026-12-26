import type {NestFastifyApplication} from "@nestjs/platform-fastify";
import {ConfigService} from "@nestjs/config";
import {DocumentBuilder, SwaggerModule} from "@nestjs/swagger";
import {SwaggerTheme, SwaggerThemeNameEnum} from "swagger-themes";
import {appInfo, isDevLike} from "./common/helper/app-info";
import {LoggerMiddleware} from "./common/middlewares/logger.middleware";
import {CustomValidationPipe} from "./common/pipes/validation.pipe";

/**
 * Everything applied to the Nest application after creation. Shared by `app.ts` and the e2e
 * tests so the tests exercise the same CORS, CSRF, headers, validation and logging as production.
 */
export function configureApp(app: NestFastifyApplication): void {
    const config = app.get(ConfigService);
    const devLike = isDevLike();

    const prefix = config.get<string>("PREFIX") ?? "";
    app.setGlobalPrefix(prefix);

    const corsOrigins = (config.get<string>("CORS_ORIGINS") ?? "")
        .split(",")
        .map((origin) => origin.trim())
        .filter(Boolean);

    // Endpoints MCP clients call from anywhere, authenticated by bearer token or PKCE rather than
    // cookies: open CORS, without credentials, and no CSRF check.
    const tokenRoutes = ["oauth/token", "oauth/register", "oauth/revoke", "mcp"];
    const routePrefix = prefix ? `/${prefix.replace(/^\/+|\/+$/g, "")}` : "";
    const publicPaths = new Set(tokenRoutes.map((route) => `${routePrefix}/${route}`));
    const isPublicPath = (url: string): boolean => {
        const path = url.split("?")[0];
        return path.includes("/.well-known/") || publicPaths.has(path);
    };

    app.useSecurityHeaders({
        contentSecurityPolicy: {
            directives: {
                defaultSrc: ["'self'"],
                // Swagger UI needs inline scripts; it is only mounted outside production.
                scriptSrc: devLike ? ["'self'", "'unsafe-inline'"] : ["'self'"],
                styleSrc: ["'self'", "'unsafe-inline'"],
                imgSrc: devLike ? ["'self'", "data:", "validator.swagger.io"] : ["'self'", "data:"],
                connectSrc: ["'self'"],
                fontSrc: ["'self'"],
                objectSrc: ["'none'"],
                mediaSrc: ["'none'"],
                frameSrc: ["'none'"],
                upgradeInsecureRequests: [],
            },
        },
        strictTransportSecurity: {maxAge: 31_536_000, includeSubDomains: true, preload: true},
        referrerPolicy: {policy: "strict-origin-when-cross-origin"},
        xPermittedCrossDomainPolicies: false,
        crossOriginEmbedderPolicy: true,
        crossOriginOpenerPolicy: {policy: "same-origin"},
        crossOriginResourcePolicy: {policy: "same-origin"},
    });

    // Fetch Metadata based (`Sec-Fetch-Site` + `Origin`/`Host`): the frontend origin only has to be
    // listed in CORS_ORIGINS.
    app.enableCsrfProtection({trustedOrigins: corsOrigins, exclude: tokenRoutes});

    app.enableCors((request, callback) => {
        if (isPublicPath(request.url)) {
            callback(null, {
                origin: "*",
                credentials: false,
                methods: ["GET", "POST", "DELETE", "OPTIONS"],
                allowedHeaders: [
                    "Content-Type",
                    "Authorization",
                    "Mcp-Protocol-Version",
                    "Mcp-Session-Id",
                    "Mcp-Method",
                    "Mcp-Name",
                    "Last-Event-ID",
                ],
                exposedHeaders: ["WWW-Authenticate", "Mcp-Session-Id", "Mcp-Protocol-Version"],
            });
            return;
        }
        callback(null, {
            origin: corsOrigins,
            credentials: true,
            methods: ["GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"],
            allowedHeaders: ["Content-Type", "Authorization"],
        });
    });

    app.use(new LoggerMiddleware().use);

    if (devLike) {
        const appName = config.get<string>("APP_NAME") ?? appInfo().name;
        const document = SwaggerModule.createDocument(
            app,
            new DocumentBuilder()
                .setTitle(appName)
                .setDescription(`Documentation for ${appName}`)
                .setVersion(appInfo().version)
                .addBearerAuth()
                .build(),
        );
        SwaggerModule.setup("api", app, document, {
            swaggerOptions: {
                filter: true,
                displayRequestDuration: true,
                persistAuthorization: true,
                docExpansion: "none",
                tagsSorter: "alpha",
                operationsSorter: "method",
            },
            customCss: new SwaggerTheme().getBuffer(SwaggerThemeNameEnum.DARK),
        });
    }

    app.useGlobalPipes(new CustomValidationPipe());
    app.enableShutdownHooks();
}
