// The readable tabs of the Google Sheets sync (lib/gsheets.js): what a person, or Claude through
// its Google Sheets connector, reads. Built from the profile on every sync and never read back.
//   Sets      one row per completed set, the columns of Settings → Export as CSV (lib/export-csv.js)
//   Body      one row per weigh-in day with the measurements, as the body CSV
//   Routines  one row per exercise of each routine, in order, with its targets
import { WORKOUT_COLUMNS, workoutRows, bodyCSV } from './export-csv.js'
import { parseCSV } from './import-csv.js'
import { EXIDX } from './exercises.js'
import { capWords } from './format.js'
import { modeOf } from './history.js'

export const ROUTINE_COLUMNS = [
  'routine', 'position', 'exercise', 'exercise_id', 'mode', 'sets', 'reps', 'reps_min', 'reps_max',
  'weight', 'unit', 'seconds', 'minutes', 'speed', 'increment', 'progression', 'superset', 'note',
]

const nameOf = (S, id) => {
  const mine = (S.customEx || []).find(c => c && c.id === id)
  if (mine) return mine.n || id
  const ex = EXIDX[id]
  return ex ? capWords(ex.n) : id
}

const num = v => (Number.isFinite(+v) && v !== '' && v != null && +v !== 0 ? Math.round(+v * 1e6) / 1e6 : '')

export function routineRows(S) {
  const unit = S.unit === 'lb' ? 'lb' : 'kg'
  const rows = []
  for (const r of S.routines || []) {
    if (!r) continue
    const groups = new Map()
    ;(r.ex || []).forEach((e, i) => {
      if (!e) return
      if (e.sg && !groups.has(e.sg)) groups.set(e.sg, groups.size + 1)
      const mode = modeOf(e)
      rows.push([
        r.name || '', i + 1, nameOf(S, e.id), e.id || '', mode, num(e.sets),
        mode === 'reps' ? num(e.reps) : '', num(e.repsMin), num(e.repsMax),
        mode === 'cardio' ? '' : num(e.weight), unit,
        mode === 'time' ? num(e.sec) : '', mode === 'cardio' ? num(e.min) : '', mode === 'cardio' ? num(e.speed) : '',
        num(e.inc), e.prog || r.prog || '', e.sg ? groups.get(e.sg) : '', typeof e.note === 'string' ? e.note : '',
      ])
    })
  }
  return rows
}

/** { Sets, Body, Routines }: each a header row and its rows. */
export function tablesOf(S) {
  const body = parseCSV(bodyCSV(S)).filter(r => r.some(c => c !== ''))
  return {
    Sets: [WORKOUT_COLUMNS, ...workoutRows(S)],
    Body: body.length ? body : [['date']],
    Routines: [ROUTINE_COLUMNS, ...routineRows(S)],
  }
}
