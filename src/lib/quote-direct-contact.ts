import { z } from 'zod'

/**
 * Pedido de «contacto directo» (migración 054, 2026-12-14): alguien pidió por
 * WhatsApp el contacto de un taller y el equipo se lo pasó. Se registra como
 * pedido para que entre al seguimiento («¿contrataste?») y al cobro por trabajo
 * confirmado. No hubo despacho (`partner_outreach`) ni propuestas.
 *
 * El seguimiento es a los 3, 7 y 14 días DEL CONTACTO (no del pedido): cada hito
 * es una tarea nueva en el Plan del día y vuelve a poner a la persona en
 * «Seguimiento» aunque ya se le haya escrito por el hito anterior.
 *
 * Client-safe y sin imports de `~/`: lo prueba `node --test`.
 */

export const DIRECT_CONTACT_MILESTONES = [3, 7, 14] as const
export const DIRECT_CONTACT_MAX_PARTNERS = 10

const DAY = /^\d{4}-\d{2}-\d{2}$/

export const directContactInputSchema = z.object({
  partnerIds: z
    .array(z.uuid())
    .min(1, 'Elegí al menos un taller.')
    .max(DIRECT_CONTACT_MAX_PARTNERS, `Hasta ${DIRECT_CONTACT_MAX_PARTNERS} talleres.`)
    .refine((ids) => new Set(ids).size === ids.length, 'Hay un taller repetido.'),
  /** `YYYY-MM-DD`, hora de Buenos Aires. Por defecto, hoy. */
  contactedOn: z.string().regex(DAY, 'Fecha inválida.'),
})
export type DirectContactInput = z.infer<typeof directContactInputSchema>

export interface DirectContactPartner {
  id: string
  name: string
}

export interface QuoteDirectContact {
  /** `YYYY-MM-DD`. */
  contactedOn: string
  partners: Array<DirectContactPartner>
}

/** Días enteros entre dos `YYYY-MM-DD` (to − from). */
export function daysBetweenDays(from: string, to: string): number {
  const a = Date.UTC(+from.slice(0, 4), +from.slice(5, 7) - 1, +from.slice(8, 10))
  const b = Date.UTC(+to.slice(0, 4), +to.slice(5, 7) - 1, +to.slice(8, 10))
  return Math.round((b - a) / 86_400_000)
}

export function addDays(day: string, n: number): string {
  const d = new Date(Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10)) + n * 86_400_000)
  return d.toISOString().slice(0, 10)
}

/** El hito vigente (3, 7 o 14) a la fecha `today`; `null` antes del día 3. */
export function dueMilestone(contactedOn: string, today: string): number | null {
  const days = daysBetweenDays(contactedOn, today)
  let due: number | null = null
  for (const m of DIRECT_CONTACT_MILESTONES) if (days >= m) due = m
  return due
}

/** El día (Buenos Aires) de un instante ISO. */
export function baDay(iso: string): string {
  return new Date(new Date(iso).getTime() - 3 * 3_600_000).toISOString().slice(0, 10)
}

/**
 * ¿Ya se le escribió por el hito vigente? Un envío guardado ANTES de que se
 * cumpliera el hito era del anterior: no cuenta.
 */
export function milestoneSent(contactedOn: string, milestone: number, sentAt: string | null): boolean {
  if (!sentAt) return false
  return baDay(sentAt) >= addDays(contactedOn, milestone)
}

export function directContactPartnerNames(dc: Pick<QuoteDirectContact, 'partners'>): string {
  const names = dc.partners.map((p) => p.name.trim()).filter(Boolean)
  if (names.length <= 1) return names[0] ?? ''
  return `${names.slice(0, -1).join(', ')} y ${names[names.length - 1]}`
}

export function readableDirectContactError(cause: unknown): string | null {
  const raw = cause instanceof Error ? cause.message : String(cause)
  if (raw.includes('DIRECT_CONTACT_UNAVAILABLE')) return 'Falta aplicar la migración 054 en esta base: no se puede cargar un contacto directo.'
  if (raw.includes('DIRECT_CONTACT_PARTNERS_REQUIRED')) return 'Elegí al menos un taller.'
  if (raw.includes('DIRECT_CONTACT_DUPLICATE_PARTNERS')) return 'Hay un taller repetido.'
  if (raw.includes('DIRECT_CONTACT_TOO_MANY_PARTNERS')) return `Hasta ${DIRECT_CONTACT_MAX_PARTNERS} talleres.`
  if (raw.includes('DIRECT_CONTACT_DATE_IN_FUTURE')) return 'La fecha del contacto no puede ser futura.'
  if (raw.includes('DIRECT_CONTACT_DATE_REQUIRED')) return 'Falta la fecha del contacto.'
  if (raw.includes('PARTNER_NOT_FOUND')) return 'Uno de los talleres ya no existe. Recargá.'
  return null
}
