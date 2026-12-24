import { z } from 'zod'
import { parseCsv } from '~/lib/partner-prospects'
import { EFFECT_ACTIONS, type EffectAction } from '~/lib/notification-effect'

/**
 * Push en lote y personalizadas (migración 055, 2026-12-14): una fila por
 * persona, con su propio título y cuerpo, en `notification_dispatch_requests`.
 * La entrega la hace el cron `admin-dispatch` del backend (cada 15 min): llega
 * como cualquier envío (`source_type = 'broadcast'`, `source_id = batch_id`) y
 * por eso aparece en Notificaciones › Envíos.
 *
 * Dos orígenes: Sin Fotomultas (el texto lo arma el servidor con los datos de
 * cada patente) y un CSV con `user_id` (o `email`), `titulo`, `cuerpo` y, si
 * hace falta, `objetivo`, `link`, `fecha_envio` y `hora` (migración 058).
 */

export const BATCH_TITLE_MAX = 25
export const BATCH_BODY_MAX = 90
export const BATCH_LINK_MAX = 500
export const BATCH_MAX_ITEMS = 10_000
export const BATCH_SOURCES = ['sinfotomultas', 'csv'] as const
export type BatchSource = (typeof BATCH_SOURCES)[number]

export const NOTIFICATION_BATCH_UNAVAILABLE = 'NOTIFICATION_BATCH_UNAVAILABLE'

const batchItemSchema = z.object({
  userId: z.uuid(),
  title: z.string().trim().min(1).max(BATCH_TITLE_MAX),
  body: z.string().trim().min(1).max(BATCH_BODY_MAX),
  refs: z.array(z.string()).max(20).default([]),
  link: z.string().refine(isBatchLink, 'INVALID_BATCH_LINK').nullable().default(null),
})

/** Una carga del CSV: un lote por instante de envío. Entran todos o ninguno. */
export const enqueueCsvBatchesSchema = z
  .object({
    label: z.string().trim().min(1, 'Poné un nombre al envío.').max(120),
    targetAction: z.enum(EFFECT_ACTIONS).nullable(),
    batches: z
      .array(
        z.object({
          /** Nace con la vista previa: reintentar con los mismos ids no repite el push. */
          batchId: z.uuid(),
          /** `AAAA-MM-DD HH:MM`, hora de pared de Argentina. `null` = sale ahora. */
          sendAt: z.string().refine(isSendAt, 'INVALID_SEND_AT').nullable(),
          items: z.array(batchItemSchema).min(1),
        }),
      )
      .min(1),
  })
  .superRefine((v, ctx) => {
    const issue = (message: string) => ctx.addIssue({ code: 'custom', path: ['batches'], message })
    if (v.batches.reduce((n, b) => n + b.items.length, 0) > BATCH_MAX_ITEMS) issue('BATCH_TOO_LARGE')
    if (new Set(v.batches.map((b) => b.batchId)).size !== v.batches.length) issue('DUPLICATE_BATCH_ID')
    if (new Set(v.batches.map((b) => b.sendAt)).size !== v.batches.length) issue('DUPLICATE_SEND_AT')
    if (v.batches.some((b) => new Set(b.items.map((i) => i.userId)).size !== b.items.length)) issue('DUPLICATE_BATCH_USER')
  })
export type EnqueueCsvBatchesInput = z.infer<typeof enqueueCsvBatchesSchema>

/** Sin Fotomultas: el texto lo arma el servidor. `userIds` vacío = todos los pendientes con dispositivo o sin él. */
export const sendSinfotomultasSchema = z.object({
  batchId: z.uuid(),
  /** `null` = «Enviar a los pendientes». Con ids, sólo esas personas (el «Enviar» de una fila). */
  userIds: z.array(z.uuid()).max(BATCH_MAX_ITEMS).nullable(),
})
export type SendSinfotomultasInput = z.infer<typeof sendSinfotomultasSchema>

export interface EnqueueBatchResult {
  batchId: string
  created: boolean
  queued: number
  noToken: number
}

/** Una carga del CSV: la suma de sus lotes. `created: false` = ya estaba cargada. */
export interface EnqueueCsvBatchesResult {
  batches: number
  created: boolean
  queued: number
  noToken: number
}

// ── CSV ─────────────────────────────────────────────────────────────────────

export interface BatchCsvRow {
  /** Línea del archivo (1 = encabezado). */
  line: number
  userId: string | null
  email: string | null
  title: string
  body: string
  target: string | null
  /** Lo que abre el aviso al tocarlo, tal cual vino: se valida con `isBatchLink`. */
  link: string | null
  /** Tal cual vinieron: se validan con `parseSendAt`. */
  sendDate: string | null
  sendTime: string | null
}

const norm = (s: string) =>
  s
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .trim()

const HEADERS = {
  userId: ['user_id', 'userid', 'usuario', 'id'],
  email: ['email', 'mail', 'correo'],
  title: ['titulo', 'title'],
  body: ['cuerpo', 'body', 'mensaje', 'texto'],
  target: ['objetivo', 'target'],
  link: ['link'],
  sendDate: ['fecha_envio'],
  sendTime: ['hora'],
} as const

/** Lee el CSV. Exige `titulo`, `cuerpo` y `user_id` o `email`. */
export function parseBatchCsv(text: string): { rows: Array<BatchCsvRow>; missing: Array<string> } {
  const table = parseCsv(text).filter((r) => r.some((c) => c.trim() !== ''))
  const header = (table[0] ?? []).map(norm)
  const col = (names: ReadonlyArray<string>) => header.findIndex((h) => names.includes(h))
  const idx = {
    userId: col(HEADERS.userId),
    email: col(HEADERS.email),
    title: col(HEADERS.title),
    body: col(HEADERS.body),
    target: col(HEADERS.target),
    link: col(HEADERS.link),
    sendDate: col(HEADERS.sendDate),
    sendTime: col(HEADERS.sendTime),
  }
  const missing: Array<string> = []
  if (idx.userId === -1 && idx.email === -1) missing.push('user_id o email')
  if (idx.title === -1) missing.push('titulo')
  if (idx.body === -1) missing.push('cuerpo')
  if (missing.length > 0) return { rows: [], missing }
  const cell = (r: Array<string>, i: number) => (i === -1 ? '' : (r[i] ?? '').trim())
  const rows = table.slice(1).map((r, i) => {
    // `objetivo` tiene doble lectura: una URL es el link; lo demás, la métrica.
    const objective = cell(r, idx.target)
    const objectiveIsLink = /^https?:\/\//i.test(objective)
    return {
      line: i + 2,
      userId: cell(r, idx.userId) || null,
      email: cell(r, idx.email).toLowerCase() || null,
      title: cell(r, idx.title),
      body: cell(r, idx.body),
      target: objectiveIsLink ? null : objective || null,
      link: cell(r, idx.link) || (objectiveIsLink ? objective : null),
      sendDate: cell(r, idx.sendDate) || null,
      sendTime: cell(r, idx.sendTime) || null,
    }
  })
  return { rows, missing }
}

/**
 * El link de un aviso: sólo WhatsApp. Misma regla que `INVALID_BATCH_LINK` en la
 * 058. El string nunca se decodifica ni se rearma: viaja byte a byte.
 */
export function isBatchLink(link: string): boolean {
  return /^https:\/\/wa\.me\/\S+$/.test(link) && [...link].length <= BATCH_LINK_MAX
}

/**
 * `DD/MM/AAAA` + `HH:MM` → `AAAA-MM-DD HH:MM`, hora de pared de Argentina. NO se
 * convierte a un instante acá: lo hace Postgres, para no depender de la zona del
 * navegador. Las dos o ninguna; ninguna (`sendAt: null`) = sale ahora.
 */
export function parseSendAt(date: string | null, time: string | null): { ok: true; sendAt: string | null } | { ok: false } {
  if (date === null && time === null) return { ok: true, sendAt: null }
  const d = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(date ?? '')
  if (!d || time === null) return { ok: false }
  const sendAt = `${d[3]}-${d[2]}-${d[1]} ${time}`
  return isSendAt(sendAt) ? { ok: true, sendAt } : { ok: false }
}

/** `AAAA-MM-DD HH:MM` de una fecha que existe (el 31/02 no). */
function isSendAt(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2} ([01]\d|2[0-3]):[0-5]\d$/.test(value)) return false
  const day = value.slice(0, 10)
  const parsed = new Date(`${day}T00:00:00Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === day
}

export interface ResolvedUser {
  id: string
  email: string | null
  name: string | null
  pushTokens: number
}

export type BatchRowIssue =
  | 'user_not_found'
  | 'invalid_user_id'
  | 'title_empty'
  | 'title_too_long'
  | 'body_empty'
  | 'body_too_long'
  | 'duplicate'
  | 'invalid_target'
  | 'invalid_link'
  | 'invalid_send_at'
  | 'send_at_in_past'

const INVALID_LINK_TEXT = 'Link inválido: tiene que ser https://wa.me/…'

export const BATCH_ROW_ISSUE_LABELS: Record<BatchRowIssue, string> = {
  user_not_found: 'El usuario no existe',
  invalid_user_id: 'El user_id no es un uuid',
  title_empty: 'Falta el título',
  title_too_long: `Título de más de ${BATCH_TITLE_MAX} caracteres`,
  body_empty: 'Falta el cuerpo',
  body_too_long: `Cuerpo de más de ${BATCH_BODY_MAX} caracteres`,
  duplicate: 'Persona repetida (se manda la primera fila)',
  invalid_target: 'Objetivo desconocido',
  invalid_link: INVALID_LINK_TEXT,
  invalid_send_at: 'Fecha u hora inválida (DD/MM/AAAA y HH:MM)',
  send_at_in_past: 'La fecha ya pasó',
}

export interface BatchPreviewRow extends BatchCsvRow {
  user: ResolvedUser | null
  /** `AAAA-MM-DD HH:MM`, hora de Argentina. `null` = sale ahora (o la fecha es inválida). */
  sendAt: string | null
  issues: Array<BatchRowIssue>
  /** Se puede mandar (sin problemas). Sin dispositivo se manda igual por CSV a Brevo, no por push. */
  ok: boolean
  hasToken: boolean
}

/** `AAAA-MM-DD HH:MM` en Argentina: mismo formato que `sendAt`, así se comparan como texto. */
const ARGENTINA_WALL_CLOCK = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'America/Argentina/Buenos_Aires',
  dateStyle: 'short',
  timeStyle: 'short',
})

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function previewBatchRows(
  rows: ReadonlyArray<BatchCsvRow>,
  users: { byId: ReadonlyMap<string, ResolvedUser>; byEmail: ReadonlyMap<string, ResolvedUser> },
  now: Date = new Date(),
): Array<BatchPreviewRow> {
  const seen = new Set<string>()
  const nowInArgentina = ARGENTINA_WALL_CLOCK.format(now)
  return rows.map((r) => {
    const issues: Array<BatchRowIssue> = []
    let user: ResolvedUser | null = null
    if (r.userId) {
      if (!UUID.test(r.userId)) issues.push('invalid_user_id')
      else user = users.byId.get(r.userId.toLowerCase()) ?? null
    } else if (r.email) user = users.byEmail.get(r.email.toLowerCase()) ?? null
    if (!user && !issues.includes('invalid_user_id')) issues.push('user_not_found')
    if (r.title === '') issues.push('title_empty')
    else if ([...r.title].length > BATCH_TITLE_MAX) issues.push('title_too_long')
    if (r.body === '') issues.push('body_empty')
    else if ([...r.body].length > BATCH_BODY_MAX) issues.push('body_too_long')
    if (r.target && !(EFFECT_ACTIONS as ReadonlyArray<string>).includes(r.target)) issues.push('invalid_target')
    if (r.link !== null && !isBatchLink(r.link)) issues.push('invalid_link')
    const parsed = parseSendAt(r.sendDate, r.sendTime)
    const sendAt = parsed.ok ? parsed.sendAt : null
    if (!parsed.ok) issues.push('invalid_send_at')
    else if (sendAt !== null && sendAt <= nowInArgentina) issues.push('send_at_in_past')
    // La misma persona puede venir en varias fechas: repetida es en el MISMO instante.
    if (user && parsed.ok) {
      const key = `${user.id} ${sendAt ?? ''}`
      if (seen.has(key)) issues.push('duplicate')
      seen.add(key)
    }
    return { ...r, user, sendAt, issues, ok: issues.length === 0, hasToken: (user?.pushTokens ?? 0) > 0 }
  })
}

/**
 * El objetivo del lote: un lote tiene uno solo. Las filas que lo traen tienen
 * que coincidir; si no traen, vale el que se elija en pantalla.
 */
export function batchTargetFromRows(rows: ReadonlyArray<Pick<BatchPreviewRow, 'target' | 'ok'>>): {
  target: EffectAction | null
  conflict: boolean
} {
  const set = new Set(rows.filter((r) => r.ok && r.target).map((r) => r.target as string))
  if (set.size > 1) return { target: null, conflict: true }
  const only = [...set][0]
  return { target: only && (EFFECT_ACTIONS as ReadonlyArray<string>).includes(only) ? (only as EffectAction) : null, conflict: false }
}

/** Las filas sin problemas, en un lote por instante: primero lo que sale ahora, después por fecha. */
export function groupBatches(rows: ReadonlyArray<BatchPreviewRow>, newId: () => string): EnqueueCsvBatchesInput['batches'] {
  const byInstant = new Map<string | null, Array<BatchPreviewRow>>()
  for (const r of rows) {
    if (!r.ok) continue
    const group = byInstant.get(r.sendAt)
    if (group) group.push(r)
    else byInstant.set(r.sendAt, [r])
  }
  return [...byInstant]
    .sort(([a], [b]) => (a ?? '').localeCompare(b ?? ''))
    .map(([sendAt, group]) => ({
      batchId: newId(),
      sendAt,
      items: group.map((r) => ({ userId: r.user!.id, title: r.title, body: r.body, refs: [], link: r.link })),
    }))
}

/** `2026-12-29 10:00` → `29/12/2026 10:00`, como viene en el CSV. */
export function formatSendAt(sendAt: string): string {
  const [day = '', time = ''] = sendAt.split(' ')
  return `${day.split('-').reverse().join('/')} ${time}`
}

/** Lo programado de una carga, para confirmarla. `null` si todo sale ahora. */
export function scheduleSummary(
  batches: EnqueueCsvBatchesInput['batches'],
): { pushes: number; dates: number; from: string; to: string } | null {
  const scheduled = batches.flatMap((b) => (b.sendAt ? [{ sendAt: b.sendAt, pushes: b.items.length }] : []))
  const instants = scheduled.map((b) => b.sendAt).sort()
  const [first] = instants
  const last = instants.at(-1)
  if (!first || !last) return null
  return {
    pushes: scheduled.reduce((n, b) => n + b.pushes, 0),
    dates: new Set(instants.map((s) => s.slice(0, 10))).size,
    from: formatSendAt(first),
    to: formatSendAt(last),
  }
}

/** Para mandar por mail (Brevo) a quienes no tienen dispositivo: nombre, mail y el texto armado. */
export function brevoRows(
  rows: ReadonlyArray<{ name: string | null; email: string | null; title: string; body: string; ref?: string | null }>,
): { header: Array<string>; rows: Array<Array<string>> } {
  return {
    header: ['nombre', 'email', 'titulo', 'cuerpo', 'referencia'],
    rows: rows.filter((r) => r.email).map((r) => [r.name ?? '', r.email ?? '', r.title, r.body, r.ref ?? '']),
  }
}

// ── Progreso de un lote ─────────────────────────────────────────────────────

export interface NotificationBatchSummary {
  id: string
  source: BatchSource
  label: string
  targetAction: string | null
  createdAt: string
  createdBy: string | null
  /** Cuándo sale. `null` = salió en el momento. */
  scheduledAt: string | null
  items: number
  /** Sin dispositivo: no se encolaron. */
  noToken: number
  /** Encolados que el cron todavía no procesó. */
  pending: number
  /** Procesados: ya son una notificación. */
  processed: number
  /** Rechazados por el backend (silenciados u otro motivo). */
  rejected: number
  /** De las procesadas: entregadas, leídas o fallidas según `notifications`. */
  delivered: number
  read: number
  failed: number
}

export function readableBatchError(cause: unknown): string {
  const raw = cause instanceof Error ? cause.message : String(cause)
  if (raw.includes(NOTIFICATION_BATCH_UNAVAILABLE)) return 'Falta aplicar la migración 055 en esta base: el envío en lote no está disponible.'
  if (raw.includes('DISPATCH_TABLE_MISSING')) return 'La base no tiene la tabla de envíos del backend (notification_dispatch_requests).'
  if (raw.includes('USER_NOT_FOUND')) return 'Una de las personas ya no existe. Volvé a validar el archivo.'
  if (raw.includes('DUPLICATE_BATCH_USER')) return 'Hay una persona repetida.'
  if (raw.includes('INVALID_BATCH_TITLE')) return `Un título pasa los ${BATCH_TITLE_MAX} caracteres.`
  if (raw.includes('INVALID_BATCH_BODY')) return `Un cuerpo pasa los ${BATCH_BODY_MAX} caracteres.`
  if (raw.includes('BATCH_TOO_LARGE')) return `Hasta ${BATCH_MAX_ITEMS.toLocaleString('es-AR')} personas por envío.`
  if (raw.includes('ALREADY_SCHEDULED')) return 'Este archivo tiene envíos que ya están programados: no se cargó nada.'
  if (raw.includes('SEND_AT_IN_PAST')) return 'Hay una fecha que ya pasó: no se cargó nada.'
  if (raw.includes('INVALID_BATCH_LINK')) return INVALID_LINK_TEXT
  if (raw.includes('SFM_NOTHING_TO_SEND')) return 'No hay pendientes para mandar.'
  return raw
}
