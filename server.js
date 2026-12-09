"use strict";
const http = require("node:http"), fs = require("node:fs"), path = require("node:path"), crypto = require("node:crypto");
const { promisify } = require("node:util");
const cfg = require("./config");
const { db, newId } = require("./db");
const scrypt = promisify(crypto.scrypt);

const PUBLIC = path.join(__dirname, "public");
const CATEGORIES = ["IT & Connectivity","Classrooms & Labs","Library","Hostel","Facilities & Maintenance","Academic Services","Accessibility","Safety & Wellbeing","Other"];
const IMPACT = ["Low","Medium","High"], URGENCY = ["Normal","Soon","Urgent"];
const AVAIL = ["Not specified","1–3 hours/week","4–6 hours/week","7–10 hours/week","10+ hours/week"];
// allowed admin status transitions
const FLOW = { pending: ["approved","rejected"], approved: ["in_progress","rejected"], in_progress: ["resolved"], resolved: [], rejected: [] };

class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
const bad = m => new HttpError(400, m);
const today = () => new Date().toISOString().slice(0, 10);
const now = () => new Date().toISOString();
const str = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");

/* ---------- passwords & sessions ---------- */
async function hash(secret) {
  const salt = crypto.randomBytes(16);
  return salt.toString("hex") + "$" + (await scrypt(secret, salt, 64)).toString("hex");
}
async function verify(secret, stored) {
  const [s, h] = String(stored || "$").split("$");
  const calc = await scrypt(String(secret), Buffer.from(s || "00", "hex"), 64);
  const want = Buffer.from(h || "", "hex");
  return want.length === calc.length && crypto.timingSafeEqual(calc, want);
}
const DUMMY = "00$" + "00".repeat(64); // keeps timing similar when the account doesn't exist
const sha = t => crypto.createHash("sha256").update(t).digest("hex");

function startSession(res, userId) {
  const token = crypto.randomBytes(32).toString("base64url");
  db.prepare("INSERT INTO sessions VALUES(?,?,?)").run(sha(token), userId, Date.now() + cfg.sessionMs);
  setCookie(res, token, cfg.sessionMs / 1000);
}
function setCookie(res, value, maxAge) {
  res.setHeader("Set-Cookie", `cc_sid=${value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${Math.floor(maxAge)}${cfg.cookieSecure ? "; Secure" : ""}`);
}
function cookies(req) {
  return Object.fromEntries((req.headers.cookie || "").split(";").map(c => c.trim().split(/=(.*)/s).slice(0, 2)).filter(p => p[0]));
}
function sessionUser(req) {
  const t = cookies(req).cc_sid; if (!t) return null;
  const row = db.prepare("SELECT u.*, s.expires_at FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=?").get(sha(t));
  if (!row) return null;
  if (row.expires_at < Date.now()) { db.prepare("DELETE FROM sessions WHERE token_hash=?").run(sha(t)); return null; }
  return row;
}

const parseSkills = (raw, max = 15) => [...new Set((Array.isArray(raw) ? raw : String(raw || "").split(",")).map(s => str(s, 50)).filter(Boolean))].slice(0, max);

/* ---------- serializers ---------- */
const userOut = u => u.role === "admin"
  ? { id: u.id, name: u.is_guest ? u.name : "", department: "", studentId: u.student_id, staffId: u.student_id, email: "", role: u.role, year: "", createdAt: u.created_at, isGuest: !!u.is_guest }
  : { id: u.id, name: u.name, department: u.department, studentId: u.student_id, email: u.email || "", role: u.role, year: u.year, rating: Number(u.rating ?? 5), missedDeadlines: Number(u.missed_deadlines ?? 0), createdAt: u.created_at, isGuest: !!u.is_guest };
const issueOut = (i, viewer) => ({
  id: i.id, title: i.title, category: i.category, location: i.location, impact: i.impact, urgency: i.urgency,
  description: i.description, skills: JSON.parse(i.skills || "[]"), anonymous: !!i.anonymous, status: i.status, createdAt: i.created_at, updatedAt: i.updated_at,
  interestCount: i.interest_count,
  contributionCount: i.contribution_count || 0,
  pendingContributionCount: i.pending_contribution_count || 0,
  acceptedContributionCount: i.accepted_contribution_count || 0,
  // students never receive the reporter id of someone else's anonymous report
  ownerId: viewer.role === "admin" || i.owner_id === viewer.id || !i.anonymous ? i.owner_id : "",
});
const talentOut = t => ({ id: t.id, userId: t.user_id, headline: t.headline, bio: t.bio, skills: JSON.parse(t.skills || "[]"), availability: t.availability, portfolio: t.portfolio, updatedAt: t.updated_at });
const contributionOut = c => ({
  id: c.id, issueId: c.issue_id, userId: c.user_id, skills: JSON.parse(c.skills || "[]"),
  availability: c.availability, message: c.message, status: c.status, createdAt: c.created_at, reviewedAt: c.reviewed_at,
  acknowledgedAt: c.acknowledged_at || null, ackNote: c.ack_note || "",
  deadlineAt: c.deadline_at || null, timerLabel: c.timer_label || "",
  reportedAt: c.reported_at || null, reportNote: c.report_note || "",
  penaltyApplied: !!c.penalty_applied,
});
const notificationOut = n => ({
  id: n.id, kind: n.kind, title: n.title, message: n.message,
  issueId: n.issue_id || "", contributionId: n.contribution_id || "",
  readAt: n.read_at || null, createdAt: n.created_at,
});
const ISSUE_SQL = `SELECT i.*,
  (SELECT COUNT(*) FROM interests x WHERE x.issue_id=i.id) AS interest_count,
  (SELECT COUNT(*) FROM contributions c WHERE c.issue_id=i.id) AS contribution_count,
  (SELECT COUNT(*) FROM contributions c WHERE c.issue_id=i.id AND c.status='pending') AS pending_contribution_count,
  (SELECT COUNT(*) FROM contributions c WHERE c.issue_id=i.id AND c.status='accepted') AS accepted_contribution_count
  FROM issues i`;

function audit(action, detail, actor) {
  const actorLabel = actor?.name || (actor?.student_id ? `Staff ${actor.student_id}` : "System");
  db.prepare("INSERT INTO audit VALUES(?,?,?,?,?)").run(newId("LOG"), action, detail, actorLabel, now());
}

function notify(userId, kind, title, message, { issueId = null, contributionId = null, dedupeKey = null } = {}) {
  if (dedupeKey) {
    db.prepare("INSERT OR IGNORE INTO notifications(id,user_id,kind,title,message,issue_id,contribution_id,dedupe_key,created_at) VALUES(?,?,?,?,?,?,?,?,?)")
      .run(newId("NTF"), userId, kind, title, message, issueId, contributionId, dedupeKey, now());
    return;
  }
  db.prepare("INSERT INTO notifications(id,user_id,kind,title,message,issue_id,contribution_id,dedupe_key,created_at) VALUES(?,?,?,?,?,?,?,NULL,?)")
    .run(newId("NTF"), userId, kind, title, message, issueId, contributionId, now());
}

function enforceDeadlinesAndAlerts(scope) {
  const active = db.prepare(`
    SELECT c.id, c.issue_id, c.user_id, c.deadline_at, i.title AS issue_title, u.name, u.student_id
    FROM contributions c
    JOIN issues i ON i.id = c.issue_id
    JOIN users u ON u.id = c.user_id
    WHERE i.scope = ? AND c.status = 'accepted' AND c.acknowledged_at IS NOT NULL
      AND c.deadline_at IS NOT NULL AND c.reported_at IS NULL AND c.penalty_applied = 0
  `).all(scope);
  const ts = Date.now();
  for (const row of active) {
    const due = Date.parse(row.deadline_at);
    if (!Number.isFinite(due)) continue;
    const rem = due - ts;
    if (rem <= 0) {
      const res = db.prepare("UPDATE contributions SET penalty_applied=1 WHERE id=? AND penalty_applied=0").run(row.id);
      if (res.changes === 1) {
        db.prepare("UPDATE users SET rating = MAX(1.0, ROUND(rating - 0.5, 2)), missed_deadlines = missed_deadlines + 1 WHERE id=?").run(row.user_id);
        const updated = db.prepare("SELECT rating, name, student_id FROM users WHERE id=?").get(row.user_id);
        const newRating = Number(updated?.rating ?? 4.5);
        audit("contribution_overdue_penalty", `${row.issue_id}: missed timeline -> rating ${newRating.toFixed(1)}`, updated);
        notify(
          row.user_id,
          "danger",
          "Timeline missed — rating dropped",
          `You did not report to admin before your deadline for "${row.issue_title}". Your rating dropped to ${newRating.toFixed(1)} and you will be placed lower in skill searches.`,
          { issueId: row.issue_id, contributionId: row.id, dedupeKey: `penalty:${row.id}:${row.deadline_at}` }
        );
      }
    } else if (rem <= 15 * 60 * 1000) {
      const mins = Math.max(1, Math.ceil(rem / 60000));
      notify(
        row.user_id,
        "warning",
        "Final 15-minute deadline alert",
        `Only ${mins} minute${mins === 1 ? "" : "s"} remaining to report to admin for "${row.issue_title}". Submit your report before the timer expires to avoid a rating drop!`,
        { issueId: row.issue_id, contributionId: row.id, dedupeKey: `warn15:${row.id}:${row.deadline_at}` }
      );
    }
  }
}

/* ---------- rate limiting (auth endpoints) ---------- */
const hits = new Map();
function limit(ip, max = 15, windowMs = 10 * 60 * 1000) {
  const t = Date.now(), arr = (hits.get(ip) || []).filter(x => t - x < windowMs);
  arr.push(t); hits.set(ip, arr);
  if (arr.length > max) throw new HttpError(429, "Too many attempts. Please wait a few minutes and try again.");
}
setInterval(() => { const t = Date.now(); for (const [k, v] of hits) if (!v.some(x => t - x < 6e5)) hits.delete(k); }, 6e5).unref();

/* ---------- routes ---------- */
const routes = [];
const route = (method, p, handler, auth = "user") => routes.push({ method, re: new RegExp("^" + p.replace(/:(\w+)/g, "(?<$1>[^/]+)") + "$"), handler, auth });
const send = (res, status, data) => { const b = JSON.stringify(data); res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Content-Length": Buffer.byteLength(b), "Cache-Control": "no-store" }); res.end(b); };

route("GET", "/api/config", () => ({ allowGuest: cfg.allowGuest, inviteHint: cfg.inviteHint }), "none");
route("GET", "/api/me", ({ user }) => ({ user: user ? userOut(user) : null }), "none");

route("POST", "/api/auth/signup", async ({ body, res, ip }) => {
  limit("signup:" + ip);
  const role = body.role === "admin" ? "admin" : "student";
  const password = String(body.password || ""), recovery = String(body.recovery || "");
  if (password.length < 8 || password.length > 200) throw bad("Password must contain at least 8 characters.");
  if (password !== String(body.confirm ?? password)) throw bad("Passwords do not match.");
  if (recovery.length < 4) throw bad("Recovery phrase must have at least 4 characters.");
  const id = newId(role.toUpperCase());
  if (role === "admin") {
    const staffId = str(body.staffId ?? body.studentId, 40);
    if (!staffId) throw bad("Enter your Staff ID.");
    const a = Buffer.from(String(body.invite || "")), b = Buffer.from(cfg.adminInvite);
    if (!cfg.adminInvite || a.length !== b.length || !crypto.timingSafeEqual(a, b)) throw bad("The admin invite code is incorrect.");
    if (db.prepare("SELECT 1 FROM users WHERE student_id=? AND role='admin' AND scope='live'").get(staffId))
      throw bad("An admin account with this Staff ID already exists.");
    db.prepare("INSERT INTO users(id,role,name,department,student_id,email,password_hash,recovery_hash,created_at) VALUES(?,?,?,?,?,?,?,?,?)")
      .run(id, "admin", "", "", staffId, null, await hash(password), await hash(recovery), now());
    const u = db.prepare("SELECT * FROM users WHERE id=?").get(id);
    audit("account_created", `admin account created: ${staffId}`, u);
    startSession(res, id);
    return { user: userOut(u) };
  }
  const name = str(body.name, 70), department = str(body.department, 90), studentId = str(body.studentId, 40);
  const email = str(body.email, 150).toLowerCase();
  if (!name || !department || !studentId) throw bad("Complete all required fields.");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw bad("Enter a valid email address.");
  if (db.prepare("SELECT 1 FROM users WHERE email=? AND role='student' AND scope='live'").get(email))
    throw bad("A student account with this email already exists.");
  db.prepare("INSERT INTO users(id,role,name,department,student_id,email,password_hash,recovery_hash,created_at) VALUES(?,?,?,?,?,?,?,?,?)")
    .run(id, "student", name, department, studentId, email, await hash(password), await hash(recovery), now());
  const u = db.prepare("SELECT * FROM users WHERE id=?").get(id);
  audit("account_created", `student account created: ${email}`, u);
  startSession(res, id);
  return { user: userOut(u) };
}, "none");

route("POST", "/api/auth/login", async ({ body, res, ip }) => {
  limit("login:" + ip);
  const role = body.role === "admin" ? "admin" : "student";
  if (role === "admin") {
    const staffId = str(body.staffId ?? body.studentId, 40);
    const u = staffId ? db.prepare("SELECT * FROM users WHERE student_id=? AND role='admin' AND scope='live'").get(staffId) : null;
    const ok = await verify(body.password, u?.password_hash || DUMMY);
    console.log(`[auth-check] role=admin accountFound=${!!u} passwordMatched=${!!u && ok}`);
    if (!u || !ok) throw new HttpError(401, "Staff ID or password is incorrect for this account type.");
    startSession(res, u.id);
    return { user: userOut(u) };
  }
  const email = str(body.email, 150).toLowerCase();
  const u = db.prepare("SELECT * FROM users WHERE email=? AND role='student' AND scope='live'").get(email);
  const ok = await verify(body.password, u?.password_hash || DUMMY);
  console.log(`[auth-check] role=student accountFound=${!!u} passwordMatched=${!!u && ok}`);
  if (!u || !ok) throw new HttpError(401, "Email or password is incorrect for this account type.");
  startSession(res, u.id);
  return { user: userOut(u) };
}, "none");

route("POST", "/api/auth/recover", async ({ body, ip }) => {
  limit("recover:" + ip, 8);
  const role = body.role === "admin" ? "admin" : "student";
  const staffId = str(body.staffId ?? body.studentId, 40), email = str(body.email, 150).toLowerCase();
  const u = role === "admin"
    ? (staffId ? db.prepare("SELECT * FROM users WHERE student_id=? AND role='admin' AND scope='live'").get(staffId) : null)
    : db.prepare("SELECT * FROM users WHERE email=? AND role='student' AND scope='live'").get(email);
  const ok = await verify(body.recovery, u?.recovery_hash || DUMMY);
  if (!u || !ok) throw new HttpError(401, role === "admin" ? "Staff ID or recovery phrase does not match this account." : "Email or recovery phrase does not match this account.");
  const pw = String(body.password || "");
  if (pw.length < 8 || pw.length > 200) throw bad("Password must contain at least 8 characters.");
  db.prepare("UPDATE users SET password_hash=? WHERE id=?").run(await hash(pw), u.id);
  db.prepare("DELETE FROM sessions WHERE user_id=?").run(u.id); // sign out everywhere
  audit("password_reset", role === "admin" ? staffId : email, u);
  return { ok: true };
}, "none");

// Demo-only guests: isolated 'demo' scope so they can never see or change real records.
route("POST", "/api/auth/guest", async ({ body, res }) => {
  if (!cfg.allowGuest) throw new HttpError(403, "Guest access is disabled.");
  const role = body.role === "admin" ? "admin" : "student", id = `GUEST-${role.toUpperCase()}`;
  if (!db.prepare("SELECT 1 FROM users WHERE id=?").get(id)) {
    const junk = await hash(crypto.randomBytes(24).toString("hex"));
    db.prepare("INSERT INTO users(id,role,name,department,student_id,email,year,password_hash,recovery_hash,scope,is_guest,created_at) VALUES(?,?,?,?,?,?,?,?,?, 'demo',1,?)")
      .run(id, role, role === "admin" ? "Guest Administrator" : "Guest Student", role === "admin" ? "" : "Demo Department",
        role === "admin" ? "DEMO-ADMIN" : "DEMO-STUDENT", role === "admin" ? null : `guest-${role}@campusconnect.local`, role === "admin" ? "" : "Demo account", junk, junk, now());
  }
  startSession(res, id);
  return { user: userOut(db.prepare("SELECT * FROM users WHERE id=?").get(id)) };
}, "none");

route("POST", "/api/auth/logout", ({ req, res }) => {
  const t = cookies(req).cc_sid; if (t) db.prepare("DELETE FROM sessions WHERE token_hash=?").run(sha(t));
  setCookie(res, "", 0); return { ok: true };
}, "none");

// Everything the UI needs, filtered to what this role is allowed to see.
route("GET", "/api/bootstrap", ({ user }) => {
  const sc = user.scope;
  enforceDeadlinesAndAlerts(sc);
  const notifications = db.prepare("SELECT * FROM notifications WHERE user_id=? ORDER BY created_at DESC LIMIT 50").all(user.id).map(notificationOut);
  if (user.role === "admin") {
    return {
      users: db.prepare("SELECT * FROM users WHERE scope=?").all(sc).map(userOut),
      issues: db.prepare(ISSUE_SQL + " WHERE i.scope=?").all(sc).map(i => issueOut(i, user)),
      talents: db.prepare("SELECT t.* FROM talents t JOIN users u ON u.id=t.user_id WHERE u.scope=?").all(sc).map(talentOut),
      interests: db.prepare("SELECT x.id, x.issue_id AS issueId, x.user_id AS userId, x.created_at AS createdAt FROM interests x JOIN issues i ON i.id=x.issue_id WHERE i.scope=?").all(sc),
      contributions: db.prepare("SELECT c.* FROM contributions c JOIN issues i ON i.id=c.issue_id WHERE i.scope=?").all(sc).map(contributionOut),
      notifications,
    };
  }
  const issues = db.prepare(ISSUE_SQL + " WHERE i.scope=? AND (i.status!='rejected' OR i.owner_id=?)").all(sc, user.id).map(i => issueOut(i, user));
  const contributions = db.prepare("SELECT c.* FROM contributions c JOIN issues i ON i.id=c.issue_id WHERE i.scope=? AND (c.user_id=? OR c.status='accepted')").all(sc, user.id).map(contributionOut);
  const stubIds = [...new Set([
    ...issues.map(i => i.ownerId),
    ...contributions.filter(c => c.status === "accepted").map(c => c.userId),
  ].filter(id => id && id !== user.id))];
  const stubs = stubIds.length ? db.prepare(`SELECT id,name,department,role,rating,missed_deadlines FROM users WHERE id IN (${stubIds.map(() => "?").join(",")})`).all(...stubIds)
    .map(u => ({ id: u.id, name: u.name, department: u.department, role: u.role, rating: Number(u.rating ?? 5), missedDeadlines: Number(u.missed_deadlines ?? 0) })) : [];
  const t = db.prepare("SELECT * FROM talents WHERE user_id=?").get(user.id);
  const freshMe = db.prepare("SELECT * FROM users WHERE id=?").get(user.id) || user;
  return {
    users: [userOut(freshMe), ...stubs], issues, talents: t ? [talentOut(t)] : [],
    interests: db.prepare("SELECT id, issue_id AS issueId, user_id AS userId, created_at AS createdAt FROM interests WHERE user_id=?").all(user.id),
    contributions, notifications,
  };
});

function issueFields(b) {
  const f = {
    title: str(b.title, 120), category: str(b.category, 60), location: str(b.location, 150),
    impact: str(b.impact, 10), urgency: str(b.urgency, 10), description: str(b.description, 2000),
    skills: parseSkills(b.skills, 15), anonymous: b.anonymous ? 1 : 0,
  };
  if (!f.title || !f.location) throw bad("Add a title and a location.");
  if (f.description.length < 12) throw bad("Description must be at least 12 characters.");
  if (!CATEGORIES.includes(f.category)) throw bad("Choose a valid category.");
  if (!IMPACT.includes(f.impact) || !URGENCY.includes(f.urgency)) throw bad("Choose valid impact and urgency values.");
  return f;
}
const requireRole = (u, role) => { if (u.role !== role) throw new HttpError(403, `Only ${role === "admin" ? "admins" : "students"} can do this.`); };
const findIssue = (id, user) => { const i = db.prepare("SELECT * FROM issues WHERE id=? AND scope=?").get(id, user.scope); if (!i) throw new HttpError(404, "Issue not found."); return i; };

route("POST", "/api/issues", ({ user, body }) => {
  requireRole(user, "student");
  const f = issueFields(body), id = newId("CC");
  db.prepare("INSERT INTO issues(id,owner_id,title,category,location,impact,urgency,description,skills,anonymous,scope,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)")
    .run(id, user.id, f.title, f.category, f.location, f.impact, f.urgency, f.description, JSON.stringify(f.skills), f.anonymous, user.scope, today());
  audit("issue_submitted", `${id}: ${f.title}`, user);
  return { id };
});
route("PUT", "/api/issues/:id", ({ user, body, params }) => {
  const i = findIssue(params.id, user);
  if (i.owner_id !== user.id) throw new HttpError(403, "You can only edit your own reports.");
  if (i.status !== "pending") throw bad("Only pending reports can be edited.");
  const f = issueFields(body);
  db.prepare("UPDATE issues SET title=?,category=?,location=?,impact=?,urgency=?,description=?,skills=?,anonymous=?,updated_at=? WHERE id=?")
    .run(f.title, f.category, f.location, f.impact, f.urgency, f.description, JSON.stringify(f.skills), f.anonymous, today(), i.id);
  audit("issue_updated", i.id, user); return { ok: true };
});
route("PUT", "/api/issues/:id/skills", ({ user, body, params }) => {
  requireRole(user, "admin");
  const i = findIssue(params.id, user);
  const skills = parseSkills(body.skills, 15);
  db.prepare("UPDATE issues SET skills=?, updated_at=? WHERE id=?").run(JSON.stringify(skills), today(), i.id);
  audit("issue_skills_updated", `${i.id}: ${skills.join(", ") || "none"}`, user);
  return { ok: true, skills };
});
route("POST", "/api/issues/:id/status", ({ user, body, params }) => {
  requireRole(user, "admin");
  const i = findIssue(params.id, user), next = String(body.status);
  if (!(FLOW[i.status] || []).includes(next)) throw bad(`Cannot move an issue from ${i.status} to ${next}.`);
  db.prepare("UPDATE issues SET status=?, reviewed_at=?, reviewed_by=? WHERE id=?").run(next, now(), user.id, i.id);
  audit("issue_status_changed", `${i.id}: ${i.status} → ${next}`, user); return { ok: true };
});
route("POST", "/api/issues/:id/interest", ({ user, params }) => {
  requireRole(user, "student");
  const i = findIssue(params.id, user);
  if (i.owner_id === user.id) throw bad("You cannot register interest in your own issue.");
  if (i.status !== "approved") throw bad("You can show interest after the issue is approved.");
  db.prepare("INSERT OR IGNORE INTO interests VALUES(?,?,?,?)").run(newId("INT"), i.id, user.id, today());
  audit("interest_registered", i.id, user); return { ok: true };
});
route("DELETE", "/api/issues/:id/interest", ({ user, params }) => {
  requireRole(user, "student");
  db.prepare("DELETE FROM interests WHERE issue_id=? AND user_id=?").run(findIssue(params.id, user).id, user.id);
  return { ok: true };
});
route("POST", "/api/issues/:id/contributions", ({ user, body, params }) => {
  requireRole(user, "student");
  const i = findIssue(params.id, user);
  if (i.owner_id === user.id) throw bad("You cannot send a contribution request to your own issue.");
  if (!["approved", "in_progress"].includes(i.status)) throw bad("You can request to contribute after the issue is approved and published.");
  const message = str(body.message, 1000);
  if (message.length < 5) throw bad("Describe how you can contribute (at least 5 characters).");
  const skills = parseSkills(body.skills, 15);
  const availability = AVAIL.includes(body.availability) ? body.availability : "Not specified";
  const existing = db.prepare("SELECT * FROM contributions WHERE issue_id=? AND user_id=?").get(i.id, user.id);
  if (existing) {
    if (existing.status !== "rejected") throw bad("You have already sent a contribution request for this issue.");
    db.prepare("UPDATE contributions SET skills=?, availability=?, message=?, status='pending', created_at=?, reviewed_at=NULL, reviewed_by=NULL, acknowledged_at=NULL, ack_note='', deadline_at=NULL, timer_label='', reported_at=NULL, report_note='', penalty_applied=0 WHERE id=?")
      .run(JSON.stringify(skills), availability, message, now(), existing.id);
    audit("contribution_requested", i.id, user);
    notify(user.id, "info", "Contribution request sent", `You applied to contribute to "${i.title}". Once accepted by an admin, send your readiness acknowledgment, set your timeline/timer, and report before the deadline.`, { issueId: i.id, contributionId: existing.id });
    return { id: existing.id };
  }
  const id = newId("CON");
  db.prepare("INSERT INTO contributions(id,issue_id,user_id,skills,availability,message,status,created_at) VALUES(?,?,?,?,?,?, 'pending',?)")
    .run(id, i.id, user.id, JSON.stringify(skills), availability, message, now());
  audit("contribution_requested", i.id, user);
  notify(user.id, "info", "Contribution request sent", `You applied to contribute to "${i.title}". Once accepted by an admin, send your readiness acknowledgment, set your timeline/timer, and report before the deadline.`, { issueId: i.id, contributionId: id });
  return { id };
});
route("DELETE", "/api/issues/:id/contributions", ({ user, params }) => {
  requireRole(user, "student");
  const i = findIssue(params.id, user);
  const existing = db.prepare("SELECT * FROM contributions WHERE issue_id=? AND user_id=?").get(i.id, user.id);
  if (!existing) return { ok: true };
  if (existing.status === "accepted") throw bad("Accepted contribution requests cannot be withdrawn.");
  db.prepare("DELETE FROM contributions WHERE id=?").run(existing.id);
  audit("contribution_withdrawn", i.id, user);
  return { ok: true };
});
route("POST", "/api/contributions/:id/status", ({ user, body, params }) => {
  requireRole(user, "admin");
  const c = db.prepare("SELECT c.*, i.title AS issue_title FROM contributions c JOIN issues i ON i.id=c.issue_id WHERE c.id=? AND i.scope=?").get(params.id, user.scope);
  if (!c) throw new HttpError(404, "Contribution request not found.");
  const next = String(body.status || "");
  if (!["accepted", "rejected"].includes(next)) throw bad("Choose accepted or rejected.");
  if (next === "accepted") {
    db.prepare("UPDATE contributions SET status='accepted', reviewed_at=?, reviewed_by=?, acknowledged_at=NULL, ack_note='', deadline_at=NULL, timer_label='', reported_at=NULL, report_note='', penalty_applied=0 WHERE id=?").run(now(), user.id, c.id);
    notify(c.user_id, "success", "Contribution request accepted!", `Your request for "${c.issue_title}" was accepted. Open My contributions to send your readiness acknowledgment and set your timeline/timer.`, { issueId: c.issue_id, contributionId: c.id });
  } else {
    db.prepare("UPDATE contributions SET status='rejected', reviewed_at=?, reviewed_by=? WHERE id=?").run(now(), user.id, c.id);
    notify(c.user_id, "info", "Contribution request declined", `Your contribution request for "${c.issue_title}" was declined.`, { issueId: c.issue_id, contributionId: c.id });
  }
  audit("contribution_status_changed", `${c.issue_id}: ${c.status} → ${next}`, user);
  return { ok: true };
});
route("POST", "/api/contributions/:id/acknowledge", ({ user, body, params }) => {
  requireRole(user, "student");
  const c = db.prepare("SELECT c.*, i.title AS issue_title FROM contributions c JOIN issues i ON i.id=c.issue_id WHERE c.id=? AND i.scope=?").get(params.id, user.scope);
  if (!c) throw new HttpError(404, "Contribution request not found.");
  if (c.user_id !== user.id) throw new HttpError(403, "You can only acknowledge your own accepted contribution.");
  if (c.status !== "accepted") throw bad("Only accepted contributions can be acknowledged.");
  if (c.acknowledged_at) throw bad("You already sent your acknowledgment and set your timeline.");
  let dueMs = NaN;
  if (body.minutes !== undefined && body.minutes !== null && body.minutes !== "") {
    const mins = Number(body.minutes);
    if (!Number.isFinite(mins) || mins < 1 || mins > 525600) throw bad("Timer duration must be between 1 minute and 365 days.");
    dueMs = Date.now() + Math.round(mins * 60000);
  } else {
    dueMs = Date.parse(String(body.deadlineAt || ""));
  }
  if (!Number.isFinite(dueMs)) throw bad("Set a valid timeline deadline or timer duration.");
  if (dueMs < Date.now() + 45 * 1000) throw bad("Timeline deadline must be at least 1 minute in the future.");
  if (dueMs > Date.now() + 366 * 864e5) throw bad("Timeline deadline cannot exceed 365 days.");
  const deadlineIso = new Date(dueMs).toISOString();
  const ackNote = str(body.ackNote, 500);
  const timerLabel = str(body.timerLabel, 80) || "Custom timeline";
  db.prepare("UPDATE contributions SET acknowledged_at=?, ack_note=?, deadline_at=?, timer_label=? WHERE id=?")
    .run(now(), ackNote, deadlineIso, timerLabel, c.id);
  audit("contribution_acknowledged", `${c.issue_id}: deadline ${deadlineIso}`, user);
  notify(user.id, "success", "Acknowledgment sent & timer started", `You confirmed readiness for "${c.issue_title}" (${timerLabel}). Report to admin before the timer ends — you will receive a 15-minute warning alert.`, { issueId: c.issue_id, contributionId: c.id });
  return { ok: true, deadlineAt: deadlineIso };
});
route("POST", "/api/contributions/:id/report", ({ user, body, params }) => {
  requireRole(user, "student");
  enforceDeadlinesAndAlerts(user.scope);
  const c = db.prepare("SELECT c.*, i.title AS issue_title FROM contributions c JOIN issues i ON i.id=c.issue_id WHERE c.id=? AND i.scope=?").get(params.id, user.scope);
  if (!c) throw new HttpError(404, "Contribution request not found.");
  if (c.user_id !== user.id) throw new HttpError(403, "You can only report on your own accepted contribution.");
  if (c.status !== "accepted") throw bad("Only accepted contributions can be reported.");
  if (!c.acknowledged_at || !c.deadline_at) throw bad("Send your acknowledgment and set a timeline before reporting.");
  if (c.reported_at) throw bad("You have already submitted your report for this contribution.");
  const reportNote = str(body.reportNote ?? body.message, 1500);
  if (reportNote.length < 5) throw bad("Write a short progress/completion report (at least 5 characters).");
  const reportedAt = now();
  db.prepare("UPDATE contributions SET reported_at=?, report_note=? WHERE id=?").run(reportedAt, reportNote, c.id);
  const onTime = !c.penalty_applied && Date.parse(c.deadline_at) >= Date.parse(reportedAt);
  audit("contribution_reported", `${c.issue_id}: ${onTime ? "on time" : "late"}`, user);
  notify(
    user.id,
    onTime ? "success" : "warning",
    onTime ? "Report sent on time" : "Late report sent",
    onTime
      ? `Your progress report for "${c.issue_title}" was submitted within your timeline. Your rating remains intact!`
      : `Your report for "${c.issue_title}" was sent after the deadline. A missed-deadline penalty had already been applied.`,
    { issueId: c.issue_id, contributionId: c.id }
  );
  return { ok: true, onTime, reportedAt };
});
route("POST", "/api/notifications/read", ({ user, body }) => {
  const t = now();
  if (body.id) db.prepare("UPDATE notifications SET read_at=? WHERE id=? AND user_id=? AND read_at IS NULL").run(t, str(body.id, 80), user.id);
  else db.prepare("UPDATE notifications SET read_at=? WHERE user_id=? AND read_at IS NULL").run(t, user.id);
  return { ok: true };
});

route("PUT", "/api/talent", ({ user, body }) => {
  requireRole(user, "student");
  const skills = [...new Set((Array.isArray(body.skills) ? body.skills : []).map(s => str(s, 60)).filter(Boolean))].slice(0, 30);
  const portfolio = str(body.portfolio, 300);
  if (portfolio && !/^https?:\/\/[^\s]+$/i.test(portfolio)) throw bad("Portfolio URL must start with http:// or https://.");
  const availability = AVAIL.includes(body.availability) ? body.availability : "Not specified";
  const args = [str(body.headline, 100), str(body.bio, 800), JSON.stringify(skills), availability, portfolio, today()];
  if (db.prepare("SELECT 1 FROM talents WHERE user_id=?").get(user.id))
    db.prepare("UPDATE talents SET headline=?,bio=?,skills=?,availability=?,portfolio=?,updated_at=? WHERE user_id=?").run(...args, user.id);
  else db.prepare("INSERT INTO talents(headline,bio,skills,availability,portfolio,updated_at,id,user_id) VALUES(?,?,?,?,?,?,?,?)").run(...args, newId("TAL"), user.id);
  return { ok: true };
});
route("PUT", "/api/profile", ({ user, body }) => {
  if (user.role === "admin") {
    const staffId = str(body.staffId ?? body.studentId, 40);
    if (!staffId) throw bad("Enter your Staff ID.");
    if (db.prepare("SELECT 1 FROM users WHERE student_id=? AND role='admin' AND scope=? AND id!=?").get(staffId, user.scope, user.id))
      throw bad("An admin account with this Staff ID already exists.");
    db.prepare("UPDATE users SET student_id=? WHERE id=?").run(staffId, user.id);
    return { ok: true };
  }
  const name = str(body.name, 70), department = str(body.department, 90), studentId = str(body.studentId, 40);
  if (!name || !department || !studentId) throw bad("Please complete the required fields.");
  db.prepare("UPDATE users SET name=?,department=?,student_id=?,year=? WHERE id=?").run(name, department, studentId, str(body.year, 40), user.id);
  return { ok: true };
});
route("GET", "/api/audit", ({ user }) => { requireRole(user, "admin"); return { audit: db.prepare("SELECT * FROM audit ORDER BY at DESC LIMIT 250").all() }; });

/* ---------- http plumbing ---------- */
const MIME = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".json": "application/json", ".txt": "text/plain; charset=utf-8" };
const SEC = {
  "X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY", "Referrer-Policy": "same-origin",
  "Content-Security-Policy": "default-src 'self'; style-src 'self' https://fonts.googleapis.com 'unsafe-inline'; font-src https://fonts.gstatic.com; img-src 'self' data:; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
};

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on("data", c => { size += c.length; if (size > 100_000) { reject(new HttpError(413, "Request too large.")); req.destroy(); } else chunks.push(c); });
    req.on("end", () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {}); } catch { reject(bad("Invalid JSON.")); } });
    req.on("error", reject);
  });
}

function serveStatic(req, res, pathname) {
  let file = path.normalize(path.join(PUBLIC, pathname === "/" ? "index.html" : decodeURIComponent(pathname)));
  if (!file.startsWith(PUBLIC + path.sep)) { res.writeHead(403); return res.end("Forbidden"); }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404, { "Content-Type": "text/plain" }); return res.end("Not found"); }
    res.writeHead(200, { "Content-Type": MIME[path.extname(file)] || "application/octet-stream", "Cache-Control": "no-cache", ...SEC });
    fs.createReadStream(file).pipe(res);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost"), ip = req.socket.remoteAddress || "?";
  if (!url.pathname.startsWith("/api/")) {
    if (req.method !== "GET" && req.method !== "HEAD") { res.writeHead(405); return res.end(); }
    return serveStatic(req, res, url.pathname);
  }
  try {
    const r = routes.find(r => r.method === req.method && r.re.test(url.pathname));
    if (!r) throw new HttpError(404, "Not found.");
    if (req.method !== "GET") { // CSRF defence: same-origin only + JSON bodies
      const origin = req.headers.origin;
      if (origin && new URL(origin).host !== req.headers.host) throw new HttpError(403, "Cross-origin request blocked.");
    }
    const user = sessionUser(req);
    if (r.auth === "user" && !user) throw new HttpError(401, "Please sign in to continue.");
    const body = ["POST", "PUT"].includes(req.method) ? await readBody(req) : {};
    const out = await r.handler({ req, res, body, user, ip, params: r.re.exec(url.pathname).groups || {} });
    send(res, 200, out ?? { ok: true });
  } catch (e) {
    if (!(e instanceof HttpError)) console.error(e);
    if (!res.headersSent) send(res, e.status || 500, { error: e.status ? e.message : "Something went wrong on the server." });
  }
});

if (require.main === module) {
  db.prepare("DELETE FROM sessions WHERE expires_at<?").run(Date.now());
  if (cfg.prod && !cfg.adminInvite) console.warn("WARNING: ADMIN_INVITE_CODE is not set, so admin sign-up is disabled.");
  // Safe startup diagnostics: counts and storage location only; never log emails, IDs, or password hashes.
  const liveStudents = db.prepare("SELECT COUNT(*) AS n FROM users WHERE role='student' AND scope='live'").get().n;
  const liveAdmins = db.prepare("SELECT COUNT(*) AS n FROM users WHERE role='admin' AND scope='live'").get().n;
  const liveIssues = db.prepare("SELECT COUNT(*) AS n FROM issues WHERE scope='live'").get().n;
  const liveContributions = db.prepare("SELECT COUNT(*) AS n FROM contributions c JOIN issues i ON i.id=c.issue_id WHERE i.scope='live'").get().n;
  console.log(`[database-check] dataDir=${cfg.dataDir} liveStudents=${liveStudents} liveAdmins=${liveAdmins} liveIssues=${liveIssues} liveContributions=${liveContributions}`);
  server.listen(cfg.port, () => console.log(`CampusConnect running on http://localhost:${cfg.port}  (${cfg.prod ? "production" : "development"})`));
}
module.exports = { server };
