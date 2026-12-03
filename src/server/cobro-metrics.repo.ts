import '@tanstack/react-start/server-only'

import { sql } from './db'
import { INTERNAL_PREDICATE } from './ops.repo'
import { notDuplicatePredicate, quoteRequestsAvailability } from './quote-requests.repo'
import type { CobroQuoteRow } from '~/lib/cobro-metrics'

/**
 * Los pedidos reales para «Métricas › Cobro por auto»: sólo día, resultados y
 * motivo de cierre (sin datos personales). Mismo corte que el resto del panel:
 * sin duplicados/pruebas ni cuentas internas. Sólo lectura. `null` sin la tabla.
 */
export async function listCobroQuoteRows(): Promise<Array<CobroQuoteRow> | null> {
  const availability = await quoteRequestsAvailability()
  if (!availability.available) return null
  const rows = await sql<{ day: string; outcome: string | null; user_outcome: string | null; close_reason: string | null }>(
    `select to_char(qr.created_at at time zone 'America/Argentina/Buenos_Aires', 'YYYY-MM-DD') as day,
            qr.outcome::text as outcome, qr.user_outcome::text as user_outcome,
            qr.close_reason_code::text as close_reason
       from quote_requests qr
       left join users u on u.id = qr.user_id
      where ${notDuplicatePredicate('qr.')}
        and not (qr.user_id is not null and ${INTERNAL_PREDICATE})`,
  )
  return rows.map((r) => ({ createdDay: r.day, outcome: r.outcome, userOutcome: r.user_outcome, closeReason: r.close_reason }))
}
