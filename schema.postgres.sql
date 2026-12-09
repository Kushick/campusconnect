CREATE TABLE IF NOT EXISTS users (
 id TEXT PRIMARY KEY, role TEXT NOT NULL CHECK(role IN ('student','admin')), name TEXT NOT NULL DEFAULT '', department TEXT NOT NULL DEFAULT '', student_id TEXT NOT NULL DEFAULT '', email TEXT, year TEXT NOT NULL DEFAULT '', password_hash TEXT NOT NULL, recovery_hash TEXT NOT NULL, rating DOUBLE PRECISION NOT NULL DEFAULT 5.0, missed_deadlines INTEGER NOT NULL DEFAULT 0, scope TEXT NOT NULL DEFAULT 'live', is_guest INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_student_email ON users(email,role,scope) WHERE email IS NOT NULL AND email<>'';
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_admin_staff ON users(student_id,role,scope) WHERE role='admin' AND student_id<>'';
CREATE TABLE IF NOT EXISTS issues (
 id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, title TEXT NOT NULL, category TEXT NOT NULL, location TEXT NOT NULL, impact TEXT NOT NULL, urgency TEXT NOT NULL, description TEXT NOT NULL, anonymous INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','in_progress','resolved','rejected')), scope TEXT NOT NULL DEFAULT 'live', created_at TEXT NOT NULL, updated_at TEXT, reviewed_at TEXT, reviewed_by TEXT, skills TEXT NOT NULL DEFAULT '[]'
);
CREATE INDEX IF NOT EXISTS idx_issues_scope_status ON issues(scope,status);
CREATE TABLE IF NOT EXISTS talents(id TEXT PRIMARY KEY,user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,headline TEXT NOT NULL DEFAULT '',bio TEXT NOT NULL DEFAULT '',skills TEXT NOT NULL DEFAULT '[]',availability TEXT NOT NULL DEFAULT 'Not specified',portfolio TEXT NOT NULL DEFAULT '',updated_at TEXT);
CREATE TABLE IF NOT EXISTS interests(id TEXT PRIMARY KEY,issue_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,created_at TEXT NOT NULL,UNIQUE(issue_id,user_id));
CREATE TABLE IF NOT EXISTS contributions(id TEXT PRIMARY KEY,issue_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,skills TEXT NOT NULL DEFAULT '[]',availability TEXT NOT NULL DEFAULT 'Not specified',message TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','accepted','rejected')),created_at TEXT NOT NULL,reviewed_at TEXT,reviewed_by TEXT,acknowledged_at TEXT,ack_note TEXT NOT NULL DEFAULT '',deadline_at TEXT,timer_label TEXT NOT NULL DEFAULT '',reported_at TEXT,report_note TEXT NOT NULL DEFAULT '',penalty_applied INTEGER NOT NULL DEFAULT 0,UNIQUE(issue_id,user_id));
CREATE INDEX IF NOT EXISTS idx_contributions_issue ON contributions(issue_id);
CREATE INDEX IF NOT EXISTS idx_contributions_user ON contributions(user_id);
CREATE TABLE IF NOT EXISTS notifications(id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,kind TEXT NOT NULL DEFAULT 'info',title TEXT NOT NULL,message TEXT NOT NULL,issue_id TEXT,contribution_id TEXT,dedupe_key TEXT,read_at TEXT,created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id,created_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_notifications_dedupe ON notifications(user_id,dedupe_key) WHERE dedupe_key IS NOT NULL;
CREATE TABLE IF NOT EXISTS sessions(token_hash TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,expires_at BIGINT NOT NULL);
CREATE TABLE IF NOT EXISTS audit(id TEXT PRIMARY KEY,action TEXT NOT NULL,detail TEXT,actor TEXT,at TEXT NOT NULL);
