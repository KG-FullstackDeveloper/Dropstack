Dropstack backend type-check fix

Replace this file in your project:
server/src/worker/stores-service.ts

This is the complete existing file with one TypeScript correction in the productIds filter.
The filter now returns a boolean by checking value.trim().length > 0.
No database, payment, Nigeria, or deployment configuration is changed.

After copying, run from the project root:
cd server
npm run typecheck

Do not deploy yet.
