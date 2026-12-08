# Dropstack Global implementation checklist

Status is based on repository inspection and executable checks, not visual appearance.

## Architecture confirmed

- Frontend: React 19, TypeScript, Vite, React Router and Tailwind.
- Local/current API: Hono on Node.js with SQLite (`better-sqlite3`).
- Cloud target: a separate Hono Cloudflare Worker with D1. It is not yet feature-equivalent with the Node API.
- Identity: signed JWTs with separate browser tokens for platform administrators and platform customers/business owners.
- Existing MEO and Nigeria implementations remain in their current locations and must be preserved.

## Already working and verified

- Public MEO storefront, store-slug routes, product catalogue/detail routes, cart and checkout flow.
- Physical product CRUD, Cloudinary image/video validation, inventory movements, store assignment and public-product filtering.
- MEO orders, customer summaries, discounts, tracking, shipping calculation, analytics and business-health foundations.
- Nigeria dashboard, products, inventory, orders, customers and settings remain separate from the global MEO tables.
- Administrator and platform-customer registration/login, signed JWT verification and session restoration.
- Platform-owner-only customer-management endpoints use backend role checks.
- Workspace catalogue, independent workspace activation and mock plan switching now exist in both Worker and Node runtimes.
- Freelance Hub is catalogued as `coming_soon` and cannot be activated.
- Static-host SPA fallback and explicit 404 handling.
- Frontend production build, backend TypeScript build and the existing 13 backend regression tests pass.

## Partially implemented

- **Workspace platform:** activation and independent subscription records exist, but feature entitlements are not consistently enforced by every business API.
- **CEO portal:** customer account management and summary metrics exist; workspace, billing, plan, audit, notification and system-monitoring administration are incomplete.
- **MEO multi-tenancy:** Worker routes include some owner scoping, while the current Node API still contains global queries that must be made workspace/owner aware.
- **Stores:** CRUD, product assignment and storefronts exist, but Node ownership is not consistently enforced for platform customers.
- **Staff and permissions:** role concepts exist for administrators; workspace staff memberships, invitations and granular permission enforcement are not complete.
- **Supplier/fulfilment:** supplier fields, order references, WhatsApp services and fulfilment UI exist; a normalized per-store supplier directory, saved payment records and supplier-payment ledger are incomplete.
- **Subscriptions:** catalogue, current subscription and local mock switching exist; history, downgrade scheduling and centralized entitlement middleware are incomplete.
- **Customer access:** platform business-owner accounts work; a distinct storefront-buyer account, purchase library and private support conversation model are not complete.
- **Deployment:** Node and Worker implementations overlap but are not route/schema equivalent. One canonical production runtime must be selected before deployment.

## Missing

- Functional Digital Products module: separate products/files, storefront, checkout, purchases, secure delivery grants, download audit, marketing, analytics and staff tools.
- Functional Affiliate module: campaigns, referral links, click attribution, conversions, commissions, payout ledger, notifications and analytics.
- Workspace-scoped staff invitations, roles, permission grants and server-side staff-limit enforcement.
- Central entitlement service used by every protected route.
- Subscription-event history and production billing records (live Paystack intentionally deferred).
- Platform-wide audit log viewer and comprehensive logging of privileged actions.
- Platform announcements and user notifications.
- Complete CEO views for all workspaces, subscriptions, stores, orders, transactions and business performance.
- Automated authorization tests covering CEO, owner, staff and buyer isolation.

## Broken or unsafe today

- Several Node API routes authenticate a token without consistently scoping records to its owning workspace. A platform customer can reach global MEO datasets through some legacy routes.
- The Node and Worker APIs expose different route sets and authorization behavior, which can cause environment-specific 404s or permission failures.
- Digital Products and Affiliate pages are informational workspace shells, not working dashboards.
- The Node database historically applies many schema changes during startup instead of recording every change as a versioned migration.
- The frontend lint task reports legacy React-hook and broad-`any` violations, although production TypeScript builds pass.
- Some dashboard actions are backed by global/default-store data rather than the selected account workspace.

## Must preserve

- Existing MEO physical-product behavior and current public storefront URLs.
- Nigeria data, routes and reset isolation.
- Public serialization that excludes supplier cost, internal cost and profit fields.
- Existing product media, checkout, shipping, order-confirmation and tracking behavior.
- Existing databases: all new schema work must be additive and idempotent.
- Freelance Hub as Coming Soon for every plan until Phase 2.
- Mock subscription switching for local development; no live Paystack integration yet.

## Safe implementation order

1. Add versioned additive migrations, audit logging and shared authorization/entitlement primitives.
2. Add owner/workspace keys to legacy MEO records and enforce them in Node and Worker APIs, with safe backfill rules.
3. Complete CEO workspace/subscription oversight and privileged-action audit views.
4. Implement workspace staff, invitations, permission checks and plan limits.
5. Normalize MEO suppliers and supplier-payment tracking without moving existing MEO code.
6. Build Digital Products as an independent module, including secure delivery and the Digital Free 5% fee.
7. Build Affiliate Marketing as an independent module with durable attribution and commission ledgers.
8. Add buyer accounts/purchase history and private support conversations.
9. Close Node/Worker parity gaps, expand authorization tests and run full responsive browser QA.
10. Phase 2: implement Freelance Hub independently. Until then it remains Coming Soon everywhere.

## Phase 2

- Freelance Hub service listings, proposals, contracts, milestones, client/provider workspaces, delivery, disputes and payouts.
- Live Paystack subscription billing only after core entitlement and business isolation are verified.
