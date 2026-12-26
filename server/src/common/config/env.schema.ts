import Joi from "joi";

export const envSchema = Joi.object({
    // Application
    APP_NAME: Joi.string().required(),
    APP_SECRET: Joi.string().required(),
    NODE_ENV: Joi.string().valid("development", "production", "test").default("production"),
    PORT: Joi.number().port().default(4000),
    HOST: Joi.string().default("0.0.0.0"),
    PREFIX: Joi.string().allow("").default(""),
    // Trust X-Forwarded-* headers (client IP, protocol); set to true behind a reverse proxy only.
    TRUST_PROXY: Joi.boolean().default(false),
    // Comma-separated list of browser origins allowed by CORS and by the CSRF check.
    CORS_ORIGINS: Joi.string().default("http://localhost:3000"),
    // Rate limiting (global AppThrottlerGuard)
    THROTTLE_TTL_MS: Joi.number().integer().positive().default(60_000),
    THROTTLE_LIMIT: Joi.number().integer().positive().default(60),
    // Database
    DATABASE_URL: Joi.string()
        .uri({scheme: ["postgres", "postgresql"]})
        .required(),
    // WebAuthn
    WEBAUTHN_RP_ID: Joi.string().when("NODE_ENV", {
        is: "production",
        then: Joi.required(),
        otherwise: Joi.optional().allow(""),
    }),
    WEBAUTHN_RP_NAME: Joi.string().optional().allow(""),
    WEBAUTHN_ORIGINS: Joi.string().optional().allow(""),
    // Public URLs, required by SSO and MCP. The SSO_<N>_* providers are validated by SsoConfigService.
    FRONTEND_URL: Joi.string()
        .uri({scheme: ["http", "https"]})
        .optional()
        .allow(""),
    BACKEND_URL: Joi.string()
        .uri({scheme: ["http", "https"]})
        .optional()
        .allow(""),
}).unknown(true);
