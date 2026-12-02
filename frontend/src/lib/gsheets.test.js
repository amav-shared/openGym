// @vitest-environment happy-dom
import { describe, it, expect, beforeEach } from 'vitest'
import {
  authUrl, parseReturn, redirectUriOf, cellOf, stateRows, stateMeta, stateText, colName, CHUNK,
  sheetsClient, writeAll, readState, isDue, loadConfig, saveConfig, loadToken, saveToken, GsError, STATE_TAB, DUE_MS,
} from './gsheets.js'
import { tablesOf, routineRows, ROUTINE_COLUMNS } from './gsheets-tables.js'
import { WORKOUT_COLUMNS } from './export-csv.js'

describe('sign-in', () => {
  it('asks Google for a token with the drive.file scope only', () => {
    const u = new URL(authUrl({ clientId: 'abc.apps.googleusercontent.com', redirectUri: 'https://me.github.io/opengym/', state: 'n1' }))
    expect(u.origin + u.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth')
    expect(u.searchParams.get('response_type')).toBe('token')
    expect(u.searchParams.get('scope')).toBe('https://www.googleapis.com/auth/drive.file')
    expect(u.searchParams.get('redirect_uri')).toBe('https://me.github.io/opengym/')
    expect(u.searchParams.get('state')).toBe('n1')
  })
  it('comes back to the page itself, without the route or index.html', () => {
    expect(redirectUriOf({ origin: 'https://me.github.io', pathname: '/opengym/index.html' })).toBe('https://me.github.io/opengym/')
    expect(redirectUriOf({ origin: 'http://localhost:5173', pathname: '/' })).toBe('http://localhost:5173/')
  })
  it('reads Google\'s answer and leaves the app\'s routes alone', () => {
    expect(parseReturn('#access_token=ya29.x&token_type=Bearer&expires_in=3599&scope=s&state=n1'))
      .toEqual({ token: 'ya29.x', expiresIn: 3599, state: 'n1' })
    expect(parseReturn('#error=access_denied&state=n1')).toEqual({ error: 'access_denied', state: 'n1' })
    expect(parseReturn('#/settings/data')).toBeNull()
    expect(parseReturn('#/history?state=1')).toBeNull()
    expect(parseReturn('')).toBeNull()
  })
})

describe('settings and token on this device', () => {
  beforeEach(() => localStorage.clear())
  it('keeps the settings, and drops a sheet id that is not one', () => {
    saveConfig({ clientId: ' x.apps ', sheetId: '1AbC-def_ghij', daily: false })
    expect(loadConfig()).toMatchObject({ clientId: 'x.apps', sheetId: '1AbC-def_ghij', daily: false, seen: 0 })
    saveConfig({ clientId: 'x', sheetId: '../../evil' })
    expect(loadConfig().sheetId).toBeUndefined()
    saveConfig(null)
    expect(loadConfig()).toBeNull()
  })
  it('uses a token until its last minute', () => {
    saveToken('t1', 3600, 1000)
    expect(loadToken(1000 + 3600 * 1000 - 61000)).toBe('t1')
    expect(loadToken(1000 + 3600 * 1000 - 59000)).toBeNull()
    saveToken(null)
    expect(loadToken(0)).toBeNull()
  })
  it('is due once a day, only once a spreadsheet is set up', () => {
    expect(isDue({ daily: true, lastOk: 0 })).toBe(false)
    expect(isDue({ sheetId: 's', daily: true, lastOk: 0 })).toBe(true)
    expect(isDue({ sheetId: 's', daily: true, lastOk: 1000 }, 1000 + DUE_MS - 1)).toBe(false)
    expect(isDue({ sheetId: 's', daily: true, lastOk: 1000 }, 1000 + DUE_MS)).toBe(true)
    expect(isDue({ sheetId: 's', daily: false, lastOk: 0 })).toBe(false)
  })
})

describe('cells', () => {
  it('turns plain numbers into numbers and keeps the rest as text', () => {
    expect(cellOf('62.5')).toBe(62.5)
    expect(cellOf('-3')).toBe(-3)
    expect(cellOf('0')).toBe(0)
    expect(cellOf('007')).toBe('007')
    expect(cellOf('2026-12-01')).toBe('2026-12-01')
    expect(cellOf('=HYPERLINK("x")')).toBe('=HYPERLINK("x")')
    expect(cellOf(null)).toBe('')
    expect(cellOf(Infinity)).toBe('')
  })
  it('names columns past Z', () => {
    expect(colName(1)).toBe('A')
    expect(colName(26)).toBe('Z')
    expect(colName(27)).toBe('AA')
    expect(colName(53)).toBe('BA')
  })
})

describe('the _state tab', () => {
  const big = { workouts: [{ id: 'w1', note: 'x'.repeat(CHUNK * 2) + '💪' }], unit: 'kg' }
  it('round-trips a profile larger than a cell, emoji and all', () => {
    const text = JSON.stringify(big)
    const rows = stateRows(text, { at: 5, workouts: 1, device: 'd' })
    expect(rows.length).toBe(1 + Math.ceil(text.length / CHUNK))
    for (const [c] of rows.slice(1)) {
      expect(c.length).toBeLessThanOrEqual(CHUNK)
      expect(/[\ud800-\udbff]$/.test(c)).toBe(false)
    }
    expect(stateMeta(rows)).toMatchObject({ app: 'openGym', at: 5, workouts: 1, length: text.length })
    expect(stateText(rows).state).toEqual(big)
  })
  it('refuses a torn copy and something that is not ours', () => {
    const rows = stateRows(JSON.stringify(big), { at: 1 })
    expect(() => stateText(rows.slice(0, 2))).toThrow(GsError)
    expect(() => stateText([['hello']])).toThrow(/not-backup/)
    expect(() => stateText([])).toThrow(/not-backup/)
  })
})

describe('tabs', () => {
  const S = {
    unit: 'kg',
    customEx: [{ id: 'c_1', n: 'My row' }],
    workouts: [{ id: 'w1', d: '2026-11-30', start: 0, name: 'Push', entries: [{ id: 'c_1', sets: [{ w: 60, r: 8, done: true }, { w: 60, r: 7, done: false }] }] }],
    bodyweight: [{ d: '2026-11-30', w: 80.2 }],
    routines: [{ id: 'r1', name: 'Push', ex: [{ id: 'c_1', sets: 3, reps: 8, weight: 60 }] }],
  }
  it('has the CSV export\'s columns and only done sets', () => {
    const t = tablesOf(S)
    expect(t.Sets[0]).toEqual(WORKOUT_COLUMNS)
    expect(t.Sets.length).toBe(2)
    expect(t.Sets[1]).toContain('My row')
    expect(t.Body[0]).toEqual(['date', 'weight_kg'])
    expect(t.Body[1]).toEqual(['2026-11-30', '80.2'])
    expect(t.Routines[0]).toEqual(ROUTINE_COLUMNS)
  })
  it('lists each routine\'s exercises in order with their targets', () => {
    const [row] = routineRows(S)
    expect(row.slice(0, 7)).toEqual(['Push', 1, 'My row', 'c_1', 'reps', 3, 8])
    expect(row[9]).toBe(60)
  })
  it('works on an empty profile', () => {
    const t = tablesOf({})
    expect(t.Sets.length).toBe(1)
    expect(t.Body).toEqual([['date', 'weight_kg']])
    expect(t.Routines.length).toBe(1)
  })
})

// A pretend Sheets API: tabs with grids, values per tab.
function fakeGoogle({ tabs = { Sets: 1, Body: 2 } } = {}) {
  const grid = Object.fromEntries(Object.entries(tabs).map(([t, id]) => [t, { sheetId: id, rows: 2, cols: 1, values: [] }]))
  const calls = []
  const ok = body => ({ ok: true, status: 200, json: async () => body })
  const fetchFn = async (url, init = {}) => {
    calls.push({ url, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null, auth: init.headers?.Authorization })
    const u = new URL(url)
    const body = init.body ? JSON.parse(init.body) : null
    if (u.pathname.endsWith(':batchUpdate') && !u.pathname.includes('/values')) {
      for (const r of body.requests) {
        if (r.addSheet) grid[r.addSheet.properties.title] = { sheetId: 100 + Object.keys(grid).length, rows: 2, cols: 1, values: [] }
        if (r.updateSheetProperties) {
          const g = Object.values(grid).find(x => x.sheetId === r.updateSheetProperties.properties.sheetId)
          g.rows = r.updateSheetProperties.properties.gridProperties.rowCount
          g.cols = r.updateSheetProperties.properties.gridProperties.columnCount
          g.values = g.values.slice(0, g.rows)
        }
      }
      return ok({})
    }
    if (u.pathname.endsWith('/values:batchClear')) { for (const r of body.ranges) grid[r.replace(/^'|'$/g, '')].values = []; return ok({}) }
    if (u.pathname.endsWith('/values:batchUpdate')) {
      for (const d of body.data) {
        const [, tab, from, to] = d.range.match(/^'(.+)'!A(\d+):[A-Z]+(\d+)$/)
        const g = grid[tab]
        if (+to > g.rows) return { ok: false, status: 400, json: async () => ({}) }
        d.values.forEach((row, i) => { g.values[+from - 1 + i] = row })
      }
      return ok({})
    }
    if (u.pathname.includes('/values/')) {
      const tab = decodeURIComponent(u.pathname.split('/values/')[1]).match(/^'(.+)'!/)[1]
      if (!grid[tab]) return { ok: false, status: 400, json: async () => ({}) }
      return ok({ values: grid[tab].values })
    }
    if (u.pathname.match(/spreadsheets\/[^/]+$/)) {
      return ok({ sheets: Object.entries(grid).map(([title, g]) => ({ properties: { sheetId: g.sheetId, title, gridProperties: { rowCount: g.rows, columnCount: g.cols } } })) })
    }
    return { ok: false, status: 404, json: async () => ({}) }
  }
  return { fetchFn, grid, calls }
}

describe('writing and reading the spreadsheet', () => {
  it('adds missing tabs, sizes each to its rows, writes _state last, and reads it back', async () => {
    const g = fakeGoogle()
    const client = sheetsClient({ token: 'tok', fetchFn: g.fetchFn })
    const rows = Array.from({ length: 4500 }, (_, i) => ['2026-01-01', String(i)])
    const state = stateRows(JSON.stringify({ workouts: [1, 2] }), { at: 9 })
    await writeAll(client, 'sid', { Sets: [['date', 'n'], ...rows], Body: [['date']], Routines: [['routine']] }, state)
    expect(g.grid.Sets.rows).toBe(4501)
    expect(g.grid.Sets.values.length).toBe(4501)
    expect(g.grid.Sets.values[4500]).toEqual(['2026-01-01', 4499])
    expect(g.grid.Routines).toBeTruthy()
    const writes = g.calls.filter(c => c.url.endsWith('/values:batchUpdate'))
    expect(writes.at(-1).body.data[0].range.startsWith(`'${STATE_TAB}'!`)).toBe(true)
    expect(g.calls.every(c => c.auth === 'Bearer tok')).toBe(true)
    expect(stateText(await readState(client, 'sid')).state).toEqual({ workouts: [1, 2] })
  })
  it('drops rows a smaller profile no longer has', async () => {
    const g = fakeGoogle({ tabs: { Sets: 1, Body: 2, Routines: 3, [STATE_TAB]: 4 } })
    const client = sheetsClient({ token: 'tok', fetchFn: g.fetchFn })
    const st = stateRows('{}', { at: 1 })
    await writeAll(client, 'sid', { Sets: [['h'], ['a'], ['b'], ['c']] }, st)
    await writeAll(client, 'sid', { Sets: [['h'], ['a']] }, st)
    expect(g.grid.Sets.values).toEqual([['h'], ['a']])
  })
  it('reads an empty spreadsheet as no copy, and says why a call failed', async () => {
    const g = fakeGoogle()
    const client = sheetsClient({ token: 'tok', fetchFn: g.fetchFn })
    expect(await readState(client, 'sid')).toEqual([])
    const refused = sheetsClient({ token: 'tok', fetchFn: async () => ({ ok: false, status: 401, json: async () => ({}) }) })
    await expect(refused.tabs('sid')).rejects.toMatchObject({ code: 'auth' })
    const offline = sheetsClient({ token: 'tok', fetchFn: async () => { throw new TypeError('Failed to fetch') } })
    await expect(offline.tabs('sid')).rejects.toMatchObject({ code: 'network' })
    expect(() => sheetsClient({ token: null, fetchFn: g.fetchFn })).toThrow(/signin/)
  })
})

describe('the runs', () => {
  beforeEach(() => localStorage.clear())
  const day = '2026-11-30'
  const workout = (id, ts) => ({ id, d: day, start: ts, end: ts + 60000, _ts: ts, name: id, entries: [{ id: 'c_1', sets: [{ w: 50, r: 5, done: true }] }] })

  it('writes this copy, then merges in what another device synced since', async () => {
    const { useStore } = await import('../store/useStore.js')
    const { runSync } = await import('./gsheets-run.js')
    const g = fakeGoogle({ tabs: { Sets: 1, Body: 2, Routines: 3, [STATE_TAB]: 4 } })
    useStore.setState({ ready: true, user: null, S: { ...useStore.getState().S, customEx: [{ id: 'c_1', n: 'Row' }], workouts: [workout('here', 1000)] } })

    expect(await runSync({ fetchFn: g.fetchFn })).toMatchObject({ skipped: 'off' })
    saveConfig({ clientId: 'cid', sheetId: 'sheet-0000001', owner: 'local' })
    expect(await runSync({ manual: true, fetchFn: g.fetchFn })).toMatchObject({ ok: false, error: { code: 'signin' } })
    expect(await runSync({ fetchFn: g.fetchFn })).toMatchObject({ skipped: 'signin' })

    saveToken('tok', 3600)
    const first = await runSync({ manual: true, now: 5000, fetchFn: g.fetchFn })
    expect(first).toMatchObject({ ok: true, merged: false })
    expect(g.grid.Sets.values.length).toBe(2)
    expect(loadConfig()).toMatchObject({ seen: 5000, lastOk: 5000 })

    // Another device syncs a workout of its own into the sheet.
    const theirs = { ...useStore.getState().S, workouts: [workout('here', 1000), workout('there', 2000)], _ts: 6000 }
    g.grid[STATE_TAB].values = stateRows(JSON.stringify(theirs), { at: 6000 })
    g.grid[STATE_TAB].rows = g.grid[STATE_TAB].values.length

    const second = await runSync({ manual: true, now: 7000, fetchFn: g.fetchFn })
    expect(second).toMatchObject({ ok: true, merged: true })
    expect(useStore.getState().S.workouts.map(w => w.id).sort()).toEqual(['here', 'there'])
    expect(stateText(g.grid[STATE_TAB].values).state.workouts.length).toBe(2)
    expect(g.grid.Sets.values.length).toBe(3)

    // Nothing new there: no merge, just this copy going up.
    expect(await runSync({ manual: true, now: 8000, fetchFn: g.fetchFn })).toMatchObject({ ok: true, merged: false })
  })

  it('keeps out of another account\'s spreadsheet, and forgets a refused token', async () => {
    const { useStore } = await import('../store/useStore.js')
    const { runSync } = await import('./gsheets-run.js')
    useStore.setState({ ready: true, user: null, S: { ...useStore.getState().S, workouts: [workout('a', 1)] } })
    saveConfig({ clientId: 'cid', sheetId: 'sheet-0000001', owner: 'u:olga' })
    saveToken('tok', 3600)
    expect(await runSync({ manual: true, fetchFn: async () => { throw new Error('no call expected') } })).toMatchObject({ ok: false, error: { code: 'foreign' } })
    saveConfig({ clientId: 'cid', sheetId: 'sheet-0000001', owner: 'local' })
    const r = await runSync({ manual: true, fetchFn: async () => ({ ok: false, status: 401, json: async () => ({}) }) })
    expect(r).toMatchObject({ ok: false, error: { code: 'auth' } })
    expect(loadToken()).toBeNull()
  })

  it('finds the spreadsheet this app made before, or makes one', async () => {
    const { useStore } = await import('../store/useStore.js')
    const { runSync } = await import('./gsheets-run.js')
    useStore.setState({ ready: true, user: null, S: { ...useStore.getState().S, workouts: [workout('a', 1)] } })
    saveConfig({ clientId: 'cid', owner: 'local' })
    saveToken('tok', 3600)
    const g = fakeGoogle({ tabs: { Sets: 1, Body: 2, Routines: 3, [STATE_TAB]: 4 } })
    const fetchFn = async (url, init) => {
      if (url.startsWith('https://www.googleapis.com/drive/v3/files')) return { ok: true, status: 200, json: async () => ({ files: [] }) }
      if (url === 'https://sheets.googleapis.com/v4/spreadsheets' && init.method === 'POST') return { ok: true, status: 200, json: async () => ({ spreadsheetId: 'made-by-app-1' }) }
      return g.fetchFn(url, init)
    }
    expect(await runSync({ manual: true, fetchFn })).toMatchObject({ ok: true, sheetId: 'made-by-app-1' })
    expect(loadConfig().sheetId).toBe('made-by-app-1')
  })
})
