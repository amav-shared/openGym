import { useEffect, useRef, useState } from 'react'
import { useUI } from '../store/useUI.js'
import { useStore } from '../store/useStore.js'
import { fmtAgo } from '../lib/format.js'
import { loadConfig, saveConfig, onConfigChange, errorText, isDue, GsError } from '../lib/gsheets.js'
import { runSync, fetchRemote, signIn, signedIn, forgetGoogleSheets, takePendingAfterReturn, currentOwner, sheetUrl, BUILT_CLIENT_ID } from '../lib/gsheets-run.js'
import { confirmBackupImport } from './backup-restore.js'
import { confirmSheet } from '../sheets.jsx'
import { Section, Row, Switch, Button, TextField } from './ui.jsx'
import Icon from './Icon.jsx'

/* Settings → Data & backup → Sync to Google Sheets (fork add-on, docs/GOOGLE_SHEETS_SYNC.md).
   The rules and the client are lib/gsheets.js; the runs lib/gsheets-run.js. English only on
   purpose: the fork adds no keys to the 26 language packs, which keeps upstream merges clean. */

export const GSHEETS_DOCS = 'https://github.com/amav-shared/opengym/blob/main/docs/GOOGLE_SHEETS_SYNC.md'

const toast = m => useUI.getState().toast(m)

export function useGoogleSheetsConfig() {
  const [cfg, setCfg] = useState(() => loadConfig())
  const [, bump] = useState(0)
  useEffect(() => onConfigChange(v => { setCfg(v); bump(x => x + 1) }), [])
  return cfg
}

export function sheetsStatus(cfg) {
  if (!cfg) return null
  if (cfg.last && !cfg.last.ok) return { tone: 'attention', text: errorText({ code: cfg.last.msg }) }
  if (cfg.lastOk) return { tone: 'ok', text: 'Last sync ' + fmtAgo(cfg.lastOk) }
  return { tone: 'ok', text: 'Not synced yet' }
}

const report = r => {
  if (r.ok) toast(r.merged ? 'Synced with Google Sheets. Changes from another device were merged in.' : 'Synced with Google Sheets.')
  else if (r.error) toast(errorText(r.error))
}

/** One sync now; without a token, off to Google's sign-in first (the page comes back). */
export async function syncNow() {
  if (!signedIn()) {
    try { signIn({ then: 'sync' }) } catch (e) { toast(errorText(e)) }
    return
  }
  report(await runSync({ manual: true }))
}

async function restoreNow() {
  if (!signedIn()) {
    try { signIn({ then: 'restore' }) } catch (e) { toast(errorText(e)) }
    return
  }
  try {
    const { text } = await fetchRemote()
    const { readBackupFile } = await import('../lib/backup-media.js')
    const read = await readBackupFile(new File([text], 'opengym-google-sheets.json', { type: 'application/json' }))
    await confirmBackupImport(read)
  } catch (e) {
    if (e instanceof GsError) toast(errorText(e))
    else { const { backupImportError } = await import('../lib/backup-media.js'); toast(backupImportError(e)) }
  }
}

export const googleSheetsSheet = () => useUI.getState().openSheet(close => <GoogleSheetsSheet close={close} />)

export function GoogleSheetsSheet({ close }) {
  const cfg = useGoogleSheetsConfig()
  return cfg?.sheetId ? <Manage cfg={cfg} close={close} /> : <Setup cfg={cfg} close={close} />
}

function Setup({ cfg, close }) {
  const [clientId, setClientId] = useState(cfg?.clientId || '')
  const built = !!BUILT_CLIENT_ID
  const go = () => {
    try { signIn({ clientId: clientId.trim() || BUILT_CLIENT_ID, then: 'sync' }) } catch (e) { toast(errorText(e)) }
  }
  return <>
    <div className="intg-head"><h3 className="intg-h"><Icon name="cloud" /><span>Google Sheets</span></h3></div>
    <p className="intg-lead">Keeps a copy of everything in a spreadsheet in your own Google Drive, and merges what another device synced there. Your sets, body weight and routines get readable tabs, so you (or Claude, with its Google Sheets connector) can look at them.</p>
    {!built && <>
      <label className="intg-label" htmlFor="gs-client">Google OAuth client ID</label>
      <TextField id="gs-client" autoCapitalize="off" autoCorrect="off" spellCheck={false}
        placeholder="1234567890-abc.apps.googleusercontent.com" value={clientId} onChange={e => setClientId(e.target.value)} />
      <p className="sect-f" style={{ marginTop: 6 }}>From your own Google Cloud project. The guide has the five steps.</p>
    </>}
    <p className="sect-f">openGym only gets access to the spreadsheet it makes, nothing else in your Drive. The page goes to Google to sign in and comes back here.</p>
    <Button variant="primary" disabled={!built && !clientId.trim()} onClick={go}>Connect Google</Button>
    <div style={{ height: 8 }} />
    <Button variant="tinted" onClick={() => window.open(GSHEETS_DOCS, '_blank', 'noopener')}>How to set it up</Button>
    <div style={{ height: 8 }} />
    <Button variant="ghost" className="dim" onClick={close}>Done</Button>
  </>
}

function Manage({ cfg, close }) {
  const [busy, setBusy] = useState(false)
  const st = sheetsStatus(cfg)
  const now = async () => { setBusy(true); await syncNow(); setBusy(false) }
  const restore = () => confirmSheet({
    title: 'Restore from Google Sheets?',
    message: 'Reads the copy in the spreadsheet. You then choose whether it replaces what is on this device or merges with it.',
    confirmText: 'Continue', onConfirm: () => restoreNow(),
  })
  const forget = () => confirmSheet({
    title: 'Disconnect Google Sheets?', message: 'This device stops syncing. The spreadsheet stays in your Google Drive.',
    confirmText: 'Disconnect', danger: true, onConfirm: () => { forgetGoogleSheets(); toast('Disconnected') },
  })
  return <>
    <div className="intg-head">
      <h3 className="intg-h"><Icon name="cloud" /><span>Google Sheets</span></h3>
      <span className={'intg-pill ' + (st.tone === 'attention' ? 'attention' : 'connected')}>{st.tone === 'attention' ? 'Needs attention' : 'Connected'}</span>
    </div>
    <p className={'intg-note' + (st.tone === 'attention' ? ' warn' : '')} role="status">{st.text}{signedIn() ? '' : ' · Google sign-in needed for the next sync'}</p>
    <Section>
      <Row icon="calendar" iconTint="var(--blue)" title="Sync every day" subtitle="When the app is open and signed in to Google, and after each finished workout.">
        <Switch aria-label="Sync every day" checked={cfg.daily} onChange={v => saveConfig({ ...cfg, daily: v })} />
      </Row>
    </Section>
    <div className="sect-b">
      <button type="button" className="lrow tap" disabled={busy} onClick={now}><Icon name="share" className="intg-act-i" /><span className="lrow-m"><span className="lrow-t">{busy ? 'Syncing…' : 'Sync now'}</span></span></button>
      <button type="button" className="lrow tap" onClick={() => window.open(sheetUrl(cfg), '_blank', 'noopener')}><Icon name="note" className="intg-act-i" /><span className="lrow-m"><span className="lrow-t">Open the spreadsheet</span></span></button>
      <button type="button" className="lrow tap" disabled={busy} onClick={restore}><Icon name="download" className="intg-act-i" /><span className="lrow-m"><span className="lrow-t">Restore from the spreadsheet</span></span></button>
    </div>
    <p className="sect-f">Google keeps the spreadsheet's earlier versions: File → Version history.</p>
    <div className="sect-b intg-end">
      <button type="button" className="lrow tap danger" onClick={forget}><Icon name="trash" className="intg-act-i" /><span className="lrow-m"><span className="lrow-t">Disconnect</span></span></button>
    </div>
    <div style={{ height: 8 }} />
    <Button variant="plain" onClick={close}>Done</Button>
  </>
}

/** Settings → Data & backup: the way to the sheet, with how the last sync went. */
export function GoogleSheetsRow() {
  const cfg = useGoogleSheetsConfig()
  const st = sheetsStatus(cfg)
  return <Row icon="cloud" iconTint="var(--green)" title="Sync to Google Sheets"
    subtitle={st ? st.text : 'A copy in your own Google Drive, readable by Claude'} accessory="chevron" onClick={googleSheetsSheet} />
}

/**
 * The app shell's part (App.jsx): finishes what a Google sign-in was for once the app is ready,
 * runs the daily sync (on start, on coming back to the app, every hour while open) and a sync a
 * little after each finished workout, while a Google token is at hand.
 */
export function useGoogleSheetsSync(enabled) {
  const count = useStore(s => (s.S.workouts || []).length)
  const prev = useRef(null)
  useEffect(() => {
    if (!enabled) return
    const after = takePendingAfterReturn()
    if (after === 'sync') runSync({ manual: true }).then(report)
    else if (after === 'restore') restoreNow()
    const go = () => { if (!document.hidden) runSync().catch(() => {}) }
    const first = setTimeout(go, 15000)
    const every = setInterval(go, 3600000)
    const vis = () => { if (!document.hidden) go() }
    document.addEventListener('visibilitychange', vis)
    return () => { clearTimeout(first); clearInterval(every); document.removeEventListener('visibilitychange', vis) }
  }, [enabled])
  useEffect(() => {
    if (!enabled) return
    const was = prev.current
    prev.current = count
    if (was == null || count <= was) return
    const cfg = loadConfig()
    if (!cfg?.sheetId || !signedIn()) return
    const tm = setTimeout(() => runSync({ manual: true }).catch(() => {}), 5000)
    return () => clearTimeout(tm)
  }, [enabled, count])
}

const NUDGE_KEY = 'gym_gsheets_nudge_v1'
const today = () => new Date().toISOString().slice(0, 10)

/**
 * A small bar when a sync is due but the Google sign-in has run out (it lasts about an hour, and
 * a browser app cannot renew it on its own). Never during a workout: the sign-in leaves the page.
 */
export function GoogleSheetsNudge({ enabled }) {
  const cfg = useGoogleSheetsConfig()
  const active = useStore(s => !!s.S.active)
  const owner = useStore(s => currentOwner(s))
  const [hidden, setHidden] = useState(() => { try { return localStorage.getItem(NUDGE_KEY) === today() } catch { return false } })
  if (!enabled || hidden || active || !owner || !cfg?.sheetId || (cfg.owner && cfg.owner !== owner)) return null
  if (!isDue(cfg) || signedIn()) return null
  const later = () => { try { localStorage.setItem(NUDGE_KEY, today()) } catch { /* shown again */ } setHidden(true) }
  return <div role="status" style={{
    position: 'fixed', left: 12, right: 12, bottom: 'calc(env(safe-area-inset-bottom, 0px) + 84px)', zIndex: 50,
    display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px', borderRadius: 14,
    background: 'var(--bg-el)', color: 'var(--label)', boxShadow: '0 4px 18px rgba(0,0,0,.25)', border: '1px solid var(--sep)',
  }}>
    <Icon name="cloud" />
    <span style={{ flex: 1, fontSize: 'var(--fs-footnote)' }}>Time to sync with Google Sheets</span>
    <button type="button" className="lrow-t" style={{ background: 'none', border: 0, color: 'var(--label-2)', padding: 6 }} onClick={later}>Later</button>
    <button type="button" style={{ background: 'var(--acc)', color: 'var(--acc-ink)', border: 0, borderRadius: 10, padding: '6px 12px', fontWeight: 600 }} onClick={syncNow}>Sync</button>
  </div>
}
