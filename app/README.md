# Staneal app

The working app: one server and one database shared by all five portals, so a booking made on the patient's phone appears on the clinic's computer at once.

It runs in **test mode** today. Sign-in codes are shown on screen instead of being sent by SMS, and only made-up data may be used.

## Try it on a phone

| | |
| --- | --- |
| Shared test server, any phone or computer | https://staneal.onrender.com |
| Practice version, no server | https://rajbir-singh-nitt.github.io/AIOHC/staneal/ |
| Android app file | https://github.com/RAJBIR-SINGH-NITT/AIOHC/releases/latest/download/Staneal.apk (opens the shared server; has the practice version inside for use without internet) |

The **practice version** has every feature but no server: the same server code runs inside the phone, with its own small database. It works offline, and nothing leaves the phone. Two phones do not see each other's bookings there, so tap the switch button at the top and play each person in turn.

- `npm run build:phone` makes it again from `public/`, `server/` and `local/` into `../staneal`. Do this and commit the result after changing the app.
- `phone/` makes the Android app: `start/` waits for the shared server and opens it, and `../staneal` travels along for use without internet. `.github/workflows/android.yml` checks the server with `test/live.mjs`, builds the app, opens it on a virtual phone, and publishes it from `main`.
- `phone/res/tryout.keystore` is a public test key, only so that a newer try-out installs over an older one. A Play Store version needs its own private key.

## Run it on your computer

1. Install [Node.js](https://nodejs.org) 22 or newer.
2. In this `app` folder run:

   ```
   npm install
   npm start
   ```
3. Open http://localhost:3000. Tap **Try it with sample people** to sign in as anyone.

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
| `ADMIN_PASSCODE` | Passcode for `ADMIN-01`, at least 8 characters. Used only on the first start |
| `TRUST_PROXY=1` | Set when the host puts a proxy in front of the app |

### Free hosting (Render and Neon)

The shared test server runs at https://staneal.onrender.com (Render, Singapore) with a Neon database, and updates itself from `main`. `../render.yaml` holds the same settings, to set up another copy:

1. Create a project at [neon.com](https://neon.com) in the Singapore region and copy its connection string.
2. Open https://render.com/deploy?repo=https://github.com/RAJBIR-SINGH-NITT/AIOHC , paste the connection string as `DATABASE_URL`, and choose an `ADMIN_PASSCODE`.

The free server sleeps after 15 minutes without visitors, and the next visit takes about a minute to open. Everyone who has the address can sign in with any number while it is in test mode, so use made-up data only.

Run one copy of the server. Live updates are sent from memory.

## Tests

`npm test` runs the server tests. `npm run test:browser` runs the whole journey in separate browsers against the server, and `npm run test:phone` plays it on one phone with the try-out version, including offline (both need Playwright).

## Not done yet

- Real SMS codes, and reminders by SMS, WhatsApp or phone call
- Hosting, backups and monitoring
- Privacy law (DPDP), prescription and telemedicine checks before any real patient uses it
- A native speaker's check of the Tamil and Hindi text. The administrator's pages are partly in English only.

Icons: [Lucide](https://lucide.dev) (ISC). Font: Plus Jakarta Sans (SIL Open Font License, `public/fonts/OFL.txt`).
