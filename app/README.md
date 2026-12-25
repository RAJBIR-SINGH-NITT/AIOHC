# HealthAdda app

The working app: one server and one database shared by all five portals, so a booking made on the patient's phone appears on the clinic's computer at once.

It runs in **test mode** today. Sign-in codes are shown on screen instead of being sent by SMS, and only made-up data may be used.

## Run it on your computer

1. Install [Node.js](https://nodejs.org) 22 or newer.
2. In this `app` folder run:

   ```
   npm install
   npm start
   ```
3. Open http://localhost:3000. Sign-ins are listed at the bottom of the home page.

To try several people at once, use a different browser (or a private window) for each one.

To open it from a phone on the same Wi-Fi, start it with `HOST` set to `0.0.0.0` (PowerShell: `$env:HOST="0.0.0.0"; npm start`) and open `http://<your computer's IP address>:3000` on the phone. The QR camera needs https, so on a phone use the photo or code option until the app is hosted.

Data is kept in `app/data`. `npm run reset` clears it.

## How it is built

| Part | Where |
| --- | --- |
| Server (Node, Fastify) | `server/` |
| Database (Postgres) | `server/migrations/`. With no `DATABASE_URL`, an embedded Postgres is used. |
| Pages (plain JavaScript, Tamil, Hindi, English) | `public/` |
| Tests | `test/` |

- **Permissions** are checked on the server for every request (`canOpen` in `server/records.js`).
- **Records** are encrypted before they are saved, each patient with their own key. Those keys are locked with `APP_KEY`.
- The administrator is never sent a record. Someone who holds both the database and `APP_KEY` could decrypt records, so keep `APP_KEY` apart from database backups. This differs from the browser demo, where the key stayed in the browser. The server needs it so a patient who changes phones can still sign in, and so a family member can approve.

## Settings for hosting

| Variable | Meaning |
| --- | --- |
| `NODE_ENV=production` | Secure cookies, strict start-up checks |
| `DATABASE_URL` | Postgres address |
| `APP_KEY` | 32 random bytes in base64: `openssl rand -base64 32`. **If it is lost, no record can be opened again.** |
| `TEST_MODE=1` | Required until an SMS provider is connected |
| `ADMIN_PASSCODE` | Passcode for `ADMIN-01`, used only on the first start |
| `TRUST_PROXY=1` | Set when the host puts a proxy in front of the app |

Run one copy of the server. Live updates are sent from memory.

## Tests

`npm test` runs the server tests. `node test/e2e.mjs` runs the whole journey in separate browsers (needs Playwright).

## Not done yet

- Real SMS codes, and reminders by SMS, WhatsApp or phone call
- Hosting, backups and monitoring
- Privacy law (DPDP), prescription and telemedicine checks before any real patient uses it
- A native speaker's check of the new Tamil and Hindi text
