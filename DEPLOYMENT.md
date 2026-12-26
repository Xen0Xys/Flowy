# Flowy Deployment

This guide is based directly on the 3 Compose files in this repository:

1. `docker-compose.yaml` (runtime with prebuilt images)
2. `docker-compose.dev.yaml` (local build for development)
3. `docker-compose.coolify.yaml` (Coolify deployment)

## 1. Prerequisites

- Docker 24+ and Docker Compose v2
- A `.env` file at the project root
- Ports `3000` (web) and `4000` (API) available for local variants

## 2. Environment variables

### 2.1 Shared variables (local)

These variables cover `docker-compose.yaml` and `docker-compose.dev.yaml`:

```bash
# Postgres
POSTGRES_DB=flowy
POSTGRES_USER=flowy
POSTGRES_PASSWORD=flowy

# API (Nest)
APP_SECRET=            # openssl rand -hex 32
APP_PREFIX=            # optional API path prefix, e.g. /api
CORS_ORIGINS=http://localhost:3000

# Web (Nuxt)
NUXT_PUBLIC_API_BASE=http://localhost:4000

# WebAuthn (RP_ID required in production, i.e. Docker)
WEBAUTHN_RP_ID=flowy.example.com
WEBAUTHN_RP_NAME=
WEBAUTHN_ORIGINS=
```

Notes:

- `APP_NAME` is fixed to `Flowy Server` in the Compose files.
- `DATABASE_URL` is built automatically in services from Postgres variables.
- `APP_SECRET` must be a strong random value in real environments (also seeds the MFA TOTP AEAD key, keep it stable across restarts).
- `APP_PREFIX` maps to the backend `PREFIX` env var; leave empty unless the API is mounted under a subpath.
- `CORS_ORIGINS` is a comma-separated list of exact origins (`scheme://host[:port]`): no trailing slash, path or wildcard. It also feeds the CSRF trusted origins, so an invalid entry stops the API at startup.
- **`WEBAUTHN_RP_ID` is required in production** (Docker defaults `NODE_ENV` to `production`). It is the passkey Relying Party ID: hostname only, no scheme, no port. Changing it invalidates every registered passkey, so set it explicitly and keep it stable across deploys. In dev/test only, it is derived from the first `CORS_ORIGINS` hostname.
- `WEBAUTHN_RP_NAME` and `WEBAUTHN_ORIGINS` are optional. When unset, they default to `APP_NAME` and `CORS_ORIGINS` respectively.
- `TRUST_PROXY=true` (in `.env`, loaded by `docker-compose.yaml`) makes the API trust `X-Forwarded-*` headers. Set it only when the API sits behind a reverse proxy: otherwise a client can spoof its IP and bypass the rate limit. `docker-compose.coolify.yaml` sets it, since Coolify always proxies.
- Every backend variable is validated at startup (`server/src/common/config/env.schema.ts`): an invalid value stops the API with an explicit error.

### 2.2 Coolify-specific variables

`docker-compose.coolify.yaml` expects variables injected by Coolify:

- `SERVICE_USER_POSTGRES`
- `SERVICE_PASSWORD_POSTGRES`
- `SERVICE_BASE64_128_APPSECRET`
- `SERVICE_URL_FLOWY_WEB`
- `SERVICE_URL_FLOWY_SERVER`
- `SERVICE_URL_FLOWY_WEB_3000`
- `SERVICE_URL_FLOWY_SERVER_4000`

You can keep `POSTGRES_DB` and `APP_PREFIX` if you need to override defaults.

`FRONTEND_URL`, `BACKEND_URL` and `WEBAUTHN_*` are wired to the Coolify-generated URLs automatically, so SSO globals work out of the box once at least one provider is declared.

Adding an SSO provider on Coolify: declare `SSO_<N>_KIND`, `SSO_<N>_CLIENT_ID`, ... under **Environment Variables** in the Coolify UI, then add the matching short-form entries in the `environment:` block of `flowy-server` so they reach the container:

```yaml
- SSO_1_KIND
- SSO_1_SLUG
- SSO_1_DISPLAY_NAME
- SSO_1_ICON
- SSO_1_CLIENT_ID
- SSO_1_CLIENT_SECRET
# ...remaining fields per §2.3
```

### 2.3 Single Sign-On (SSO)

> **Breaking change**: `SSO_CALLBACK_BASE_URL` has been renamed to `BACKEND_URL`. Rename the variable in your `.env` files before upgrading.

Flowy supports any number of OAuth 2.0 or OIDC providers, configured entirely through environment variables. Providers are declared with the `SSO_<N>_*` prefix, where `<N>` is any positive integer that groups the variables belonging to the same provider. The order of `<N>` values controls the display order on the login page.

Restart the backend after any change to reload the configuration.

The provider examples below are the source of truth. `server/.env.example` only keeps a Discord template plus a pointer to this section, to stay readable.

**Shared globals** (required as soon as at least one provider is defined):

| Variable       | Role                                                                                                     | Required when                                                                                                                     |
| -------------- | -------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `FRONTEND_URL` | Absolute URL of the frontend. Users are redirected back here after the OAuth callback.                   | At least one SSO provider is declared.                                                                                            |
| `BACKEND_URL`  | Public URL of the backend as seen by the browser. Used as the `redirect_uri` host in the OAuth exchange. | Backend behind a reverse proxy, on a public host, or with HTTPS terminated upstream. Defaults to `http://localhost:$PORT$PREFIX`. |

```bash
FRONTEND_URL=https://flowy.example.com
BACKEND_URL=https://flowy.example.com/api
```

`FRONTEND_URL` and `BACKEND_URL` can point to the same host with a path prefix (single-domain setup) or to distinct hosts (frontend and backend on separate subdomains).

The callback hands the session over to the frontend with a single-use ticket bound to the browser tab that started the login (PKCE, RFC 7636), redeemed through `POST /auth/sso/exchange`. No cookie is shared between the two hosts, but `CORS_ORIGINS` must list the frontend origin for that request to pass.

**Common fields** (every provider):

| Variable                        | Required                                                           | Description                                                                                                                             |
| ------------------------------- | ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| `SSO_<N>_KIND`                  | yes                                                                | `oidc` or `oauth2`                                                                                                                      |
| `SSO_<N>_SLUG`                  | yes                                                                | Unique lowercase identifier (`[a-z0-9-]`), appears in URLs                                                                              |
| `SSO_<N>_DISPLAY_NAME`          | yes                                                                | Label shown on the login button                                                                                                         |
| `SSO_<N>_ICON`                  | yes                                                                | Iconify icon name (`simple-icons:github`, `iconoir:key`, ...)                                                                           |
| `SSO_<N>_CLIENT_ID`             | yes                                                                | OAuth client ID                                                                                                                         |
| `SSO_<N>_CLIENT_SECRET`         | yes                                                                | OAuth client secret                                                                                                                     |
| `SSO_<N>_SCOPES`                | yes for OAuth2, optional for OIDC (default `openid,email,profile`) | Comma-separated                                                                                                                         |
| `SSO_<N>_ALLOW_SIGNUP`          | optional (default `true`)                                          | Whether to create a new account if the SSO email is unknown. Only effective when the global `REGISTRATION_ENABLED` flag is also `true`. |
| `SSO_<N>_ALLOWED_EMAIL_DOMAINS` | optional                                                           | Comma-separated allowlist                                                                                                               |

**OIDC-only fields** (OpenID Connect, when `KIND=oidc`):

| Variable                | Required | Description                            |
| ----------------------- | -------- | -------------------------------------- |
| `SSO_<N>_DISCOVERY_URL` | yes      | `.well-known/openid-configuration` URL |

**OAuth2-only fields** (plain OAuth 2.0, when `KIND=oauth2`):

| Variable                    | Required | Description                                                                                                                          |
| --------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `SSO_<N>_AUTHORIZATION_URL` | yes      | Authorization endpoint                                                                                                               |
| `SSO_<N>_TOKEN_URL`         | yes      | Token endpoint                                                                                                                       |
| `SSO_<N>_USERINFO_URL`      | yes      | Endpoint returning the current user's profile                                                                                        |
| `SSO_<N>_EMAIL_CLAIM`       | yes      | JSON path in the userinfo response holding the email                                                                                 |
| `SSO_<N>_USERNAME_CLAIM`    | yes      | JSON path holding the username                                                                                                       |
| `SSO_<N>_SUB_CLAIM`         | yes      | JSON path holding the stable subject id                                                                                              |
| `SSO_<N>_EMAILS_URL`        | optional | Fallback endpoint returning a list of `{email, primary, verified}` (used when the userinfo response has no email, typical of GitHub) |

**Redirect URI to register with the provider**:

The callback URL to declare in each identity provider console is:

```
${BACKEND_URL}/auth/sso/<slug>/callback
```

The admin page `Settings > SSO` (visible to the instance owner) shows the exact callback URL for each configured provider, with a copy-to-clipboard button.

#### 2.3.1 GitHub (OAuth 2.0)

```bash
SSO_1_KIND=oauth2
SSO_1_SLUG=github
SSO_1_DISPLAY_NAME=GitHub
SSO_1_ICON=simple-icons:github
SSO_1_CLIENT_ID=Iv23xxxxxxxxxxxxxxxx
SSO_1_CLIENT_SECRET=ghs_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
SSO_1_AUTHORIZATION_URL=https://github.com/login/oauth/authorize
SSO_1_TOKEN_URL=https://github.com/login/oauth/access_token
SSO_1_USERINFO_URL=https://api.github.com/user
SSO_1_EMAILS_URL=https://api.github.com/user/emails
SSO_1_SCOPES=read:user,user:email
SSO_1_EMAIL_CLAIM=email
SSO_1_USERNAME_CLAIM=login
SSO_1_SUB_CLAIM=id
```

Register the app at <https://github.com/settings/developers> and set the "Authorization callback URL" to `${BACKEND_URL}/auth/sso/github/callback`.

#### 2.3.2 Google (OIDC)

```bash
SSO_2_KIND=oidc
SSO_2_SLUG=google
SSO_2_DISPLAY_NAME=Google
SSO_2_ICON=simple-icons:google
SSO_2_CLIENT_ID=xxxxxxxxxxxx.apps.googleusercontent.com
SSO_2_CLIENT_SECRET=GOCSPX-xxxxxxxxxxxxxxxxxxxxxxxxxx
SSO_2_DISCOVERY_URL=https://accounts.google.com/.well-known/openid-configuration
SSO_2_SCOPES=openid,email,profile
```

Configure the OAuth 2.0 client at <https://console.cloud.google.com/apis/credentials> and add the redirect URI reported by the SSO admin page.

#### 2.3.3 Microsoft Entra ID (OIDC, with tenant)

The Microsoft OIDC discovery URL embeds the tenant. Replace `<tenant>` with one of:

- `common` — any Microsoft account (personal, work, school)
- `organizations` — any work / school account
- `consumers` — personal accounts only
- `<tenant-guid>` — a specific Entra ID tenant (single-org SSO)
- `<domain>.onmicrosoft.com` — same, referenced by primary domain

```bash
SSO_3_KIND=oidc
SSO_3_SLUG=microsoft
SSO_3_DISPLAY_NAME=Microsoft
SSO_3_ICON=simple-icons:microsoftazure
SSO_3_CLIENT_ID=xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx
SSO_3_CLIENT_SECRET=your-client-secret
SSO_3_DISCOVERY_URL=https://login.microsoftonline.com/<tenant>/v2.0/.well-known/openid-configuration
SSO_3_SCOPES=openid,email,profile
```

Register the app at <https://entra.microsoft.com/> under "App registrations" and add the redirect URI reported by the SSO admin page.

#### 2.3.4 Discord (OAuth 2.0)

```bash
SSO_4_KIND=oauth2
SSO_4_SLUG=discord
SSO_4_DISPLAY_NAME=Discord
SSO_4_ICON=simple-icons:discord
SSO_4_CLIENT_ID=xxxxxxxxxxxxxxxxxx
SSO_4_CLIENT_SECRET=xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
SSO_4_AUTHORIZATION_URL=https://discord.com/oauth2/authorize
SSO_4_TOKEN_URL=https://discord.com/api/oauth2/token
SSO_4_USERINFO_URL=https://discord.com/api/users/@me
SSO_4_SCOPES=identify,email
SSO_4_EMAIL_CLAIM=email
SSO_4_USERNAME_CLAIM=username
SSO_4_SUB_CLAIM=id
```

Register the app at <https://discord.com/developers/applications> and add the redirect URI as an OAuth2 redirect.

#### 2.3.5 GitLab (OIDC, works self-hosted)

```bash
SSO_5_KIND=oidc
SSO_5_SLUG=gitlab
SSO_5_DISPLAY_NAME=GitLab
SSO_5_ICON=simple-icons:gitlab
SSO_5_CLIENT_ID=xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
SSO_5_CLIENT_SECRET=gloas-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
SSO_5_DISCOVERY_URL=https://gitlab.com/.well-known/openid-configuration
SSO_5_SCOPES=openid,email,profile
```

For a self-hosted GitLab instance, replace the discovery URL with `https://gitlab.mycorp.com/.well-known/openid-configuration`.

#### 2.3.6 Keycloak / Authentik / any generic OIDC

```bash
SSO_6_KIND=oidc
SSO_6_SLUG=corp
SSO_6_DISPLAY_NAME=Corp SSO
SSO_6_ICON=iconoir:key
SSO_6_CLIENT_ID=flowy
SSO_6_CLIENT_SECRET=super-secret
SSO_6_DISCOVERY_URL=https://sso.corp.example.com/realms/corp/.well-known/openid-configuration
SSO_6_SCOPES=openid,email,profile
SSO_6_ALLOWED_EMAIL_DOMAINS=corp.example.com
```

Adjust the realm segment for Authentik (`https://sso.corp.example.com/application/o/<slug>/.well-known/openid-configuration`) or any other OIDC-compliant IdP.

#### 2.3.7 Account linking behaviour

- Flowy does not verify emails at sign-up, so **SSO identities are never auto-linked to an existing Flowy account by email**. Instead, if a user signs in via SSO with an email that already exists, they are asked to sign in with their password and link the SSO identity manually from `Settings > Profile > Linked accounts`.
- If `ALLOW_SIGNUP=true` **and** the global `REGISTRATION_ENABLED` flag is on, a new account is created transparently on first SSO login. The username is derived from the provider's username claim (falling back to the local part of the email) with a numeric suffix if it collides.
- Users who have enabled MFA on Flowy still see the MFA challenge after a successful SSO login. SSO does not bypass MFA.
- An account created through SSO has no password. Its owner can add a password later from `Settings > Profile > Security`.
- `ALLOWED_EMAIL_DOMAINS` is only enforced when an SSO identity is created or linked. Tightening the allowlist after the fact does not evict users whose original email is no longer in the list; unlink them from `Settings > Profile > Linked accounts` (as the user) or delete the account (as instance owner) if you want to fully lock them out.

### 2.4 MCP server (AI assistants)

Flowy exposes a [Model Context Protocol](https://modelcontextprotocol.io) server so assistants (Claude, ChatGPT, Cursor, ...) can read accounts, transactions, budgets, recurring transactions and reports, and, if the user allows it, change them. It is off by default, at two levels:

1. The instance owner turns it on in the instance settings (`/settings/admin/instance`).
2. Each user turns it on in the **AI assistants** settings (`/settings/user/mcp`), and chooses there whether labels are shared (`FULL`, `MASKED` by default: merchant or category name instead of the bank label, `NONE`), whether writes are allowed (off by default) and which accounts are exposed. Shared accounts keep the permissions they have on the web.

**Requirements**: `BACKEND_URL` and `FRONTEND_URL` must be set (see §2.3): the toggle stays disabled otherwise. `BACKEND_URL` includes the API prefix, if any.

| Endpoint                                                        | URL                                                                        |
| --------------------------------------------------------------- | -------------------------------------------------------------------------- |
| MCP server (what users paste in their assistant)                | `$BACKEND_URL/mcp`                                                         |
| Protected resource metadata (RFC 9728)                          | `<origin>/.well-known/oauth-protected-resource/<path of $BACKEND_URL>/mcp` |
| Authorization server metadata (RFC 8414), issuer `$BACKEND_URL` | `<origin>/.well-known/oauth-authorization-server/<path of $BACKEND_URL>`   |
| OAuth endpoints                                                 | `$BACKEND_URL/oauth/{authorize,token,register,revoke}`                     |
| Consent page                                                    | `$FRONTEND_URL/oauth/consent`                                              |

Flowy is its own OAuth 2.1 authorization server for MCP clients: authorization code with PKCE (S256), RFC 8707 resource indicators, Client ID Metadata Documents and Dynamic Client Registration, opaque access tokens (1 h) and rotating refresh tokens (30 days). No client secret is involved. Changing a password, signing out all devices, turning MFA on or off (or having it reset) or turning MCP off for the user revokes their MCP connections; turning it off for the instance revokes all of them. Signing in on another device revokes nothing.

Limits that follow from the user's choices: unless labels are `FULL`, a client can neither read nor set the keywords of categories and merchants, nor change the label of a transaction or the name of a recurring one, which it cannot see; when only some accounts are exposed, it cannot create an account nor delete a category or a merchant, which other accounts may use.

**Reverse proxy with a prefix**: the `.well-known` documents sit at the root of the backend origin, outside the prefix. When the API is served under `/api` on the frontend domain, forward `/.well-known/oauth-*` to the backend as well. The example below, for Caddy, strips the prefix before the backend sees it: set `BACKEND_URL=https://flowy.example.com/api` and leave `APP_PREFIX` empty. With `APP_PREFIX=/api`, drop the `uri strip_prefix` line instead.

```caddy
flowy.example.com {
    handle /api/* {
        uri strip_prefix /api
        reverse_proxy flowy-server:4000
    }
    handle /.well-known/oauth-* {
        reverse_proxy flowy-server:4000
    }
    reverse_proxy flowy-web:3000
}
```

These routes, `/oauth/token`, `/oauth/register`, `/oauth/revoke` and `/mcp` answer CORS requests from any origin, without credentials: MCP clients call them from their own domains.

`/mcp` has two rate limits: `THROTTLE_LIMIT` per access token, and ten times that per IP address, since hosted assistants share a few addresses between all their users.

### 2.5 Audit trail

Every change (web, MCP or scheduled job) and every security event (login, failed login of an existing account, MFA, SSO linking, password, MCP authorization) is journaled in the `audit_logs` table, with the source, the actor, the MCP client if any, and the full rows before and after the change. MCP reads are journaled too; the owner of a shared account sees the ones that name this account, not a search or a report over every account of the member. Users see their own actions and those on their accounts (**Activity**, `/settings/user/activity`); the instance owner sees everything (**Audit log**, `/settings/admin/audit`). Reads are kept 6 months, everything else 1 year, purged daily at 3 AM.

Deleting a user anonymizes the journal: their name, email addresses, IP addresses and browsers are erased, only their id stays. Entries about their accounts and transactions keep their content until they expire.

There is no rollback button, but `before` and `after` hold the raw rows with their column names, so a change can be reverted by hand. Every entry of one request shares a `correlation_id`:

```sql
-- What one request did, in order
SELECT created_at, operation, action, entity_type, entity_id, before, after
FROM audit_logs WHERE correlation_id = '<id>' ORDER BY created_at, id;

-- Restore a deleted transaction
INSERT INTO transactions
SELECT * FROM jsonb_populate_record(NULL::transactions, (SELECT before FROM audit_logs WHERE id = '<entry id>'));

-- It was one side of a transfer: once both transactions exist, restore their link
INSERT INTO transfers
SELECT r.* FROM audit_logs l, jsonb_populate_record(NULL::transfers, l.metadata -> 'transfer') r
WHERE l.id = '<entry id>' AND jsonb_typeof(l.metadata -> 'transfer') = 'object';

-- Undo an update of a transaction
UPDATE transactions t SET (amount, description, date, merchant_id, category_id, is_rebalance, in_budget) =
    (r.amount, r.description, r.date, r.merchant_id, r.category_id, r.is_rebalance, r.in_budget)
FROM jsonb_populate_record(NULL::transactions, (SELECT before FROM audit_logs WHERE id = '<entry id>')) r
WHERE t.id = r.id;

-- After any of the above: recompute the balance of each account involved
UPDATE accounts a SET balance = COALESCE(
    (SELECT round(sum(t.amount)::numeric, 2) FROM transactions t WHERE t.account_id = a.id), 0)
WHERE a.id = '<account id>';
```

Run them in one database transaction. Recompute balances rather than copying them from the `account.balance` entries: these hold the balance of that moment, without the changes made since. Restoring a row fails if its category or merchant was deleted in the meantime: restore that one first, or clear the column.

## 3. `docker-compose.yaml` variant (prebuilt images)

This file uses:

- `tensorchord/vchord-postgres:pg18-v1.1.1`
- `xen0xys/flowy-server:latest`
- `xen0xys/flowy-web:latest`

Commands:

```bash
docker compose up -d
docker compose logs -f
docker compose down
```

Access:

- Frontend: `http://localhost:3000`
- API: `http://localhost:4000`

Important: this variant has no `build` section for `server` and `web`. Make sure `xen0xys/flowy-server:latest` and `xen0xys/flowy-web:latest` are available locally or in your registry.

## 4. `docker-compose.dev.yaml` variant (local build)

This file builds locally:

- `./server/Dockerfile`
- `./web/Dockerfile`

Both use the repository root as build context (shared `bun.lock`). To build an image by hand: `docker build -f server/Dockerfile -t flowy-server .` (same for `web/`).

Commands:

```bash
docker compose -f docker-compose.dev.yaml up --build -d
docker compose -f docker-compose.dev.yaml logs -f
docker compose -f docker-compose.dev.yaml down
```

Access:

- Frontend: `http://localhost:3000`
- API: `http://localhost:4000`

## 5. `docker-compose.coolify.yaml` variant (Coolify)

This file is intended for Coolify:

- services named `flowy-postgres`, `flowy-server`, `flowy-web`
- no explicit `ports` mapping (routing handled by Coolify)
- `CORS_ORIGINS` points to `${SERVICE_URL_FLOWY_WEB}`
- `NUXT_PUBLIC_API_BASE` points to `${SERVICE_URL_FLOWY_SERVER}`

Local validation command:

```bash
docker compose -f docker-compose.coolify.yaml config
```

In production, deploy this file via the Coolify UI with all required `SERVICE_*` variables configured.

## 6. Health checks and persistence

- Postgres: `pg_isready` healthcheck
- API: `wget http://127.0.0.1:4000/health` healthcheck (liveness); `/health/ready` also checks the database
- Web: `wget http://127.0.0.1:3000/health` healthcheck; it starts once the API is healthy
- Persistent volume: `flowy-db-data` mounted to `/var/lib/postgresql`

## 7. Quick troubleshooting

| Symptom                                                           | Likely cause                                                 | Fix                                                                                                                                          |
| ----------------------------------------------------------------- | ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| API healthcheck failing                                           | Missing `APP_SECRET` or unreachable DB                       | Check `.env`, `DATABASE_URL`, then run `docker compose logs -f flowy-server`                                                                 |
| Frontend cannot reach API                                         | Wrong `NUXT_PUBLIC_API_BASE`                                 | Set the API public URL (Coolify) or `http://localhost:4000` locally                                                                          |
| Postgres auth errors                                              | Credentials mismatch                                         | Align `POSTGRES_USER` / `POSTGRES_PASSWORD` (or `SERVICE_*` on Coolify)                                                                      |
| `xen0xys/flowy-server:latest` not found                           | Image unavailable                                            | Use `docker-compose.dev.yaml` or publish images to a registry                                                                                |
| SSO login: `redirect_uri_mismatch`                                | `BACKEND_URL` missing or misconfigured                       | Set `BACKEND_URL` to the public backend URL (see §2.3), then restart                                                                         |
| SSO providers ignored on startup                                  | `SSO_*` vars not propagated to the container                 | For Compose: `.env` is loaded via `env_file:`. For Coolify: add short-form `- SSO_<N>_*` entries in `flowy-server` `environment:` (see §2.2) |
| SSO login: "started in another tab or browser"                    | The provider page was opened in another tab or browser       | Start the SSO login again and complete it in the same tab                                                                                    |
| SSO login: "Invalid or expired sign-in link"                      | Login ticket older than 60 s or already used                 | Start the SSO login again                                                                                                                    |
| MCP toggle disabled in the admin settings                         | `BACKEND_URL` or `FRONTEND_URL` missing                      | Set both (see §2.4), then restart                                                                                                            |
| Assistant cannot find the authorization server                    | `/.well-known/oauth-*` not forwarded to the backend          | Route `/.well-known/oauth-*` to `flowy-server` in the reverse proxy (see §2.4)                                                               |
| Boot fails: `WEBAUTHN_RP_ID must be set explicitly in production` | Variable missing; Docker defaults `NODE_ENV` to `production` | Set `WEBAUTHN_RP_ID=<frontend-hostname>` in `.env` (no scheme, no port)                                                                      |

## 8. Upgrading from 1.x

Migrations run automatically at startup, but a 1.x configuration needs these changes first:

- Set `WEBAUTHN_RP_ID` to the frontend hostname (see §2.1): the API refuses to start without it in production.
- Make every `CORS_ORIGINS` entry an exact origin (`scheme://host[:port]`, no trailing slash, path or wildcard): an invalid entry stops the API at startup, and state-changing requests from other origins are rejected by the CSRF check.
- Swagger (`/api`) is no longer served in production images.
- If you copied an older Compose file, switch the healthchecks to `/health` as in the current `docker-compose.yaml`.

---

You now have deployment documentation aligned with the 3 Compose strategies in this project.
