// Sync to Google Sheets (fork add-on): the runs, as the app does them. lib/gsheets.js holds the
// rules and the client; this file wires them to the store, Google's sign-in and the network, and
// keeps one run at a time. The daily sync and the one after a finished workout start from
// components/GoogleSheetsSync.jsx useGoogleSheetsSync; Sync now and Restore from its sheet.
//
// A sync, with no server account (a guest, the way this fork runs as a static site):
//   1. the copy in the spreadsheet is read; when another device wrote it since this one last did
//      (`seen`), it is merged into this copy the way two devices merge on a server (newest edit
//      of each field wins, deletions stay deleted: lib/sync-merge.js mergeStates);
//   2. this copy, merged, goes up: the readable tabs, then `_state`.
// Signed in to a server, the server already syncs the devices: the sheet is then a copy only, and
// nothing is merged from it.
import { useStore, DEF } from '../store/useStore.js'
import { mergeStates, inUnitOf } from './sync-merge.js'
import {
  loadConfig, saveConfig, loadToken, saveToken, authUrl, redirectUriOf, parseReturn, sheetsClient,
  readState, writeAll, stateRows, stateMeta, stateText, GsError, isDue, RETURN_KEY,
} from './gsheets.js'
import { tablesOf } from './gsheets-tables.js'

// The client ID built in (a GitHub Actions variable, docs/GOOGLE_SHEETS_SYNC.md); else typed in.
export const BUILT_CLIENT_ID = (import.meta.env?.VITE_GOOGLE_CLIENT_ID || '').trim()

let running = null

/** Who is using the app: the signed-in account, or 'local' for a guest; null while starting. */
export function currentOwner(st = useStore.getState()) {
  if (!st.ready) return null
  return st.user?.id ? 'u:' + st.user.id : 'local'
}

const clientIdOf = cfg => (cfg?.clientId || BUILT_CLIENT_ID || '').trim()

const deviceId = () => {
  try {
    let id = localStorage.getItem('gym_gsheets_device')
    if (!id) { id = Math.random().toString(36).slice(2, 10); localStorage.setItem('gym_gsheets_device', id) }
    return id
  } catch { return '' }
}

/* ------------------------------------------------------------------ sign-in */

/**
 * Off to Google's sign-in; the page comes back to where it was, then `then` runs ('sync' or
 * 'restore'). The settings are kept first, so a client ID typed in survives the trip.
 */
export function signIn({ clientId, then = 'sync' } = {}) {
  const cfg = loadConfig() || {}
  const id = (clientId || clientIdOf(cfg)).trim()
  if (!id) throw new GsError('no-client')
  saveConfig({ ...cfg, clientId: id === BUILT_CLIENT_ID ? '' : id, owner: cfg.owner || currentOwner() || undefined })
  const nonce = Math.random().toString(36).slice(2) + Date.now().toString(36)
  try { sessionStorage.setItem(RETURN_KEY, JSON.stringify({ nonce, route: location.hash || '#/', then })) } catch { /* the route is lost, the sign-in is not */ }
  location.assign(authUrl({ clientId: id, redirectUri: redirectUriOf(location), state: nonce }))
}

/**
 * Called first thing at start (main.jsx), before the router reads the address: when the page is
 * Google's answer, the token is kept, the address put back to the route the app was on, and what
 * was asked for is returned ({ then } or { error }). null on any ordinary start.
 */
export function catchGoogleReturn(loc = location, hist = history) {
  const r = parseReturn(loc.hash)
  if (!r) return null
  let saved = null
  try { saved = JSON.parse(sessionStorage.getItem(RETURN_KEY) || 'null'); sessionStorage.removeItem(RETURN_KEY) } catch { /* none */ }
  hist.replaceState(null, '', loc.pathname + loc.search + (saved?.route || '#/'))
  // An answer to a sign-in this tab did not start is dropped (and its token with it).
  if (!saved || saved.nonce !== r.state) return { error: 'state' }
  if (r.error) return { error: r.error }
  saveToken(r.token, r.expiresIn)
  pendingAfterReturn = saved.then || 'sync'
  return { then: pendingAfterReturn }
}
let pendingAfterReturn = null
/** What the sign-in that just came back was for, once ('sync' | 'restore' | null). */
export function takePendingAfterReturn() { const p = pendingAfterReturn; pendingAfterReturn = null; return p }

export const signedIn = () => !!loadToken()

/** Forget this device's settings and token (the spreadsheet stays in Drive). */
export function forgetGoogleSheets() {
  saveToken(null)
  saveConfig(null)
}

/* ------------------------------------------------------------------ runs */

const hasSomething = S => !!(S && ((S.workouts || []).length || (S.routines || []).length || (S.bodyweight || []).length))
const clone = x => JSON.parse(JSON.stringify(x))

const guard = cfg => {
  const owner = currentOwner()
  if (!owner) throw new GsError('not-ready')
  if (cfg?.owner && cfg.owner !== owner) throw new GsError('foreign')
}

/** The client, and the spreadsheet: the one set up, else the newest this app made, else a new one. */
async function open(cfg, fetchFn) {
  const token = loadToken()
  if (!token) throw new GsError('signin')
  const client = sheetsClient({ token, fetchFn })
  let sheetId = cfg.sheetId
  if (!sheetId) {
    sheetId = await client.find() || await client.create()
    cfg = saveConfig({ ...cfg, sheetId, seen: 0 })
  }
  return { client, sheetId, cfg }
}

/** Merges another device's copy into this one, keeping the workout running here. */
export function mergeRemote(local, remote) {
  const merged = Object.assign(clone(DEF), mergeStates(local, remote))
  const a = local?.active || null
  merged.active = !a || (local.unit || 'kg') === (merged.unit || 'kg') ? a : inUnitOf({ unit: local.unit || 'kg', active: a }, merged).active
  return merged
}

/**
 * One sync now. `manual` runs it whatever the schedule says; the daily one only when due.
 * Resolves { ok, merged?, skipped?, error? } and never throws; the outcome is kept in the
 * settings for the sheet to show.
 */
export function runSync({ manual = false, now = Date.now(), fetchFn = globalThis.fetch?.bind(globalThis) } = {}) {
  if (running) return running
  running = (async () => {
    let cfg = loadConfig()
    if (!cfg) return { ok: false, skipped: 'off' }
    try { guard(cfg) } catch (e) { return manual ? { ok: false, error: e } : { ok: false, skipped: e.code } }
    if (!manual && !isDue(cfg, now)) return { ok: false, skipped: 'not-due' }
    if (!loadToken()) return manual ? { ok: false, error: new GsError('signin') } : { ok: false, skipped: 'signin' }
    try {
      let client, sheetId
      ;({ client, sheetId, cfg } = await open(cfg, fetchFn))
      const st = useStore.getState()
      let S = st.S
      let merged = false
      if (!st.user) {
        const rows = await readState(client, sheetId)
        const meta = stateMeta(rows)
        if (meta && meta.at !== cfg.seen) {
          const remote = stateText(rows).state
          S = mergeRemote(S, remote)
          useStore.getState().replaceState(S, false)
          S = useStore.getState().S
          merged = true
        }
      }
      if (!hasSomething(S)) {
        if (manual) return { ok: false, error: new GsError('empty') }
        return { ok: false, skipped: 'empty' }
      }
      const text = JSON.stringify(S)
      await writeAll(client, sheetId, tablesOf(S), stateRows(text, { at: now, workouts: (S.workouts || []).length, device: deviceId() }))
      saveConfig({ ...loadConfig(), sheetId, seen: now, lastOk: now, last: { at: now, ok: true } })
      return { ok: true, merged, sheetId }
    } catch (e) {
      const error = e instanceof GsError ? e : new GsError('http')
      if (error.code === 'auth') saveToken(null)
      // The spreadsheet was deleted: the next sync looks for another or makes a new one.
      if (error.code === 'missing') saveConfig({ ...loadConfig(), sheetId: undefined, seen: 0 })
      saveConfig({ ...loadConfig(), last: { at: now, ok: false, msg: error.code } })
      return { ok: false, error }
    }
  })().finally(() => { running = null })
  return running
}

/** The profile in the spreadsheet: { text, state, meta }. Throws a GsError. */
export async function fetchRemote({ fetchFn = globalThis.fetch?.bind(globalThis) } = {}) {
  const cfg0 = loadConfig()
  if (!cfg0) throw new GsError('no-client')
  guard(cfg0)
  const { client, sheetId } = await open(cfg0, fetchFn)
  return stateText(await readState(client, sheetId))
}

export const sheetUrl = cfg => (cfg?.sheetId ? `https://docs.google.com/spreadsheets/d/${cfg.sheetId}/edit` : null)
