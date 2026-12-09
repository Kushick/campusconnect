"use strict";
const fs = require("node:fs"), path = require("node:path");
// tiny .env loader (no dependencies)
try {
  for (const line of fs.readFileSync(path.join(__dirname, ".env"), "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !line.trim().startsWith("#") && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
} catch {}
const e = process.env, prod = e.NODE_ENV === "production";
const DEFAULT_INVITE = "CC-ADMIN-SETUP-26";
module.exports = {
  prod,
  port: Number(e.PORT) || 3000,
  dataDir: path.resolve(__dirname, e.DATA_DIR || "./data"),
  adminInvite: e.ADMIN_INVITE_CODE || (prod ? "" : DEFAULT_INVITE),
  // the code is only ever shown on the signup screen in local development
  inviteHint: !prod && (e.ADMIN_INVITE_CODE || DEFAULT_INVITE) === DEFAULT_INVITE ? DEFAULT_INVITE : "",
  allowGuest: (e.ALLOW_GUEST ?? (prod ? "false" : "true")) === "true",
  cookieSecure: e.COOKIE_SECURE === "true",
  sessionMs: (Number(e.SESSION_DAYS) || 7) * 864e5,
};
