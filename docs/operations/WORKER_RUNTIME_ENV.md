# Worker runtime environment

The collection worker validates its configuration in `src/config/collection-runtime-env.ts`.
It reads DOU download limits from the collection source row. The admin route owns
the isolated settings connection and supplies the signing key to the write operation.
The API still requires `JWT_ACCESS_SECRET` through `src/config/env.ts`.

The full CI regression starts `dist/worker.js` with an allowlisted worker
environment against the disposable PostgreSQL database using the worker runtime
role. It waits for the real startup log and requires a clean SIGTERM shutdown.
An empty temporary working directory prevents dotenv from supplying missing variables.

After independent review and deployment of the fix, coordination can remove the
temporary Worker reference to the backend JWT secret and verify Worker startup
and the next scheduled collection. Keep the API secret configured.
