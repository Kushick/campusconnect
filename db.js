"use strict";
const fs = require("node:fs"), path = require("node:path"), crypto = require("node:crypto");
const cfg = require("./config");
const newId = p => `${p}-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;

// Local development keeps the original SQLite engine. Render/production uses Neon PostgreSQL.
if (!process.env.DATABASE_URL) {
  const { DatabaseSync } = require("node:sqlite");
  fs.mkdirSync(cfg.dataDir, { recursive: true });
  const db = new DatabaseSync(path.join(cfg.dataDir, "campusconnect.db"));
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
  CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY,role TEXT NOT NULL CHECK(role IN('student','admin')),name TEXT NOT NULL DEFAULT '',department TEXT NOT NULL DEFAULT '',student_id TEXT NOT NULL DEFAULT '',email TEXT,year TEXT NOT NULL DEFAULT '',password_hash TEXT NOT NULL,recovery_hash TEXT NOT NULL,rating REAL NOT NULL DEFAULT 5.0,missed_deadlines INTEGER NOT NULL DEFAULT 0,scope TEXT NOT NULL DEFAULT 'live',is_guest INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_users_student_email ON users(email,role,scope) WHERE email IS NOT NULL AND email!='';
  CREATE UNIQUE INDEX IF NOT EXISTS idx_users_admin_staff ON users(student_id,role,scope) WHERE role='admin' AND student_id!='';
  CREATE TABLE IF NOT EXISTS issues(id TEXT PRIMARY KEY,owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,title TEXT NOT NULL,category TEXT NOT NULL,location TEXT NOT NULL,impact TEXT NOT NULL,urgency TEXT NOT NULL,description TEXT NOT NULL,skills TEXT NOT NULL DEFAULT '[]',anonymous INTEGER NOT NULL DEFAULT 0,status TEXT NOT NULL DEFAULT 'pending',scope TEXT NOT NULL DEFAULT 'live',created_at TEXT NOT NULL,updated_at TEXT,reviewed_at TEXT,reviewed_by TEXT);
  CREATE INDEX IF NOT EXISTS idx_issues_scope_status ON issues(scope,status);
  CREATE TABLE IF NOT EXISTS talents(id TEXT PRIMARY KEY,user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,headline TEXT NOT NULL DEFAULT '',bio TEXT NOT NULL DEFAULT '',skills TEXT NOT NULL DEFAULT '[]',availability TEXT NOT NULL DEFAULT 'Not specified',portfolio TEXT NOT NULL DEFAULT '',updated_at TEXT);
  CREATE TABLE IF NOT EXISTS interests(id TEXT PRIMARY KEY,issue_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,created_at TEXT NOT NULL,UNIQUE(issue_id,user_id));
  CREATE TABLE IF NOT EXISTS contributions(id TEXT PRIMARY KEY,issue_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,skills TEXT NOT NULL DEFAULT '[]',availability TEXT NOT NULL DEFAULT 'Not specified',message TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'pending',created_at TEXT NOT NULL,reviewed_at TEXT,reviewed_by TEXT,acknowledged_at TEXT,ack_note TEXT NOT NULL DEFAULT '',deadline_at TEXT,timer_label TEXT NOT NULL DEFAULT '',reported_at TEXT,report_note TEXT NOT NULL DEFAULT '',penalty_applied INTEGER NOT NULL DEFAULT 0,UNIQUE(issue_id,user_id));
  CREATE INDEX IF NOT EXISTS idx_contributions_issue ON contributions(issue_id); CREATE INDEX IF NOT EXISTS idx_contributions_user ON contributions(user_id);
  CREATE TABLE IF NOT EXISTS notifications(id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,kind TEXT NOT NULL DEFAULT 'info',title TEXT NOT NULL,message TEXT NOT NULL,issue_id TEXT,contribution_id TEXT,dedupe_key TEXT,read_at TEXT,created_at TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id,created_at); CREATE UNIQUE INDEX IF NOT EXISTS idx_notifications_dedupe ON notifications(user_id,dedupe_key) WHERE dedupe_key IS NOT NULL;
  CREATE TABLE IF NOT EXISTS sessions(token_hash TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,expires_at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS audit(id TEXT PRIMARY KEY,action TEXT NOT NULL,detail TEXT,actor TEXT,at TEXT NOT NULL);`);
  const cols = db.prepare("PRAGMA table_info(contributions)").all().map(x=>x.name);
  for (const [c,d] of [["acknowledged_at","TEXT"],["ack_note","TEXT NOT NULL DEFAULT ''"],["deadline_at","TEXT"],["timer_label","TEXT NOT NULL DEFAULT ''"],["reported_at","TEXT"],["report_note","TEXT NOT NULL DEFAULT ''"],["penalty_applied","INTEGER NOT NULL DEFAULT 0"]]) if (!cols.includes(c)) db.exec(`ALTER TABLE contributions ADD COLUMN ${c} ${d}`);
  module.exports = { db, newId };
} else {
  const { Worker } = require("node:worker_threads");
  const sharedBuffer = new SharedArrayBuffer(16 * 1024 * 1024);
  const state = new Int32Array(sharedBuffer);
  const bytes = new Uint8Array(sharedBuffer);
  const HEADER = 8;
  const worker = new Worker(path.join(__dirname, "pg-worker.js"), { workerData: { connectionString: process.env.DATABASE_URL, sharedBuffer } });
  const signalFailure = (message) => {
    const payload = Buffer.from(JSON.stringify({ error: String(message || "Unknown PostgreSQL worker failure") }));
    bytes.set(payload.subarray(0, bytes.length - HEADER), HEADER);
    Atomics.store(state, 1, Math.min(payload.length, bytes.length - HEADER));
    Atomics.store(state, 0, 2);
    Atomics.notify(state, 0);
  };
  worker.on("error", e => { console.error("[postgres] Worker error:", e.stack || e.message); signalFailure(e.message); });
  worker.on("exit", code => { if (code !== 0 && Atomics.load(state, 0) === 0) signalFailure(`PostgreSQL worker exited unexpectedly (code ${code})`); });
  const wait = (timeout = 30000) => {
    const s = Atomics.load(state, 0);
    if (s === 0) Atomics.wait(state, 0, 0, timeout);
    return Atomics.load(state, 0);
  };
  try {
    const status = wait(45000);
    if (status !== 1) {
      const len = Atomics.load(state, 1);
      const detail = len > 0 ? Buffer.from(bytes.slice(HEADER, HEADER + len)).toString() : "No response from PostgreSQL worker within 30 seconds.";
      let message = detail;
      try { message = JSON.parse(detail).error || detail; } catch {}
      throw new Error(`PostgreSQL startup failed: ${message}`);
    }
    let host = "(unparseable DATABASE_URL)";
    try { host = new URL(process.env.DATABASE_URL).hostname; } catch {}
    console.log(`[postgres] Connected to database host: ${host}`);
  } catch(e) { worker.terminate(); throw e; }
  const convert = sql => {
    let i=0; let out=sql.replace(/\?/g,()=>`$${++i}`);
    out=out.replace(/INSERT\s+OR\s+IGNORE\s+INTO/i,"INSERT INTO");
    if (/^\s*INSERT\s+INTO/i.test(out) && /INSERT\s+OR\s+IGNORE/i.test(sql)) out += " ON CONFLICT DO NOTHING";
    out=out.replace(/MAX\(1\.0,\s*ROUND\(rating\s*-\s*0\.5,\s*2\)\)/gi,"GREATEST(1.0, ROUND(rating - 0.5, 2))");
    return out;
  };
  const execute = (sql, params) => {
    Atomics.store(state,0,0); Atomics.store(state,1,0);
    worker.postMessage({type:"query",sql:convert(sql),params});
    const status=wait(); const len=Atomics.load(state,1); const data=Buffer.from(new Uint8Array(sharedBuffer,8,len)).toString();
    const result=JSON.parse(data || "{}");
    if(status!==1) { const e=new Error(result.error || "PostgreSQL query failed"); e.code=result.code; throw e; }
    return result;
  };
  const db = { prepare(sql) { return {
    get(...params) { return execute(sql,params).rows[0]; },
    all(...params) { return execute(sql,params).rows; },
    run(...params) { const r=execute(sql,params); return { changes:r.rowCount || 0, lastInsertRowid:undefined }; }
  }; }, close() { worker.postMessage({type:"close"}); } };
  module.exports = { db, newId };
}
