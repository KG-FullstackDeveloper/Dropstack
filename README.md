# Zelstack

Zelstack's target runtime is Cloudflare Pages (React/Vite), Cloudflare Workers
with Hono, Cloudflare D1, and Cloudinary for product media. The Worker is the
authoritative application API. The existing Node/SQLite backend stays available
as a migration reference until Global feature parity is verified; Pages must
never silently fall back to it or to localhost.

## Local development

Set `VITE_API_URL` in `client/.env.local` to an explicitly selected API origin
without `/api`. Use `http://localhost:8787` only with a local Wrangler Worker.
For isolated D1 development, use `server/wrangler.worker.workspace-test.toml`.
Then run `npm run dev` from `client/`.

Production builds require an explicit HTTPS `VITE_API_URL`. Set the deployed
Worker origin in Cloudflare Pages project variables. `client/.env.example` has
the expected format; it deliberately contains no fallback API host.

## Worker and staging

- Worker entry: `server/src/worker/index.ts`.
- Staging Worker/D1 config: `server/wrangler.worker.toml`.
- Local D1 config: `server/wrangler.worker.workspace-test.toml`.
- Production D1 config: `server/wrangler.worker.production.toml`.

Use the staging config for remote D1 verification, and do not deploy from this
workflow. The `server/wrangler.worker.dev.toml` file currently references
production D1 and must not be used for development. Never run schema reset or
seed commands against production. D1 migrations are additive and execute from
the Worker entrypoint.

Worker secrets are configured outside source control: `JWT_SECRET`, Cloudinary
credentials, and optionally `RESEND_API_KEY` for transactional email. Set
`EMAIL_FROM` and `CLIENT_URL` as Worker variables. Never copy production secrets
into staging. A sample local variable file is `server/.dev.vars.example`.

## Checks

From `server/`, run `npm test` and `npm run typecheck`. From `client/`, run
`npm run build` with a staging or production Worker URL in `VITE_API_URL`.
See [MIGRATION_CHECKLIST.md](MIGRATION_CHECKLIST.md) for verified parity,
remaining migration work, and Node-only features.

## Migration boundaries

Do not remove the Node backend until retained Global flows have passed actual
staging Worker/D1 verification and existing data has been preserved. Freelance
Hub remains Coming Soon at all tiers; staff management is future work; and
Nigeria-specific features are outside this migration.
