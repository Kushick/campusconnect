/* CampusConnect v1 frontend
   Features: role-specific login/sign-up, local account persistence, student issue/talent
   management, admin review/approval, search, profile editing, dark mode.
   v2: data, authentication and permissions now live on the server (see server.js).
   Only the theme preference is kept in this browser. */
(() => {
  "use strict";
  const THEME_KEY = "campusconnect_v1_theme";
  const $ = (s, root=document) => root.querySelector(s);
  const $$ = (s, root=document) => [...root.querySelectorAll(s)];
  const esc = (v="") => String(v).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const today = () => new Date().toISOString().slice(0,10);
  const id = prefix => `${prefix}-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2,6).toUpperCase()}`;
  const initials = name => String(name||"U").trim().split(/\s+/).slice(0,2).map(x=>x[0]||"").join("").toUpperCase();
  const labels = {pending:"Pending review",approved:"Approved",in_progress:"In progress",resolved:"Resolved",rejected:"Rejected"};
  const categories = ["IT & Connectivity","Classrooms & Labs","Library","Hostel","Facilities & Maintenance","Academic Services","Accessibility","Safety & Wellbeing","Other"];
  const impactOptions = ["Low","Medium","High"];
  const urgencyOptions = ["Normal","Soon","Urgent"];
  const seed = () => ({
    users: [],
    issues: [],
    talents: [],
    interests: [],
    contributions: [],
    notifications: [],
    audit: []
  });
  let db = seed();
  let config = {allowGuest:false,inviteHint:""};
  let currentUser = null;
  let currentView = "dashboard";
  let issueFilter = "all";
  let issueSkillFilter = "all";
  let adminIssueFilter = "pending";
  let allIssueStatusFilter = "all";
  let allIssueSkillFilter = "all";
  let talentQuery = "";
  let talentSkillFilter = "all";
  let talentIssueFilter = "";
  let authMode = "login";
  let authRole = "student";
  let searchText = "";
  const CUSTOM_TIMERS_KEY = "campusconnect_custom_timers";
  const seenAlertKeys = new Set();
  let tickerId = null;
  let syncingOverdue = false;
  const normSkill = s => String(s || "").trim().toLowerCase();
  const hasSkill = (list, target) => {
    const t = normSkill(target);
    return !!t && (list || []).some(s => normSkill(s) === t);
  };
  const studentRating = u => Number(u?.rating ?? 5);
  function sortStudentsByRating(a, b) {
    const diff = studentRating(b) - studentRating(a);
    if (Math.abs(diff) > 1e-6) return diff;
    const missedDiff = (a?.missedDeadlines ?? 0) - (b?.missedDeadlines ?? 0);
    if (missedDiff !== 0) return missedDiff;
    return String(a?.name || "").localeCompare(String(b?.name || ""));
  }
  function ratingPill(u) {
    const r = studentRating(u), missed = Number(u?.missedDeadlines || 0);
    const cls = r < 4.0 ? "pill-rejected" : r < 5.0 ? "pill-review" : "pill-approved";
    return `<span class="pill ${cls}">★ ${r.toFixed(1)}${missed ? ` · ${missed} missed` : ""}</span>`;
  }
  function formatCountdown(deadlineIso) {
    const rem = Date.parse(deadlineIso) - Date.now();
    if (!Number.isFinite(rem)) return { text: "—", cls: "", rem: Infinity };
    if (rem <= 0) return { text: "Overdue", cls: "timer-overdue", rem };
    const totalSec = Math.floor(rem / 1000);
    const d = Math.floor(totalSec / 86400);
    const h = Math.floor((totalSec % 86400) / 3600);
    const m = Math.floor((totalSec % 3600) / 60);
    const s = totalSec % 60;
    const text = d > 0 ? `${d}d ${h}h left` : h > 0 ? `${h}h ${m}m left` : `${m}m ${String(s).padStart(2, "0")}s left`;
    return { text, cls: rem <= 15 * 60 * 1000 ? "timer-urgent" : "", rem };
  }
  function getCustomTimers() {
    try { return JSON.parse(localStorage.getItem(CUSTOM_TIMERS_KEY) || "[]").filter(t => t.userId === currentUser?.id); }
    catch { return []; }
  }
  function saveCustomTimers(list) {
    try {
      const others = JSON.parse(localStorage.getItem(CUSTOM_TIMERS_KEY) || "[]").filter(t => t.userId !== currentUser?.id);
      localStorage.setItem(CUSTOM_TIMERS_KEY, JSON.stringify([...others, ...list]));
    } catch {}
  }
  function allKnownSkills() {
    const map = new Map();
    for (const t of db.talents) for (const s of (t.skills || [])) { const k = normSkill(s); if (k && !map.has(k)) map.set(k, s.trim()); }
    for (const i of db.issues) for (const s of (i.skills || [])) { const k = normSkill(s); if (k && !map.has(k)) map.set(k, s.trim()); }
    return [...map.values()].sort((a, b) => a.localeCompare(b));
  }
  function matchingTalentsForSkills(skills) {
    const wanted = (skills || []).map(normSkill).filter(Boolean);
    if (!wanted.length) return [];
    const students = db.users.filter(u => u.role === "student");
    return db.talents.map(t => {
      const u = students.find(s => s.id === t.userId);
      const matched = (t.skills || []).filter(s => wanted.includes(normSkill(s)));
      return u && matched.length ? { talent: t, user: u, matched } : null;
    }).filter(Boolean).sort((a, b) => sortStudentsByRating(a.user, b.user));
  }
  const adminLabel = u => u?.isGuest ? "Guest Admin" : `Staff ${u?.studentId || u?.staffId || ""}`.trim();
  const adminShort = u => u?.isGuest ? "GA" : (String(u?.studentId || u?.staffId || "AD").replace(/[^a-z0-9]/gi, "").slice(0, 2).toUpperCase() || "AD");

  async function api(url, method="GET", body) {
    let res;
    try { res = await fetch(url, {method, headers: body?{"Content-Type":"application/json"}:{}, body: body?JSON.stringify(body):undefined, credentials:"same-origin"}); }
    catch(e) { throw new Error("Cannot reach the server. Check your connection and try again."); }
    const data = await res.json().catch(()=>null);
    if (data===null) throw new Error("The CampusConnect server is not running here. Run \"npm start\" and open http://localhost:3000.");
    if (res.status===401 && currentUser && !url.startsWith("/api/auth/")) { currentUser=null; db=seed(); renderAuth(); throw new Error("Your session expired. Please sign in again."); }
    if (!res.ok) throw new Error(data.error || "Request failed.");
    return data;
  }
  async function refresh() {
    const data = await api("/api/bootstrap");
    db = {...seed(), ...data};
    const me = db.users.find(u=>u.id===currentUser?.id);
    if (me) currentUser = me;
    for (const n of (db.notifications || [])) {
      if (!n.readAt) {
        const k = `notif:${n.id}`;
        if (!seenAlertKeys.has(k)) {
          seenAlertKeys.add(k);
          toast(`${n.title}: ${n.message}`, n.kind === "danger" ? "error" : n.kind === "warning" ? "warning" : n.kind === "success" ? "success" : "info");
        }
      }
    }
    checkTimers(false);
  }
  function checkTimers(allowRefresh = true) {
    if (!currentUser || isAdmin()) return;
    const nowMs = Date.now();
    let needsRefresh = false;
    // Update live countdown chips on the page
    $$("[data-countdown]").forEach(el => {
      const cd = formatCountdown(el.dataset.countdown);
      el.textContent = cd.text;
      el.classList.remove("timer-urgent", "timer-overdue");
      if (cd.cls) el.classList.add(cd.cls);
    });
    // Check official contribution timelines
    const activeContribs = db.contributions.filter(c => c.userId === currentUser.id && c.status === "accepted" && c.acknowledgedAt && c.deadlineAt && !c.reportedAt);
    for (const c of activeContribs) {
      const rem = Date.parse(c.deadlineAt) - nowMs;
      const issue = db.issues.find(i => i.id === c.issueId);
      if (rem > 0 && rem <= 15 * 60 * 1000) {
        const key = `warn15:${c.id}:${c.deadlineAt}`;
        if (!seenAlertKeys.has(key)) {
          seenAlertKeys.add(key);
          const mins = Math.max(1, Math.ceil(rem / 60000));
          toast(`⏰ Final 15-minute alert: Only ${mins}m left to report on "${issue?.title || c.issueId}"!`, "warning");
          needsRefresh = true;
        }
      } else if (rem <= 0 && !c.penaltyApplied) {
        const key = `overdue:${c.id}:${c.deadlineAt}`;
        if (!seenAlertKeys.has(key)) {
          seenAlertKeys.add(key);
          needsRefresh = true;
        }
      }
    }
    // Check personal timers
    for (const pt of getCustomTimers()) {
      const rem = Date.parse(pt.deadlineAt) - nowMs;
      if (rem > 0 && rem <= 15 * 60 * 1000) {
        const key = `pt15:${pt.id}`;
        if (!seenAlertKeys.has(key)) {
          seenAlertKeys.add(key);
          const mins = Math.max(1, Math.ceil(rem / 60000));
          toast(`⏰ Final 15-minute timer alert: "${pt.label}" has ${mins}m remaining!`, "warning");
          renderPage();
        }
      } else if (rem <= 0) {
        const key = `ptdone:${pt.id}`;
        if (!seenAlertKeys.has(key)) {
          seenAlertKeys.add(key);
          toast(`⏰ Personal timer ended for "${pt.label}"!`, "error");
          renderPage();
        }
      }
    }
    if (allowRefresh && needsRefresh && !syncingOverdue) {
      syncingOverdue = true;
      refresh().then(() => { syncingOverdue = false; renderPage(); }).catch(() => { syncingOverdue = false; });
    }
  }
  function startTicker() {
    if (tickerId) clearInterval(tickerId);
    tickerId = setInterval(() => checkTimers(true), 5000);
  }
  function enter(user, message, type) {
    return (async () => {
      currentUser = user; await refresh();
      startTicker();
      currentView="dashboard"; searchText=""; issueFilter="all"; issueSkillFilter="all"; adminIssueFilter="pending";
      allIssueStatusFilter="all"; allIssueSkillFilter="all"; talentQuery=""; talentSkillFilter="all"; talentIssueFilter="";
      renderShell(); toast(message, type);
    })();
  }
  async function mutate(fn, okMessage, {closeFirst=true, shell=false}={}) {
    try { await fn(); await refresh(); if(closeFirst) closeModal(); shell?renderShell():renderPage(); if(okMessage) toast(okMessage); }
    catch(e) { toast(e.message, "error"); }
  }
  function toast(message, type="success") {
    const el = document.createElement("div");
    el.className = `toast ${type}`; el.textContent = message;
    $("#toastRegion").append(el);
    setTimeout(()=>el.remove(),3500);
  }
  function setTheme(theme) {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem(THEME_KEY,theme);
    const btn=$("#themeToggle");
    if(btn){btn.textContent=theme==="dark"?"☀":"☾";btn.title=theme==="dark"?"Switch to light mode":"Switch to dark mode";}
  }
  function initTheme() { setTheme(localStorage.getItem(THEME_KEY)||"light"); }
  function isAdmin(){return currentUser?.role==="admin";}
  function myIssues(){return db.issues.filter(i=>i.ownerId===currentUser?.id);}
  function myTalent(){return db.talents.find(t=>t.userId===currentUser?.id);}
  function issueStatus(status){return labels[status]||status||"Pending review";}
  function statusPill(status){let cl=status==="approved"||status==="resolved"?"pill-approved":status==="rejected"?"pill-rejected":status==="in_progress"?"pill-progress":"pill-review";return `<span class="pill ${cl}">${esc(issueStatus(status))}</span>`;}
  function categoryIcon(category){return ({"IT & Connectivity":"⌁","Classrooms & Labs":"▦","Library":"▤","Hostel":"⌂","Facilities & Maintenance":"⚙","Academic Services":"▧","Accessibility":"◉","Safety & Wellbeing":"♡","Other":"◇"})[category]||"◇";}
  function formatDate(date){if(!date)return "—";return new Date(date+"T12:00:00").toLocaleDateString(undefined,{day:"numeric",month:"short",year:"numeric"});}
  function formatDateTime(value){if(!value)return "—";return new Date(value).toLocaleString(undefined,{day:"numeric",month:"short",hour:"numeric",minute:"2-digit"});}
  function optionList(items,selected=""){return items.map(x=>`<option value="${esc(x)}" ${x===selected?"selected":""}>${esc(x)}</option>`).join("");}
  function pageHeader(kicker,title,subtitle,button=""){return `<div class="page-header"><div><div class="page-kicker"><span class="kicker-dot"></span>${esc(kicker)}</div><h1>${title}</h1><p class="page-subtitle">${esc(subtitle)}</p></div>${button}</div>`;}
  function emptyState(icon,title,description,button=""){return `<div class="empty-state"><div class="empty-icon">${icon}</div><h3>${esc(title)}</h3><p>${esc(description)}</p>${button}</div>`;}
  function button(label, action, cls="button button-primary", attrs=""){return `<button class="${cls}" data-action="${action}" ${attrs}>${label}</button>`;}
  function navItems(){
    const myContribCount = db.contributions.filter(c=>c.userId===currentUser.id).length;
    const pendingContribs = db.contributions.filter(c=>c.status==="pending").length;
    const student=[
      ["dashboard","▦","Overview"],["issues","▤","Campus issues",db.issues.filter(i=>i.ownerId===currentUser.id).length],
      ["interests","✦","My contributions",myContribCount],["talent","✦","My talent profile"],["profile","◎","Account settings"]
    ];
    const admin=[
      ["dashboard","▦","Admin dashboard"],["review","☷","Issue review",db.issues.filter(i=>i.status==="pending").length + pendingContribs],
      ["talents","◎","Talent directory"],["allissues","▤","All campus issues"],["accounts","♙","Student accounts"],["profile","⚙","Account settings"]
    ];
    return (isAdmin()?admin:student).map(([view,icon,label,count])=>`<button class="nav-item ${currentView===view?"active":""}" data-view="${view}"><span class="nav-icon">${icon}</span><span>${label}</span>${count?`<span class="nav-count">${count}</span>`:""}</button>`).join("");
  }
  function renderShell(){
    $("#authRoot").classList.add("hidden");$("#appRoot").classList.remove("hidden");
    $("#appRoot").classList.toggle("admin-mode", isAdmin());
    $("#sideNav").innerHTML=navItems();
    $("#workspaceCaption").textContent=isAdmin()?"ADMIN WORKSPACE":"STUDENT WORKSPACE";
    $("#sideName").textContent=isAdmin()?adminLabel(currentUser):currentUser.name;
    $("#sideRole").textContent=currentUser.isGuest ? `${isAdmin()?"Admin":"Student"} · Guest demo` : (isAdmin()?"Administrator":`${currentUser.department||"Student"} · Student`);
    $("#sideAvatar").textContent=isAdmin()?adminShort(currentUser):initials(currentUser.name);
    $("#topName").textContent=isAdmin()?(currentUser.isGuest?"Guest Admin":currentUser.studentId):currentUser.name;
    $("#topRole").textContent=currentUser.isGuest ? `${isAdmin()?"Admin":"Student"} · Guest demo` : (isAdmin()?"Administrator":"Student");
    $("#topAvatar").textContent=isAdmin()?adminShort(currentUser):initials(currentUser.name);
    $("#pageCrumb").textContent=({dashboard:isAdmin()?"Admin dashboard":"Overview",issues:"Campus issues",myreports:"My reports",interests:"My contributions",talent:"My talent profile",profile:"Account settings",review:"Issue review",talents:"Talent directory",allissues:"All campus issues",accounts:"Student accounts"})[currentView]||"Workspace";
    $("#globalSearch").value=searchText;
    renderPage();
  }
  function renderAuth(){
    $("#appRoot").classList.add("hidden");$("#authRoot").classList.remove("hidden");
    const signup=authMode==="signup";
    const recover=authMode==="recover";
    const admin=authRole==="admin";
    const title=recover?"Reset your password":signup?"Create your account":`Welcome ${admin?"back, admin":"back"}`;
    const description=recover?"Use the recovery phrase you set when creating your account.":signup?`Join CampusConnect as a ${admin?"university administrator":"student"}.`:`Sign in with your ${admin?"Staff ID":"university email"} to continue.`;
    $("#authRoot").innerHTML=`
    <div class="auth-layout">
      <section class="auth-showcase">
        <a class="auth-brand" href="#"><span class="brand-logo"><span>CC</span></span><span><strong>CampusConnect</strong><small>Campus solutions, together</small></span></a>
        <div class="auth-hero">
          <span class="auth-kicker">✦ UNIVERSITY COMMUNITY PLATFORM</span>
          <h1>Better campus.<br>Built together.</h1>
          <p>Report campus problems, share what you are good at, and help your university turn everyday issues into meaningful solutions.</p>
          <div class="auth-feature-list">
            <div class="auth-feature"><span class="feature-icon">▤</span><span>Report issues and track decisions</span></div>
            <div class="auth-feature"><span class="feature-icon">✦</span><span>Show your skills and interests</span></div>
            <div class="auth-feature"><span class="feature-icon">✓</span><span>Connect campus needs with student talent</span></div>
          </div>
        </div>
        <div class="auth-foot">A connected campus starts with one useful action.</div>
      </section>
      <section class="auth-panel-wrap"><div class="auth-card">
        <div class="auth-card-top"><span class="auth-role-label">${admin?"♙ University admin":"✦ Student account"}</span><button class="icon-btn" id="authThemeToggle" title="Toggle dark mode">${document.documentElement.dataset.theme==="dark"?"☀":"☾"}</button></div>
        <h2>${title}</h2><p class="auth-description">${description}</p>
        <div class="role-switch"><button type="button" data-auth-role="student" class="${!admin?"active":""}">🎓 Student</button><button type="button" data-auth-role="admin" class="${admin?"active":""}">🏛️ Admin</button></div>
        ${!recover?`<div class="auth-tabs"><button class="auth-tab ${authMode==="login"?"active":""}" data-auth-mode="login">Sign in</button><button class="auth-tab ${signup?"active":""}" data-auth-mode="signup">Create account</button></div>`:""}
        <form id="authForm" class="form-stack" novalidate>
          ${recover?`
            ${admin
              ?`<div class="field"><label for="recoverStaffId">Staff ID</label><input id="recoverStaffId" type="text" autocomplete="username" placeholder="Your Staff ID" required maxlength="40"></div>`
              :`<div class="field"><label for="recoverEmail">Account email</label><input id="recoverEmail" type="email" autocomplete="email" placeholder="you@university.edu" required></div>`}
            <div class="field"><label for="recoverSecret">Recovery phrase</label><input id="recoverSecret" type="password" autocomplete="off" placeholder="Your recovery phrase" required></div>
            <div class="field"><label for="recoverPassword">New password</label><input id="recoverPassword" type="password" autocomplete="new-password" minlength="8" placeholder="At least 8 characters" required></div>
            <div class="field"><label for="recoverConfirm">Confirm new password</label><input id="recoverConfirm" type="password" autocomplete="new-password" minlength="8" placeholder="Type it again" required></div>
          `:`
            ${signup && !admin?`
              <div class="field"><label for="authName">Full name</label><input id="authName" name="name" autocomplete="name" placeholder="Your full name" required maxlength="70"></div>
              <div class="form-grid">
                <div class="field"><label for="authDepartment">Department</label><input id="authDepartment" name="department" placeholder="e.g. CSE" required maxlength="90"></div>
                <div class="field"><label for="authStudentId">Student ID</label><input id="authStudentId" name="studentId" placeholder="Student ID" required maxlength="40"></div>
              </div>
            `:""}
            ${admin
              ?`<div class="field"><label for="authStaffId">Staff ID</label><input id="authStaffId" name="staffId" type="text" autocomplete="username" placeholder="Enter your Staff ID" required maxlength="40"></div>`
              :`<div class="field"><label for="authEmail">University email</label><input id="authEmail" name="email" type="email" autocomplete="email" placeholder="you@university.edu" required maxlength="150"></div>`}
            <div class="field"><label for="authPassword">Password</label><div class="password-wrap"><input id="authPassword" name="password" type="password" autocomplete="${signup?"new-password":"current-password"}" minlength="8" placeholder="At least 8 characters" required><button class="password-eye" type="button" data-toggle-password="authPassword" aria-label="Show password">◉</button></div>${signup?'<span class="field-hint">Use at least 8 characters. Your password is stored on the server as a salted hash, never as plain text.</span>':""}</div>
            ${signup?`
              <div class="field"><label for="authConfirm">Confirm password</label><input id="authConfirm" name="confirm" type="password" autocomplete="new-password" minlength="8" placeholder="Enter the same password" required></div>
              <div class="field"><label for="authRecovery">Recovery phrase</label><input id="authRecovery" name="recovery" type="password" autocomplete="off" minlength="4" placeholder="A phrase you can remember" required><span class="field-hint">Needed if you forget your password. Keep it private.</span></div>
              ${admin?`<div class="field"><label for="adminInvite">Admin invite code</label><input id="adminInvite" name="invite" type="password" placeholder="Enter admin invite code" required><span class="field-hint">${config.inviteHint?`Local setup code: <strong>${esc(config.inviteHint)}</strong>`:"Provided by the system owner. Ask your university IT team."}</span></div>`:""}
            `:""}
          `}
          <div class="error-text" id="authError" role="alert"></div>
          <button class="button button-primary auth-submit" type="submit">${recover?"Reset password securely":signup?"Create account":"Sign in to workspace"} <span>→</span></button>
        </form>
        <p class="auth-bottom">${recover?`Remembered it? <button class="text-link" data-auth-mode="login">Back to sign in</button>`:!signup?`Forgot your password? <button class="text-link" data-auth-mode="recover">Reset it</button>`:`Already have an account? <button class="text-link" data-auth-mode="login">Sign in</button>`}</p>
        ${config.allowGuest?`<div class="guest-access">
          <div class="guest-divider"><span>OR TEST WITHOUT SIGNING IN</span></div>
          <button class="button button-secondary guest-button" type="button" data-guest-role="student">🎓 Continue as Guest Student</button>
          <button class="button button-secondary guest-button" type="button" data-guest-role="admin">🏛️ Continue as Guest Admin</button>
          <p>Guest mode is for testing only. Guests work with a separate demo dataset and never touch real records.</p>
        </div>`:""}
        <div class="auth-security-note">🔒 Your account and records are stored on the CampusConnect server and protected by your password.</div>
      </div></section>
    </div>`;
    setTheme(localStorage.getItem(THEME_KEY)||"light");
  }
  async function enterGuest(role) {
    try { const r = await api("/api/auth/guest","POST",{role}); await enter(r.user, `Guest ${role==="admin"?"Admin":"Student"} mode enabled. Use only demo data.`, "info"); }
    catch(e) { toast(e.message,"error"); }
  }

  async function authSubmit(e){
    e.preventDefault();
    const err=$("#authError");err.textContent="";
    const val=id=>$("#"+id)?.value.trim()||"";
    try{
      if(authMode==="recover"){
        const secret=val("recoverSecret"),pass=$("#recoverPassword").value,confirm=$("#recoverConfirm").value;
        if(authRole==="admin"){
          const staffId=val("recoverStaffId");
          if(!staffId||!secret){err.textContent="Enter your Staff ID and recovery phrase.";return;}
          if(pass.length<8){err.textContent="Password must contain at least 8 characters.";return;}
          if(pass!==confirm){err.textContent="The new passwords do not match.";return;}
          await api("/api/auth/recover","POST",{role:"admin",staffId,recovery:secret,password:pass});
          toast("Password updated. Sign in with your Staff ID and new password.");authMode="login";renderAuth();return;
        }
        const email=val("recoverEmail").toLowerCase();
        if(!email||!secret){err.textContent="Enter your email and recovery phrase.";return;}
        if(pass.length<8){err.textContent="Password must contain at least 8 characters.";return;}
        if(pass!==confirm){err.textContent="The new passwords do not match.";return;}
        await api("/api/auth/recover","POST",{role:"student",email,recovery:secret,password:pass});
        toast("Password updated. Sign in with your new password.");authMode="login";renderAuth();return;
      }
      const password=$("#authPassword").value;
      if(authRole==="admin"){
        const staffId=val("authStaffId");
        if(!staffId){err.textContent="Enter your Staff ID.";return;}
        if(authMode==="signup"){
          const confirm=$("#authConfirm").value,recovery=$("#authRecovery").value,invite=val("adminInvite");
          if(password.length<8){err.textContent="Password must contain at least 8 characters.";return;}
          if(password!==confirm){err.textContent="Passwords do not match.";return;}
          if(recovery.length<4){err.textContent="Recovery phrase must have at least 4 characters.";return;}
          if(!invite){err.textContent="Enter the admin invite code.";return;}
          const r=await api("/api/auth/signup","POST",{role:"admin",staffId,password,confirm,recovery,invite});
          await enter(r.user,`Welcome to CampusConnect, ${adminLabel(r.user)}!`);return;
        }
        const r=await api("/api/auth/login","POST",{role:"admin",staffId,password});
        await enter(r.user,`Welcome back, ${adminLabel(r.user)}!`);return;
      }
      const email=val("authEmail").toLowerCase();
      if(!email||!email.includes("@")){err.textContent="Enter a valid email address.";return;}
      if(authMode==="signup"){
        const name=val("authName"),department=val("authDepartment"),studentId=val("authStudentId"),confirm=$("#authConfirm").value,recovery=$("#authRecovery").value;
        if(!name||!department||!studentId){err.textContent="Complete all required fields.";return;}
        if(password.length<8){err.textContent="Password must contain at least 8 characters.";return;}
        if(password!==confirm){err.textContent="Passwords do not match.";return;}
        if(recovery.length<4){err.textContent="Recovery phrase must have at least 4 characters.";return;}
        const r=await api("/api/auth/signup","POST",{role:"student",name,department,studentId,email,password,confirm,recovery});
        await enter(r.user,`Welcome to CampusConnect, ${r.user.name.split(" ")[0]}!`);return;
      }
      const r=await api("/api/auth/login","POST",{role:"student",email,password});
      await enter(r.user,`Welcome back, ${r.user.name.split(" ")[0]}!`);
    }catch(ex){err.textContent=ex.message;}
  }
  function metric(label,value,note,icon){return `<article class="metric-card"><div class="metric-top"><span class="metric-label">${label}</span><span class="metric-icon">${icon}</span></div><div class="metric-value">${value}</div><div class="metric-note">${note}</div></article>`;}
  function contribPill(c){
    const st = typeof c === "string" ? c : c.status;
    if(st==="accepted"){
      if(typeof c === "object"){
        if(c.reportedAt) return `<span class="pill pill-approved">${c.penaltyApplied ? "Reported late" : "✦ Reported on time"}</span>`;
        if(c.penaltyApplied) return `<span class="pill pill-rejected">⚠ Overdue · Rating dropped</span>`;
        if(c.acknowledgedAt) return `<span class="pill pill-progress">◷ Ready · Timeline active</span>`;
        return `<span class="pill pill-review">✦ Accepted · Acknowledge &amp; set timer</span>`;
      }
      return `<span class="pill pill-approved">✦ Accepted contributor</span>`;
    }
    if(st==="rejected")return `<span class="pill pill-rejected">Contribution declined</span>`;
    return `<span class="pill pill-review">◷ Contribution requested</span>`;
  }
  function activeAlertsBanner(){
    if(isAdmin())return "";
    const banners=[];
    const myAccepted=db.contributions.filter(c=>c.userId===currentUser.id&&c.status==="accepted");
    for(const c of myAccepted){
      const issue=db.issues.find(i=>i.id===c.issueId);
      const title=issue?.title||c.issueId;
      if(!c.acknowledgedAt){
        banners.push(`<div class="alert-banner alert-warning"><div><strong>Action required: Confirm readiness &amp; set your timeline</strong><p>You were accepted for "${esc(title)}". Send your acknowledgment and set your timeline/timer now.</p></div><div class="alert-actions">${button("Acknowledge &amp; set timer","ack-contrib","button button-primary button-small",`data-contrib-id="${c.id}" data-id="${c.issueId}"`)}</div></div>`);
      }else if(!c.reportedAt&&c.deadlineAt){
        const cd=formatCountdown(c.deadlineAt);
        if(cd.rem<=0){
          banners.push(`<div class="alert-banner alert-danger"><div><strong>Timeline missed for "${esc(title)}"</strong><p>Your deadline passed without a report. Your rating is now ★ ${studentRating(currentUser).toFixed(1)} and you rank lower in skill searches. You can still submit a late report.</p></div><div class="alert-actions">${button("Submit late report","report-contrib","button button-danger button-small",`data-contrib-id="${c.id}" data-id="${c.issueId}"`)}</div></div>`);
        }else if(cd.rem<=15*60*1000){
          banners.push(`<div class="alert-banner alert-warning"><div><strong>⏰ Final 15-minute alert — "${esc(title)}"</strong><p>Report to admin before your timer ends to avoid a rating drop! <span class="timer-chip ${cd.cls}" data-countdown="${esc(c.deadlineAt)}">${esc(cd.text)}</span></p></div><div class="alert-actions">${button("Report to admin now","report-contrib","button button-primary button-small",`data-contrib-id="${c.id}" data-id="${c.issueId}"`)}</div></div>`);
        }
      }
    }
    for(const pt of getCustomTimers()){
      const cd=formatCountdown(pt.deadlineAt);
      if(cd.rem<=15*60*1000){
        banners.push(`<div class="alert-banner ${cd.rem<=0?"alert-danger":"alert-warning"}"><div><strong>${cd.rem<=0?"⏰ Personal timer ended":"⏰ Final 15-minute personal timer"} — "${esc(pt.label)}"</strong><p><span class="timer-chip ${cd.cls}" data-countdown="${esc(pt.deadlineAt)}">${esc(cd.text)}</span></p></div><div class="alert-actions">${button("Dismiss timer","delete-timer","button button-secondary button-small",`data-timer-id="${esc(pt.id)}"`)}</div></div>`);
      }
    }
    const unread=(db.notifications||[]).filter(n=>!n.readAt).slice(0,3);
    for(const n of unread){
      const cls=n.kind==="danger"?"alert-danger":n.kind==="warning"?"alert-warning":n.kind==="success"?"alert-success":"alert-info";
      banners.push(`<div class="alert-banner ${cls}"><div><strong>${esc(n.title)}</strong><p>${esc(n.message)}</p></div><div class="alert-actions">${n.issueId?button("Open","go-interests","button button-secondary button-small"):""}${button("Dismiss","dismiss-alert","button button-secondary button-small",`data-notif-id="${esc(n.id)}"`)}</div></div>`);
    }
    return banners.length?`<div class="alert-stack">${banners.join("")}</div>`:"";
  }
  function issueCard(issue,adminActions=false){
    const canManage=adminActions&&isAdmin();
    const owner=db.users.find(u=>u.id===issue.ownerId);
    const myContrib=!isAdmin()?db.contributions.find(c=>c.issueId===issue.id&&c.userId===currentUser.id):null;
    const isPublished=["approved","in_progress"].includes(issue.status);
    const canContribute=!isAdmin()&&isPublished&&issue.ownerId!==currentUser.id;
    const skillTags=(issue.skills||[]).length?`<div class="skill-list" style="margin:10px 0 12px">${issue.skills.map(s=>`<span class="skill-tag">${esc(s)}</span>`).join("")}</div>`:"";
    return `<article class="list-row" data-searchable="${esc((issue.title+" "+issue.category+" "+issue.location+" "+issue.description+" "+(issue.skills||[]).join(" ")+" "+(owner?.name||"")).toLowerCase())}">
      <div class="row-icon">${categoryIcon(issue.category)}</div><div class="row-content">
        <div class="row-title-line"><div class="row-title">${esc(issue.title)}</div>${statusPill(issue.status)}</div>
        <div class="row-meta">${esc(issue.id)} · ${esc(issue.category)} · ${formatDate(issue.createdAt)}${isAdmin()?` · Reported by ${esc(owner?.name||"Removed account")}`:""}</div>
        <p class="row-description">${esc(issue.description)}</p>
        ${skillTags}
        <div class="row-footer"><span class="pill ${issue.urgency==="Urgent"?"pill-priority":""}">${esc(issue.urgency)} urgency</span><span class="pill">${esc(issue.impact)} impact</span>${issue.acceptedContributionCount?`<span class="pill pill-approved">✦ ${issue.acceptedContributionCount} contributor${issue.acceptedContributionCount>1?"s":""}</span>`:""}${isAdmin()&&issue.pendingContributionCount?`<span class="pill pill-review">✉ ${issue.pendingContributionCount} contribution request${issue.pendingContributionCount>1?"s":""}</span>`:""}${issue.interestCount?`<span class="pill">♡ ${issue.interestCount} interested</span>`:""}${issue.anonymous&&!isAdmin()?'<span class="pill">Anonymous</span>':""}${myContrib?contribPill(myContrib):""}</div>
        ${canManage?`<div class="row-footer" style="margin-top:13px">${issue.status==="pending"?button("Approve & publish","approve-issue","button button-primary button-small",`data-id="${issue.id}"`):""}${issue.status==="approved"?button("Mark in progress","progress-issue","button button-secondary button-small",`data-id="${issue.id}"`):""}${issue.status==="in_progress"?button("Mark resolved","resolve-issue","button button-primary button-small",`data-id="${issue.id}"`):""}${["pending","approved"].includes(issue.status)?button("Reject","reject-issue","button button-danger button-small",`data-id="${issue.id}"`):""}${button(issue.pendingContributionCount?`Review & match (${issue.pendingContributionCount})`:"Review & match","view-issue","button button-secondary button-small",`data-id="${issue.id}"`)}</div>`:
        `<div class="row-footer" style="margin-top:12px">${canContribute&&!myContrib?button("Request to contribute","contribute-issue","button button-primary button-small",`data-id="${issue.id}"`):""}${canContribute&&myContrib?.status==="pending"?button("Withdraw request","withdraw-contribution","button button-secondary button-small",`data-id="${issue.id}"`):""}${myContrib?.status==="accepted"&&!myContrib.acknowledgedAt?button("Acknowledge &amp; set timer","ack-contrib","button button-primary button-small",`data-contrib-id="${myContrib.id}" data-id="${issue.id}"`):""}${myContrib?.status==="accepted"&&myContrib.acknowledgedAt&&!myContrib.reportedAt?button("Report to admin","report-contrib","button button-primary button-small",`data-contrib-id="${myContrib.id}" data-id="${issue.id}"`):""}${canContribute&&myContrib?.status==="rejected"?button("Request again","contribute-issue","button button-secondary button-small",`data-id="${issue.id}"`):""}${button("View details","view-issue","button button-secondary button-small",`data-id="${issue.id}"`)}${!isAdmin()&&issue.ownerId===currentUser.id&&issue.status==="pending"?button("Edit report","edit-issue","button button-secondary button-small",`data-id="${issue.id}"`):""}</div>`}
      </div></article>`;
  }
  function dashboardPage(){
    if(isAdmin()){
      const pending=db.issues.filter(i=>i.status==="pending").length,approved=db.issues.filter(i=>["approved","in_progress"].includes(i.status)).length,resolved=db.issues.filter(i=>i.status==="resolved").length,students=db.users.filter(u=>u.role==="student").length;
      const pendingContribs=db.contributions.filter(c=>c.status==="pending").length;
      const recent=[...db.issues].sort((a,b)=>b.createdAt.localeCompare(a.createdAt)).slice(0,5);
      return pageHeader("ADMIN CONTROL CENTER","Campus overview","Review reports, publish actionable issues, match student skills, and accept contribution requests.",button("Review pending issues","go-review","button button-primary"))+
      `<section class="stats-grid">${metric("Awaiting review",pending,"Reports needing an admin decision","◷")}${metric("Published / active",approved,"Issues open for student contributions","✓")}${metric("Contribution requests",pendingContribs,"Pending student requests to review","✉")}${metric("Student accounts",students,`${resolved} resolved issues · ${db.talents.length} talent profiles`,"♙")}</section>
      <div class="dashboard-columns"><section class="panel panel-pad"><div class="panel-heading"><div><h2>Latest issue reports</h2><p>Review submissions, tag needed skills, and manage contributor requests.</p></div>${button("All issues →","go-allissues","button button-secondary button-small")}</div>${recent.length?recent.map(i=>issueCard(i,true)).join(""):emptyState("▤","No reports yet","Student issue reports will appear here after they submit them.")}</section>
      <div class="stack"><section class="panel panel-pad"><div class="panel-heading"><div><h2>Admin actions</h2><p>Common tasks in one place.</p></div></div><div class="stack">${button("☷ &nbsp; Review pending issues","go-review","button button-primary")}${button("◎ &nbsp; Filter student talent by skill","go-talents","button button-secondary")}${button("♙ &nbsp; Browse student accounts","go-accounts","button button-secondary")}</div></section>
      <section class="panel panel-pad"><h2>Review workflow</h2><p style="font-size:.85rem;line-height:1.8;margin-bottom:0">1. Read the report and tag needed skills.<br>2. Approve &amp; publish actionable reports.<br>3. Match skilled students or accept contribution requests.<br>4. Move to in progress and mark resolved when completed.</p></section></div></div>`;
    }
    const own=myIssues(),pending=own.filter(i=>i.status==="pending").length,approved=own.filter(i=>["approved","in_progress"].includes(i.status)).length,resolved=own.filter(i=>i.status==="resolved").length;
    const recent=[...own].sort((a,b)=>b.createdAt.localeCompare(a.createdAt)).slice(0,5);
    const openForContrib=db.issues.filter(i=>["approved","in_progress"].includes(i.status)&&i.ownerId!==currentUser.id).sort((a,b)=>b.createdAt.localeCompare(a.createdAt)).slice(0,4);
    const talent=myTalent();
    const myRating=studentRating(currentUser), myMissed=Number(currentUser.missedDeadlines||0);
    return pageHeader("STUDENT WORKSPACE",`Welcome back, ${esc(currentUser.name.split(" ")[0])} ✦`,"Report a campus problem, explore published issues, set task timelines, and report to admins on time.",`${button("⏱ Set my timer","set-timer","button button-secondary")} ${button("＋ Report an issue","new-issue","button button-primary")}`)+
    `<section class="stats-grid">${metric("Contributor rating",`★ ${myRating.toFixed(1)}`,myMissed?`${myMissed} missed deadline${myMissed>1?"s":""} · lower search rank`:"Report on time to keep top rank","★")}${metric("Issues reported",own.length,`${pending} awaiting review · ${approved} active`,"▤")}${metric("My contributions",db.contributions.filter(c=>c.userId===currentUser.id).length,`${db.contributions.filter(c=>c.userId===currentUser.id&&c.status==="accepted").length} accepted tasks`,"✦")}${metric("Resolved",resolved,"Issues marked complete","✓")}</section>
    <div class="dashboard-columns"><div class="stack"><section class="panel panel-pad"><div class="panel-heading"><div><h2>Published issues to contribute to</h2><p>Approved problems from other students where you can send a contribution request.</p></div>${button("Browse all →","go-issues","button button-secondary button-small")}</div>${openForContrib.length?openForContrib.map(i=>issueCard(i)).join(""):emptyState("✦","No open published issues yet","When admins approve issues from other students, you can request to contribute right here.",button("Browse campus issues","go-issues","button button-secondary button-small"))}</section>
    <section class="panel panel-pad"><div class="panel-heading"><div><h2>Your recent reports</h2><p>Track the status of the issues you submitted.</p></div>${button("View all →","go-issues","button button-secondary button-small")}</div>${recent.length?recent.map(i=>issueCard(i)).join(""):emptyState("▤","Your campus reports will appear here","When you report a problem, you can track its review and resolution from this dashboard.",button("Report first issue","new-issue","button button-primary button-small"))}</section></div>
    <div class="stack"><section class="panel panel-pad"><div class="panel-heading"><div><h2>Your talent profile</h2><p>Help admins find the right student for suitable tasks.</p></div></div>${talent?`<div class="row-title">${esc(talent.headline||currentUser.name)}</div><p class="row-description">${esc(talent.bio||"Add a short introduction to your profile.")}</p><div class="skill-list">${talent.skills.map(s=>`<span class="skill-tag">${esc(s)}</span>`).join("")}</div>${button("Update talent profile","go-talent","button button-secondary")}`:emptyState("✦","Add your skills","List your skills and availability so admins can discover your talent.",button("Create talent profile","go-talent","button button-primary button-small"))}</section>
    <section class="panel panel-pad"><div class="panel-heading"><div><h2>Quick actions</h2><p>Keep your campus profile useful and up to date.</p></div></div><div class="stack">${button("✦ &nbsp; My contribution requests","go-interests","button button-secondary")}${button("⏱ &nbsp; Set a personal timer","set-timer","button button-secondary")}${button("✦ &nbsp; Manage my talent","go-talent","button button-secondary")}${button("◎ &nbsp; Edit account details","go-profile","button button-secondary")}</div></section></div></div>`;
  }
  function filterIssuesBySkill(list, selectedSkill){
    if(!selectedSkill||selectedSkill==="all")return list;
    if(selectedSkill==="__mine__"){
      const mySkills=(myTalent()?.skills||[]).map(normSkill);
      if(!mySkills.length)return [];
      return list.filter(i=>(i.skills||[]).some(s=>mySkills.includes(normSkill(s))));
    }
    return list.filter(i=>hasSkill(i.skills,selectedSkill));
  }
  function studentIssuesPage(){
    const issues=[...db.issues].filter(i=>i.status!=="rejected").sort((a,b)=>b.createdAt.localeCompare(a.createdAt));
    const skills=allKnownSkills();
    const mySkills=myTalent()?.skills||[];
    const filtered=filterIssuesBySkill(issues,issueSkillFilter).filter(i=>(issueFilter==="all"||i.status===issueFilter)&&matchesSearch(i));
    return pageHeader("STUDENT WORKSPACE","Campus issues","Explore published reports from your campus, filter by skill, and request to contribute.",button("＋ Report an issue","new-issue","button button-primary"))+
    `<section class="panel panel-pad"><div class="filters">${["all","approved","in_progress","pending","resolved"].map(f=>`<button class="filter-btn ${issueFilter===f?"active":""}" data-issue-filter="${f}">${f==="all"?"All issues":issueStatus(f)}</button>`).join("")}</div>
    <div class="inline-search"><select id="issueSkillFilter" aria-label="Filter issues by skill"><option value="all" ${issueSkillFilter==="all"?"selected":""}>All skills</option>${mySkills.length?`<option value="__mine__" ${issueSkillFilter==="__mine__"?"selected":""}>Matching my skills (${mySkills.length})</option>`:""}${skills.map(s=>`<option value="${esc(s)}" ${normSkill(issueSkillFilter)===normSkill(s)?"selected":""}>Skill: ${esc(s)}</option>`).join("")}</select><span class="pill">${filtered.length} issue${filtered.length===1?"":"s"}</span></div>
    ${filtered.length?filtered.map(i=>issueCard(i)).join(""):emptyState("▤","No issues found","Try another status or skill filter, or report a new campus problem.",button("Report an issue","new-issue","button button-primary button-small"))}</section>`;
  }
  function myReportsPage(){
    const issues=[...myIssues()].sort((a,b)=>b.createdAt.localeCompare(a.createdAt));
    const filtered=issues.filter(i=>(issueFilter==="all"||i.status===issueFilter)&&matchesSearch(i));
    return pageHeader("STUDENT WORKSPACE","My reports","Track the review status and decisions for reports you have submitted.",button("＋ Report an issue","new-issue","button button-primary"))+
    `<section class="panel panel-pad"><div class="filters">${["all","pending","approved","in_progress","resolved","rejected"].map(f=>`<button class="filter-btn ${issueFilter===f?"active":""}" data-issue-filter="${f}">${f==="all"?"All reports":issueStatus(f)}</button>`).join("")}</div>
    ${filtered.length?filtered.map(i=>issueCard(i)).join(""):emptyState("▤","No reports yet","When you report a problem, it will appear here for tracking.",button("Report an issue","new-issue","button button-primary button-small"))}</section>`;
  }
  function interestsPage(){
    const myContribs=db.contributions.filter(c=>c.userId===currentUser.id).sort((a,b)=>(b.createdAt||"").localeCompare(a.createdAt||""));
    const interested=db.interests.filter(x=>x.userId===currentUser.id);
    const savedIssues=interested.map(x=>({...db.issues.find(i=>i.id===x.issueId),interestRecord:x})).filter(x=>x.id);
    const customTimers=getCustomTimers();
    return pageHeader("STUDENT WORKSPACE","My contributions","Acknowledge accepted tasks, set your timeline timer, and report progress to admin before the deadline.",`${button("⏱ Set my timer","set-timer","button button-secondary")} ${button("Browse published issues","go-issues","button button-primary")}`)+
    `<div class="stack">
    <section class="panel panel-pad"><div class="panel-heading"><div><h2>Contribution requests &amp; active tasks</h2><p>Your rating: <strong>★ ${studentRating(currentUser).toFixed(1)}</strong>${currentUser.missedDeadlines?` (${currentUser.missedDeadlines} missed deadline${currentUser.missedDeadlines>1?"s":""})`:""}. Reporting before your timeline ends protects your rating.</p></div><span class="pill">${myContribs.length} request${myContribs.length===1?"":"s"}</span></div>${myContribs.length?myContribs.map(c=>{
      const issue=db.issues.find(i=>i.id===c.issueId);
      if(!issue)return "";
      const cd=c.deadlineAt&&!c.reportedAt?formatCountdown(c.deadlineAt):null;
      return `<div class="list-row"><div class="row-icon">${categoryIcon(issue.category)}</div><div class="row-content"><div class="row-title-line"><div class="row-title">${esc(issue.title)}</div>${contribPill(c)}</div><div class="row-meta">${esc(issue.id)} · ${esc(issue.category)} · ${esc(c.availability)} · Sent ${formatDateTime(c.createdAt)}</div><p class="row-description">${esc(c.message)}</p>${c.skills.length?`<div class="skill-list" style="margin:6px 0 10px">${c.skills.map(s=>`<span class="skill-tag">${esc(s)}</span>`).join("")}</div>`:""}
      ${c.status==="accepted"&&c.acknowledgedAt?`<div class="helper-box" style="margin:8px 0 10px"><strong>Timeline:</strong> ${esc(c.timerLabel||"Set")} · Due ${formatDateTime(c.deadlineAt)} ${cd?`<span class="timer-chip ${cd.cls}" data-countdown="${esc(c.deadlineAt)}">${esc(cd.text)}</span>`:""}${c.ackNote?`<br><span class="muted">Readiness note: ${esc(c.ackNote)}</span>`:""}${c.reportedAt?`<br><strong>Your report (${formatDateTime(c.reportedAt)}):</strong> ${esc(c.reportNote)}`:""}</div>`:""}
      <div class="row-footer">${c.status==="accepted"&&!c.acknowledgedAt?button("Acknowledge &amp; set timer","ack-contrib","button button-primary button-small",`data-contrib-id="${c.id}" data-id="${issue.id}"`):""}${c.status==="accepted"&&c.acknowledgedAt&&!c.reportedAt?button("Report to admin","report-contrib","button button-primary button-small",`data-contrib-id="${c.id}" data-id="${issue.id}"`):""}${button("View issue","view-issue","button button-secondary button-small",`data-id="${issue.id}"`)}${c.status==="pending"?button("Withdraw request","withdraw-contribution","button button-danger button-small",`data-id="${issue.id}"`):""}</div></div></div>`;
    }).join(""):emptyState("✦","No contribution requests yet","Open Campus issues and click “Request to contribute” on any published issue.",button("Browse campus issues","go-issues","button button-primary button-small"))}</section>
    <section class="panel panel-pad"><div class="panel-heading"><div><h2>My personal timers</h2><p>Set custom countdown timers with an automatic alert in the final 15 minutes.</p></div>${button("＋ Set timer","set-timer","button button-secondary button-small")}</div>${customTimers.length?customTimers.map(pt=>{const cd=formatCountdown(pt.deadlineAt);return `<div class="list-row"><div class="row-icon">⏱</div><div class="row-content"><div class="row-title-line"><div class="row-title">${esc(pt.label)}</div><span class="timer-chip ${cd.cls}" data-countdown="${esc(pt.deadlineAt)}">${esc(cd.text)}</span></div><div class="row-meta">Target: ${formatDateTime(pt.deadlineAt)}</div><div class="row-footer" style="margin-top:8px">${button("Remove timer","delete-timer","button button-secondary button-small",`data-timer-id="${esc(pt.id)}"`)}</div></div></div>`;}).join(""):`<p class="muted" style="margin:0">No personal timers set. Click “Set timer” to create one.</p>`}</section>
    ${savedIssues.length?`<section class="panel panel-pad"><div class="panel-heading"><div><h2>Saved interests</h2><p>Issues you bookmarked with Show interest.</p></div></div>${savedIssues.map(i=>`<div class="list-row"><div class="row-icon">${categoryIcon(i.category)}</div><div class="row-content"><div class="row-title-line"><div class="row-title">${esc(i.title)}</div>${statusPill(i.status)}</div><div class="row-meta">${esc(i.id)} · ${esc(i.category)}</div><p class="row-description">${esc(i.description)}</p><div class="row-footer">${button("View issue","view-issue","button button-secondary button-small",`data-id="${i.id}"`)}${button("Remove interest","remove-interest","button button-secondary button-small",`data-id="${i.id}"`)}</div></div></div>`).join("")}</section>`:""}</div>`;
  }
  function talentPage(){
    const talent=myTalent()||{headline:"",bio:"",skills:[],availability:"",portfolio:""};
    return pageHeader("STUDENT WORKSPACE","My talent profile","Share your practical skills and availability so admins can match you with suitable campus tasks.","")+
    `<div class="profile-layout"><section class="panel"><div class="profile-hero"><div class="profile-big-avatar">${esc(initials(currentUser.name))}</div><div><h2>${esc(currentUser.name)}</h2><p>${esc(currentUser.department)}${currentUser.year?` · ${esc(currentUser.year)}`:""}</p><p>${talent.skills.length?`${talent.skills.length} skills listed`:"No skills added yet"}</p></div></div><div class="profile-body"><form id="talentForm" class="form-stack"><div class="field"><label for="talentHeadline">Profile headline</label><input id="talentHeadline" maxlength="100" value="${esc(talent.headline)}" placeholder="e.g. Frontend developer | UI designer"></div><div class="field"><label for="talentBio">About your talent</label><textarea id="talentBio" maxlength="800" placeholder="What can you build, research, organize, or help with?">${esc(talent.bio)}</textarea></div><div class="field"><label for="talentSkills">Skills (comma-separated)</label><input id="talentSkills" value="${esc(talent.skills.join(", "))}" placeholder="JavaScript, UI design, data entry"><span class="field-hint">Add specific skills. Separate each skill with a comma.</span></div><div class="field-grid"><div class="field"><label for="talentAvailability">Availability</label><select id="talentAvailability">${optionList(["Not specified","1–3 hours/week","4–6 hours/week","7–10 hours/week","10+ hours/week"],talent.availability||"Not specified")}</select></div><div class="field"><label for="talentPortfolio">Portfolio / GitHub URL</label><input id="talentPortfolio" type="url" value="${esc(talent.portfolio)}" placeholder="https://github.com/username"></div></div><button class="button button-primary" type="submit">Save talent profile <span>→</span></button></form></div></section>
    <div class="stack"><section class="panel panel-pad"><h2>Why this matters</h2><p style="font-size:.87rem;line-height:1.8">Admins can search your listed skills when a suitable, low-risk campus issue needs student support. Only list skills you are comfortable using.</p><div class="helper-box">Safety first: sensitive, urgent, electrical, structural, security, medical, or other high-risk work should be handled by authorized university staff or qualified professionals.</div></section><section class="panel panel-pad"><h2>Profile preview</h2><div class="row-title">${esc(talent.headline||"Your headline will appear here")}</div><p class="row-description">${esc(talent.bio||"Add a short introduction to explain how you can contribute.")}</p><div class="skill-list">${talent.skills.map(s=>`<span class="skill-tag">${esc(s)}</span>`).join("")||'<span class="muted">No skills listed</span>'}</div><div class="row-meta">Availability: ${esc(talent.availability||"Not specified")}</div></section></div></div>`;
  }
  function adminReviewPage(){
    const all=[...db.issues].sort((a,b)=>b.createdAt.localeCompare(a.createdAt));
    const filtered=all.filter(i=>(adminIssueFilter==="all"||i.status===adminIssueFilter)&&matchesSearch(i));
    return pageHeader("ADMIN WORKSPACE","Issue review","Assess submitted campus issues, approve appropriate reports, and update progress after review.",`<span class="pill pill-review">${db.issues.filter(i=>i.status==="pending").length} pending</span>`)+
    `<section class="panel panel-pad"><div class="filters">${["pending","approved","in_progress","resolved","rejected","all"].map(f=>`<button class="filter-btn ${adminIssueFilter===f?"active":""}" data-admin-filter="${f}">${f==="all"?"All issues":issueStatus(f)}</button>`).join("")}</div>${filtered.length?filtered.map(i=>issueCard(i,true)).join(""):emptyState("✓","Nothing in this queue","There are no issues matching the selected status.")}</section>`;
  }
  function allIssuesPage(){
    const skills=allKnownSkills();
    const filtered=filterIssuesBySkill([...db.issues].sort((a,b)=>b.createdAt.localeCompare(a.createdAt)),allIssueSkillFilter)
      .filter(i=>(allIssueStatusFilter==="all"||i.status===allIssueStatusFilter)&&matchesSearch(i));
    return pageHeader("ADMIN WORKSPACE","All campus issues","Search, filter by status or needed skill, and review every report submitted to CampusConnect.","")+
    `<section class="panel panel-pad"><div class="inline-search"><input id="issueSearch" type="search" placeholder="Search title, category, skill, location, or reporter…" value="${esc(searchText)}"><select id="allIssueStatus"><option value="all" ${allIssueStatusFilter==="all"?"selected":""}>All statuses</option>${["pending","approved","in_progress","resolved","rejected"].map(s=>`<option value="${s}" ${allIssueStatusFilter===s?"selected":""}>${esc(issueStatus(s))}</option>`).join("")}</select><select id="allIssueSkillFilter"><option value="all" ${allIssueSkillFilter==="all"?"selected":""}>All skills</option>${skills.map(s=>`<option value="${esc(s)}" ${normSkill(allIssueSkillFilter)===normSkill(s)?"selected":""}>Skill: ${esc(s)}</option>`).join("")}</select></div><div id="allIssueResults">${filtered.length?filtered.map(i=>issueCard(i,true)).join(""):emptyState("▤","No issue reports found","Try clearing the search or filter options.")}</div></section>`;
  }
  function talentDirectoryPage(){
    const students=db.users.filter(u=>u.role==="student");
    const skills=allKnownSkills();
    const publishedIssues=db.issues.filter(i=>["approved","in_progress"].includes(i.status));
    const selectedIssue=talentIssueFilter?publishedIssues.find(i=>i.id===talentIssueFilter):null;
    const q=talentQuery.trim().toLowerCase();
    const talents=db.talents.filter(t=>{
      const u=students.find(s=>s.id===t.userId);
      const hay=[u?.name,u?.department,u?.studentId,t.headline,t.bio,...(t.skills||[])].join(" ").toLowerCase();
      if(q&&!hay.includes(q))return false;
      if(talentSkillFilter&&talentSkillFilter!=="all"&&!hasSkill(t.skills,talentSkillFilter))return false;
      if(selectedIssue){
        if((selectedIssue.skills||[]).length){
          if(!selectedIssue.skills.some(s=>hasSkill(t.skills,s)))return false;
        }else{
          const words=selectedIssue.title.toLowerCase().split(/\W+/).filter(w=>w.length>=3);
          if(words.length&&!words.some(w=>hay.includes(w)))return false;
        }
      }
      return true;
    }).sort((a,b)=>sortStudentsByRating(students.find(s=>s.id===a.userId),students.find(s=>s.id===b.userId)));
    return pageHeader("ADMIN WORKSPACE","Student talent directory","Filter student skills and rank contributors by rating (missed deadlines lower placement).","")+
    `<section class="panel panel-pad"><div class="inline-search"><input id="talentSearch" type="search" placeholder="Search skill, student, department…" value="${esc(talentQuery)}"><select id="talentSkillFilter" aria-label="Filter by skill"><option value="all" ${talentSkillFilter==="all"?"selected":""}>All skills</option>${skills.map(s=>`<option value="${esc(s)}" ${normSkill(talentSkillFilter)===normSkill(s)?"selected":""}>Skill: ${esc(s)}</option>`).join("")}</select><select id="talentIssueFilter" aria-label="Match published issue"><option value="" ${!talentIssueFilter?"selected":""}>Filter by published issue…</option>${publishedIssues.map(i=>`<option value="${esc(i.id)}" ${talentIssueFilter===i.id?"selected":""}>${esc(i.title)}${(i.skills||[]).length?` (${i.skills.join(", ")})`:""}</option>`).join("")}</select><span class="pill">${talents.length} profile${talents.length===1?"":"s"}</span></div>
    ${skills.length?`<div class="filters"><button class="filter-btn ${talentSkillFilter==="all"?"active":""}" data-talent-skill="all">All skills</button>${skills.map(s=>`<button class="filter-btn ${normSkill(talentSkillFilter)===normSkill(s)?"active":""}" data-talent-skill="${esc(s)}">${esc(s)}</button>`).join("")}</div>`:""}
    ${selectedIssue&&!(selectedIssue.skills||[]).length?`<div class="notice-box"><div><strong>Tip: "${esc(selectedIssue.title)}" has no needed skills tagged yet.</strong><p>Open the issue to tag skills (e.g. HTML, CSS, JS), or select a skill chip above to filter students.</p></div>${button("Tag skills on issue","view-issue","button button-secondary button-small",`data-id="${selectedIssue.id}"`)}</div>`:""}
    ${talents.length?`<div class="card-grid">${talents.map(t=>{const u=students.find(s=>s.id===t.userId);return `<article class="content-card" data-searchable="${esc([u?.name,u?.department,t.headline,t.bio,...t.skills].join(" ").toLowerCase())}"><div class="card-top"><div class="profile-big-avatar" style="width:53px;height:53px;border-radius:16px;font-size:1rem">${esc(initials(u?.name))}</div><div style="display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end">${ratingPill(u)}<span class="pill">${esc(t.availability||"Availability not set")}</span></div></div><h3>${esc(u?.name||"Student")}</h3><div class="row-meta">${esc(u?.department||"Department not set")}${u?.year?` · ${esc(u.year)}`:""}</div><p style="margin-top:12px">${esc(t.headline||"Student contributor")}</p><p>${esc(t.bio||"No bio added yet.")}</p><div class="skill-list">${t.skills.map(s=>`<span class="skill-tag">${esc(s)}</span>`).join("")}</div>${t.portfolio?`<a class="text-link" href="${esc(t.portfolio)}" target="_blank" rel="noopener noreferrer">Open portfolio ↗</a>`:""}<div class="card-footer"><span>${esc(u?.email||"")}</span><span>${esc(u?.studentId||"")}</span></div></article>`}).join("")}</div>`:emptyState("◎","No matching talent profiles","Try clearing a skill filter or wait until students add matching skills to their talent profile.")}</section>`;
  }
  function accountsPage(){
    const students=db.users.filter(u=>u.role==="student").filter(u=>matchesSearch({...u,title:u.name,description:u.email,category:u.department,location:u.studentId})).sort(sortStudentsByRating);
    return pageHeader("ADMIN WORKSPACE","Student accounts","Browse registered student accounts, contributor ratings, and shared skills.","")+
    `<section class="panel panel-pad"><div class="inline-search"><input id="accountSearch" type="search" placeholder="Search name, email, department, student ID…" value="${esc(searchText)}"><span class="pill">${students.length} students</span></div>${students.length?`<div class="table-wrap"><table class="data-table"><thead><tr><th>Student</th><th>Department</th><th>Student ID</th><th>Rating</th><th>Talent profile</th><th>Joined</th></tr></thead><tbody>${students.map(u=>{const t=db.talents.find(x=>x.userId===u.id);return `<tr><td><strong>${esc(u.name)}</strong><br><span class="muted">${esc(u.email)}</span></td><td>${esc(u.department)}</td><td>${esc(u.studentId)}</td><td>${ratingPill(u)}</td><td>${t?`${t.skills.length} skills`:"Not added"}</td><td>${formatDate((u.createdAt||"").slice(0,10))}</td></tr>`}).join("")}</tbody></table></div>`:emptyState("♙","No student accounts yet","Student accounts will appear here after registration.")}</section>`;
  }
  function profilePage(){
    if(isAdmin()){
      return pageHeader("ACCOUNT","Account settings","Manage your Staff ID and workspace preferences.","")+
      `<div class="profile-layout"><section class="panel"><div class="profile-hero"><div class="profile-big-avatar">${esc(adminShort(currentUser))}</div><div><h2>${currentUser.isGuest?"Guest Administrator":`Staff ID: ${esc(currentUser.studentId)}`}</h2><p>University administrator</p></div></div><div class="profile-body"><form id="profileForm" class="form-stack"><div class="field"><label for="profileId">Staff ID</label><input id="profileId" maxlength="40" required value="${esc(currentUser.studentId)}"></div><button class="button button-primary" type="submit">Save Staff ID</button></form></div></section><div class="stack"><section class="panel panel-pad"><h2>Appearance</h2><p style="font-size:.85rem;line-height:1.7">Switch between the light and dark interface. Your preference is saved in this browser.</p>${button(document.documentElement.dataset.theme==="dark"?"☀ Switch to light mode":"☾ Switch to dark mode","toggle-theme","button button-secondary")}</section><section class="panel panel-pad"><h2>Session</h2><p style="font-size:.85rem;line-height:1.7">Sign out to return to the admin login page. Your records stay saved on the server.</p>${button("Sign out","logout","button button-danger")}</section></div></div>`;
    }
    return pageHeader("ACCOUNT","Account settings","Manage your account details and workspace preferences.","")+
    `<div class="profile-layout"><section class="panel"><div class="profile-hero"><div class="profile-big-avatar">${esc(initials(currentUser.name))}</div><div><h2>${esc(currentUser.name)}</h2><p>Student · ${esc(currentUser.department||"")}</p><p>${esc(currentUser.email)}</p></div></div><div class="profile-body"><form id="profileForm" class="form-stack"><div class="field-grid"><div class="field"><label for="profileName">Full name</label><input id="profileName" maxlength="70" required value="${esc(currentUser.name)}"></div><div class="field"><label for="profileDepartment">Department</label><input id="profileDepartment" maxlength="90" required value="${esc(currentUser.department)}"></div><div class="field"><label for="profileId">Student ID</label><input id="profileId" maxlength="40" required value="${esc(currentUser.studentId)}"></div><div class="field"><label for="profileYear">Academic year</label><input id="profileYear" maxlength="40" value="${esc(currentUser.year||"")}" placeholder="e.g. 3rd year"></div></div><button class="button button-primary" type="submit">Save account details</button></form></div></section><div class="stack"><section class="panel panel-pad"><h2>Appearance</h2><p style="font-size:.85rem;line-height:1.7">Switch between the light and dark interface. Your preference is saved in this browser.</p>${button(document.documentElement.dataset.theme==="dark"?"☀ Switch to light mode":"☾ Switch to dark mode","toggle-theme","button button-secondary")}</section><section class="panel panel-pad"><h2>Session</h2><p style="font-size:.85rem;line-height:1.7">Sign out to return to the student login page. Your records stay saved on the server.</p>${button("Sign out","logout","button button-danger")}</section></div></div>`;
  }
  function matchesSearch(item){
    if(!searchText)return true;
    return Object.values(item).flat().join(" ").toLowerCase().includes(searchText.toLowerCase());
  }
  function renderPage(){
    if(!currentUser)return;
    $("#sideNav").innerHTML=navItems();
    const pages=isAdmin()?{dashboard:dashboardPage,review:adminReviewPage,talents:talentDirectoryPage,allissues:allIssuesPage,accounts:accountsPage,profile:profilePage}:{dashboard:dashboardPage,issues:studentIssuesPage,myreports:myReportsPage,interests:interestsPage,talent:talentPage,profile:profilePage};
    if(!pages[currentView])currentView="dashboard";
    $("#pageCrumb").textContent=({dashboard:isAdmin()?"Admin dashboard":"Overview",issues:"Campus issues",myreports:"My reports",interests:"My contributions",talent:"My talent profile",profile:"Account settings",review:"Issue review",talents:"Talent directory",allissues:"All campus issues",accounts:"Student accounts"})[currentView]||"Workspace";
    $("#pageContent").innerHTML=activeAlertsBanner()+pages[currentView]();
    $("#globalSearch").value=searchText;
    bindPageForms();
  }
  function openModal(title,description,body){
    $("#modalRoot").innerHTML=`<div class="modal-backdrop" data-close-modal><section class="modal-card" role="dialog" aria-modal="true" aria-labelledby="modalTitle"><header class="modal-head"><div><h2 id="modalTitle">${title}</h2><p>${description}</p></div><button class="close-btn" data-close-modal aria-label="Close dialog">×</button></header><div class="modal-body">${body}</div></section></div>`;
    document.body.style.overflow="hidden";
    const first=$("#modalRoot input, #modalRoot textarea, #modalRoot select");first?.focus();
  }
  function closeModal(){ $("#modalRoot").innerHTML="";document.body.style.overflow=""; }
  function issueModal(issue=null){
    const editing=!!issue;
    if(editing&&issue.ownerId!==currentUser.id){toast("You can only edit your own reports.","error");return;}
    openModal(editing?"Edit issue report":"Report a campus issue",editing?"Update your report before an admin decision.":"Give admins enough detail to assess, tag skills, and publish the problem.",`
    <form id="issueForm" class="form-stack">
      <div class="field"><label for="issueTitle">Issue title *</label><input id="issueTitle" maxlength="120" required placeholder="e.g. Web developer needed for department portal" value="${esc(issue?.title||"")}"></div>
      <div class="field-grid"><div class="field"><label for="issueCategory">Category *</label><select id="issueCategory" required>${optionList(categories,issue?.category||categories[0])}</select></div><div class="field"><label for="issueLocation">Location *</label><input id="issueLocation" maxlength="150" required placeholder="Building, room, floor…" value="${esc(issue?.location||"")}"></div>
      <div class="field"><label for="issueImpact">Impact *</label><select id="issueImpact">${optionList(impactOptions,issue?.impact||"Medium")}</select></div><div class="field"><label for="issueUrgency">Urgency *</label><select id="issueUrgency">${optionList(urgencyOptions,issue?.urgency||"Normal")}</select></div></div>
      <div class="field"><label for="issueSkills">Needed skills (comma-separated, optional)</label><input id="issueSkills" maxlength="250" placeholder="e.g. HTML, CSS, JavaScript, UI design" value="${esc((issue?.skills||[]).join(", "))}"><span class="field-hint">Helps match students with relevant skills once approved and published.</span></div>
      <div class="field"><label for="issueDescription">Describe the problem *</label><textarea id="issueDescription" maxlength="2000" required placeholder="What happened, who is affected, and when does it happen?">${esc(issue?.description||"")}</textarea></div>
      <label class="checkbox-line"><input id="issueAnonymous" type="checkbox" ${issue?.anonymous?"checked":""}> <span>Hide my name from other students (admins can still see the reporter account).</span></label>
      <div class="helper-box">Safety rule: do not assign electrical, structural, security, medical, or other high-risk tasks to students. Admins should route these to qualified staff.</div>
      <div class="modal-actions"><button type="button" class="button button-secondary" data-close-modal>Cancel</button><button class="button button-primary" type="submit">${editing?"Save changes":"Submit report"} →</button></div>
    </form>`);
    $("#issueForm").addEventListener("submit",e=>{
      e.preventDefault();
      const title=$("#issueTitle").value.trim(),location=$("#issueLocation").value.trim(),description=$("#issueDescription").value.trim();
      const skills=[...new Set($("#issueSkills").value.split(",").map(x=>x.trim()).filter(Boolean))].slice(0,15);
      if(!title||!location||description.length<12){toast("Add a title, location, and a description of at least 12 characters.","error");return;}
      const payload={title,category:$("#issueCategory").value,location,impact:$("#issueImpact").value,urgency:$("#issueUrgency").value,description,skills,anonymous:$("#issueAnonymous").checked};
      mutate(()=>editing?api("/api/issues/"+encodeURIComponent(issue.id),"PUT",payload):api("/api/issues","POST",payload),editing?"Issue report updated.":"Issue submitted for admin review.");
    });
  }
  function contributeModal(issue){
    const talent=myTalent();
    openModal("Request to contribute",`${esc(issue.id)} · ${esc(issue.title)}`,`
    <form id="contributeForm" class="form-stack">
      ${(issue.skills||[]).length?`<div class="helper-box"><strong>Needed skills:</strong> ${issue.skills.map(s=>`<span class="skill-tag">${esc(s)}</span>`).join(" ")}</div>`:""}
      <div class="field"><label for="contribSkills">Your relevant skills (comma-separated)</label><input id="contribSkills" maxlength="250" value="${esc((talent?.skills||[]).join(", "))}" placeholder="e.g. HTML, CSS, JavaScript"></div>
      <div class="field"><label for="contribAvailability">Availability</label><select id="contribAvailability">${optionList(["Not specified","1–3 hours/week","4–6 hours/week","7–10 hours/week","10+ hours/week"],talent?.availability||"Not specified")}</select></div>
      <div class="field"><label for="contribMessage">How can you contribute? *</label><textarea id="contribMessage" maxlength="1000" required placeholder="Briefly explain how your skills can help solve this problem…"></textarea></div>
      <div class="modal-actions"><button type="button" class="button button-secondary" data-close-modal>Cancel</button><button class="button button-primary" type="submit">Send contribution request →</button></div>
    </form>`);
    $("#contributeForm").addEventListener("submit",e=>{
      e.preventDefault();
      const message=$("#contribMessage").value.trim();
      if(message.length<5){toast("Describe how you can contribute (at least 5 characters).","error");return;}
      const skills=[...new Set($("#contribSkills").value.split(",").map(x=>x.trim()).filter(Boolean))].slice(0,15);
      mutate(()=>api("/api/issues/"+encodeURIComponent(issue.id)+"/contributions","POST",{message,skills,availability:$("#contribAvailability").value}),"Contribution request sent.");
    });
  }
  function acknowledgeModal(contrib, issue){
    const defDate = new Date(Date.now() + 24 * 3600 * 1000);
    const pad = n => String(n).padStart(2, "0");
    const localDefault = `${defDate.getFullYear()}-${pad(defDate.getMonth()+1)}-${pad(defDate.getDate())}T${pad(defDate.getHours())}:${pad(defDate.getMinutes())}`;
    openModal("Acknowledge & set timeline", `${esc(issue?.id || contrib.issueId)} · ${esc(issue?.title || "Accepted contribution")}`, `
    <form id="ackForm" class="form-stack">
      <div class="helper-box">Confirm that you are ready to complete this task and set your preferred timeline. You must report back to admin before the timer expires — otherwise your rating will drop and you will rank lower in skill searches. You will get an alert in the final 15 minutes.</div>
      <label class="checkbox-line"><input id="ackReady" type="checkbox" required checked> <span>I am ready to finish this task and report to admin within my timeline.</span></label>
      <div class="field"><label>Quick timer presets</label><div class="preset-row"><button type="button" class="preset-btn" data-preset-mins="20">20 mins</button><button type="button" class="preset-btn" data-preset-mins="60">1 hour</button><button type="button" class="preset-btn" data-preset-mins="360">6 hours</button><button type="button" class="preset-btn active" data-preset-mins="1440">24 hours</button><button type="button" class="preset-btn" data-preset-mins="4320">3 days</button></div></div>
      <div class="field-grid">
        <div class="field"><label for="ackDurationMins">Or custom timer (minutes)</label><input id="ackDurationMins" type="number" min="1" max="525600" placeholder="e.g. 20 or 120" value="1440"></div>
        <div class="field"><label for="ackDeadline">Or exact deadline date &amp; time</label><input id="ackDeadline" type="datetime-local" value="${localDefault}"></div>
      </div>
      <div class="field"><label for="ackNote">Readiness note (optional)</label><textarea id="ackNote" maxlength="500" placeholder="Share your plan or when you are starting…"></textarea></div>
      <div class="modal-actions"><button type="button" class="button button-secondary" data-close-modal>Cancel</button><button class="button button-primary" type="submit">Confirm ready &amp; start timer →</button></div>
    </form>`);
    let useDuration = true;
    const syncDeadlineFromMins = mins => {
      const d = new Date(Date.now() + mins * 60000);
      $("#ackDeadline").value = `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
    };
    $$(".preset-btn", $("#ackForm")).forEach(btn => btn.addEventListener("click", () => {
      $$(".preset-btn", $("#ackForm")).forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      useDuration = true;
      const mins = Number(btn.dataset.presetMins);
      $("#ackDurationMins").value = String(mins);
      syncDeadlineFromMins(mins);
    }));
    $("#ackDurationMins").addEventListener("input", () => {
      useDuration = true;
      const mins = Number($("#ackDurationMins").value);
      if (mins >= 1) syncDeadlineFromMins(mins);
    });
    $("#ackDeadline").addEventListener("input", () => {
      useDuration = false;
      $$(".preset-btn", $("#ackForm")).forEach(b => b.classList.remove("active"));
    });
    $("#ackForm").addEventListener("submit", e => {
      e.preventDefault();
      if (!$("#ackReady").checked) { toast("Confirm that you are ready to finish the task.", "error"); return; }
      const ackNote = $("#ackNote").value.trim();
      const mins = Number($("#ackDurationMins").value);
      let payload;
      if (useDuration && Number.isFinite(mins) && mins >= 1) {
        const timerLabel = mins < 60 ? `${mins} min timer` : mins < 1440 ? `${(mins/60).toFixed(mins%60?1:0)} hr timer` : `${(mins/1440).toFixed(mins%1440?1:0)} day timer`;
        payload = { minutes: mins, timerLabel, ackNote };
      } else {
        const dt = Date.parse($("#ackDeadline").value);
        if (!Number.isFinite(dt)) { toast("Choose a valid timeline deadline.", "error"); return; }
        payload = { deadlineAt: new Date(dt).toISOString(), timerLabel: "Custom deadline", ackNote };
      }
      mutate(() => api(`/api/contributions/${encodeURIComponent(contrib.id)}/acknowledge`, "POST", payload), "Acknowledgment sent and timeline timer started!");
    });
  }
  function reportContribModal(contrib, issue){
    const cd = contrib.deadlineAt ? formatCountdown(contrib.deadlineAt) : { text: "—", rem: 0 };
    openModal("Report progress to admin", `${esc(issue?.id || contrib.issueId)} · ${esc(issue?.title || "Task report")}`, `
    <form id="reportContribForm" class="form-stack">
      <div class="helper-box"><strong>Timeline due:</strong> ${formatDateTime(contrib.deadlineAt)} <span class="timer-chip ${cd.cls}" data-countdown="${esc(contrib.deadlineAt)}">${esc(cd.text)}</span></div>
      <div class="field"><label for="reportNote">Progress / completion report *</label><textarea id="reportNote" maxlength="1500" required placeholder="Describe what you completed, current progress, or handoff details for the admin…"></textarea></div>
      <div class="modal-actions"><button type="button" class="button button-secondary" data-close-modal>Cancel</button><button class="button button-primary" type="submit">Submit report to admin →</button></div>
    </form>`);
    $("#reportContribForm").addEventListener("submit", e => {
      e.preventDefault();
      const reportNote = $("#reportNote").value.trim();
      if (reportNote.length < 5) { toast("Write at least 5 characters in your report.", "error"); return; }
      mutate(() => api(`/api/contributions/${encodeURIComponent(contrib.id)}/report`, "POST", { reportNote }), "Report submitted to admin.");
    });
  }
  function personalTimerModal(){
    openModal("Set personal task timer", "Get an alert when you start the timer and again in the final 15 minutes.", `
    <form id="personalTimerForm" class="form-stack">
      <div class="field"><label for="timerLabel">Timer label *</label><input id="timerLabel" maxlength="80" required placeholder="e.g. Finish UI fix & report to admin"></div>
      <div class="field"><label>Quick presets</label><div class="preset-row"><button type="button" class="preset-btn" data-pt-mins="16">16 mins (triggers 15m alert soon)</button><button type="button" class="preset-btn active" data-pt-mins="30">30 mins</button><button type="button" class="preset-btn" data-pt-mins="60">1 hour</button><button type="button" class="preset-btn" data-pt-mins="180">3 hours</button></div></div>
      <div class="field"><label for="timerMins">Minutes from now *</label><input id="timerMins" type="number" min="1" max="10080" required value="30"></div>
      <div class="modal-actions"><button type="button" class="button button-secondary" data-close-modal>Cancel</button><button class="button button-primary" type="submit">Start timer →</button></div>
    </form>`);
    $$(".preset-btn", $("#personalTimerForm")).forEach(btn => btn.addEventListener("click", () => {
      $$(".preset-btn", $("#personalTimerForm")).forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      $("#timerMins").value = btn.dataset.ptMins;
    }));
    $("#personalTimerForm").addEventListener("submit", e => {
      e.preventDefault();
      const label = $("#timerLabel").value.trim();
      const mins = Number($("#timerMins").value);
      if (!label || !Number.isFinite(mins) || mins < 1) { toast("Enter a label and valid minutes.", "error"); return; }
      const deadlineAt = new Date(Date.now() + mins * 60000).toISOString();
      const list = getCustomTimers();
      list.push({ id: id("TMR"), userId: currentUser.id, label, deadlineAt });
      saveCustomTimers(list);
      closeModal();
      toast(`⏱ Timer started for "${label}" (${mins}m). You will get an alert in the final 15 minutes!`, "info");
      checkTimers(false);
      renderPage();
    });
  }
  function viewIssueModal(issue){
    const owner=db.users.find(u=>u.id===issue.ownerId);
    const interested=db.interests.filter(x=>x.issueId===issue.id);
    const contribs=db.contributions.filter(c=>c.issueId===issue.id);
    const acceptedContribs=contribs.filter(c=>c.status==="accepted");
    const myContrib=!isAdmin()?contribs.find(c=>c.userId===currentUser.id):null;
    const isPublished=["approved","in_progress"].includes(issue.status);
    const matchedStudents=isAdmin()?matchingTalentsForSkills(issue.skills):[];
    const allSkills=isAdmin()?allKnownSkills():[];
    openModal(esc(issue.title),`${esc(issue.id)} · ${esc(issue.category)} · Submitted ${formatDate(issue.createdAt)}`,`
      <div class="row-footer" style="margin-bottom:16px">${statusPill(issue.status)}<span class="pill">${esc(issue.impact)} impact</span><span class="pill">${esc(issue.urgency)} urgency</span>${myContrib?contribPill(myContrib):""}</div>
      <div class="helper-box" style="margin-bottom:16px"><strong>Location</strong><br>${esc(issue.location)}<br><br><strong>Reporter</strong><br>${esc(issue.anonymous&&!isAdmin()?"Anonymous":owner?.name||"Unknown")}${isAdmin()?` · ${esc(owner?.email||"")}`:""}${acceptedContribs.length?`<br><br><strong>Accepted contributors</strong><br>${acceptedContribs.map(c=>{const u=db.users.find(x=>x.id===c.userId);return esc(u?.name||"Student")+(u?.department?` (${esc(u.department)})`:"");}).join(", ")}`:""}</div>
      <p style="white-space:pre-wrap;line-height:1.85;color:var(--ink-2)">${esc(issue.description)}</p>
      ${(issue.skills||[]).length?`<div style="margin:14px 0"><strong style="font-size:.82rem">Needed skills</strong><div class="skill-list" style="margin:8px 0 0">${issue.skills.map(s=>`<span class="skill-tag">${esc(s)}</span>`).join("")}</div></div>`:""}
      ${myContrib&&myContrib.status==="accepted"&&myContrib.acknowledgedAt?`<div class="helper-box" style="margin-top:14px"><strong>Your timeline:</strong> ${esc(myContrib.timerLabel||"Set")} · Due ${formatDateTime(myContrib.deadlineAt)}${myContrib.reportedAt?`<br><strong>Report sent (${formatDateTime(myContrib.reportedAt)}):</strong> ${esc(myContrib.reportNote)}`:""}</div>`:""}
      ${isAdmin()?`
        <form id="issueSkillsForm" class="helper-box form-stack" style="margin-top:16px">
          <div class="field"><label for="adminIssueSkills">Needed skills for student matching (comma-separated)</label><div class="inline-search" style="margin-bottom:0"><input id="adminIssueSkills" value="${esc((issue.skills||[]).join(", "))}" placeholder="e.g. HTML, CSS, JavaScript"><button class="button button-secondary button-small" type="submit">Save skills</button></div></div>
        </form>
        <div class="helper-box" style="margin-top:14px">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:10px"><strong>Matching students by skill (sorted by rating)</strong><div style="display:flex;gap:8px;align-items:center"><select id="modalSkillPick" style="padding:6px 10px;border-radius:8px;border:1px solid var(--line);background:var(--surface);color:var(--ink)"><option value="">Match issue skills</option>${allSkills.map(s=>`<option value="${esc(s)}">${esc(s)}</option>`).join("")}</select>${button("Open in Talent directory →","match-in-talents","button button-secondary button-small",`data-id="${issue.id}"`)}</div></div>
          <div id="modalMatchedStudents">${matchedStudents.length?matchedStudents.map(({user:u,talent:t,matched})=>`<div style="padding:8px 0;border-top:1px solid var(--line)"><div style="display:flex;justify-content:space-between;gap:8px;align-items:center;flex-wrap:wrap"><strong>${esc(u.name)}</strong>${ratingPill(u)}</div><span class="muted">${esc(u.department)} · ${esc(t.availability)} · Matched: ${matched.map(m=>esc(m)).join(", ")}</span></div>`).join(""):"No students match the current issue skills yet. Tag needed skills above or choose a skill from the dropdown."}</div>
        </div>
        <div class="helper-box" style="margin-top:14px">
          <strong>Contribution requests (${contribs.length})</strong>
          ${contribs.length?contribs.map(c=>{
            const u=db.users.find(x=>x.id===c.userId);
            const cd=c.status==="accepted"&&c.acknowledgedAt&&!c.reportedAt&&c.deadlineAt?formatCountdown(c.deadlineAt):null;
            return `<div style="padding:10px 0;border-top:1px solid var(--line);margin-top:8px"><div style="display:flex;justify-content:space-between;gap:8px;align-items:center;flex-wrap:wrap"><strong>${esc(u?.name||"Student")}</strong><div style="display:flex;gap:6px;flex-wrap:wrap">${u?ratingPill(u):""}${contribPill(c)}</div></div><div class="row-meta">${esc(u?.department||"")} ${u?.studentId?`· ${esc(u.studentId)}`:""} · ${esc(c.availability)}</div><p style="margin:6px 0 8px;color:var(--ink-2)">${esc(c.message)}</p>${c.skills.length?`<div class="skill-list" style="margin:0 0 8px">${c.skills.map(s=>`<span class="skill-tag">${esc(s)}</span>`).join("")}</div>`:""}
            ${c.status==="accepted"?`<div style="font-size:.8rem;margin:6px 0 8px;padding:8px 10px;border-radius:8px;background:var(--surface);border:1px solid var(--line)">${!c.acknowledgedAt?"<strong>Status:</strong> Waiting for student acknowledgment &amp; timeline.":`<strong>Acknowledged:</strong> ${formatDateTime(c.acknowledgedAt)} · <strong>Timeline:</strong> ${formatDateTime(c.deadlineAt)} ${cd?`<span class="timer-chip ${cd.cls}" data-countdown="${esc(c.deadlineAt)}">${esc(cd.text)}</span>`:""}${c.ackNote?`<br><span class="muted">Note: ${esc(c.ackNote)}</span>`:""}${c.reportedAt?`<br><strong>Student report (${formatDateTime(c.reportedAt)}):</strong> ${esc(c.reportNote)}`:""}`}</div>`:""}
            <div class="row-footer">${c.status!=="accepted"?button("Accept","accept-contrib","button button-primary button-small",`data-contrib-id="${c.id}" data-id="${issue.id}"`):""}${c.status!=="rejected"?button("Decline","reject-contrib","button button-danger button-small",`data-contrib-id="${c.id}" data-id="${issue.id}"`):""}</div></div>`;
          }).join(""):"<div style=\"margin-top:6px\">No contribution requests yet.</div>"}
        </div>
        <div class="helper-box" style="margin-top:14px">Interested students: ${interested.length?interested.map(x=>esc(db.users.find(u=>u.id===x.userId)?.name||"Student")).join(", "):"None yet"}<br>Suggested routing: ${["High","Urgent"].includes(issue.impact)||issue.urgency==="Urgent"?"Professional / authorized university staff review":issue.impact==="Low"?"May be suitable for a supervised student project":"Admin assessment before assigning support"}.</div>
      `:""}
      <div class="modal-actions">${!isAdmin()&&issue.ownerId===currentUser.id&&issue.status==="pending"?button("Edit report","edit-issue","button button-secondary",`data-id="${issue.id}" data-close-after="true"`):""}${!isAdmin()&&isPublished&&issue.ownerId!==currentUser.id&&(!myContrib||myContrib.status==="rejected")?button(myContrib?"Request again":"Request to contribute","contribute-issue","button button-primary",`data-id="${issue.id}"`):""}${!isAdmin()&&myContrib?.status==="pending"?button("Withdraw request","withdraw-contribution","button button-secondary",`data-id="${issue.id}"`):""}${!isAdmin()&&myContrib?.status==="accepted"&&!myContrib.acknowledgedAt?button("Acknowledge &amp; set timer","ack-contrib","button button-primary",`data-contrib-id="${myContrib.id}" data-id="${issue.id}"`):""}${!isAdmin()&&myContrib?.status==="accepted"&&myContrib.acknowledgedAt&&!myContrib.reportedAt?button("Report to admin","report-contrib","button button-primary",`data-contrib-id="${myContrib.id}" data-id="${issue.id}"`):""}${!isAdmin()&&issue.status==="approved"&&issue.ownerId!==currentUser.id&&!db.interests.some(x=>x.issueId===issue.id&&x.userId===currentUser.id)?button("Show interest","interest-issue","button button-secondary",`data-id="${issue.id}"`):""}${isAdmin()&&issue.status==="pending"?button("Approve & publish","approve-issue","button button-primary",`data-id="${issue.id}"`):""}<button class="button button-secondary" data-close-modal>Close</button></div>`);
    if(isAdmin()){
      $("#issueSkillsForm")?.addEventListener("submit",e=>{
        e.preventDefault();
        const skills=[...new Set($("#adminIssueSkills").value.split(",").map(x=>x.trim()).filter(Boolean))].slice(0,15);
        mutate(async()=>{await api("/api/issues/"+encodeURIComponent(issue.id)+"/skills","PUT",{skills});},"Needed skills updated.",{closeFirst:false}).then(()=>{
          const updated=db.issues.find(i=>i.id===issue.id);if(updated)viewIssueModal(updated);
        });
      });
      $("#modalSkillPick")?.addEventListener("change",e=>{
        const pick=e.target.value;
        const rows=pick?matchingTalentsForSkills([pick]):matchingTalentsForSkills(issue.skills);
        $("#modalMatchedStudents").innerHTML=rows.length?rows.map(({user:u,talent:t,matched})=>`<div style="padding:8px 0;border-top:1px solid var(--line)"><div style="display:flex;justify-content:space-between;gap:8px;align-items:center;flex-wrap:wrap"><strong>${esc(u.name)}</strong>${ratingPill(u)}</div><span class="muted">${esc(u.department)} · ${esc(t.availability)} · Matched: ${matched.map(m=>esc(m)).join(", ")}</span></div>`).join(""):"No students match that skill yet.";
      });
    }
  }
  async function actionIssue(action,issueId,contribId){
    const issue=db.issues.find(i=>i.id===issueId);if(!issue&&!contribId)return;
    const url=issue?"/api/issues/"+encodeURIComponent(issue.id):"";
    if(action==="contribute-issue"){
      if(issue.ownerId===currentUser.id){toast("You cannot send a contribution request to your own issue.","error");return;}
      if(!["approved","in_progress"].includes(issue.status)){toast("You can request to contribute after the issue is approved and published.","error");return;}
      closeModal();contributeModal(issue);
    }else if(action==="ack-contrib"){
      const c=db.contributions.find(x=>x.id===contribId);if(!c)return;
      closeModal();acknowledgeModal(c, issue);
    }else if(action==="report-contrib"){
      const c=db.contributions.find(x=>x.id===contribId);if(!c)return;
      closeModal();reportContribModal(c, issue);
    }else if(action==="withdraw-contribution"){
      await mutate(()=>api(url+"/contributions","DELETE"),"Contribution request withdrawn.");
    }else if(action==="accept-contrib"||action==="reject-contrib"){
      const next=action==="accept-contrib"?"accepted":"rejected";
      await mutate(()=>api("/api/contributions/"+encodeURIComponent(contribId)+"/status","POST",{status:next}),`Contribution request ${next==="accepted"?"accepted":"declined"}.`,{closeFirst:false});
      const updated=db.issues.find(i=>i.id===issueId);if(updated)viewIssueModal(updated);
    }else if(action==="match-in-talents"){
      closeModal();
      talentQuery="";
      talentSkillFilter=(issue.skills||[]).length===1?issue.skills[0]:"all";
      talentIssueFilter=issue.id;
      currentView="talents";searchText="";renderShell();
    }else if(action==="interest-issue"){
      if(issue.ownerId===currentUser.id){toast("You cannot register interest in your own issue.","error");return;}
      if(issue.status!=="approved"){toast("You can show interest after the issue is approved.","error");return;}
      if(db.interests.some(x=>x.issueId===issue.id&&x.userId===currentUser.id)){toast("You already showed interest in this issue.","info");return;}
      await mutate(()=>api(url+"/interest","POST"),"Your interest was shared with the admin.");
    }else if(action==="remove-interest"){
      await mutate(()=>api(url+"/interest","DELETE"),"Interest removed.");
    }else if(action==="view-issue"){viewIssueModal(issue);}
    else if(action==="edit-issue"){closeModal();issueModal(issue);}
    else if(!isAdmin()){toast("Only admins can review issue status.","error");}
    else {
      const map={"approve-issue":"approved","progress-issue":"in_progress","resolve-issue":"resolved","reject-issue":"rejected"};
      const next=map[action];if(!next)return;
      await mutate(()=>api(url+"/status","POST",{status:next}),`${issue.id} updated: ${issueStatus(next)}.`);
    }
  }
  function bindPageForms(){
    $("#talentForm")?.addEventListener("submit",e=>{
      e.preventDefault();
      const skills=[...new Set($("#talentSkills").value.split(",").map(x=>x.trim()).filter(Boolean))].slice(0,30);
      const portfolio=$("#talentPortfolio").value.trim();
      if(portfolio&&!/^https?:\/\//i.test(portfolio)){toast("Portfolio URL must start with http:// or https://.","error");return;}
      mutate(()=>api("/api/talent","PUT",{headline:$("#talentHeadline").value.trim(),bio:$("#talentBio").value.trim(),skills,availability:$("#talentAvailability").value,portfolio}),"Talent profile saved.",{closeFirst:false});
    });
    $("#profileForm")?.addEventListener("submit",e=>{
      e.preventDefault();
      if(isAdmin()){
        const staffId=$("#profileId").value.trim();
        if(!staffId){toast("Enter your Staff ID.","error");return;}
        mutate(()=>api("/api/profile","PUT",{staffId}),"Staff ID updated.",{closeFirst:false,shell:true});
        return;
      }
      const name=$("#profileName").value.trim(),department=$("#profileDepartment").value.trim(),studentId=$("#profileId").value.trim();
      if(!name||!department||!studentId){toast("Please complete the required fields.","error");return;}
      mutate(()=>api("/api/profile","PUT",{name,department,studentId,year:$("#profileYear").value.trim()}),"Account details updated.",{closeFirst:false,shell:true});
    });
    $("#issueSearch")?.addEventListener("input",e=>{searchText=e.target.value;renderPage();const el=$("#issueSearch");if(el){el.focus();el.setSelectionRange(el.value.length,el.value.length);}});
    $("#allIssueStatus")?.addEventListener("change",e=>{allIssueStatusFilter=e.target.value;renderPage();});
    $("#allIssueSkillFilter")?.addEventListener("change",e=>{allIssueSkillFilter=e.target.value;renderPage();});
    $("#issueSkillFilter")?.addEventListener("change",e=>{issueSkillFilter=e.target.value;renderPage();});
    $("#talentSearch")?.addEventListener("input",e=>{talentQuery=e.target.value;renderPage();const el=$("#talentSearch");if(el){el.focus();el.setSelectionRange(el.value.length,el.value.length);}});
    $("#talentSkillFilter")?.addEventListener("change",e=>{talentSkillFilter=e.target.value;renderPage();});
    $("#talentIssueFilter")?.addEventListener("change",e=>{talentIssueFilter=e.target.value;renderPage();});
    $("#accountSearch")?.addEventListener("input",e=>{searchText=e.target.value;renderPage();const el=$("#accountSearch");if(el){el.focus();el.setSelectionRange(el.value.length,el.value.length);}});
  }
  document.addEventListener("click",e=>{
    const guestBtn=e.target.closest("[data-guest-role]");
    if(guestBtn){enterGuest(guestBtn.dataset.guestRole);return;}
    const authRoleBtn=e.target.closest("[data-auth-role]");
    if(authRoleBtn){authRole=authRoleBtn.dataset.authRole;if(authMode!=="recover")authMode="login";renderAuth();return;}
    const authModeBtn=e.target.closest("[data-auth-mode]");
    if(authModeBtn){authMode=authModeBtn.dataset.authMode;renderAuth();return;}
    const togglePass=e.target.closest("[data-toggle-password]");
    if(togglePass){const inp=$("#"+togglePass.dataset.togglePassword);if(inp)inp.type=inp.type==="password"?"text":"password";return;}
    if(e.target.closest("#authThemeToggle")){setTheme(document.documentElement.dataset.theme==="dark"?"light":"dark");renderAuth();return;}
    if(e.target.closest("#themeToggle")||e.target.closest('[data-action="toggle-theme"]')){setTheme(document.documentElement.dataset.theme==="dark"?"light":"dark");if(currentUser)renderPage();else renderAuth();return;}
    const viewBtn=e.target.closest("[data-view]");
    if(viewBtn){currentView=viewBtn.dataset.view;searchText="";$("#sidebar").classList.remove("open");renderShell();return;}
    const filter=e.target.closest("[data-issue-filter]");
    if(filter){issueFilter=filter.dataset.issueFilter;renderPage();return;}
    const adminFilter=e.target.closest("[data-admin-filter]");
    if(adminFilter){adminIssueFilter=adminFilter.dataset.adminFilter;renderPage();return;}
    const talentSkillBtn=e.target.closest("[data-talent-skill]");
    if(talentSkillBtn){
      const s=talentSkillBtn.dataset.talentSkill;
      talentSkillFilter=(normSkill(talentSkillFilter)===normSkill(s)&&s!=="all")?"all":s;
      renderPage();return;
    }
    const actionBtn=e.target.closest("[data-action]");
    if(actionBtn){
      const a=actionBtn.dataset.action,issueId=actionBtn.dataset.id,contribId=actionBtn.dataset.contribId;
      if(a==="new-issue"){issueModal();return;}
      if(a==="set-timer"){personalTimerModal();return;}
      if(a==="delete-timer"){const tid=actionBtn.dataset.timerId;saveCustomTimers(getCustomTimers().filter(t=>t.id!==tid));renderPage();toast("Timer removed.","info");return;}
      if(a==="dismiss-alert"){const nid=actionBtn.dataset.notifId;mutate(()=>api("/api/notifications/read","POST",{id:nid}),"",{closeFirst:false});return;}
      if(["approve-issue","progress-issue","resolve-issue","reject-issue","interest-issue","remove-interest","contribute-issue","withdraw-contribution","ack-contrib","report-contrib","accept-contrib","reject-contrib","match-in-talents","view-issue","edit-issue"].includes(a)){actionIssue(a,issueId,contribId);return;}
      const route={"go-review":"review","go-talents":"talents","go-accounts":"accounts","go-allissues":"allissues","go-issues":"issues","go-myreports":"myreports","go-interests":"interests","go-talent":"talent","go-profile":"profile"};
      if(route[a]){currentView=route[a];searchText="";renderShell();return;}
      if(a==="logout"){logout();return;}
    }
    if(e.target.closest("#mobileMenu")){$("#sidebar").classList.toggle("open");return;}
    if(e.target.closest("#profileButton")||e.target.closest("#topProfileButton")){currentView="profile";renderShell();return;}
    if(e.target.closest("#authForm"))return;
    const closeTarget=e.target.closest("[data-close-modal]");
    if(closeTarget&&(closeTarget.tagName==="BUTTON"||e.target===closeTarget)){closeModal();return;}
  });
  document.addEventListener("submit",e=>{
    if(e.target.id==="authForm")authSubmit(e);
  });
  document.addEventListener("keydown",e=>{if(e.key==="Escape")closeModal();});
  async function logout(){if(tickerId){clearInterval(tickerId);tickerId=null;}try{await api("/api/auth/logout","POST");}catch(e){}currentUser=null;db=seed();currentView="dashboard";searchText="";issueSkillFilter="all";allIssueStatusFilter="all";allIssueSkillFilter="all";talentQuery="";talentSkillFilter="all";talentIssueFilter="";authMode="login";authRole="student";$("#sidebar").classList.remove("open");renderAuth();toast("You have signed out.","info");}
  $("#globalSearch").addEventListener("input",e=>{
    searchText=e.target.value;
    const issueSearch=$("#issueSearch");if(issueSearch)issueSearch.value=searchText;
    const talentSearch=$("#talentSearch");if(talentSearch){talentSearch.value=searchText;talentQuery=searchText;}
    renderPage();
    const active=$("#globalSearch");if(active){active.focus();active.setSelectionRange(active.value.length,active.value.length);}
  });
  initTheme();
  (async()=>{
    try{config=await api("/api/config");}catch(e){}
    try{const me=await api("/api/me");if(me.user){currentUser=me.user;await refresh();startTicker();currentView="dashboard";renderShell();return;}}
    catch(e){toast(e.message,"error");}
    renderAuth();
  })();
})();
