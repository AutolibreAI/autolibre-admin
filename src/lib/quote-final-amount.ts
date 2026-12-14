import { z } from 'zod'

/**
 * Cuánto terminó pagando la persona y qué le hicieron (migración 053,
 * 2026-12-14). Lo carga el equipo en «Resultado y cierre» al elegir «Fue»; la
 * app lo va a preguntar en su propio cierre (docs/pedido-backend-precio-final.md)
 * con los MISMOS nombres, `final_amount` y `work_done_text`.
 *
 * NO pisa el monto de la propuesta elegida: se guardan los dos y la ficha los
 * compara («Presupuestado» vs «Pagó»).
 *
 * «¿Gastó?» (051) pasa a ser un derivado: monto 0 = «Fue · no gastó». El SP lo
 * sincroniza solo.
 *
 * Client-safe y sin imports de `~/`: lo prueba `node --test`.
 */

export const FINAL_AMOUNT_MAX = 9_999_999_999
export const WORK_DONE_TEXT_MAX = 2000

export const setQuoteFinalAmountSchema = z
  .object({
    quoteRequestId: z.uuid(),
    /** `null` = no se sabe cuánto pagó. 0 = no gastó. */
    finalAmount: z.number().min(0, 'El monto no puede ser negativo.').max(FINAL_AMOUNT_MAX, 'El monto es demasiado grande.').nullable(),
    /** `null` o vacío = sin descripción. */
    workDoneText: z.string().trim().max(WORK_DONE_TEXT_MAX, `Hasta ${WORK_DONE_TEXT_MAX} caracteres.`).nullable(),
  })
  .strict()
export type SetQuoteFinalAmountInput = z.infer<typeof setQuoteFinalAmountSchema>

export interface QuoteFinalAmount {
  finalAmount: number | null
  workDoneText: string | null
  setAt: string | null
  setByEmail: string | null
}

export type QuoteFinalAmountResult = { available: false } | ({ available: true } & QuoteFinalAmount)

export type BudgetComparisonKind = 'no_paid' | 'no_budget' | 'within' | 'above' | 'below'

export interface BudgetComparison {
  kind: BudgetComparisonKind
  /** Diferencia en % contra el extremo más cercano del presupuesto. `null` sin comparación posible. */
  pct: number | null
  /** El monto contra el que se compara (el mínimo si pagó menos, el máximo si pagó más). */
  reference: number | null
}

/**
 * «Presupuestado» vs «Pagó». Con un rango, pagar algo dentro del rango es
 * «dentro de lo presupuestado» (0 %); fuera, la diferencia se mide contra el
 * extremo más cercano. Un presupuesto de $0 no da porcentaje.
 */
export function compareBudgetToPaid(
  budget: { min: number | null; max: number | null } | null,
  paid: number | null,
): BudgetComparison {
  if (paid === null) return { kind: 'no_paid', pct: null, reference: null }
  const min = budget?.min ?? budget?.max ?? null
  const max = budget?.max ?? budget?.min ?? null
  if (min === null || max === null) return { kind: 'no_budget', pct: null, reference: null }
  if (paid >= min && paid <= max) return { kind: 'within', pct: 0, reference: paid }
  const reference = paid > max ? max : min
  const pct = reference > 0 ? ((paid - reference) / reference) * 100 : null
  return { kind: paid > max ? 'above' : 'below', pct, reference }
}

/** «+12 %», «−8 %», «0 %». Redondeado a entero; con menos de 1 %, un decimal. */
export function formatPct(pct: number): string {
  const abs = Math.abs(pct)
  const n = abs < 1 && abs > 0 ? abs.toFixed(1).replace('.', ',') : String(Math.round(abs))
  return pct > 0 ? `+${n} %` : pct < 0 ? `−${n} %` : '0 %'
}

export const QUOTE_FINAL_AMOUNT_UNAVAILABLE = 'QUOTE_FINAL_AMOUNT_UNAVAILABLE'

export function readableFinalAmountError(cause: unknown): string {
  const raw = cause instanceof Error ? cause.message : String(cause)
  if (raw.includes(QUOTE_FINAL_AMOUNT_UNAVAILABLE)) return 'Falta aplicar la migración 053 en esta base: el monto final no se puede guardar.'
  if (raw.includes('INVALID_FINAL_AMOUNT')) return 'El monto no puede ser negativo.'
  if (raw.includes('FINAL_AMOUNT_TOO_LARGE')) return 'El monto es demasiado grande.'
  if (raw.includes('WORK_DONE_TEXT_TOO_LONG')) return `La descripción pasa los ${WORK_DONE_TEXT_MAX} caracteres.`
  if (raw.includes('QUOTE_REQUEST_NOT_FOUND')) return 'El pedido ya no existe. Recargá.'
  return raw
}
