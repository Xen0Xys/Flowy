# syntax=docker/dockerfile:1
# Build context: the repository root (shared bun.lock), e.g.
#   docker build -f web/Dockerfile -t flowy-web .
# Keep BUN_VERSION in sync with .bun-version (the CI passes it as a build arg).
ARG BUN_VERSION=1.4.5

FROM oven/bun:${BUN_VERSION}-alpine AS base
WORKDIR /usr/src/app

# Every workspace manifest is copied so the lockfile matches; --filter installs the web app only.
# Scripts are skipped: `nuxt prepare` needs the sources.
FROM base AS deps
COPY package.json bun.lock bunfig.toml ./
COPY server/package.json ./server/
COPY web/package.json ./web/
RUN --mount=type=cache,target=/root/.bun/install/cache \
    bun install --frozen-lockfile --ignore-scripts --filter flowy-web

FROM base AS builder
ENV NODE_ENV=production
COPY --from=deps /usr/src/app/node_modules ./node_modules
COPY web ./web
WORKDIR /usr/src/app/web
RUN bun run build

FROM base AS runner
ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3000
COPY --from=builder --chown=bun:bun /usr/src/app/web/.output ./.output
USER bun

EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --start-period=15s --retries=5 \
    CMD wget -q --tries=1 -O /dev/null http://127.0.0.1:3000/health || exit 1
CMD ["bun", ".output/server/index.mjs"]
