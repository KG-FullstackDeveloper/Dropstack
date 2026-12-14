# Zelstack Worker Migration Checklist

Target architecture: Cloudflare Pages, Cloudflare Workers/Hono, D1, and
Cloudinary. Keep Node/SQLite until retained Global functionality is verified on
the staging Worker and staging D1. Staff management is future work. Nigeria
specific features are outside this migration.

## Architecture audit

### Implemented in the Worker

- Merchant signup/login/session validation. Shopper authentication has been
  removed; guest checkout and merchant customer records remain.
- Merchant-owned stores, products, orders, inventory, discount CRUD/validation,
  customer summaries, analytics, and business health.
- Storefront product/store lookup with a public allowlist; internal costs and
  supplier identifiers stay private, and public shipping fee is zero.
- Cloudinary upload signing/deletion, workspace subscription mock switching,
  workspace settings, contact, and AI routes.
- Global checkout/shipping, D1 stock reservation/release, one-use order
  confirmation, order tracking lookup, market lookup, and visitor analytics.
- Merchant profile/password/email changes and password recovery endpoints.
- Transactional order emails through the Worker HTTP email provider when
  `RESEND_API_KEY` and `EMAIL_FROM` are configured.

## Remaining migration checklist

1. **Supplier catalogue (CJ):** the Worker mounts `/api/cj/*` with merchant
   authentication and `CJ_API_KEY` secret lookup. A mocked Worker route test
   verifies unauthenticated/role rejection and a successful proxied catalogue
   response without exposing the key. The already-deployed staging Worker is
   older than this repo (health response identifies the old service; `/api/cj`
   returns 404), so runtime parity is still unverified. Deploy the current
   Worker to staging and verify against staging credentials when available.
   Supplier fields and order operations use merchant-owned product/order data.
2. **Frontend API parity:** route and authorization review is still required
   for every active Global request. Product CSV import is handled in the active
   Products UI by client-side parsing and existing product create/update calls;
   the separate `importProductsCsv()` service helper is unused. `getAdminStats()`
   is also unused and no `/admin/stats` Worker endpoint is mounted. Remove dead
   helpers only after confirming no external imports. Keep platform-owner-only
   APIs separate from merchant dashboard requests.
3. **Marketing and affiliates:** workspace catalog and mock plan switching
   exist, but the affiliate landing page explicitly says product discovery,
   referral tracking, commissions and payout tools are not built. This is a
   real retained feature gap; implement and verify the required Global affiliate
   flows before claiming feature parity.
4. **Staging validation:** current Worker is deployed to the staging Worker
   (version `27b6cbc0-327d-4cd1-81ed-ec9585f1b1eb`) with staging D1 only. Staging
   health returns 200. A unique staging merchant signup and authenticated
   `/auth/me`, `/analytics`, `/business-health`, and `/orders` requests all
   succeeded. A staging login, repeated `/auth/me` session restoration, and
   protected API access also succeeded; omitting the token after logout was
   simulated returns 401. An account without an active dropship workspace is
   rejected before token issuance in the backend regression test.
   The first staging smoke test exposed a migration-ledger mismatch: `0001_core`
   was recorded while required baseline tables were absent. The Worker now
   repairs missing baseline objects with idempotent `CREATE ... IF NOT EXISTS`
   statements; a regression test covers this case. Still exercise checkout
   concurrency/expiry, confirmation, inventory, customers, suppliers, discounts,
   media uploads, and email delivery on staging.
5. **Production deployment status:** the production Worker was deployed with
   the verified dashboard route/schema fixes (version
   `00e0165d-3def-4984-9df6-5fb09127a428`); its health endpoint returns 200 and
   D1 connected. Pages was deployed to `dropstack-global.pages.dev`; `/admin`
   returns 200, the supplier screen chunk returns 200, and the deployed client
   uses `/orders` rather than `/admin/orders`. The separate AuthContext and
   workspace-auth gate changes are staged and verified but have not been
   deployed to production, per the user's instruction.
6. **Deployment config/docs:** set the real Worker origin in Cloudflare Pages
   `VITE_API_URL`; configure Worker secrets (JWT, Cloudinary, and email provider)
   and `CLIENT_URL`. Keep Node during this verification; remove it only after
   parity and data-preservation sign-off.

## Known Node/SQLite dependencies and limits

- The Node API and SQLite store remain until retained functionality is migrated
  and verified on staging. Do not point production frontend builds at it.
- Node-only SMTP, WhatsApp, generated agreement/PDF, and local backup services
  are not migrated to Cloudflare. WhatsApp and supplier order placement need a
  separate Global scope review; the current Global checkout does not use them
  to claim payment or fulfillment.
- CJ API credentials and a verified sender domain are external prerequisites;
  no secrets are committed and no production secrets should be copied to staging.
- Freelance Hub remains Coming Soon at every tier. Staff management is future
  work. Nigeria-specific flows are outside this migration.

## Safe environment notes

- `server/wrangler.worker.toml` is configured for staging D1.
- `server/wrangler.worker.workspace-test.toml` uses a local D1 database.
- `server/wrangler.worker.production.toml` points to production; do not use for
  migration tests or deployment.
- `server/wrangler.worker.dev.toml` also points to production D1 and is unsafe
  for local testing until corrected.
