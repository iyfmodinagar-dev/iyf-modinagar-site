# ISKCON Sadhana Platform: backend

Zero-dependency Node.js backend (Node 22.13 or newer). SQLite database, scrypt password hashing, all from Node's built-in modules, so there is nothing to `npm install`.

## Run it

```
npm run seed                 # creates the real database with the launch admin
npm start                    # http://127.0.0.1:3000
npm test                     # runs the automated tests
npm run backup               # copies SQLite into data/backups/
```

The launch database is stored in `data/sadhana.db`. Uploads are stored under `data/uploads/`. The launch admin is `admin`; its initial password is read from `ADMIN_PASSWORD` in `.env` and must be changed after the first login.

For public deployment, set `NODE_ENV=production`, `HOST=0.0.0.0`, and `TRUST_PROXY=1` only behind a trusted reverse proxy. Serve the app over HTTPS and keep `data/` outside public web access.

Backups run automatically when the server starts and every `BACKUP_INTERVAL_HOURS` (24 hours by default). `BACKUP_KEEP` controls how many recent database backups are retained (30 by default). Use `npm run backup` for a manual copy.

Settings come from environment variables: `PORT`, `HOST`, `DATA_DIR`, `NODE_ENV=production`, `ADMIN_PASSWORD` (used by the seed), `SESSION_DAYS` (default 7), `TIMEZONE` (default `Asia/Kolkata`, decides when "today" changes), `UPLOADS_DIR` (default `data/uploads`), `TRUST_PROXY=1` (set when running behind a reverse proxy).

The first admin gets a generated password (printed once by the seed) and must change it at first login before any admin tool works.

The `public/` folder holds the front-end prototype, served as-is for now. It still uses its in-memory sample data until step 5.

## Build plan

| Step | What | Status |
|---|---|---|
| 1 | Backend, database schema, password hashing, seed, HTTP layer, tests | Done |
| 2 | Login, sessions, role checks, change/reset password, login lockout, ID creation | Done |
| 3 | Sadhana entries and the points engine on the server; classes, seva, chain rules, leaderboard | Done |
| 4 | Events, guest registration, safe uploads for event photos and payment screenshots, approvals | Done |
| 5 | Connect the front end to the API and tighten the security policy | Next |
| 6 | Deployment: HTTPS hosting, backups, production checklist | |

## API so far

| Method and path | Who | What |
|---|---|---|
| `GET /api/health` | anyone | server and database check |
| `POST /api/auth/login` | anyone | `{id, password}` sets the session cookie |
| `POST /api/auth/logout` | anyone | ends the session |
| `GET /api/auth/me` | logged in | me, plus my facilitator's name and contact |
| `POST /api/auth/change-password` | logged in | `{current, next}`; logs out other devices |
| `GET /api/users` | admin, facilitator | admin: everyone; facilitator: themselves and everyone below |
| `GET /api/users/:id` | logged in | only yourself, people below you, or anyone for the admin; otherwise 404 |
| `POST /api/admin/users` | admin | create a devotee ID; returns the temporary password once |
| `POST /api/admin/users/:id/reset-password` | admin | new temporary password; logs that person out everywhere |

| `PUT /api/sadhana/:date` | devotee, facilitator | save my sadhana for today or yesterday (yesterday, or editing after the day, is late) |
| `GET /api/sadhana` | devotee, facilitator | my recent entries with points (`?days=1..60`) |
| `GET /api/points/me` | devotee, facilitator | today/week/month/all-time totals, 7-day chart data, strictness, history |
| `GET /api/attendance/me`, `GET /api/seva/me` | devotee, facilitator | my class attendance (monthly percent) and my seva |
| `POST /api/seva/:id/done` | the person it was assigned to | mark my seva done |
| `GET /api/users/:id/sadhana`, `/points`, `/attendance`, `/seva` | admin, or someone above that person | same data for another person |
| `GET /api/users/:id/group` | admin, facilitator | a facilitator's group: direct people, everyone below, average, who needs attention |
| `GET /api/leaderboard?period=week\|month\|all` | anyone | top 10, names and scores only |
| `PATCH /api/admin/users/:id` | admin | edit name, phone, centre, position, role, facilitator (loops are refused) |
| `POST /api/admin/users/:id/deactivate`, `/activate` | admin | deactivate keeps records and moves the group up |
| `POST /api/admin/classes`, `GET /api/admin/classes[/:id]` | admin | create classes, list, roster |
| `PUT /api/admin/classes/:id/attendance` | admin | mark one devotee present or absent |
| `POST /api/admin/seva`, `GET /api/admin/seva` | admin | assign to one devotee or a whole care group; list |
| `DELETE /api/admin/sadhana/:userId/:date` | admin | delete a wrong entry from the last 7 days |
| `GET /api/admin/overview` | admin | counts, needs attention, top 5, registrations waiting |

| `GET /api/events` | anyone | open, upcoming events (no registrations or phone numbers); adds `mine` for a logged-in devotee |
| `GET /api/payment-info` | anyone | the payment QR address |
| `POST /api/events/:id/register`, `DELETE` | devotee, facilitator | register instantly (seats checked) or cancel (paid cancellations create a refund) |
| `GET /api/registrations/me` | devotee, facilitator | my registrations and payment status |
| `PUT /api/events/:id/screenshot` | the registrant | upload the payment screenshot (raw image body) |
| `POST /api/events/:id/payment` | the registrant | `{method: "scan" or "temple", utr?}` |
| `POST /api/events/:id/guest-registrations` | anyone | `{name, phone, people}`; returns a one-time `accessCode` |
| `POST /api/guest/lookup` | guest | `{phone, code}` shows the status of that registration |
| `PUT /api/guest/registrations/:id/screenshot` | guest | raw image body, code in the `X-Registration-Code` header |
| `POST /api/guest/registrations/:id/payment` | guest | `{code, method, utr?}` |
| `GET /api/registrations/:id/screenshot` | admin, or the devotee who sent it | the private screenshot |
| `GET /media/<name>` | anyone | event photos and the payment QR |
| `POST/GET/PATCH /api/admin/events`, `GET /api/admin/events/:id` | admin | create, list, edit (fee changes reprice unpaid registrations), detail |
| `PUT /api/admin/events/:id/photo`, `DELETE` | admin | event photo (raw image body) |
| `PUT /api/admin/payment-qr`, `DELETE` | admin | the temple's payment QR |
| `PUT /api/admin/events/:id/attendance` | admin | mark any devotee attended (walk-ins included) |
| `GET /api/admin/approvals` | admin | registrations waiting for approval |
| `POST /api/admin/registrations/:id/approve`, `/reject`, `/mark-unpaid`, `DELETE` | admin | confirm, reject with a reason, undo, remove |
| `POST /api/admin/refunds/:id/done` | admin | mark a refund as paid back |

## Uploads (photos, QR, screenshots)

- The file type is decided from the file's own first bytes: only JPEG, PNG and WebP. SVG, GIF, HTML and everything else are refused, whatever the label says.
- Every image is parsed and rebuilt before saving. That removes metadata (GPS location, camera, text) and anything appended after the image, and rejects damaged files, bad checksums and huge dimensions.
- Files get random 48-character names, are saved with owner-only permissions, and live outside the website folder (`data/uploads`).
- Event photos and the QR are public (`/media/`). Payment screenshots are private and only the admin or the person who sent them can fetch them.
- Limits: event photo 3 MB, QR 2 MB, screenshot 5 MB. Replacing or deleting something deletes the old file.
- Uploads are raw image bodies (`Content-Type: image/png` and so on), not forms. The front end should shrink images before sending.

## Guest registrations

A guest receives a one-time access code when they register. Phone number plus code is needed to look at the registration, send a screenshot or choose how to pay, so nobody can act on a registration just by knowing a phone number. Only a hash of the code is stored. Sign-ups are limited per address, and lookups are rate limited.

## Points (calculated only on the server)

Scores are never stored or sent by the browser: every request recalculates them from the entries, classes, seva and events. Deductions are multiplied by the devotee's strictness (Visitor x0.25, Bhakta x0.5, Aspiring x0.75, Shraddhavan x1, Bhakta-vriksha x1.25, Initiated x1.5) and are at least 1 point. A devotee is only penalised for days after their ID was created. The amounts live in `src/points.js` and are placeholders until you confirm them.

## Security built in

- Passwords are salted scrypt hashes. Session cookies hold a random token and the database stores only its SHA-256.
- Cookie: `HttpOnly`, `SameSite=Lax`, and in production `Secure` with the `__Host-` prefix.
- Unknown ID, wrong password and deactivated ID all give the same answer, and take the same time.
- Lockout: 5 wrong passwords lock an ID for 15 minutes, 30 lock an IP address. Guessing through change-password counts too.
- Permissions are checked on the server on every request. A person you may not see looks the same as one who does not exist.
- A deactivated devotee is logged out at once. A password reset logs the person out everywhere.
- Cross-site writes are refused (Origin check, JSON only, SameSite cookie). Admin actions are written to the audit log.
- The API returns names and notes as plain text. The front end must escape them when showing them (step 5).

## Layout

- `server.js`: starts the server.
- `src/migrations/`: the database, one file per version, with rules enforced by the database (ranges, one registration per phone per event, no reused transaction ID).
- `src/db.js`: opens the database and runs migrations (add new ones to the end of `MIGRATIONS`).
- `src/password.js`: hashing and the password policy (at least 8 characters).
- `src/http.js`: router, JSON body limits, security headers, safe static file serving.
- `src/auth.js`: sessions, cookies, lockout, permissions and chain visibility.
- `src/points.js`: the points engine and leaderboard. `src/dates.js`: dates in the temple's time zone. `src/validate.js`: input checks.
- `src/uploads.js`: safe image checking, rebuilding and storage. `src/events.js`: seats, payment steps and codes. `src/limits.js`: rate limits.
- `src/routes/`: API routes (health, auth, users, sadhana, admin, leaderboard, events, registrations).
- `test/`: automated tests (`node:test`).
