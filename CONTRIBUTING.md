# Contributing to Flowy

Thanks for taking the time to look into contributing. This guide covers how to set up your environment, the conventions we follow and how to get a change merged. [AGENTS.md](./AGENTS.md) holds the exhaustive rule set used by automated tooling and reviewers; this file is the human-oriented summary.

## Getting started

Prerequisites and the full local setup live in the [README](./README.md#development). In short:

- Bun at the version in `.bun-version`, Node 24+ (web typecheck only)
- Docker and Docker Compose v2 (optional but recommended)
- PostgreSQL if you run the backend without Docker

Fork the repository, clone your fork, then from the repo root:

```bash
bun install
cp server/.env.example server/.env
cp web/.env.example web/.env
```

## Development workflow

- Branch off `next` with a descriptive name (`feature/...`, `fix/...`, `docs/...`) and open the pull request against `next`. Only fixes for the stable version branch off and target `main`.
- Keep pull requests focused. One concern per PR.
- Run the app locally before pushing (see the README for the full setup).
- Add or update tests when behavior changes.

## Coding conventions

### Tooling

Linting and formatting are enforced with oxlint and oxfmt at the repository root:

- `bun run lint` runs both in check mode
- `bun run lint:fix` applies auto-fixes and formatting
- `bun run typecheck` type-checks scripts, server and web (run `bun run prisma:generate` in `server/` first)

Lint and typecheck must be green before opening a pull request.

### Style overview

- TypeScript everywhere. Explicit types on function signatures.
- No `console.log` in committed code. Use the Nest `Logger` on the backend.
- Frontend: `<script setup lang="ts">`, Tailwind utilities merged through `cn()`, shadcn-vue components stay untouched (add new ones with `bunx shadcn-vue@latest add <name>`).
- Backend: DTOs validated with `class-validator`, entities serialize with `@Exclude` for sensitive fields, errors thrown via Nest HTTP exceptions.
- Prisma: run `bunx prisma format` after schema edits, migrations named with a timestamp prefix, use `PrismaService.withTx()` for multi-step operations.

For the full rule set, see [AGENTS.md](./AGENTS.md).

## Tests

- `bun run test` (from the root or `server/`) runs the full backend suite
- `bun test --preload ./tests/setup.ts tests/<file>.test.ts` (from `server/`) isolates a single file
- Backend integration tests hit a real PostgreSQL instance, not mocks

## Commits

Commit messages follow [Conventional Commits](https://www.conventionalcommits.org):

```
<type>(<scope>)?(!)?: <subject>
```

- **type** (required): `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`, `revert`
- **scope** (optional): one of `web`, `server`, `prisma`, `docker`, `ci`, `deps`, `docs`, `release`, `seed`, `security`, `i18n`, `auth`, `sso`, `mfa`, `users`, `admin`, `accounting`, `accounts`, `transactions`, `transfers`, `budgets`, `recurring`, `references`, `reports`, `updates`, `import`, `settings`, `onboarding`, `mcp`, `oauth`, `audit`
- **!** (optional): marks a breaking change
- **subject** (required): imperative mood, 100 characters max (Angular convention)

Examples:

- `feat(sso): add OIDC callback`
- `fix(reports): correct cash flow rounding`
- `docs: rewrite deployment guide for Coolify`
- `refactor(auth)!: replace jwt payload shape`
- `chore(deps): bump nuxt to 4.5.2`

Keep each commit focused on a single concern. Clean up noisy history before opening a pull request. Existing gitmoji history stays as-is; the new convention only applies to new commits.

Two safety nets enforce the format:

- Local hooks (`.githooks/pre-commit` runs `bun run lint`, `.githooks/commit-msg` runs commitlint with `.commitlintrc.json`), installed automatically by `bun install` via the root `prepare` script. Use `git commit --no-verify` only in emergencies.
- CI job `commit-lint` re-runs the same validation on every pull request commit and direct push, and `PR Title` checks the pull request title.

## Releases

Releases are cut by [semantic-release](https://semantic-release.gitbook.io/) once the CI passes on a push to `next` or `main`. Never bump a `version` by hand: `scripts/sync-versions.ts` keeps the three `package.json` in lockstep.

| Branch | Channel | GitHub release                   | Example                        |
| ------ | ------- | -------------------------------- | ------------------------------ |
| `main` | stable  | draft, published by a maintainer | `2.0.0`, `2.0.1`               |
| `next` | `beta`  | published pre-release            | `2.1.0-beta.1`, `2.1.0-beta.2` |

`feat` gives a minor, `fix` / `perf` a patch, a breaking change a major. The release bot commits `chore(release): X.Y.Z` and pushes the `vX.Y.Z` tag, which publishes the Docker images. After each push on `main`, `next` is fast-forwarded to `main`, or a back-merge pull request is opened from `sync/next` when `next` has commits of its own.

Pull requests are merged with a merge commit (never squash or rebase), the release one (`next` into `main`) included. Never rebase or force-push `next`.

## Pull requests

- Reference the related issue if any.
- Describe what changed and why. Include screenshots for UI changes.
- List the checks you ran (lint, tests, manual verification).
- Make sure CI is green before requesting review.

For security vulnerabilities, do not open a public issue or pull request. See [SECURITY.md](./SECURITY.md) for the private disclosure process.

## License

Flowy is released under AGPL-3.0. By contributing, you agree that your contributions are licensed under the same terms. See [LICENSE](./LICENSE).
