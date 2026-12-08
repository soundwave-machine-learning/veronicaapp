# Veronica production runbook (Render)

For whoever operates Veronica's hosting. **The owner never needs this page.** Every live step here needs the founder's explicit authorization: deploying, merging into `main`, changing Render settings, or anything that costs money. Use fictional data for every test on the live service unless the owner approves otherwise.

## 0. Facts this runbook relies on
| | |
|---|---|
| Start command | `node dist/server/scripts/start.js` (in `render.yaml`). The launcher sets production mode and runs the server in the same process, so Render's stop signal (SIGTERM) reaches the server itself. |
| Graceful stop | On SIGTERM the server finishes open requests, closes the database and exits 0. The log shows `Veronica is stopping (SIGTERM): finishing open requests.` and then `Veronica stopped cleanly. The database is closed.` If connections stay open, the second line says it waited 5 seconds. Render's grace period is 30 s. |
| Database | `/var/data/veronica.db` on the persistent disk (`DATABASE_PATH`). |
| Schema | **5**. Older versions: `main` before v1.1 is schema 2. Upgrades run automatically at start, each step in its own transaction. Older code **refuses** a newer database and changes nothing. |
| Start-up refusals | Production refuses to start without `DATABASE_PATH`, without `APP_PASSWORD`, with a password under 8 characters, or when the port is taken. The log says why in plain words. |
| Health | `GET /api/health` returns `{"ok":true}`, with no sign-in needed. |
| Disk use | About 0.4 MB for 100 clients and 1,000 cleanings; 3.3 MB for ten times that. Each `npm run backup` copy is the same size. The 1 GB disk holds many years of data and hundreds of backup copies. |

## 1. Preflight (read-only)
1. In the Render dashboard, write down:
   - the service name, plan and branch, and whether auto-deploy is on;
   - the **currently deployed commit**;
   - the disk mount (`/var/data`) and whether the service was created from the **Blueprint** (`render.yaml`);
   - the current **Start Command**.
2. `GET https://<service>/api/health` must return `{"ok":true}`.
3. Confirm the release commit is the exact RC commit that independent QA accepted and that CI passed on.
4. Confirm `APP_PASSWORD` and `TZ` are set. **Never print or copy the password into notes.**

## 2. Backup before any deploy
1. Open Veronica, sign in, then **Settings → Download Backup**. Keep the file outside Render, privately.
2. Also make an exact copy on the disk. In Render: **Shell** → `npm run backup`. Note the printed file name. A shell copy is `veronica-YYYY-MM-DD-HHMMSS.db` in `/var/data/backups/`.
3. **Check the backup without changing anything:** in the Shell, run `npm run restore -- /var/data/backups/<file>`. The counts must look right.
4. Record the backup file names, the sha256 (`sha256sum <file>` in the Shell), the schema version shown in the JSON (`schemaVersion`) and where the outside copy is kept. Never record the data itself.
5. If no backup can be made or checked, **stop**.

## 3. Deploy (only with authorization)
1. Merge the approved commit into `main` through a reviewed pull request. If the merge creates a new commit, confirm its tree equals the accepted RC tree and that CI passed on it.
2. Render builds (`npm ci --include=dev && npm run build`) and starts the new version. Expect about a minute of downtime.
3. **Start command:**
   - **Service created from the Blueprint:** Render applies the new `startCommand` from `render.yaml` together with the new code. The build creates `dist/server/scripts/start.js` before the start, so the order is safe.
   - **Service created by hand** (the dashboard says `npm start`): the deploy still works, because `npm start` runs the same launcher. **After** the new version is live and healthy, set **Settings → Start Command** to `node dist/server/scripts/start.js` and save, which restarts the service. **Never change the dashboard command before this code is deployed.** Versions before v1.1 do not have `start.js` and would fail to start.
4. Watch **Logs**.
   - Expected from the old version: `Veronica is stopping (SIGTERM)…` and `Veronica stopped cleanly…`, if the old version already has this release's start command. Older versions log nothing on stop.
   - Expected from the new version: `Veronica is running on port … (all network interfaces). Database: /var/data/veronica.db`.
   - Schema upgrades run silently at start.

## 4. After the deploy: verification
1. `GET /api/health` returns `{"ok":true}`, over **HTTPS** with a valid certificate.
2. Sign in on the computer **and** on a physical phone. Every device stays signed in across the deploy unless the password changed.
3. **Today, Calendar, Clients, a client page and Money** show the same data as before the deploy: compare the client count and this month's figures with what was noted in step 2.
4. Payments marked before v1.1 show **"Marked paid before Veronica kept payment dates."** Their received date is unknown and is never guessed.
5. **Graceful stop on the real host:** **Manual Deploy → Restart service** (or deploy again). The logs must show both stop lines, and then the new start line. Then sign in again and confirm the data is still there.
6. Book a cleaning on the computer and see it on the phone, then the other way round. Use a fictional test client approved for live testing, and remove it afterwards with **Remove Client**. Nothing is ever hard-deleted.
7. Response headers on any page: `Content-Security-Policy`, `Strict-Transport-Security`, `X-Frame-Options: DENY`. The session cookie must be `Secure`, `HttpOnly` and `SameSite=Lax`.

## 5. If something is wrong: rollback
- **The app does not start.** Read the log line ("Veronica did not start: …"); it names the cause, for example a missing setting. Fix the setting; no data is touched.
- **A bug, with no schema change since the last version** (both versions at the same schema): Render **Deploys → Rollback** to the previous deploy. Data is untouched.
- **A bug after a schema upgrade** (for example, the first v1.1 deploy upgrades schema 2 → 5):
  - The old version **refuses** the upgraded database ("created by a newer version of Veronica"). It starts nothing and changes nothing.
  - **Prefer a forward fix:** deploy a corrected version of the new code.
  - **Only if the owner approves losing the changes made since the deploy:** restore the **pre-deploy backup** from step 2 into the old version, either with **Disks → Restore** to a snapshot from before the deploy, or in the Shell with `npm run restore -- <pre-deploy .db or .json> --yes` under the old version. Every write made after the deploy is lost unless it is entered again by hand.
  - **Never** edit the database by hand, and never try to "downgrade" a schema.
- **Data looks wrong:** stop using it, keep the evidence, and do not delete anything. `npm run restore -- <file>` (without `--yes`) shows what a backup holds, without changing anything.

## 6. Backups, routinely
- The owner downloads a backup weekly (**Settings → Download Backup**) and keeps it privately outside Render.
- Render takes daily disk snapshots.
- Before every deploy, follow step 2.
- Old `.db` copies in `/var/data/backups/` can be removed from the Shell when they are no longer needed. They contain customer data.

## 7. What CI proves, and what it does not
GitHub Actions runs, on Ubuntu and Windows:
- lint, typecheck, the unit/API and browser tests, and both audit scopes;
- the Docker privacy check;
- a **Linux production qualification** with the exact start command:
  - refusals and port conflict;
  - SIGTERM to the top-level process: exit 0, no leftover process, port released, both log lines, a write in flight kept or refused, integrity;
  - restart persistence and hard-stop recovery.

It does **not** prove Render itself (the disk, HTTPS, the real stop signal timing), or a physical phone. Sections 4 and 5 are the live checks.
