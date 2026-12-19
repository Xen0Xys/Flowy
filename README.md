[![License: AGPL-3.0](https://img.shields.io/badge/License-AGPL%203.0-blue.svg)](./LICENSE)
[![Coverage](https://img.shields.io/badge/coverage-%E2%89%A585%25-brightgreen)](./.github/workflows/e2e.yml)
[![Docker Compose](https://img.shields.io/badge/Docker-Compose-2496ED?logo=docker&logoColor=white)](./DEPLOYMENT.md)
[![Nuxt 4](https://img.shields.io/badge/Nuxt-4-00DC82?logo=nuxtdotjs&logoColor=white)](https://nuxt.com)
[![NestJS 12](https://img.shields.io/badge/NestJS-12-E0234E?logo=nestjs&logoColor=white)](https://nestjs.com)
[![PostgreSQL 18](https://img.shields.io/badge/PostgreSQL-18-4169E1?logo=postgresql&logoColor=white)](https://www.postgresql.org)

# Flowy

Flowy is a self-hosted finance platform built for people who are tired of juggling spreadsheets, disconnected banking apps, and shared Google Sheets that nobody agrees on.

Think of it as a self-hosted alternative to shared spreadsheets and subscription finance apps, purpose-built for couples, families and roommates who share money.

![Flowy preview](./assets/readme/flowy-hero.webp)

## Highlights

- Share the accounts that matter. Invite your partner or family to individual accounts with read-only or read/write permissions, and stop emailing exports back and forth.
- All your money in one dashboard. Checking, savings, credit, cash, investment and custom accounts tracked side by side.
- Categorization that fits your household. Build your own merchant and category catalog instead of adapting to a generic preset.
- Your data stays on your server. Runs on your own PostgreSQL through Docker Compose. No third-party sync, no subscription, no telemetry.

## 🚀 Try it in one command

```bash
docker compose -f docker-compose.yaml up -d
```

Then open `http://localhost:3000`. For production deployments and platform-specific setups (Coolify, dev builds), see [DEPLOYMENT.md](./DEPLOYMENT.md).

## 📷 Screenshots

Every transaction in one place. Filter by account, category or merchant, and categorize inline as you go.

![Transactions](./assets/readme/flowy-transactions.webp)

Set a budget per category and see how the household tracks against it month after month.

![Budget](./assets/readme/flowy-budget.webp)

## 🔗 Quick links

- Deployment guide: [DEPLOYMENT.md](./DEPLOYMENT.md)
- Development setup: [see below](#development)
- Contributing: [CONTRIBUTING.md](./CONTRIBUTING.md)
- Security policy: [SECURITY.md](./SECURITY.md)
- License: [LICENSE](./LICENSE)

## 🗺️ Roadmap

Actively developed. Currently planned:

- Recurring transactions with calendar view
- CSV/PDF export and GDPR-compliant account deletion
- Bank aggregator integration (optional)
- Loan tracking
- Investment portfolio tracking
- MCP server and LLM assistant (optional)
- Theming

## Tech stack

- Runtime: Bun (version in `.bun-version`)
- Frontend: Nuxt 4, Vue 3, Tailwind CSS 4, Pinia, shadcn-nuxt
- Backend: NestJS 12, Fastify, Prisma, JWT
- Database: PostgreSQL (tensorchord/vchord-postgres)

## Repository layout

```
web/                        # Nuxt frontend
server/                     # NestJS backend and Prisma schema
.github/                    # Issue and PR templates
docker-compose.yaml         # Production stack (prebuilt images)
docker-compose.dev.yaml     # Local dev stack (Docker builds)
docker-compose.coolify.yaml # Coolify deployment
DEPLOYMENT.md               # Full deployment guide
CONTRIBUTING.md             # Contribution guide
SECURITY.md                 # Security policy and disclosure
AGENTS.md                   # Full conventions (AI/automation reference)
```

## Development

### Prerequisites

- Bun at the version in `.bun-version`
- Node `24+` (only for `nuxt typecheck`: vue-tsc does not run on the Bun runtime)
- Docker and Docker Compose v2 (for containerized workflows)
- PostgreSQL if you run the backend without Docker

### Local setup (without Docker)

```bash
# From the repo root
bun install

# Copy environment files
cp server/.env.example server/.env
cp web/.env.example web/.env
```

Backend variables (`server/.env`):

| Variable                            | Description                                                                                |
| ----------------------------------- | ------------------------------------------------------------------------------------------ |
| `DATABASE_URL`                      | PostgreSQL connection string                                                               |
| `APP_NAME`                          | App name used by JWT issuer and docs                                                       |
| `APP_SECRET`                        | Secret for JWT and cookies (required)                                                      |
| `NODE_ENV`                          | `development`, `production` (default) or `test`; Swagger is only served outside production |
| `PORT`, `HOST`                      | HTTP listener (default `4000`, `0.0.0.0`)                                                  |
| `PREFIX`                            | Global API prefix (optional)                                                               |
| `CORS_ORIGINS`                      | Comma-separated allowed origins (default `http://localhost:3000`)                          |
| `TRUST_PROXY`                       | `true` behind a reverse proxy to trust `X-Forwarded-*` (default `false`)                   |
| `THROTTLE_TTL_MS`, `THROTTLE_LIMIT` | Global rate limit window and request count (default `60000`, `60`)                         |
| `WEBAUTHN_RP_ID`                    | WebAuthn Relying Party ID (optional, defaults to first CORS_ORIGINS host)                  |

Every variable is validated at boot by `server/src/common/config/env.schema.ts`.

Frontend variables (`web/.env`):

| Variable               | Description         |
| ---------------------- | ------------------- |
| `NUXT_PUBLIC_API_BASE` | Public API base URL |

Initialize the database and start both apps:

```bash
# From server/
bunx prisma generate
bunx prisma migrate dev --name init
bun run dev

# From web/ in another terminal
bun run dev
```

Default local URLs:

- Frontend: `http://localhost:3000`
- API: `http://localhost:4000`
- Swagger: `http://localhost:4000/api` (development and test only)
- Health: `http://localhost:4000/health` (liveness), `/health/ready` (database check)

### Docker dev setup

```bash
docker compose -f docker-compose.dev.yaml up --build -d
docker compose -f docker-compose.dev.yaml logs -f
docker compose -f docker-compose.dev.yaml down
```

### Scripts

Root:

- `bun run lint` runs oxlint and oxfmt in check mode
- `bun run lint:fix` applies auto-fixes and formatting
- `bun run typecheck` type-checks scripts, server (`tsc`) and web (`nuxt typecheck`); run `bun run prisma:generate` in `server/` first
- `bun run test` runs the backend test suite (needs `DATABASE_URL`)
- `bun run build` builds every workspace

Frontend (`web/`):

- `bun run dev` starts the Nuxt dev server
- `bun run build` produces a production build
- `bun run preview` serves the production build locally
- `bun run generate` produces static output

Backend (`server/`):

- `bun run dev` runs the API in hot-reload mode
- `bun run build` generates the Prisma client and bundles the app into `dist/`
- `bun run start:prod` applies migrations, seeds, then runs the compiled app from `dist/app.js`
- `bun run test` runs the unit and e2e tests against `DATABASE_URL`
- `bun run typecheck` runs `tsc --noEmit`
- `bun run prisma:generate`, `prisma:migrate`, `prisma:deploy`, `prisma:seed` wrap the Prisma CLI

### Database and seeding

```bash
# From server/
bunx prisma generate
bunx prisma migrate dev --name <migration_name>
bunx prisma db seed
```

Both Docker images build from the repository root (shared `bun.lock`), e.g. `docker build -f server/Dockerfile .`. The backend image runs `prisma migrate deploy` then `prisma db seed` at startup. Seed data includes the default instance configuration, plus development fixtures when `NODE_ENV=development`.

## Contributing

See [CONTRIBUTING.md](./CONTRIBUTING.md) for setup, conventions and pull request guidelines.

## License

Licensed under [AGPL-3.0](./LICENSE).
