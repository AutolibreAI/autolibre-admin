import { addBusinessDays, businessDaysSince } from '~/lib/business-days'
import { baDay } from '~/lib/quote-direct-contact'

/**
 * Qué pasó con un pedido y qué hay que hacer ahora (listado y tablero de
 * `/leads/pedidos`, 2026-12-24). Tres cosas separadas a propósito:
 *
 * - **Propuestas** (`quoteProposalsChip`): cuántas, con color; o «Cerrado».
 * - **Datos** (`quoteOutcomeChip` y «Eligió»): lo que pasó.
 * - **Acción** (`quoteNextAction`): UNA tarea, sólo en pedidos abiertos.
 *
 * Es una lectura nuestra: no cambia estados del backend, ni las columnas del
 * tablero, ni las reglas de Seguimiento (que cuenta de otra forma) o del Plan
 * del día. Todo puro → `tests/quote-next-action.test.ts`.
 */

export const QUOTE_ACTIONS = ['close', 'insist', 'followup'] as const
export type QuoteActionKind = (typeof QUOTE_ACTIONS)[number]
export const QUOTE_ACTION_LABELS: Record<QuoteActionKind, string> = {
  close: 'Cerrar',
  insist: 'Insistir a talleres',
  followup: 'Hacer seguimiento',
}
export const QUOTE_ACTION_FILTERS = ['all', ...QUOTE_ACTIONS, 'none'] as const
export type QuoteActionFilter = (typeof QUOTE_ACTION_FILTERS)[number]

/** Días hábiles. */
export const CLOSE_AFTER_BUSINESS_DAYS = 21
export const INSIST_AFTER_BUSINESS_DAYS = 1
export const FOLLOWUP_MILESTONES = [3, 7, 14] as const

export interface QuoteActionFacts {
  status: string
  createdAt: string
  /** Propuestas ACTIVAS. */
  proposals: number
  /** La primera de las activas. `null` sin propuestas (o sin el dato en esta base). */
  firstProposalAt: string | null
  /** Lo que declaró la persona (o el equipo en su nombre). */
  userOutcome: string | null
  outcome: string | null
  /** Último envío registrado en Seguimiento (041). */
  followupSentAt: string | null
  /** Contacto directo (054), `YYYY-MM-DD`: el reloj arranca ese día. */
  directContactedOn: string | null
}

export type QuoteNextAction =
  | { kind: 'close'; reason: 'declared' | 'stale'; days: number }
  | { kind: 'insist'; days: number }
  | { kind: 'followup'; milestone: number; days: number }

const decided = (outcome: string | null) => outcome === 'hired' || outcome === 'not_hired'

/** `today`: `YYYY-MM-DD` en Buenos Aires. La primera regla que se cumple gana. */
export function quoteNextAction(f: QuoteActionFacts, today: string): QuoteNextAction | null {
  if (f.status === 'closed') return null
  const start = f.directContactedOn ?? baDay(f.proposals > 0 && f.firstProposalAt ? f.firstProposalAt : f.createdAt)
  const days = businessDaysSince(start, today)

  if (decided(f.userOutcome)) return { kind: 'close', reason: 'declared', days }
  if (days >= CLOSE_AFTER_BUSINESS_DAYS) return { kind: 'close', reason: 'stale', days }

  // A un contacto directo no se le buscan propuestas: ya tiene el taller.
  if (f.proposals === 0 && !f.directContactedOn) {
    return days >= INSIST_AFTER_BUSINESS_DAYS ? { kind: 'insist', days } : null
  }

  if (decided(f.outcome)) return null
  const milestone = [...FOLLOWUP_MILESTONES].reverse().find((m) => days >= m)
  if (milestone === undefined) return null
  // Un envío anterior al día del hito era del hito anterior: no cuenta.
  if (f.followupSentAt && baDay(f.followupSentAt) >= addBusinessDays(start, milestone)) return null
  return { kind: 'followup', milestone, days }
}

export function quoteActionLabel(a: QuoteNextAction): string {
  return a.kind === 'followup' ? `${QUOTE_ACTION_LABELS.followup} · día ${a.milestone}` : QUOTE_ACTION_LABELS[a.kind]
}

/** El motivo, para el `title` del chip. */
export function quoteActionReason(a: QuoteNextAction): string {
  const days = `${a.days} ${a.days === 1 ? 'día hábil' : 'días hábiles'}`
  if (a.kind === 'close') {
    return a.reason === 'declared' ? 'Ya se declaró si contrató y el pedido sigue abierto.' : `Pasaron ${days} sin resultado.`
  }
  if (a.kind === 'insist') return `Sin propuestas y pasaron ${days} desde que entró.`
  return `Con propuestas y sin resultado: pasaron ${days}.`
}

/** Orden para arrancar el día: cerrar, insistir, seguimiento (el hito más viejo primero), nada. */
export function quoteActionRank(a: QuoteNextAction | null): number {
  if (!a) return 1000
  return QUOTE_ACTIONS.indexOf(a.kind) * 100 - (a.kind === 'followup' ? a.milestone : Math.min(a.days, 99) / 100)
}

export function countQuoteActions(actions: ReadonlyArray<QuoteNextAction | null>): Record<QuoteActionFilter, number> {
  const counts: Record<QuoteActionFilter, number> = { all: actions.length, close: 0, insist: 0, followup: 0, none: 0 }
  for (const a of actions) counts[a?.kind ?? 'none']++
  return counts
}

export const matchesQuoteAction = (a: QuoteNextAction | null, filter: QuoteActionFilter): boolean =>
  filter === 'all' || (a?.kind ?? 'none') === filter

// ── Propuestas y resultado ──────────────────────────────────────────────────

export type QuoteChipTone = 'red' | 'yellow' | 'violet' | 'green' | 'neutral'

/**
 * El chip de propuestas, con color por cantidad (0 rojo · 1 amarillo · 2 violeta
 * · 3 o más verde). Es UNO solo: dice también si el pedido está sin propuestas,
 * así que «Con propuestas» no se repite al lado.
 *
 * Sin rojo cuando «sin propuestas» no es un problema: un contacto directo no las
 * busca, y de un cerrado ya no se esperan (ahí no hay chip). `null` = esta base
 * no permite saber cuántas hay.
 */
export function quoteProposalsChip(
  proposals: number | null,
  opts: { closed: boolean; directContact: boolean },
): { label: string; tone: QuoteChipTone } | null {
  if (proposals === null || proposals === 0) {
    if (opts.closed) return null
    if (proposals === null || opts.directContact) return { label: 'Abierto', tone: 'neutral' }
    return { label: 'Sin propuestas', tone: 'red' }
  }
  if (proposals === 1) return { label: '1 propuesta', tone: 'yellow' }
  return { label: `${proposals} propuestas`, tone: proposals === 2 ? 'violet' : 'green' }
}

/** El seguimiento sube de color con el hito: día 3 violeta · 7 amarillo · 14 rojo. */
export function followupTone(milestone: number): QuoteChipTone {
  return milestone >= 14 ? 'red' : milestone >= 7 ? 'yellow' : 'violet'
}

export type QuoteOutcomeChip =
  | { kind: 'agreed'; outcome: 'hired' | 'not_hired'; source: 'cliente' | 'equipo' | 'cliente y equipo' }
  | { kind: 'differ'; client: 'hired' | 'not_hired'; team: 'hired' | 'not_hired' }

/**
 * Qué se sabe del resultado y quién lo dijo. `declaredBy`: quién cargó la
 * declaración (`provenanceSource`): lo que el equipo cargó en nombre de la
 * persona se muestra como «equipo», no como dicho por el cliente. Que las dos
 * columnas digan cosas distintas se marca igual, las haya cargado quien sea.
 */
export function quoteOutcomeChip(
  userOutcome: string | null,
  declaredBy: 'user' | 'operator' | null,
  outcome: string | null,
): QuoteOutcomeChip | null {
  const client = decided(userOutcome) ? (userOutcome as 'hired' | 'not_hired') : null
  const team = decided(outcome) ? (outcome as 'hired' | 'not_hired') : null
  if (client && team && client !== team) return { kind: 'differ', client, team }
  const value = client ?? team
  if (!value) return null
  const byClient = client !== null && declaredBy !== 'operator'
  return { kind: 'agreed', outcome: value, source: byClient ? (team ? 'cliente y equipo' : 'cliente') : 'equipo' }
}
