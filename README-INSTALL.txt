Dropstack Global — Workspace Routing Patch

Included replacement files:
- client/src/App.tsx
- client/src/components/admin/ProtectedRoute.tsx
- client/src/pages/WorkspaceLanding.tsx

Installation:
1. Back up the three matching files in your project first.
2. Extract this ZIP into the project root:
   C:\Users\HP\Documents\Ecommerce\custom-ecommerce
3. Allow the three included files to replace the existing files.
4. From the project root, run:
   cd client
   npm run build

Changes:
- Adds customer-only route protection for Dropstack workspace pages.
- Registers /workspaces, /digital-products, and /affiliate.
- Adds noindex metadata and page titles for these private workspace routes.
- Preserves existing MEO, Nigeria, public storefront, and admin route definitions.
- Includes the current WorkspaceLanding file with its valid icon JSX and corrected button spacing.

Not included / not changed:
- WorkspaceHub.tsx (not modified)
- Customer login or registration
- Backend routes, database, or migrations
- MEO or Nigeria business logic
- Payment integrations
- Production configuration or deployment

Important:
This patch has not been installed in your local project and has not been deployed.
Run the frontend build before testing routes. Do not deploy to production as part of this patch.
