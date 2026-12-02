// Sync to Google Sheets (fork add-on, docs/GOOGLE_SHEETS_SYNC.md). The rules and the client, no
// store and no screens: lib/gsheets-run.js wires them to the app.
//
// The app keeps working with no server (guest mode). This copies the whole profile to one
// spreadsheet in the user's own Google Drive, and reads it back on another device:
//   - `Sets`, `Body`, `Routines`: readable tabs, rewritten from the profile on every sync (one row
//     per set, the same columns as Settings → Export as CSV), for people and for Claude's Google
//     Sheets connector. Nothing typed there is ever read back.
//   - `_state` (hidden): the profile as JSON, in chunks (a cell holds 50,000 characters at most),
//     with a header row that says how many chunks and how long. This is what a restore and a merge
//     read, so nothing of the profile is lost to the tab layout.
//
// Sign-in is Google's OAuth for browser apps with a redirect (response_type=token): no client
// secret, no refresh token, a token for about an hour, no script from Google loaded. The scope is
// drive.file: the app only ever sees the files it made itself.

export const CONFIG_KEY = 'gym_gsheets_v1'
export const TOKEN_KEY = 'gym_gsheets_token_v1'
export const RETURN_KEY = 'gym_gsheets_return_v1'
export const SCOPE = 'https://www.googleapis.com/auth/drive.file'
export const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth'
export const SHEETS = 'https://sheets.googleapis.com/v4/spreadsheets'
export const DRIVE = 'https://www.googleapis.com/drive/v3/files'
export const TITLE = 'openGym'
export const STATE_TAB = '_state'
export const TABS = ['Sets', 'Body', 'Routines', STATE_TAB]
export const CHUNK = 45000
// Rows per values request: a few MB at most, well under what the API takes in one call.
export const ROWS_PER_CALL = 4000
// A daily sync is due once the last good one is this old.
export const DUE_MS = 20 * 3600000
// A token is not used in its last minute.
export const TOKEN_SLACK_MS = 60000

const store = () => { try { return typeof localStorage === 'undefined' ? null : localStorage } catch { return null } }

/* ------------------------------------------------------------------ settings on this device */

const clean = c => {
  if (!c || typeof c !== 'object') return null
  const clientId = String(c.clientId || '').trim().slice(0, 300)
  const last = c.last && typeof c.last === 'object' ? {
    at: Number.isFinite(c.last.at) ? c.last.at : 0,
    ok: c.last.ok === true,
    ...(typeof c.last.msg === 'string' && c.last.msg ? { msg: c.last.msg.slice(0, 200) } : {}),
  } : null
  return {
    clientId,
    ...(typeof c.sheetId === 'string' && /^[\w-]{10,200}$/.test(c.sheetId) ? { sheetId: c.sheetId } : {}),
    daily: c.daily !== false,
    lastOk: Number.isFinite(c.lastOk) ? c.lastOk : 0,
    // The `at` of the copy in the sheet this device last wrote or merged: a different one there
    // means another device synced since, and its copy is merged in before this one goes up.
    seen: Number.isFinite(c.seen) ? c.seen : 0,
    ...(last ? { last } : {}),
    ...(typeof c.owner === 'string' && c.owner ? { owner: c.owner.slice(0, 200) } : {}),
  }
}

const listeners = new Set()
export const onConfigChange = fn => { listeners.add(fn); return () => listeners.delete(fn) }

/** This device's Google Sheets settings, or null when none are set up. */
export function loadConfig() {
  try { return clean(JSON.parse(store()?.getItem(CONFIG_KEY) || 'null')) } catch { return null }
}
export function saveConfig(c) {
  const v = c ? clean(c) : null
  try { if (v) store()?.setItem(CONFIG_KEY, JSON.stringify(v)); else store()?.removeItem(CONFIG_KEY) } catch { /* not kept */ }
  for (const fn of listeners) { try { fn(v) } catch { /* a listener's own problem */ } }
  return v
}

/** Whether a daily sync is due on this device now. */
export function isDue(cfg, now = Date.now()) {
  return !!(cfg && cfg.sheetId && cfg.daily && (!cfg.lastOk || now - cfg.lastOk >= DUE_MS))
}

/* ------------------------------------------------------------------ the token */

export function loadToken(now = Date.now()) {
  try {
    const t = JSON.parse(store()?.getItem(TOKEN_KEY) || 'null')
    return t && typeof t.token === 'string' && Number.isFinite(t.exp) && t.exp - TOKEN_SLACK_MS > now ? t.token : null
  } catch { return null }
}
export function saveToken(token, expiresInSec, now = Date.now()) {
  try {
    if (!token) store()?.removeItem(TOKEN_KEY)
    else store()?.setItem(TOKEN_KEY, JSON.stringify({ token, exp: now + Math.max(60, Number(expiresInSec) || 3600) * 1000 }))
  } catch { /* not kept */ }
  for (const fn of listeners) { try { fn(loadConfig()) } catch { /* a listener's own problem */ } }
}

/** The address of Google's sign-in page for this app. */
export function authUrl({ clientId, redirectUri, state, hint = '' }) {
  const q = new URLSearchParams({
    client_id: clientId, redirect_uri: redirectUri, response_type: 'token', scope: SCOPE,
    include_granted_scopes: 'true', state,
  })
  if (hint) q.set('login_hint', hint)
  return AUTH_URL + '?' + q.toString()
}

/** Where Google sends the user back to: this page, without its route (the hash) or query. */
export function redirectUriOf(loc) {
  return loc.origin + loc.pathname.replace(/index\.html$/, '')
}

/**
 * What Google put after the # on the way back: { token, expiresIn, state } or { error, state },
 * or null when the hash is a route of the app and not Google's answer.
 */
export function parseReturn(hash) {
  const h = String(hash || '').replace(/^#/, '')
  if (!/(^|&)(access_token|error)=/.test(h) || !/(^|&)state=/.test(h)) return null
  const q = new URLSearchParams(h)
  const state = q.get('state') || ''
  if (q.get('error')) return { error: q.get('error'), state }
  return { token: q.get('access_token') || '', expiresIn: Number(q.get('expires_in')) || 3600, state }
}

/* ------------------------------------------------------------------ the tabs */

/** A cell as the sheet should hold it: plain numbers as numbers, the rest as text. */
export function cellOf(v) {
  if (v == null) return ''
  if (typeof v === 'number') return Number.isFinite(v) ? v : ''
  if (typeof v === 'boolean') return v ? 'yes' : ''
  const s = String(v)
  return /^-?(0|[1-9]\d{0,14})(\.\d{1,9})?$/.test(s) ? Number(s) : s
}

/** The `_state` tab's rows for a profile's JSON: a header, then the chunks. */
export function stateRows(text, { at, workouts = 0, device = '' } = {}) {
  const chunks = []
  for (let i = 0; i < text.length;) {
    let end = Math.min(text.length, i + CHUNK)
    // Never between the two halves of an emoji: a lone half does not survive the trip.
    const c = text.charCodeAt(end - 1)
    if (end < text.length && c >= 0xd800 && c <= 0xdbff) end--
    chunks.push(text.slice(i, end))
    i = end
  }
  const meta = { app: 'openGym', v: 1, at, chunks: chunks.length, length: text.length, workouts, device }
  return [[JSON.stringify(meta)], ...chunks.map(c => [c])]
}

/** The header of the `_state` tab, or null when it is not ours. */
export function stateMeta(rows) {
  try {
    const m = JSON.parse(rows?.[0]?.[0] || 'null')
    return m && m.app === 'openGym' && Number.isFinite(m.chunks) && Number.isFinite(m.length) ? m : null
  } catch { return null }
}

/** The profile's JSON back from the `_state` tab, checked against its header. Throws GsError. */
export function stateText(rows) {
  const meta = stateMeta(rows)
  if (!meta) throw new GsError('not-backup')
  const text = rows.slice(1, 1 + meta.chunks).map(r => String(r?.[0] ?? '')).join('')
  if (text.length !== meta.length) throw new GsError('torn')
  let doc
  try { doc = JSON.parse(text) } catch { throw new GsError('torn') }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new GsError('not-backup')
  return { text, state: doc, meta }
}

/** The column letter for a 1-based column number. */
export function colName(n) {
  let s = ''
  for (let x = n; x > 0; x = Math.floor((x - 1) / 26)) s = String.fromCharCode(65 + ((x - 1) % 26)) + s
  return s
}

const quoteTab = name => "'" + name.replace(/'/g, "''") + "'"

/* ------------------------------------------------------------------ errors */

export class GsError extends Error {
  constructor(code, status = 0) { super(code); this.code = code; this.status = status }
}
export function errorText(e) {
  switch (e?.code) {
    case 'signin': return 'Sign in to Google again to sync.'
    case 'auth': return 'Google did not accept the sign-in. Sign in again.'
    case 'forbidden': return 'Google refused. Check that the Sheets and Drive APIs are on in your Google Cloud project.'
    case 'missing': return 'The spreadsheet is gone. Connect again to make a new one.'
    case 'quota': return 'Google asks to slow down. The next sync tries again.'
    case 'network': return 'Could not reach Google. The next sync tries again.'
    case 'no-client': return 'Add your Google client ID first.'
    case 'not-backup': return 'That spreadsheet holds no openGym data yet.'
    case 'torn': return 'The copy in the spreadsheet is incomplete. Sync from the device that wrote it again.'
    case 'empty': return 'Nothing to sync yet: log a workout first.'
    case 'foreign': return 'This sync belongs to another account on this device.'
    case 'denied': return 'Google sign-in was cancelled.'
    default: return 'Google answered with an error.'
  }
}
const statusError = status => new GsError(status === 401 ? 'auth' : status === 403 ? 'forbidden' : status === 404 ? 'missing' : status === 429 ? 'quota' : 'http', status)

/* ------------------------------------------------------------------ the client */

/**
 * A client for the Sheets and Drive APIs with one access token. `fetchFn(url, init)` answers
 * { ok, status, json() }.
 */
export function sheetsClient({ token, fetchFn }) {
  if (!token) throw new GsError('signin')
  const call = async (url, { method = 'GET', body } = {}) => {
    let res
    try {
      res = await fetchFn(url, {
        method,
        headers: { Authorization: 'Bearer ' + token, ...(body != null ? { 'Content-Type': 'application/json' } : {}) },
        ...(body != null ? { body: JSON.stringify(body) } : {}),
      })
    } catch { throw new GsError('network') }
    if (!res.ok) throw statusError(res.status)
    try { return await res.json() } catch { return {} }
  }
  return {
    /** The newest openGym spreadsheet this app made in the user's Drive, or null. */
    async find() {
      const q = `name = '${TITLE}' and mimeType = 'application/vnd.google-apps.spreadsheet' and trashed = false`
      const r = await call(`${DRIVE}?${new URLSearchParams({ q, orderBy: 'modifiedTime desc', pageSize: '5', fields: 'files(id,name,modifiedTime)' })}`)
      return r.files?.[0]?.id || null
    },
    async create() {
      const r = await call(SHEETS, {
        method: 'POST',
        body: {
          properties: { title: TITLE },
          sheets: TABS.map((title, i) => ({ properties: { title, index: i, hidden: title === STATE_TAB, gridProperties: { rowCount: 2, columnCount: 1, frozenRowCount: title === STATE_TAB ? 0 : 1 } } })),
        },
      })
      if (!r.spreadsheetId) throw new GsError('http')
      return r.spreadsheetId
    },
    /** The tabs: { title: { sheetId, rows, cols } }. */
    async tabs(id) {
      const r = await call(`${SHEETS}/${encodeURIComponent(id)}?fields=sheets.properties(sheetId,title,gridProperties(rowCount,columnCount))`)
      const out = {}
      for (const s of r.sheets || []) {
        const p = s.properties || {}
        out[p.title] = { sheetId: p.sheetId, rows: p.gridProperties?.rowCount || 0, cols: p.gridProperties?.columnCount || 0 }
      }
      return out
    },
    batch: (id, requests) => call(`${SHEETS}/${encodeURIComponent(id)}:batchUpdate`, { method: 'POST', body: { requests } }),
    clear: (id, ranges) => call(`${SHEETS}/${encodeURIComponent(id)}/values:batchClear`, { method: 'POST', body: { ranges } }),
    write: (id, data) => call(`${SHEETS}/${encodeURIComponent(id)}/values:batchUpdate`, { method: 'POST', body: { valueInputOption: 'RAW', data } }),
    async read(id, range) {
      const r = await call(`${SHEETS}/${encodeURIComponent(id)}/values/${encodeURIComponent(range)}?majorDimension=ROWS`)
      return Array.isArray(r.values) ? r.values : []
    },
  }
}

/** The `_state` tab's rows, or [] when the tab is empty or missing. */
export async function readState(client, id) {
  try { return await client.read(id, quoteTab(STATE_TAB) + '!A1:A') } catch (e) {
    if (e?.code === 'http' && e.status === 400) return []   // the tab is not there
    throw e
  }
}

/**
 * Writes the tabs: `tables` is { tab: rows[][] } for the readable ones, `state` the `_state`
 * rows. Every tab is sized to what it holds first (which drops old rows), then filled. `_state`
 * goes last, so a sync cut short leaves the previous complete copy's header in place or a torn one
 * the restore refuses, never a wrong one it would take.
 */
export async function writeAll(client, id, tables, state) {
  let tabs = await client.tabs(id)
  const all = { ...tables, [STATE_TAB]: state }
  const missing = Object.keys(all).filter(t => !tabs[t])
  if (missing.length) {
    await client.batch(id, missing.map(title => ({ addSheet: { properties: { title, hidden: title === STATE_TAB } } })))
    tabs = await client.tabs(id)
  }
  const size = (title, rows) => {
    const cols = Math.max(1, ...rows.map(r => r.length))
    return {
      updateSheetProperties: {
        properties: { sheetId: tabs[title].sheetId, gridProperties: { rowCount: Math.max(2, rows.length), columnCount: cols, frozenRowCount: title === STATE_TAB ? 0 : 1 } },
        fields: 'gridProperties(rowCount,columnCount,frozenRowCount)',
      },
    }
  }
  await client.batch(id, Object.entries(all).map(([t, rows]) => size(t, rows)))
  await client.clear(id, Object.keys(all).map(quoteTab))
  for (const [title, rows] of Object.entries(tables)) {
    for (let i = 0; i < rows.length; i += ROWS_PER_CALL) {
      const part = rows.slice(i, i + ROWS_PER_CALL).map(r => r.map(cellOf))
      const cols = Math.max(1, ...part.map(r => r.length))
      await client.write(id, [{ range: `${quoteTab(title)}!A${i + 1}:${colName(cols)}${i + part.length}`, values: part }])
    }
  }
  await client.write(id, [{ range: `${quoteTab(STATE_TAB)}!A1:A${state.length}`, values: state }])
}
