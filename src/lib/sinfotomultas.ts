import { z } from 'zod'

/**
 * Sin Fotomultas — segmento para notificar (2026-12-09): usuarios que cotizaron
 * en Sin Fotomultas y no contrataron.
 *
 * Fuente: no hay tabla del import diario en la base (relevado 09/12), así que el
 * server del admin lee el CSV del panel de socio desde `SINFOTOMULTAS_SOCIO_CSV_URL`
 * (link secreto: nunca va al código ni al navegador). Formato: separado por «;»,
 * UTF-8 con BOM, fechas dd/mm/aaaa, montos en ARS sin separador. Columnas:
 * Patente · Primera consulta · Última consulta · Veces consultada · Deuda ·
 * Presupuesto online · Resultado.
 *
 * El parseo, el cruce y el texto del aviso son puros (acá) y se prueban sin base.
 * El estado de cada persona (Pendiente · Notificado · Sin token · Contrató ·
 * Descartado) se guarda en `ops.sinfotomultas_lead` (migración 052).
 */

export const SFM_TITLE_MAX = 25
export const SFM_BODY_MAX = 90

export interface SfmQuote {
  plate: string
  firstQueryOn: string | null
  lastQueryOn: string | null
  timesQueried: number | null
  debt: number | null
  onlineBudget: number | null
  result: string
}

/** Mayúsculas y sólo letras y números: `ab 123 cd` → `AB123CD`. */
export const normalizePlate = (p: string) => p.toUpperCase().replace(/[^A-Z0-9]/g, '')

/** `dd/mm/aaaa` → `aaaa-mm-dd`; otro formato → `null`. */
export function parseDayAR(s: string): string | null {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s.trim())
  if (!m) return null
  return `${m[3]}-${m[2]!.padStart(2, '0')}-${m[1]!.padStart(2, '0')}`
}

/** Montos en ARS sin separador (`125000`); tolera `$`, puntos de miles y coma decimal. */
export function parseArs(s: string): number | null {
  const t = s.replace(/[$\s]/g, '')
  if (t === '') return null
  const n = Number(t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : t.replace(/\.(?=\d{3}(\D|$))/g, ''))
  return Number.isFinite(n) ? n : null
}

const HEADERS = {
  plate: 'patente',
  first: 'primera consulta',
  last: 'ultima consulta',
  times: 'veces consultada',
  debt: 'deuda',
  budget: 'presupuesto online',
  result: 'resultado',
} as const

const norm = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim()

/** Parte por «;» respetando comillas. */
function splitRow(line: string): Array<string> {
  const out: Array<string> = []
  let cur = ''
  let q = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!
    if (ch === '"') {
      if (q && line[i + 1] === '"') {
        cur += '"'
        i++
      } else q = !q
    } else if (ch === ';' && !q) {
      out.push(cur)
      cur = ''
    } else cur += ch
  }
  out.push(cur)
  return out.map((c) => c.trim())
}

export function parseSfmCsv(text: string): { rows: Array<SfmQuote>; missingColumns: Array<string> } {
  const clean = text.replace(/^﻿/, '')
  const lines = clean.split(/\r?\n/).filter((l) => l.trim() !== '')
  if (lines.length === 0) return { rows: [], missingColumns: Object.values(HEADERS) }
  const header = splitRow(lines[0]!).map(norm)
  const idx = Object.fromEntries(Object.entries(HEADERS).map(([k, h]) => [k, header.indexOf(h)])) as Record<
    keyof typeof HEADERS,
    number
  >
  const missingColumns = Object.entries(HEADERS)
    .filter(([k]) => idx[k as keyof typeof HEADERS] < 0)
    .map(([, h]) => h)
  if (idx.plate < 0) return { rows: [], missingColumns }
  const cell = (cols: Array<string>, k: keyof typeof HEADERS) => (idx[k] >= 0 ? (cols[idx[k]] ?? '') : '')
  const rows: Array<SfmQuote> = []
  for (const line of lines.slice(1)) {
    const cols = splitRow(line)
    const plate = normalizePlate(cell(cols, 'plate'))
    if (!plate) continue
    const times = Number.parseInt(cell(cols, 'times'), 10)
    rows.push({
      plate,
      firstQueryOn: parseDayAR(cell(cols, 'first')),
      lastQueryOn: parseDayAR(cell(cols, 'last')),
      timesQueried: Number.isFinite(times) ? times : null,
      debt: parseArs(cell(cols, 'debt')),
      onlineBudget: parseArs(cell(cols, 'budget')),
      result: cell(cols, 'result'),
    })
  }
  return { rows, missingColumns }
}

/**
 * «Contrató» según la columna Resultado. El texto es de Sin Fotomultas, no
 * nuestro: se reconoce por palabras y la fila muestra el crudo.
 */
export function isContracted(result: string): boolean {
  const r = norm(result)
  if (/(^|\s)(no|sin)\s/.test(r)) return false
  return /contrat|pago|pagado/.test(r)
}

/** Ahorro = deuda − presupuesto online; `null` sin alguno de los dos o si no ahorra. */
export function savings(q: Pick<SfmQuote, 'debt' | 'onlineBudget'>): number | null {
  if (q.debt === null || q.onlineBudget === null) return null
  const s = q.debt - q.onlineBudget
  return s > 0 ? s : null
}

const arsShort = (n: number) => `$${Math.round(n).toLocaleString('es-AR')}`

/** Título y cuerpo con sus datos, respetando 25 y 90 caracteres. */
export function sfmMessage(q: Pick<SfmQuote, 'debt' | 'onlineBudget'>): { title: string; body: string } {
  const title = 'Reducí tus multas'
  const s = savings(q)
  const candidates = [
    s !== null ? `Ahorrá ${arsShort(s)} haciendo la gestión con AutoLibre.` : null,
    q.debt !== null ? `Tenés ${arsShort(q.debt)} en multas: te ayudamos a reducirlas con AutoLibre.` : null,
    'Te ayudamos a reducir tus multas con AutoLibre. Tocá «Reclamar multas».',
  ].filter((x): x is string => x !== null)
  const body = candidates.find((c) => c.length <= SFM_BODY_MAX) ?? candidates[candidates.length - 1]!.slice(0, SFM_BODY_MAX)
  return { title: title.slice(0, SFM_TITLE_MAX), body }
}

export const SFM_STATES = ['pending', 'notified', 'no_token', 'contracted', 'discarded'] as const
export type SfmState = (typeof SFM_STATES)[number]
export const SFM_STATE_LABELS: Record<SfmState, string> = {
  pending: 'Pendiente',
  notified: 'Notificado',
  no_token: 'Sin token',
  contracted: 'Contrató',
  discarded: 'Descartado',
}

export interface SfmLead {
  userId: string
  email: string | null
  plate: string
  vehicle: string | null
  debt: number | null
  onlineBudget: number | null
  savings: number | null
  timesQueried: number | null
  lastQueryOn: string | null
  result: string
  pushTokens: number
  appFines: number
  appFinesAmount: number | null
  lastActivityAt: string | null
  title: string
  body: string
  state: SfmState
  stateBy: string | null
  stateAt: string | null
  /**
   * Se encoló por un lote (055) y no le llegó: la fila terminó rechazada o la
   * notificación salió sin token / fallida. Se muestra como «Sin token» aunque
   * el estado guardado diga «Notificado».
   */
  deliveryIssue?: boolean
}

/** El estado que se ve: «Notificado» que no le llegó se lee «Sin token». */
export function effectiveSfmState(l: Pick<SfmLead, 'state' | 'deliveryIssue'>): SfmState {
  return l.state === 'notified' && l.deliveryIssue ? 'no_token' : l.state
}

export const setSfmStateSchema = z.object({
  userId: z.uuid(),
  plate: z.string().regex(/^[A-Z0-9]{5,10}$/),
  state: z.enum(SFM_STATES),
  expected: z.enum(SFM_STATES),
})
