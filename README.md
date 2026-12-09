# CampusConnect — Run it on your computer

CampusConnect is a university platform where students report campus issues and share their skills, and admins review and manage them. It has a web frontend, a Node.js backend and a SQLite database, all in this folder.

---

## 1. What you need

- **Node.js 22.13 or newer** (this also installs `npm`)
- A web browser

No `npm install` is needed. The project has no external dependencies.

### Install Node.js (one time)
- **macOS / Windows:** download the **LTS** installer from https://nodejs.org and run it.
- **macOS with Homebrew:** `brew install node`
- **Linux:** use your package manager or https://nodejs.org (version 22+).

Close and reopen your terminal, then check:

    node -v        # must show v22.13.0 or higher

---

## 2. Start the app

1. Unzip the project and open a terminal **inside the folder that contains `server.js`**.
   - macOS/Linux: `cd path/to/campusconnect`
   - Windows: open the folder, click the address bar, type `cmd`, press Enter.
2. Run:

       npm start

3. You should see:

       CampusConnect running on http://localhost:3000  (development)

4. Open **http://localhost:3000** in your browser.

Keep the terminal window open while you use the site. Press **Ctrl + C** to stop the server.

> **Important:** always open the site through `http://localhost:3000`. Do **not** open `index.html` by double-clicking it or with VS Code Live Server, because there is no backend there and you will see "Request failed".

---

## 3. First-time use

**Student:** choose **Student** → **Create account** → fill in the form → you are signed in.

**Admin:** choose **Admin** → **Create account**. An invite code is required. In local development it is shown on the signup screen (default `CC-ADMIN-SETUP-26`).

**Guest mode:** in development, the login screen has *Continue as Guest Student / Admin* buttons for quick testing. Guests use a separate demo dataset and never see real records.

Try this flow to test everything:
1. As a student, report an issue.
2. Sign out, sign in as admin, open **Issue review** and approve it.
3. As another student, open **Campus issues** and click **Show interest**.
4. As admin, check **Student accounts** and **Talent directory**.

---

## 4. Settings (optional)

Copy `.env.example` to `.env` and edit it, then restart the server.

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | 3000 | Port the site runs on |
| `DATA_DIR` | ./data | Where the database file is stored |
| `ADMIN_INVITE_CODE` | CC-ADMIN-SETUP-26 | Code needed to create an admin account |
| `ALLOW_GUEST` | true (dev) | Show the demo guest buttons |
| `COOKIE_SECURE` | false | Set `true` when served over HTTPS |
| `SESSION_DAYS` | 7 | How long a login lasts |
| `NODE_ENV` | development | Use `production` when live |

---

## 5. Where is my data?

Everything is stored in **`data/campusconnect.db`** (created automatically on first run).

- **Back up:** copy the `data` folder.
- **Reset everything:** stop the server, delete the `data` folder, start again.
- **Look inside** (macOS/Linux have `sqlite3`):

      sqlite3 data/campusconnect.db "SELECT name, email, role FROM users;"

---

## 6. Run the automated tests

    npm test

This runs 23 end-to-end checks (sign-up, permissions, issue workflow, privacy, password reset) against a temporary database. Your real data is not touched.

---

## 7. Troubleshooting

| Problem | Fix |
|---|---|
| `npm: command not found` | Install Node.js (section 1), then reopen the terminal |
| `node -v` shows a version below 22.13 | Install the latest LTS from nodejs.org |
| `ENOENT … package.json` | You are in the wrong folder. `cd` into the one containing `server.js` |
| `EADDRINUSE` / port already in use | Another program uses port 3000. Run `PORT=3001 npm start` (Windows: `set PORT=3001 && npm start`) |
| "Request failed" or "server is not running" popup | Open http://localhost:3000, not the file or Live Server (port 5500) |
| Can't log in over an https tunnel link | Set `COOKIE_SECURE=true` in `.env` and restart |
| Forgot a password | Use **Reset it** on the login page with your recovery phrase |

---

## 8. Share with others for testing

- **Same Wi-Fi:** find your IP (`ipconfig getifaddr en0` on macOS, `ipconfig` on Windows) and share `http://YOUR-IP:3000`.
- **Over the internet (temporary):** with the server running, run `cloudflared tunnel --url http://localhost:3000` (or `ngrok http 3000`) and share the `https://…` link it prints.

Before sharing outside your own network, set in `.env`:

    ADMIN_INVITE_CODE=choose-a-long-secret
    ALLOW_GUEST=false
    COOKIE_SECURE=true

---

## 9. Project layout

    server.js        Web server, login/sessions, REST API
    db.js            Database tables
    config.js        Reads .env settings
    public/          Frontend (index.html, style.css, app.js)
    test/smoke.js    Automated tests
    .env.example     Settings template
    data/            Database (created on first run)

## 10. Security note

This build hashes passwords, enforces roles on the server and rate-limits login attempts. It is suitable for local use and testing. For a public launch, set `NODE_ENV=production`, a strong `ADMIN_INVITE_CODE`, `ALLOW_GUEST=false`, serve over HTTPS, and back up `data/`.


## Render deployment notes

- SQLite data is stored in `DATA_DIR` (default: `./data`). On Render, use a Persistent Disk mounted at `/var/data` and set the service environment variable `DATA_DIR=/var/data` before relying on the service for long-term data storage.
- Before changing or attaching storage, back up the current database. Do not delete the existing database or the `data` directory to troubleshoot login.
- After deployment, Render Logs show a `[database-check]` line with live account/record counts and an `[auth-check]` line after each login attempt. These diagnostics never print passwords, emails, staff IDs, or password hashes.
