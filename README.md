# Zelstack Ecommerce

## Backend runtimes

The repository contains two intentionally separate Hono backends:

- The original Node.js API uses `server/src/index.ts`, `server/src/routes/`,
  `server/src/middleware/`, and local SQLite. Run it with `npm run dev` from
  `server/` (normally `http://localhost:4000`).
- The Cloudflare Worker uses `server/src/worker/`, Wrangler, and D1. Production
  is configured by `server/wrangler.worker.production.toml`; its entry point is
  `server/src/worker/index.ts`.

The current production frontend points to the Worker. Keep the Node API for its
local SQLite development workflow and compatibility; it is not the production
API runtime.

## Local development

Choose one backend for the client:

- **Worker/D1:** the checked-in `client/.env.local` points to
  `http://localhost:8787`. From `server/`, run
  `npx wrangler dev --config wrangler.worker.toml`.
- **Node/SQLite:** set `VITE_API_URL=http://localhost:4000` in the client
  environment and run `npm run dev` from `server/`.

Run `npm run dev` from `client/` and open the Vite URL, normally
`http://localhost:5173`. The selected backend health check is
`/api/health`.

For the Node workflow, copy `server/.env.example` to `server/.env` and set a
private `JWT_SECRET`, `OWNER_EMAIL`, and `OWNER_PASSWORD` (at least 12
characters). The SQLite file defaults to `server/zelstack.db`, independent of
the shell's working directory. Set `DATABASE_PATH` in `server/.env` to use
another local file. The server applies additive migrations on startup; do not
run SQL reset scripts against a database containing business data.

Run the API regression tests with `npm test` from `server/`.
Create a consistent local SQLite backup with `npm run backup` from `server/`.
Backups go to `server/backups/` by default and keep the newest seven files;
set `BACKUP_DIRECTORY` or `BACKUP_KEEP` to customize this locally.

`VITE_API_URL` is the API origin, without `/api`.
Market detection uses the request IP and daily reference exchange rates; local
testing can override the detected market using the commented `MARKET_TEST_*`
values in `server/.env.example`. Rates are indicative display/estimate rates,
not guaranteed payment-settlement rates.

## Before accepting real orders

- Configure and test SMTP using `server/.env.example` as a reference.
- For product image/video uploads, create a Cloudinary free account and set
  `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, and
  `CLOUDINARY_API_SECRET` in `server/.env`. The API secret stays server-side.
- Replace the placeholder domain in the client sitemap, robots file, and Open
  Graph metadata; review the store policies for the countries where you sell.
- Select and verify a supplier workflow, delivery promises, return handling,
  and off-device backups.
- Complete and test payment integration before taking live orders.

Local SQLite is appropriate while building and testing. Moving to Cloudflare
requires an intentional runtime/data-layer migration; the current API imports
`better-sqlite3` and starts with `@hono/node-server`, while Cloudflare D1 uses a
different database adapter and deployment entrypoint.
