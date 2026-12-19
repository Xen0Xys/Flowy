# syntax=docker/dockerfile:1
# Build context: the repository root (shared bun.lock), e.g.
#   docker build -f server/Dockerfile -t flowy-server .
# Keep BUN_VERSION in sync with .bun-version (the CI passes it as a build arg).
ARG BUN_VERSION=1.4.5

FROM oven/bun:${BUN_VERSION}-alpine AS base
WORKDIR /usr/src/app
# The Prisma schema engine (`prisma migrate deploy`) links against OpenSSL.
RUN apk add --no-cache openssl

# Every workspace manifest is copied so the lockfile matches; --filter installs the server only.
FROM base AS manifests
COPY package.json bun.lock bunfig.toml ./
COPY server/package.json ./server/
COPY web/package.json ./web/

# Runtime dependencies. Lifecycle scripts run (Bun only trusts known packages): Prisma downloads its
# schema engine for this platform here, which `prisma migrate deploy` needs at startup.
FROM manifests AS deps
RUN --mount=type=cache,target=/root/.bun/install/cache \
    bun install --production --frozen-lockfile --filter flowy-server

# Build dependencies (typescript for the Swagger plugin, Prisma generator, ...).
FROM manifests AS build-deps
RUN --mount=type=cache,target=/root/.bun/install/cache \
    bun install --frozen-lockfile --filter flowy-server

FROM base AS builder
COPY --from=build-deps /usr/src/app/node_modules ./node_modules
WORKDIR /usr/src/app/server
COPY server/package.json server/tsconfig.json server/nest-cli.json server/build.ts server/prisma.config.ts ./
COPY server/bun-plugins ./bun-plugins
COPY server/prisma ./prisma
COPY server/src ./src
# `prisma generate` reads prisma.config.ts, which requires DATABASE_URL (no connection is made).
RUN DATABASE_URL=postgresql://build:build@localhost:5432/build bun run build

FROM base AS runner
ENV NODE_ENV=production
COPY --from=deps /usr/src/app/node_modules ./node_modules
COPY server/package.json server/prisma.config.ts ./
# Schema and migrations for `prisma migrate deploy`, seed scripts and generated client for `prisma db seed`.
COPY --from=builder /usr/src/app/server/prisma ./prisma
COPY --from=builder /usr/src/app/server/dist ./dist
USER bun

EXPOSE 4000
HEALTHCHECK --interval=10s --timeout=3s --start-period=30s --retries=5 \
    CMD wget -q --tries=1 -O /dev/null http://127.0.0.1:4000/health || exit 1
# Applies pending migrations, seeds the default instance configuration, then starts the server.
CMD ["bun", "run", "start:prod"]
