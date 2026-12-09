# CampusConnect Neon PostgreSQL Update

This package updates the existing CampusConnect source to use Neon PostgreSQL on Render while keeping SQLite for local development.

## Important
- Extract these files into the existing `finalcampusconnect` project folder and allow replacement of matching source files.
- This archive intentionally does NOT contain `data/`, `.env`, `.git/`, or `node_modules/`. Your local database and Git history are preserved.
- The migration script now finds `data/campusconnect.db` relative to this project folder even if the command is launched from another working directory.
- Do not commit `.env` or share `DATABASE_URL`.

## Mac commands
After extracting the ZIP into `~/Desktop/finalcampusconnect`, open Terminal and run:

```bash
cd ~/Desktop/finalcampusconnect
npm install
```

Set the Neon pooled connection string securely in your terminal (do not paste it into chat):

```bash
read -s 'DATABASE_URL?Paste Neon connection string (hidden): '
export DATABASE_URL
```

Then migrate the local SQLite data:

```bash
npm run migrate:postgres
unset DATABASE_URL
```

If your database file is not at `finalcampusconnect/data/campusconnect.db`, set `SQLITE_FILE` to its exact path before running migration.

## Test and deploy

```bash
npm test
```

Only after migration succeeds and the tests pass, push the updated source to GitHub. In Render, set `DATABASE_URL` to the same Neon pooled connection string and set `NODE_ENV=production`, then deploy.

The migration reports the source and inserted row counts for each table. Keep the original SQLite database and its backup unchanged until the live website has been verified.
