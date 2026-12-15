import '@tanstack/react-start/server-only'

import { sqlOne } from './db'

/**
 * «Fue y no gastó» (migración 051): lo carga el equipo desde la ficha del
 * pedido y lo lee Métricas › Cobro por auto. Sin fila = no se sabe.
 */

let seen = false
export async function quoteSpendAvailable(): Promise<boolean> {
  if (seen) return true
  const row = await sqlOne<{ ok: boolean }>(`select to_regclass('ops.quote_request_spend') is not null as ok`)
  seen = row?.ok === true
  return seen
}

export async function readQuoteSpend(quoteRequestId: string): Promise<{ available: boolean; noCharge: boolean | null }> {
  if (!(await quoteSpendAvailable())) return { available: false, noCharge: null }
  const row = await sqlOne<{ no_charge: boolean }>(
    `select no_charge from ops.quote_request_spend where quote_request_id = $1`,
    [quoteRequestId],
  )
  return { available: true, noCharge: row ? row.no_charge : null }
}

export async function setQuoteSpend(quoteRequestId: string, noCharge: boolean | null, actorId: string): Promise<boolean | null> {
  if (!(await quoteSpendAvailable())) throw new Error('QUOTE_SPEND_UNAVAILABLE')
  const row = await sqlOne<{ v: boolean | null }>(
    `select ops.set_quote_request_spend(p_quote_request_id => $1, p_no_charge => $2, p_actor_id => $3) as v`,
    [quoteRequestId, noCharge, actorId],
  )
  return row?.v ?? null
}
