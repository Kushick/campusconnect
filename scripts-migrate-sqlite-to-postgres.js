"use strict";
// Run from the project root: DATABASE_URL='...' SQLITE_FILE='./data/campusconnect.db' npm run migrate:postgres
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { Pool } = require('pg');

async function main() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required. Set it in your terminal; do not paste it into chat.');
  const sqliteFile = path.resolve(process.env.SQLITE_FILE || path.join(__dirname, 'data', 'campusconnect.db'));
  if (!fs.existsSync(sqliteFile)) throw new Error(`SQLite database not found: ${sqliteFile}`);
  const sqlite = new DatabaseSync(sqliteFile);
  sqlite.exec('PRAGMA wal_checkpoint(FULL)');
  const pg = new Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false }, max: 2 });
  const schema = fs.readFileSync(path.join(__dirname, 'schema.postgres.sql'), 'utf8');
  const tables = ['users','issues','talents','interests','contributions','notifications','sessions','audit'];
  const client = await pg.connect();
  try {
    await client.query(schema);
    await client.query('BEGIN');
    const report = {};
    for (const table of tables) {
      const rows = sqlite.prepare(`SELECT * FROM ${table}`).all();
      if (!rows.length) { report[table] = 0; continue; }
      const cols = Object.keys(rows[0]);
      const colSql = cols.map(c => `"${c}"`).join(',');
      let inserted = 0;
      for (const row of rows) {
        const values = cols.map(c => row[c]);
        const placeholders = values.map((_,i) => `$${i+1}`).join(',');
        const result = await client.query(`INSERT INTO ${table} (${colSql}) VALUES (${placeholders}) ON CONFLICT DO NOTHING`, values);
        inserted += result.rowCount || 0;
      }
      report[table] = { source: rows.length, inserted };
    }
    await client.query('COMMIT');
    console.log('Migration completed. Existing target rows were preserved.');
    console.log(JSON.stringify(report, null, 2));
  } catch (e) {
    await client.query('ROLLBACK').catch(()=>{});
    throw e;
  } finally {
    client.release(); sqlite.close(); await pg.end();
  }
}
main().catch(e => { console.error('Migration failed:', e.message); process.exitCode = 1; });
