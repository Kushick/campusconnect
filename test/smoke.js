"use strict";
// End-to-end smoke test against a throwaway database. Run: npm test
const os = require("node:os"), fs = require("node:fs"), path = require("node:path"), assert = require("node:assert/strict");
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "cc-"));
process.env.NODE_ENV = "development"; process.env.ALLOW_GUEST = "true";
const { server } = require("../server");
const { db: rawDb } = require("../db");

const jar = () => { let c = ""; return async (url, method = "GET", body, base) => {
  const r = await fetch(base + url, { method, headers: { ...(body ? { "Content-Type": "application/json" } : {}), cookie: c }, body: body && JSON.stringify(body) });
  const sc = r.headers.get("set-cookie"); if (sc) c = sc.split(";")[0];
  return { status: r.status, data: await r.json() };
}; };

server.listen(0, async () => {
  const base = `http://127.0.0.1:${server.address().port}`;
    const [S1, S2, A, A2, G] = [jar(), jar(), jar(), jar(), jar()], ok = (n) => console.log("  ✓", n);
    const call = (j) => (u, m, b) => j(u, m, b, base);
    const [s1, s2, adm, adm2, guest] = [call(S1), call(S2), call(A), call(A2), call(G)];
    try {
      let r = await s1("/api/bootstrap"); assert.equal(r.status, 401); ok("API requires sign-in");
      r = await s1("/api/auth/signup", "POST", { role: "student", name: "Ana Rahman", department: "CSE", studentId: "S1", email: "ana@uni.edu", password: "password123", confirm: "password123", recovery: "blue fox" });
      assert.equal(r.status, 200); ok("student signup + session cookie");
      r = await s1("/api/auth/signup", "POST", { role: "student", name: "X", department: "Y", studentId: "Z", email: "ana@uni.edu", password: "password123", recovery: "abcd" }); assert.equal(r.status, 400); ok("duplicate email rejected");
      await s2("/api/auth/signup", "POST", { role: "student", name: "Bo Khan", department: "EEE", studentId: "S2", email: "bo@uni.edu", password: "password123", recovery: "red fox" });
      r = await adm("/api/auth/signup", "POST", { role: "admin", staffId: "A1", password: "password123", recovery: "admin phrase", invite: "wrong" }); assert.equal(r.status, 400); ok("admin signup blocked with bad invite code");
      r = await adm("/api/auth/signup", "POST", { role: "admin", staffId: "A1", password: "password123", recovery: "admin phrase", invite: "CC-ADMIN-SETUP-26" });
      assert.equal(r.status, 200); assert.equal(r.data.user.staffId, "A1"); assert.equal(r.data.user.name, ""); assert.equal(r.data.user.department, ""); assert.equal(r.data.user.email, "");
      ok("admin signup uses only Staff ID + invite code (no name/dept/email)");
      r = await adm2("/api/auth/signup", "POST", { role: "admin", staffId: "A1", password: "password123", recovery: "admin phrase 2", invite: "CC-ADMIN-SETUP-26" });
      assert.equal(r.status, 400); ok("duplicate admin Staff ID rejected");
      r = await adm2("/api/auth/signup", "POST", { role: "admin", staffId: "A2", password: "password123", recovery: "admin phrase 2", invite: "CC-ADMIN-SETUP-26" });
      assert.equal(r.status, 200); ok("multiple admins allowed without email");

      const issue = { title: "Wi-Fi drops in library", category: "Library", location: "Library L2", impact: "Medium", urgency: "Normal", description: "Wi-Fi disconnects every few minutes.", skills: ["JS", "Networking"] };
      r = await s1("/api/issues", "POST", { ...issue, anonymous: true }); assert.equal(r.status, 200); const id = r.data.id; ok("student submits issue with needed skills");
      r = await s1("/api/issues", "POST", { ...issue, category: "Nope" }); assert.equal(r.status, 400); ok("server-side validation");
      r = await s1(`/api/issues/${id}/status`, "POST", { status: "approved" }); assert.equal(r.status, 403); ok("student cannot approve");
      r = await s2("/api/bootstrap"); const seen = r.data.issues.find(i => i.id === id);
      assert.equal(seen.ownerId, ""); assert.deepEqual(seen.skills, ["JS", "Networking"]); ok("anonymous reporter hidden; skills visible");
      assert.equal(r.data.users.filter(u => u.email).length, 1); ok("other students' emails never sent to students");
      r = await s2(`/api/issues/${id}/interest`, "POST"); assert.equal(r.status, 400); ok("no interest before approval");
      r = await s2(`/api/issues/${id}/contributions`, "POST", { message: "I can help debug", skills: ["JS"] }); assert.equal(r.status, 400); ok("no contribution request before approval");
      r = await adm(`/api/issues/${id}/status`, "POST", { status: "resolved" }); assert.equal(r.status, 400); ok("invalid status jump rejected");
      r = await adm(`/api/issues/${id}/status`, "POST", { status: "approved" }); assert.equal(r.status, 200); ok("admin approves & publishes");
      r = await adm(`/api/issues/${id}/skills`, "PUT", { skills: ["JS", "CSS"] }); assert.equal(r.status, 200); ok("admin updates issue skills");
      r = await s1(`/api/issues/${id}`, "PUT", issue); assert.equal(r.status, 400); ok("cannot edit after review");
      r = await s2(`/api/issues/${id}/interest`, "POST"); assert.equal(r.status, 200); ok("student shows interest");
      r = await s1(`/api/issues/${id}/contributions`, "POST", { message: "My own issue", skills: ["JS"] }); assert.equal(r.status, 400); ok("cannot request contribution to own issue");
      r = await s2(`/api/issues/${id}/contributions`, "POST", { message: "I know JS and CSS and can help build the fix.", skills: ["JS", "CSS"], availability: "4–6 hours/week" });
      assert.equal(r.status, 200); const contribId = r.data.id; ok("other student sends contribution request");
      r = await adm(`/api/contributions/${contribId}/status`, "POST", { status: "accepted" }); assert.equal(r.status, 200); ok("admin accepts contribution request");
      r = await s2(`/api/contributions/${contribId}/report`, "POST", { reportNote: "Trying to report before acknowledge" }); assert.equal(r.status, 400); ok("cannot report before acknowledging & setting timer");
      r = await s2(`/api/contributions/${contribId}/acknowledge`, "POST", { minutes: 10, timerLabel: "10 min timer", ackNote: "Ready to start right now" });
      assert.equal(r.status, 200); ok("accepted contributor acknowledges readiness and sets timeline");
      r = await s2("/api/bootstrap");
      assert.ok(r.data.notifications.some(n => n.title.includes("15-minute")), "final 15-minute alert generated");
      assert.ok(r.data.notifications.some(n => n.title.includes("Contribution request sent")), "application alert generated");
      ok("application alert and 15-minute timer alert created");
      r = await s2(`/api/contributions/${contribId}/report`, "POST", { reportNote: "Completed the frontend fix and verified locally." });
      assert.equal(r.status, 200); assert.equal(r.data.onTime, true); ok("contributor reports within timeline on time");

      // Test missed deadline penalty -> rating drop
      r = await s2("/api/issues", "POST", { title: "Campus calendar widget", category: "Academic Services", location: "Portal", impact: "Low", urgency: "Normal", description: "Needs an interactive campus event calendar.", skills: ["JS"] });
      assert.equal(r.status, 200); const id2 = r.data.id;
      await adm(`/api/issues/${id2}/status`, "POST", { status: "approved" });
      r = await s1(`/api/issues/${id2}/contributions`, "POST", { message: "I can build the calendar widget.", skills: ["JS"], availability: "1–3 hours/week" });
      assert.equal(r.status, 200); const contrib2 = r.data.id;
      await adm(`/api/contributions/${contrib2}/status`, "POST", { status: "accepted" });
      await s1(`/api/contributions/${contrib2}/acknowledge`, "POST", { minutes: 30, timerLabel: "30 min timer" });
      rawDb.prepare("UPDATE contributions SET deadline_at=? WHERE id=?").run(new Date(Date.now() - 60000).toISOString(), contrib2);
      r = await s1("/api/bootstrap");
      const s1User = r.data.users.find(u => u.email === "ana@uni.edu");
      assert.equal(s1User.rating, 4.5); assert.equal(s1User.missedDeadlines, 1);
      assert.ok(r.data.notifications.some(n => n.title.includes("rating dropped")));
      ok("missed deadline drops rating and alerts contributor");

      r = await s1("/api/talent", "PUT", { headline: "Ana Dev", bio: "I code JS", skills: ["JS"], availability: "1–3 hours/week" }); assert.equal(r.status, 200);
      r = await s2("/api/talent", "PUT", { headline: "Dev", bio: "I code", skills: ["JS", "JS", "CSS"], availability: "4–6 hours/week", portfolio: "https://github.com/bo" }); assert.equal(r.status, 200);
      r = await s2("/api/talent", "PUT", { skills: [], portfolio: "javascript:alert(1)" }); assert.equal(r.status, 400); ok("talent profile saved; bad URL refused");
      r = await adm("/api/bootstrap");
      const firstIssue = r.data.issues.find(i => i.id === id);
      assert.equal(firstIssue.interestCount, 1); assert.equal(firstIssue.acceptedContributionCount, 1);
      assert.equal(r.data.talents.length, 2); assert.equal(r.data.users.length, 4);
      assert.equal(r.data.contributions.length, 2); assert.equal(r.data.contributions[0].status, "accepted");
      const u1 = r.data.users.find(u => u.email === "ana@uni.edu"), u2 = r.data.users.find(u => u.email === "bo@uni.edu");
      assert.ok(u2.rating > u1.rating, "higher-rated student ranks above penalized student");
      assert.ok(r.data.users.every(u => !("password_hash" in u) && !("passwordHash" in u))); ok("admin sees everything, no hashes leak");
      r = await adm("/api/audit"); assert.ok(r.data.audit.length >= 5); r = await s1("/api/audit"); assert.equal(r.status, 403); ok("audit log is admin-only");

      r = await adm("/api/auth/recover", "POST", { role: "admin", staffId: "A1", recovery: "admin phrase", password: "adminnewpass1" }); assert.equal(r.status, 200);
      r = await adm("/api/auth/login", "POST", { role: "admin", staffId: "A1", password: "adminnewpass1" }); assert.equal(r.status, 200); ok("admin recover & login via Staff ID");
      r = await s1("/api/auth/recover", "POST", { role: "student", email: "ana@uni.edu", recovery: "wrong", password: "newpassword1" }); assert.equal(r.status, 401);
      r = await s1("/api/auth/recover", "POST", { role: "student", email: "ana@uni.edu", recovery: "blue fox", password: "newpassword1" }); assert.equal(r.status, 200);
      r = await s1("/api/bootstrap"); assert.equal(r.status, 401); ok("recovery resets password and signs out old sessions");
      r = await s1("/api/auth/login", "POST", { role: "student", email: "ana@uni.edu", password: "password123" }); assert.equal(r.status, 401);
      r = await s1("/api/auth/login", "POST", { role: "student", email: "ana@uni.edu", password: "newpassword1" }); assert.equal(r.status, 200);
      r = await s1("/api/auth/login", "POST", { role: "admin", staffId: "S1", password: "newpassword1" }); assert.equal(r.status, 401); ok("login works; role separation holds");

      r = await guest("/api/auth/guest", "POST", { role: "admin" }); assert.equal(r.status, 200);
      r = await guest("/api/bootstrap"); assert.equal(r.data.issues.length, 0); ok("guest admin sees only isolated demo data");
      r = await fetch(base + "/api/me", { headers: { cookie: "" } }); assert.equal((await r.json()).user, null);
      r = await fetch(base + "/..%2f..%2fserver.js"); assert.equal(r.status === 200, false); ok("path traversal blocked");
      r = await fetch(base + "/"); assert.equal(r.status, 200); assert.match(await r.text(), /CampusConnect/); ok("frontend served");
      console.log("\nAll checks passed."); process.exit(0);
    } catch (e) { console.error("\nFAILED:", e); process.exit(1); }
});
