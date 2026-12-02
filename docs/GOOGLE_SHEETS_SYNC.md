# Sync to Google Sheets (fork add-on)

This fork (amav-shared/openGym) runs the app with no server: it is published as plain files on
GitHub Pages, you tap **Continue without account** once, and everything stays on the device.
**Settings → Data & backup → Sync to Google Sheets** keeps a copy in a spreadsheet in your own
Google Drive, so the data survives a lost phone or a cleared browser, another device can pick it
up, and Claude can read it through its Google Sheets connector.

Nothing here is in upstream openGym. The code is in new files (`frontend/src/lib/gsheets.js`,
`gsheets-run.js`, `gsheets-tables.js`, `frontend/src/components/GoogleSheetsSync.jsx`) plus a few
lines in `main.jsx`, `App.jsx` and `views/Settings.jsx`, so merges from upstream stay simple. The
screens are English only on purpose: no keys in the 26 language packs.

## What the spreadsheet holds

One spreadsheet called **openGym**, with four tabs:

| Tab | What is in it |
|---|---|
| `Sets` | One row per completed set: date, times, workout, exercise, set, type, weight, unit, reps, RPE, RIR, distance, seconds, notes. The same columns as Export as spreadsheet (CSV) |
| `Body` | One row per weigh-in day: weight and measurements |
| `Routines` | One row per exercise in each routine, in order: sets, reps, rep range, weight, progression, superset |
| `_state` (hidden) | The whole profile as JSON, split over cells. This is what a restore and a merge read |

The three readable tabs are rewritten from the app on every sync. **Edits made in the spreadsheet
are not read back into the app**, and are overwritten by the next sync. Google keeps the earlier
versions of the spreadsheet (File → Version history).

## When it syncs

- After you connect, right away.
- About 5 seconds after you finish a workout.
- Once a day when the app is open (on start, when you come back to it, and every hour while open).
- Whenever you tap **Sync now**.

A sync first reads `_state`. When another device wrote it since this device last synced, the two
copies are merged the way openGym merges two devices on a server (the newest edit of each field
wins, deletions stay deleted), then the result goes up. A workout running on this device is kept.

Google's sign-in for browser apps lasts about an hour and cannot renew itself. After that, an
automatic sync waits, and when one is due the app shows a small **Time to sync with Google Sheets**
bar (never during a workout). Tap **Sync**: the page goes to Google and comes straight back
(usually without asking anything once you have agreed the first time).

## Setting it up

### 1. Google Cloud (about 5 minutes, free)

1. Go to [console.cloud.google.com](https://console.cloud.google.com) and create a project, for
   example `openGym`.
2. **APIs & Services → Library**: enable **Google Sheets API** and **Google Drive API**.
3. **Google Auth Platform** (OAuth consent screen): fill in the app name and your email, choose
   **External**, and add your own Google address under **Audience → Test users**.
4. **Data access → Add or remove scopes**: add `https://www.googleapis.com/auth/drive.file`. It
   only lets the app see files it made itself, and Google counts it as non-sensitive, so no
   review is needed.
5. **Clients → Create client → Web application**:
   - Authorized JavaScript origins: `https://amav-shared.github.io`
   - Authorized redirect URIs: `https://amav-shared.github.io/openGym/` (with the capital G and
     the slash at the end, exactly)
   - Create, and copy the **Client ID** (it ends in `.apps.googleusercontent.com`). The client ID
     is not a secret.

### 2. GitHub Pages

1. In the fork, open the **Actions** tab and enable workflows (forks start with them off).
2. **Settings → Pages → Build and deployment → Source: GitHub Actions**.
3. **Settings → Secrets and variables → Actions → Variables → New repository variable**:
   `GOOGLE_CLIENT_ID` = the client ID from step 1. (Optional: without it the setup screen asks for
   it once.)
4. **Actions → Deploy the app to GitHub Pages (fork) → Run workflow**. It also runs on every push
   to `main` that touches the app. The app is then at `https://amav-shared.github.io/openGym/`.

### 3. On the phone

1. Open `https://amav-shared.github.io/openGym/` and tap **Continue without account**.
2. Add it to the home screen. iPhone: Safari → Share → Add to Home Screen. Android: Chrome → ⋮ →
   Add to Home screen / Install app. Use the home screen icon from then on: it opens offline, and
   on iPhone its storage is kept (Safari's 7-day clean-up only applies to sites in a tab).
3. **Settings → Data & backup → Sync to Google Sheets → Connect Google**, choose your account and
   allow access. The spreadsheet appears in your Drive.

On a second device (a laptop, a new phone): the same three steps. Connecting finds the existing
**openGym** spreadsheet and merges it in. **Restore from the spreadsheet** replaces or merges by
hand, the same choice as importing a backup file.

## Reading it with Claude

Connect the Google Sheets connector in Claude and point it at the **openGym** spreadsheet: ask
about the `Sets`, `Body` and `Routines` tabs ("my bench press trend this month", "how is my
weekly volume per muscle"). Claude reads; it does not log workouts into the app.

## What a static site does not have

Without the openGym server there is no passkey sign-in, no live sync between devices (the
spreadsheet sync instead), no Web Push (so the rest timer alerts only while the app is on screen),
no calendar feed, webhooks, Strava, API tokens or MCP server, and no server Coach. Photos and videos
of your own exercises are not in the spreadsheet (as with the JSON backup).

## The phone apps

Google does not allow its sign-in inside an app's built-in web view, so the add-on is off in the
Android and iPhone app builds (`VITE_MOBILE`). Use the installed web app instead.
