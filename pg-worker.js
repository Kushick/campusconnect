"use strict";
const { parentPort, workerData } = require("node:worker_threads");
const { Pool } = require("pg");
const fs = require("node:fs");
const path = require("node:path");
const pool = new Pool({ connectionString: workerData.connectionString, ssl: { rejectUnauthorized: false }, max: 5, idleTimeoutMillis: 30000, connectionTimeoutMillis: 15000, keepAlive: true });
pool.on("error", e => console.error("[postgres] Pool error:", e.message, e.code || ""));
const shared = new Int32Array(workerData.sharedBuffer);
const bytes = new Uint8Array(workerData.sharedBuffer);
const HEADER = 8;
function finish(status, payload) {
  const out = Buffer.from(JSON.stringify(payload));
  if (out.length > bytes.length - HEADER) {
    const err = Buffer.from(JSON.stringify({ error: "Database result exceeded the internal response limit." }));
    bytes.set(err, HEADER); Atomics.store(shared, 1, err.length); Atomics.store(shared, 0, 2);
  } else {
    bytes.set(out, HEADER); Atomics.store(shared, 1, out.length); Atomics.store(shared, 0, status);
  }
  Atomics.notify(shared, 0);
}
parentPort.on("message", async msg => {
  try {
    if (msg.type === "query") {
      const result = await pool.query(msg.sql, msg.params);
      finish(1, { rows: result.rows, rowCount: result.rowCount });
    } else if (msg.type === "close") {
      await pool.end(); finish(1, { ok: true }); process.exit(0);
    }
  } catch (e) { finish(2, { error: e.message, code: e.code }); }
});
(async () => {
  const schema = fs.readFileSync(path.join(__dirname, "schema.postgres.sql"), "utf8");
  await pool.query(schema);
  await pool.query("SELECT 1");
  Atomics.store(shared, 0, 1); Atomics.notify(shared, 0);
})().catch(e => {
  console.error("[postgres] Initial connection/schema check failed:", e.message, e.code || "");
  const msg = Buffer.from(JSON.stringify({ error: e.message, code: e.code }));
  bytes.set(msg.subarray(0, bytes.length - HEADER), HEADER);
  Atomics.store(shared, 1, Math.min(msg.length, bytes.length - HEADER));
  Atomics.store(shared, 0, 2);
  Atomics.notify(shared, 0);
});
