# Veronica

Veronica is a very simple appointment book for a small residential house-cleaning business.

It is built for an owner who is not very comfortable with computers, so it works like a paper appointment book: large text, large buttons, plain English and only four screens.

- **Today:** the date, how many cleanings there are today, a large **Next Cleaning** card (Directions, Call, Text, On My Way, Complete) and the day's schedule.
- **Calendar:** month and week views. Tap a day to see its cleanings and add another one.
- **Clients:** search by name, phone or address. Each client has a profile with their upcoming and past cleanings.
- **Settings:** business name, owner, phone, usual cleaning length and the two text-message templates.

Adding a cleaning takes three fields: **Client name → Date → Time → Add to Schedule**. Everything else (address, phone, price, notes, repeat) is optional and hidden under *More options*.

Veronica is **not** a CRM, an accounting system or a marketing tool. See [AGENTS.md](AGENTS.md) for the principles that keep it simple.

**Quick links:** [Getting started (for the owner)](docs/INSTALL_AND_START.md) · [User guide (for the owner)](docs/USER_GUIDE.md) · [Production runbook](docs/PRODUCTION_RUNBOOK.md) · [Production deployment](#production-deployment-render) · [First-time setup](#first-time-setup) · [Backing up](#backing-up-veronica) · [Restoring](#restoring-veronica) · [Updating](#updating-veronica) · [Moving to a new owner](#moving-veronica-to-a-new-owner)

---

## Technology

| Part | Choice | Why |
| --- | --- | --- |
| Web app | React 19 + TypeScript, built with Vite | One responsive app for laptop, tablet and phone |
| Data loading | TanStack Query | Every screen refreshes right after any change, with no page reloads |
| Server | Node.js 22 + Express 5 | Small, well known, easy to host |
| Database | SQLite (through `better-sqlite3`) | A single file on disk. It needs no separate database server and is easy to back up |
| Tests | Vitest + Supertest (logic and API), Playwright (real browser) | |
| Font | Atkinson Hyperlegible (bundled, no Google calls) | Designed for readability |

The server serves both the JSON API (`/api/...`) and the built web app, so production runs as **one process**.

## Project structure

```
shared/          Business logic used by both server and browser (pure TypeScript, fully unit-tested)
  dates.ts         Date/time math and plain-English formatting (no time-zone surprises)
  recurrence.ts    Repeat rules: every week / every 2 weeks / every month
  conflicts.ts     Double-booking detection
  templates.ts     Text-message templates ({client}, {date}, {time}, {business})
  validation.ts    Friendly input checking (names, dates, times, phones, prices)
  links.ts         tel:, sms: and maps links
  clients.ts       Client name matching and search
  daySummary.ts    Today's workload and Today's Money
  finance.ts       Day/week/month/year money summaries and safe CSV cells
  businessTime.ts  Business calendar dates in a time zone
  types.ts         Data shapes shared by API and UI
server/
  index.ts         Starts the server; refuses unsafe production settings
  app.ts           Express routes, security headers, friendly error handling
  db.ts            SQLite connection + schema migrations
  appointments.ts  Cleanings and repeating cleanings
  clients.ts       Clients (with safe "remove" = archive)
  payments.ts      Paid/unpaid, received dates, payment history
  finance.ts       Money summary and CSV export
  settings.ts      Business settings
  auth.ts          Single-password protection
  backup.ts        Backup export and restore
src/             The web app (React)
  pages/           Today, Calendar, Clients, Client profile, Cleaning details, Money, Settings, Sign in
  components/      Quick Add form, dialogs, buttons, lists, etc.
  pwa/             Install Veronica steps, install prompt, new-version banner
  styles.css       All styling (large, warm, responsive)
public/          PWA manifest, service worker, icons
scripts/         backup.ts, restore.ts, seed-demo.ts, make-icons.mjs
tests/           Unit tests (tests/unit) and API tests (tests/api)
docs/            INSTALL_AND_START.md: the owner's getting-started guide; USER_GUIDE.md: daily use; PRODUCTION_RUNBOOK.md: deploy, verify, roll back
e2e/             Browser tests for every required workflow, sign-in, first run and screen size
render.yaml      Render hosting configuration (the production host)
Dockerfile       Optional: run Veronica in Docker on any other host
```

## Local installation and development

You need **Node.js 22** (see `.nvmrc`).

```bash
npm install
cp .env.example .env      # the defaults work for local use (no password needed locally)
npm run dev               # open http://localhost:5173
```

`npm run dev` starts the API on port 3000 and the web app with live reload on port 5173. Both listen on this computer only (the API on `127.0.0.1`, the web app on `localhost`), so other devices on the same Wi-Fi cannot reach them. This does not depend on any firewall setting. (`LISTEN_HOST` can change the API's address; leave it unset unless you have a specific reason.)

To try Veronica with made-up demo data, use a separate database file:

```bash
DATABASE_PATH=./data/demo.db npm run seed:demo
DATABASE_PATH=./data/demo.db npm run dev
```

## Production build (any server)

```bash
npm ci --include=dev
npm run build     # web app -> dist/client, server -> dist/server
DATABASE_PATH=/path/on/persistent/disk/veronica.db APP_PASSWORD='a long password' TZ=America/Chicago npm start
```

On Windows (PowerShell), set the variables first, then start:

```powershell
npm ci --include=dev
npm run build
$env:DATABASE_PATH = 'C:\VeronicaData\veronica.db'
$env:APP_PASSWORD = 'a long password'
$env:TZ = 'America/Chicago'
npm start
```

`npm start` runs `scripts/start.ts`, which switches on production mode (`NODE_ENV=production`) the same way on Windows, Linux and macOS. In production mode Veronica **refuses to start** if `DATABASE_PATH` or `APP_PASSWORD` is missing, or if the password is shorter than 8 characters. This is on purpose: it stops the database from being created somewhere that gets wiped, and it keeps customer details from ever being public.

## Testing

```bash
npm run check       # lint + type check + unit/API tests + production build
npm run test:e2e    # builds, then runs the browser tests against the real production server
npm run perf -- perf-results   # optional: timing baseline on fictional 1,000- and 10,000-cleaning databases (run npm run build first)
```

- **Unit and API tests** (Vitest + Supertest) cover appointment creation, client matching, conflict detection, repeating dates, status, payment, message templates, validation, password protection, security headers, unsafe input, persistence across restarts, and backup/restore round trips.
- **Browser tests** (Playwright) start the production build with a password, on brand-new databases. They cover sign-in (wrong/right password, refresh, direct links, sign out), first-time setup on an empty database, and all 14 required workflows. They also check phone/text/maps links, confirmations, the phone layout, the absence of sideways scrolling at 1440/1024/768/390/320 px, and installability. An accessibility sweep of every screen at 1440 and 390 px checks accessible names, visible keyboard focus, 44 px touch targets, text contrast and keyboard-only booking. A control test proves the sweep catches planted defects. This is evidence for those checks, not a formal WCAG conformance claim.
- **Integration tests** (`tests/api/integration.test.ts`) call every API route signed out, upgrade databases through every schema version, restore backups made by every schema version, and run a backup → restore → restart round trip.

### Automatic checks on GitHub (CI)

`.github/workflows/ci.yml` runs on every push to `main` (and the listed development branches), on pull requests to `main`, and on demand. It only **tests**: it never deploys, and it uses no secrets. Render deploys from `main` by itself.

- **Tests** on Linux (Ubuntu 24.04) and Windows (Server 2025) with Node.js from `.nvmrc`: `npm ci`, native SQLite check, lint, type check, unit/API tests, build, browser tests.
- **Linux production start-up:** runs the built app with the exact Render start command (`node dist/server/scripts/start.js`) on a temporary database with fictional data. It checks the start-up refusals, binding, health, sign-in, protected customer data, saving, a port conflict, a graceful shutdown when the top-level process gets SIGTERM (exit 0, port released, no leftover process, a write in flight kept or cleanly refused, database integrity), data kept after a restart and after a hard stop (`.github/scripts/production-qualification.sh`).
- **Docker:** proves that database, backup and `.env` files stay out of the Docker build, then builds and starts the image (`.github/scripts/docker-context-check.sh`).
- **Dependency audit:** `npm audit --omit=dev` must be clean (blocking). The full `npm audit` is reported as a warning, because development tools never run on the server.

## Environment variables

| Name | Required in production | Example | Purpose |
| --- | --- | --- | --- |
| `APP_PASSWORD` | **Yes** (8+ characters) | *(your choice)* | The password to open Veronica. Never commit it. |
| `DATABASE_PATH` | **Yes** | `/var/data/veronica.db` | The SQLite file. **Must be on the persistent disk.** |
| `TZ` | Strongly recommended | `America/Chicago` | The business's time zone ([IANA name](https://en.wikipedia.org/wiki/List_of_tz_database_time_zones)), e.g. `America/Phoenix`, `America/Los_Angeles`, `America/Denver`, `America/Chicago`, `America/New_York` |
| `PORT` | No | `3000` | Set automatically by Render and Docker |
| `LISTEN_HOST` | No | *(unset)* | Leave unset. The address the server listens on: by default `127.0.0.1` (this computer only) in development and every network interface in production, which Render and Docker need. |
| `SESSION_SECRET` | No | *(random)* | Optional. Signs login cookies. If unset, Veronica creates a random secret and keeps it in the database. |
| `NODE_VERSION` | Render only | `22` | Tells Render which Node.js to use (already in `render.yaml`) |

On Render these are set in the dashboard: **your service → Environment**. Locally they go in `.env`, which Git ignores. Only `.env.example` (no real values) is committed.

## Database

- **SQLite** in one file (`DATABASE_PATH`), opened by the server with foreign keys on, WAL journal mode, and a 5-second busy timeout.
- **Setup is automatic.** On start, the server creates the file and folder if needed and runs any new schema migrations (`server/db.ts`). SQLite's `user_version` records which migrations have run. Each migration runs in a transaction. A database made by a *newer* version of Veronica is never opened by an older one.
- To change the schema later, **add** a new SQL string at the end of `MIGRATIONS`. Never edit one that has already shipped.
- When the host restarts or redeploys, the server finishes open requests and closes the database cleanly (it handles SIGTERM).
- Tables: `settings` (one row), `clients`, `series` (repeat rules), `appointments` (one row per cleaning, linked to its client by `client_id`), and `app_meta` (the random cookie-signing secret; not business data). Prices are stored in cents. Dates are `YYYY-MM-DD` and times are 24-hour `HH:MM` wall-clock values.

## Data persistence

All business data lives in the one SQLite file at `DATABASE_PATH`. On Render that file is on the persistent disk, so it survives page refreshes, browser restarts, server restarts and new deployments. Browsers store no business data (only the sign-in cookie), so the laptop and the phone always show the same schedule.

Business history is never thrown away:

- Completed and canceled cleanings stay in the database and in client history. "Cancel appointment" only sets the status to *Canceled*.
- "Remove client" only hides the client. Their history stays, and they can be brought back from the Clients page. The database refuses to delete a client who has cleanings.
- The only rows ever deleted are *future, still-just-planned* repeat cleanings (scheduled, unpaid) when a repeat is stopped or changed (see [Repeating cleanings](#repeating-cleanings-how-recurrence-works)).

---

## Production deployment (Render)

Veronica runs on **[Render](https://render.com)**. It was chosen because it is the simplest fit for this app:

- It deploys straight from GitHub, and redeploys by itself whenever `main` changes.
- It runs the Node.js server as is, with nothing to rewrite.
- It has **persistent disks**, so the SQLite file survives restarts and deploys. It also **snapshots the disk automatically every day**.
- It gives you a free HTTPS address (`https://<name>.onrender.com`) and optional custom domains.
- The whole setup lives in [`render.yaml`](render.yaml), so there is little to click and little to get wrong.

**Cost:** a disk needs a paid instance. The smallest (**Starter**, about $7/month) plus a 1 GB disk (about $0.25/month) is plenty for one business. Check Render's pricing page for current prices. The free plan can't be used, because it has no disk and would lose data.

What `render.yaml` sets up:

| Setting | Value |
| --- | --- |
| Service | Web service `veronica`, Node runtime, Starter plan, deploys branch `main` automatically |
| Build | `npm ci --include=dev && npm run build` |
| Start | `node dist/server/scripts/start.js` (the same launcher as `npm start`, run directly so the server itself receives Render's stop signal) |
| Health check | `/api/health` |
| Persistent disk | `veronica-data`, 1 GB, mounted at **`/var/data`** |
| `DATABASE_PATH` | **`/var/data/veronica.db`** (on the disk) |
| `APP_PASSWORD`, `TZ` | Asked for when you create the service (never stored in Git) |

> Anything outside `/var/data` is wiped on every deploy. That is why the database, and the backups made on the server, live in `/var/data`.

### Step by step

1. **Connect GitHub.** Create an account at render.com. Choose **Sign up with GitHub** (or later: Account Settings → GitHub → Connect). Allow Render to see the `veronicaapp` repository.
2. **Create the service.** In the Render dashboard, click **New → Blueprint**. Pick the `veronicaapp` repository and the `main` branch. Render reads `render.yaml` and shows one web service, **veronica**, with a disk.
3. **Persistent storage** is created by the Blueprint: a 1 GB disk named `veronica-data`.
4. **Mounting it** is also done by the Blueprint: the disk is mounted at `/var/data`. You can see it under your service → **Disks**.
5. **`DATABASE_PATH`** is preset to `/var/data/veronica.db`. Don't change it. If it ever points outside `/var/data`, data will be lost on the next deploy.
6. **`APP_PASSWORD`**: Render asks for it before creating the service. Type a password of at least 8 characters that your mom can type on her phone, e.g. three words with spaces. Keep a copy somewhere safe, such as a password manager. To change it later: your service → **Environment** → edit `APP_PASSWORD` → **Save Changes** (Render redeploys, and every device has to sign in again).
7. **`TZ`**: Render also asks for this. Enter the business's time zone, for example `America/Phoenix` (Arizona, no daylight saving), `America/Los_Angeles`, `America/Denver`, `America/Chicago` or `America/New_York`. It can be changed later in the same Environment page.
8. **Deploy.** Click **Apply** (or **Create**). The first build takes a few minutes. Watch **Logs** until you see `Veronica is running on port 10000. Database: /var/data/veronica.db` (the port number may differ; the database path must be `/var/data/...`).
9. **Open Veronica.** The address is shown at the top of the service page, e.g. `https://veronica-abcd.onrender.com`. Open it on the laptop, sign in, and **bookmark it**. Open the same address on the phone, sign in, and (optionally) add it to the home screen:
   - **iPhone (Safari):** Share button → *Add to Home Screen*.
   - **Android (Chrome):** menu ⋮ → *Add to Home screen* / *Install app*.
10. **Verify that data persists.** Add a made-up test client (for example "Test Person", phone `555-010-0199`). Then:
    - Reload the page on the laptop and check that it's still there. Open Veronica on the phone and check that it's there too (same data).
    - In Render, click **Manual Deploy → Deploy latest commit** (this is a full redeploy). When it's live again, reload Veronica: the test client must still be there.
    - Remove the test client (Clients → Test Person → Remove Client) when done.

If the service fails to start, the **Logs** tab says why in plain words. For example, *"Veronica did not start: APP_PASSWORD is not set"* means Environment is missing a value.

*Optional: custom domain.* Your service → **Settings → Custom Domains** → add e.g. `schedule.example.com` and follow the DNS instructions. Render provides HTTPS for it automatically.

## First-time setup

After the first deploy, the owner does everything in the app. No developer or database editing is needed:

1. Open the Veronica address and sign in with the password.
2. The Today screen says *"Welcome to Veronica!"*. Click **Open Settings**.
3. Enter the **Business name**, **Owner name** and **Business phone**.
4. Choose **How long a cleaning usually takes** (2 hours to start with).
5. Read the two message templates. The *Example* under each shows exactly what customers will receive. Change the wording if you like.
6. Click **Save Settings**.
7. Go to **Clients → Add Your First Client** (only the name is required), or just use **Add Cleaning**: typing a new name creates the client automatically.
8. Schedule the first cleaning: **Add Cleaning** → client → date → time → **Add to Schedule**.

## Backing up Veronica

Customer information is important. There are three layers of protection, from easiest to most thorough:

1. **Automatic daily disk snapshots (Render).** Render snapshots the persistent disk every day and keeps recent snapshots, typically the last 7 days. Nothing to set up. See them under your service → **Disks**. These protect against mistakes and disk problems, but they live inside Render.
2. **Download Backup (in the app), which copies data off the server. Do this weekly.** In Veronica: **Settings → Download Backup**. This downloads `veronica-backup-YYYY-MM-DD.json`, a complete copy of all clients, cleanings (including repeats, prices, paid/unpaid, completed and canceled), settings and message templates. Save it somewhere outside Render, such as the laptop plus a cloud drive (Google Drive, iCloud, Dropbox). It requires being signed in, and the file contains private customer information, so keep it private.
3. **Exact database copies on the server** (optional, for technical users). Your service → **Shell**, then run:
   ```bash
   npm run backup
   ```
   This makes a consistent copy of the live SQLite file, safely, while Veronica is running. It is saved to `/var/data/backups/veronica-YYYY-MM-DD-HHMMSS.db`, on the persistent disk. To copy one to your computer, use Render's SSH access. Add your public SSH key under Render **Account Settings → SSH Public Keys**, then use the SSH address shown under your service → **Connect → SSH**:
   ```bash
   scp -s <your-service-ssh-address>:/var/data/backups/veronica-2026-09-29-103000.db .
   ```
   Old copies can be deleted from the Shell with `rm /var/data/backups/<file>`.

**Simple routine:** Render's daily snapshots run by themselves. Click *Download Backup* once a week (and before any big change) and keep the file somewhere safe.

## Restoring Veronica

A restore replaces **all** current business data with the backup. Before replacing anything, the restore tool saves the current data to `/var/data/backups/before-restore-<time>.db`, so a restore can itself be undone.

**A. Undo a recent mistake, or recover from a disk problem (service still exists).** Render dashboard → your service → **Disks** → pick a snapshot from before the problem → **Restore**. Render restores the disk and restarts Veronica.

**B. Restore from a downloaded backup file (e.g. the server or service is gone).**

1. If needed, create a fresh service by following [Production deployment](#production-deployment-render).
2. Put the backup file on the disk. Set up SSH as described in *Backing up* above, then run:
   ```bash
   scp -s veronica-backup-2026-09-29.json <your-service-ssh-address>:/var/data/
   ```
3. Open your service → **Shell** and **check** the file first. This changes nothing and shows what is inside:
   ```bash
   npm run restore -- /var/data/veronica-backup-2026-09-29.json
   ```
4. If the numbers look right, restore it:
   ```bash
   npm run restore -- /var/data/veronica-backup-2026-09-29.json --yes
   ```
   `.db` copies made by `npm run backup` work the same way. This is safe while Veronica is running, and no restart is needed.

**Verify the restore:**

- The tool prints `Restore complete: N clients, N cleanings, …`. These must match the numbers it showed for the backup (it warns if they don't).
- Open Veronica and reload. Check **Settings** (business name, templates), the **Clients** list, one client's **Past Cleanings** (paid/unpaid, completed), and a repeating client's upcoming cleanings on the **Calendar**.
- Remove the uploaded file when done: `rm /var/data/veronica-backup-2026-09-29.json`.

*Restoring on a computer instead* (e.g. to look at old data): `npm install && npm run build`, then `DATABASE_PATH=./data/restored.db npm run restore -- backup.json --yes`, then `DATABASE_PATH=./data/restored.db npm run dev`.

## Updating Veronica

1. Before a big update, click **Settings → Download Backup** (just in case).
2. Merge the change into the `main` branch on GitHub (normally through a pull request, after `npm run check` and `npm run test:e2e` pass).
3. Render deploys `main` automatically. Watch the service's **Events/Logs**. Veronica is unavailable for about a minute while the new version starts: with a disk, Render stops the old version before starting the new one.
4. Data is untouched, because it lives on the disk. Any schema changes run automatically on start. Everyone stays signed in.
5. Phones and laptops get the new version the next time Veronica is opened or reloaded. The service worker always checks the network first, so nobody is stuck on an old version, including home-screen installs.

To roll back, use Render's **Deploys** list → an earlier deploy → **Rollback**. The data stays as it is. (A rollback across a database schema change is refused on purpose. In that case, deploy a fixed newer version instead, or follow the pre-deploy backup path in the [production runbook](docs/PRODUCTION_RUNBOOK.md#5-if-something-is-wrong-rollback).)

## Moving Veronica to a new owner

Nothing about the owner is hard-coded. Everything that identifies the business can be changed without touching clients, cleanings, history or payments:

1. **In the app:** Settings → change **Business name**, **Owner name**, **Business phone**, and adjust both **message templates** if needed → **Save Settings**.
2. **New password:** Render → your service → **Environment** → change `APP_PASSWORD` → **Save Changes**. All old devices are signed out, and the new owner signs in with the new password.
3. **Time zone,** if the business moves: change `TZ` in the same place.
4. **Handing over the hosting.** Pick one:
   - *Keep the same service:* add the new owner to your Render workspace (Workspace settings → Members) and hand over billing, or keep paying for them.
   - *The new owner runs their own copy:* they copy or fork this GitHub repository and follow [Production deployment](#production-deployment-render) with their own Render account. You then click **Download Backup**, and they restore it with [Restoring Veronica, option B](#restoring-veronica). Everything comes across: clients, notes, cleanings, repeats, prices, paid/unpaid, completed/canceled history, settings and templates.
5. Give the new owner the backup routine (weekly **Download Backup**). Delete any old backup files you no longer need, because they contain customer information.

## Money and payments (how the figures are worked out)

Veronica keeps simple, truthful money figures for a cleaning business. They are **operational summaries, not accounting records or tax statements**. There are no partial payments, invoices, taxes or card processing. Amounts are kept in whole cents, so totals never drift.

**Marking paid.** **Mark Paid** asks one question: *Money received on* (today is filled in). Choose an earlier day if the client paid late or in advance. Future dates are refused. Veronica stores two things:
- the **received date** you confirm, which is a business date;
- the exact moment it was recorded, in UTC.

**Business dates.** Business dates use the server's time zone (`TZ`, see [Environment variables](#environment-variables)). The app asks the server for this zone, so a phone set to another zone still records the business date.

**Payments from before v1.1.** Payments marked before this version have **no received date**. Veronica shows "received date not recorded" and never guesses one, either from the cleaning date or the upgrade date. You can add the real date on the cleaning (**Add date**).

**Corrections and refunds.**
- **Change date** corrects the received date.
- **Mark Unpaid** (with a confirmation) is for a mistake or a refund. It removes the payment from *Money received*.

Every mark, reversal and date change is kept in the cleaning's **Payment history**. A double tap or a retried request is recorded only once. If another screen changed the payment meanwhile, Veronica refuses to overwrite it and asks you to check.

**The Money page** (Settings → **See Money Summary**, or the link under Today's Money) shows a day, week (Sunday to Saturday), month or year, with **Previous** and **Next** buttons. It has two separate figures.

*Money received* is counted by the **date the money arrived**, whatever the cleaning's own date or status:
- a payment in advance counts on the day it arrived;
- a late payment counts on the day it arrived;
- a canceled cleaning that was paid keeps counting until you mark it unpaid (refund).

*Cleanings this period* is counted by **each cleaning's own date**, with canceled cleanings left out:

| Figure | Meaning |
|---|---|
| Expected | The booked prices of those cleanings |
| Marked paid | The part of Expected that is marked Paid (whenever the money arrived) |
| Still unpaid | Expected minus Marked paid |

Cleanings with no price are counted separately and never guessed. Older payments with no received date are listed as such.

**Example.** A $120 cleaning on June 28, paid on July 2, appears in:
- June: *Expected* and *Marked paid*;
- July: *Money received*.

It is never counted twice in the same figure.

**Today's Money** on the Today screen is unchanged. It covers *today's cleanings* only, and "Marked paid" there means marked Paid, not money received today.

**Print and CSV.** The Money page can be printed or downloaded as CSV for the chosen period. The CSV has:
- the totals;
- one row per cleaning: cleaning date, time, client name, status, price, payment and received date.

It never has addresses, phone numbers, client notes, preferences or cleaning notes. Text that a spreadsheet could run as a formula is made safe. Nothing is shared automatically. Sign-in is required.

## Repeating cleanings (how recurrence works)

- A repeating cleaning creates one row in `series` (start date, time, how often: `weekly`, `biweekly` or `monthly`).
- Real `appointments` rows are created from it about **6 months ahead**. When someone looks further ahead in the calendar, more are created on demand, up to 5 years. `series.next_index` remembers which occurrence comes next, so a cleaning is never created twice. Nothing is ever re-created after it was moved or canceled.
- Occurrence *N* is always calculated from the start date, never from the previous one. Monthly repeats therefore don't drift: a repeat that starts Jan 31 goes Feb 28 → Mar 31 → Apr 30.
- Because every cleaning is an ordinary row, each one can be completed, paid, moved or canceled **on its own** without affecting the others. That is the default whenever a repeating cleaning is edited or rescheduled.
- **"This and all later cleanings"** (in Edit/Reschedule, with a confirmation) ends the old series just before this cleaning and starts a new series from the new date and time. Later cleanings that are still just planned (scheduled and unpaid) are replaced. Completed, canceled and paid ones are never touched.
- **"Stop Repeating After This"** (with a confirmation) ends the series at that cleaning and removes the later planned (scheduled, unpaid) ones from the calendar.
- New repeats are checked for double bookings on **every** date that is created, not just the first.

## Double-booking protection

Each cleaning blocks out its length. The length defaults to Settings → *How long a cleaning usually takes* (initially 2 hours) and can be changed per cleaning in Edit. If a new or moved cleaning overlaps another one, Veronica shows *"You already have a cleaning scheduled around this time."* along with the other cleaning, and offers **Change Time**. It never double-books silently. The owner can still choose **Book It Anyway** on purpose. Canceled cleanings never count, and back-to-back cleanings (one ends at 12:00, the next starts at 12:00) are fine.

- **Free times offered.** When the time is taken, Veronica lists up to three free start times on that day at the same length, for example *Use 2:00 PM*. Later times come first, then earlier ones, on the 15-minute grid between 6:00 AM and 9:00 PM. They are worked out only from cleanings already booked. For a repeating cleaning, a time is offered only if it is free on every repeat that was checked. Picking one fills in the time, and you still press Add to Schedule. If nothing fits, none is offered.
- **No double booking from two screens.** The check and the save happen together in one database transaction. If the phone and the laptop book the same time at the same moment, one is saved and the other gets the warning.
- **Double bookings stay visible.** A cleaning that overlaps another one is marked **Overlaps another cleaning** everywhere it is listed: the Today schedule, Tomorrow, the Calendar and the cleaning page. That covers one booked with *Book It Anyway*, or a repeat added later as the calendar fills in further ahead.
- **Moving "this and all later" repeats.** Completed, canceled and paid-in-advance cleanings stay where they are, and Veronica never adds a second visit for that client on those days.

## How phone calls, texts and directions work

Veronica does **not** send texts or place calls itself, and it uses no paid SMS or maps service. It opens the phone's own apps with everything filled in, and the user presses **Send** or **Call**.

- **Call:** a `tel:` link with the client's number (for example `tel:+15550100101`).
- **Text Customer:** an `sms:` link with the client's number and the reminder template filled in. **On My Way** works the same way with the On My Way template. iPhones and iPads get `sms:NUMBER&body=MESSAGE`, and Android and other devices get `sms:NUMBER?body=MESSAGE`. The message is URL-encoded. The placeholders `{client}` (the client's first name), `{date}` (e.g. "Tuesday, September 29"), `{time}` (e.g. "10:00 AM") and `{business}` are filled in before the link opens.
- **Directions:** iPhones open Apple Maps (`https://maps.apple.com/?daddr=ADDRESS`). Everything else opens Google Maps (`https://www.google.com/maps/dir/?api=1&destination=ADDRESS`), which opens the Maps app on Android and the website on a computer. The address is URL-encoded, and no API key is needed.
- If a client has no phone number or address, those buttons are hidden, and a short note with an "Add" link appears instead.
- **See the messages before sending** (under the buttons) shows the exact reminder and On My Way text that will open in the messaging app. Settings shows how long each template is and whether it may arrive as more than one text. Emoji and some accented letters make each text shorter. Client notes and cleaning preferences are never put in messages.

On a laptop, the Call and Text links open whatever the computer uses for calls and messages (for example FaceTime/Messages on a Mac, or Phone Link on Windows), or they may do nothing. That is expected. These actions are mainly for the phone.

## Week plan and printed schedule

The Calendar's **Week** view shows how many cleanings are booked that week and their total booked time (cleaning time only, never driving time). **Print Schedule** prints the week as a simple table: day, time, client, address and status. Client notes, preferences and cleaning notes are never printed.

## Installing on a phone or computer (PWA)

Veronica works fine in a normal browser tab. It can also be added to the home screen so it opens like an app:

- **iPhone/iPad (Safari):** Share button → *Add to Home Screen*.
- **Android (Chrome):** menu ⋮ → *Install app* / *Add to Home screen*.
- **Computer (Chrome/Edge):** the install icon in the address bar.

**Settings → Install Veronica** shows these steps for the device in use (the detected device first, the others under *Steps for other devices*). On Chrome, Edge and Android an **Install Veronica** button also appears, but only after the browser fires `beforeinstallprompt`, so Veronica never shows a button the browser cannot honour. Inside an installed app the section says *Veronica is installed on this device*. The owner's step-by-step guide is [docs/INSTALL_AND_START.md](docs/INSTALL_AND_START.md).

The manifest has an explicit `"id": "/"`. It is the same id browsers derived from `start_url` before, so existing home-screen installs keep their identity.

The service worker (`public/sw.js`) only makes the app installable and lets the app screen open on a poor connection. It never stores business data: everything under `/api/` always comes from the server. It fetches pages and files from the network *first*, and a new version of it takes over immediately, so a new deployment reaches every device on its next load. When a new service worker takes over an open page, Veronica shows *A new version of Veronica is ready.* with **Reload** and **Later**. It never reloads by itself, because a form may be half filled. The banner appears only when the server's page names different app files than the open page is running, so the takeover right after a deployment's first load (already the new version) shows nothing. With no connection and no saved app screen, a navigation gets a small self-contained *You're offline* page (no business data) instead of the browser's error page. The cache name is `veronica-shell-v3`; older caches are deleted when the new worker activates. Installing requires HTTPS (Render provides it), except on `localhost`. If the service worker ever misbehaves, deploy a `public/sw.js` that calls `self.registration.unregister()`.

## Using Veronica on several devices (sync)

The server's database is the only copy of the business data. Phones and computers show what the server holds; they do not keep their own copy.

- **Refresh (polling, not push):** every visible screen re-reads its data every **15 seconds**, and at once when the window is brought back or the connection returns. Measured on the test machine: a booking made on the computer appeared on an open phone screen in about 15 s, and a change made on the phone appeared on the computer 0.1 s after it was looked at again. A hidden tab or an offline device does not refresh. About 14 small requests in 30 s while Today is shown, none while hidden.
- **No silent overwrites:** clients, cleanings and Settings carry a `revision` that goes up with every change. Every save sends the revision its screen showed. If another device changed the record first, nothing is saved and the screen says *This was changed on another device. Your changes were not saved.* Forms offer **Load Latest**, which fills in what the other device saved, so the change can be made again on top of it. Buttons such as Mark Complete refresh the screen to the latest version. A request without a revision (a page from before this version) behaves as before.
- **One effect per change:** each attempted change gets a request id. A double tap, or tapping again after the answer was lost, is applied once. The server keeps the ids for 30 days in `request_log`, so this also holds across a restart. The same id with different details is refused. Changes are never retried automatically. In the normal app they are never queued while offline; the only exception is **Mark Complete** on the opt-in offline schedule (below), which says *Pending* until the server confirms.
- **Connection state in words:** *You're offline* or *Can't reach Veronica right now*, shown only when something is wrong. A failed refresh keeps the last confirmed screen instead of replacing it with an error. Nothing is shown as saved until the server confirms. If the session ends, every signed-in answer is cleared from memory before the sign-in screen appears.
- **Settings saved on another device** appear by themselves on an untouched Settings screen. A Settings screen being edited keeps what is typed.

## Offline schedule (optional, per device)

Off by default. The owner can turn it on in **Settings → Offline schedule on this device**, but only after ticking *This is my own device*. It is meant for a trusted phone used on the road.

- **What is kept, in the browser's IndexedDB (`veronica-offline`):** today's and tomorrow's cleanings (business time zone). For each one: the time, length, status, revision, and a short client name such as "Maria G.". The server builds this list (`GET /api/offline/schedule`), and the browser filters it again through the same allowlist (`shared/offline.ts`). **Never kept:** addresses, phone numbers, notes, gate codes or key details, prices, payments, full names, API answers, cookies or backups.
- **For how long:** at most 24 hours after the last update. It is refreshed about every minute while Veronica is open with a connection. An older copy is hidden and deleted. So is a copy that seems to have been saved "in the future" (the device clock went back).
- **Not encrypted by Veronica.** While offline, anyone who can open the device can see it without the password. Its protections are opt-in, the short list, the short lifetime and the device's own screen lock.
- **Offline, the only change allowed is Mark Complete for today's cleanings.** It is queued once, even after a double tap or a reload, and shows *Pending* (with **Undo**) until the server confirms. It then shows *Synced*, *Conflict* (another device changed the cleaning first; nothing is overwritten), *Failed* (after 3 attempts without an answer, or a refusal), or *Not sent*.
- **Reconnecting:** Veronica first asks the server who it is. If the session ended, it shows the sign-in screen and sends nothing until the owner signs in. Each queued change carries a fingerprint of the server's password-based key. If the password (or `SESSION_SECRET`) changed since, nothing is sent and the old schedule is deleted. Changes are sent one at a time, each with its request id (applied once) and the revision the owner saw (stale → Conflict). The server stamps completion times with its own clock.
- **Clearing:** **Turn Off and Delete**, or **Sign Out**, deletes the whole database. If changes are still waiting, Veronica asks first. Other open tabs drop what they show at once.
- The service worker is unchanged: network-first, and it never caches `/api/`.

## Business time zone

**Settings → Scheduling → Business time zone** decides what *Today* and *Tomorrow* mean for the business on every phone and computer, wherever it is. A phone in Tokyo and a laptop in Denver show the same Today. One shared rule (`businessDates` in `shared/businessTime.ts`) is used by the server (repeat horizons, money summaries, payment dates, the backup file name) and by every browser. Until a zone is chosen, the server's `TZ` is used, exactly as before. The signed-in app waits for the zone before showing any screen, so dates never flash.

The list shows the common US zones and UTC first, then **Other time zones**: every zone the browser knows, plus any zone the screen is using (the saved zone or the server's, even an alias such as `US/Arizona`). So a valid zone never disappears from the list because another one was selected or saved, and saving Settings never switches the zone shown.

## Security and privacy

- **One password** (`APP_PASSWORD`) protects everything. Every API route with customer data returns *401* without a valid sign-in (tested). The sign-in cookie is `HttpOnly`, `Secure` (in production), `SameSite=Lax`, lasts one year, and is signed with a random secret plus the password. Changing the password signs every device out. Repeated wrong passwords are slowed down (10 tries per 15 minutes).
- **Headers:** Content-Security-Policy (no inline scripts or styles), HSTS behind HTTPS, `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy`, and a minimal `Permissions-Policy`.
- **Input:** all SQL uses bound parameters. Names, addresses, notes and settings are shown as plain text by React (never as HTML). Message templates only fill in the four known words, and the result is URL-encoded into the `sms:` link. Request bodies are limited to 100 KB.
- **Privacy:** the server logs only start-up messages and unexpected errors (never request bodies or customer details). Error messages shown to the owner are plain sentences, with no stack traces, SQL or file paths.
- **Repository hygiene:** this repository is public. Never commit real client names, phone numbers, addresses, appointment data, database files, backups, `.env` files, passwords or keys. `.gitignore` and `.dockerignore` exclude `.env` files (and renamed copies such as `*.env`), `data/`, `backups/`, SQLite databases with their `-wal`/`-shm` side files, and downloaded `veronica-backup-*` files, in every folder. Still, save downloaded backups outside the project folder. Demo and test data uses clearly fictional people, `555-010-xxxx` numbers and made-up streets.

## Other ways to host (optional)

Render is the supported host. To run Veronica elsewhere, the included `Dockerfile` works on any Docker host with a volume:

```bash
docker build -t veronica .
docker run -d --name veronica -p 3000:3000 -v veronica-data:/data \
  -e APP_PASSWORD='a long password' -e TZ='America/Chicago' --restart unless-stopped veronica
```

The image stores the database at `/data/veronica.db`, and needs HTTPS in front of it (e.g. Caddy).
