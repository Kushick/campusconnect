# CampusConnect: Neon PostgreSQL deployment

## What changed
- Local development still uses the existing SQLite database when `DATABASE_URL` is not set.
- When `DATABASE_URL` is set (Render production), the backend uses Neon PostgreSQL through a dedicated worker thread. This preserves the existing synchronous route/data layer while PostgreSQL performs asynchronous network I/O in the worker.
- PostgreSQL schema is initialized automatically at server startup.
- `scripts-migrate-sqlite-to-postgres.js` copies the existing SQLite records to PostgreSQL without overwriting rows already present in the target database.

## Important safety
1. Keep a backup of the existing `data/campusconnect.db` before migration.
2. Do not paste `DATABASE_URL` into chat, GitHub, or source files.
3. Use the Neon pooled connection string as the Render Environment variable `DATABASE_URL`.
4. Do not run the migration twice against a target database that has conflicting IDs but intentionally different data. The script uses `ON CONFLICT DO NOTHING` to preserve existing target records.

## Migrate the existing SQLite database
From the project folder on your Mac, after installing dependencies:

```bash
npm install
export DATABASE_URL='YOUR_NEON_CONNECTION_STRING'
export SQLITE_FILE='./data/campusconnect.db'
npm run migrate:postgres
unset DATABASE_URL
```

The connection string is read only from your terminal environment. Do not share it.

## Deploy to Render Free
1. Commit and push the updated project files to the existing GitHub `main` branch.
2. In Render, confirm `DATABASE_URL` is set to the Neon pooled connection string and `NODE_ENV=production`.
3. Keep the existing start command `npm start` (or `node --disable-warning=ExperimentalWarning server.js`).
4. Deploy after the migration has completed.
5. Inspect Render logs for `[database-check]` counts. They should show the migrated live users and records.

## Notes
- The old SQLite database is not deleted or modified by the application.
- Local development and the existing SQLite smoke test continue to work when `DATABASE_URL` is unset.
- Render's PostgreSQL worker blocks the Node main thread while waiting for each database query. This is a compatibility bridge for the existing synchronous application; for high traffic, a later full async route refactor is recommended.
