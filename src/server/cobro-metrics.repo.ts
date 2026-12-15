import '@tanstack/react-start/server-only'

import { sql } from './db'
import { INTERNAL_PREDICATE } from './ops.repo'
import { notDuplicatePredicate, quoteRequestsAvailability } from './quote-requests.repo'
import { quoteSpendAvailable } from './quote-spend.repo'
import type { CobroQuoteRow } from '~/lib/cobro-metrics'

/**
 * Los pedidos reales para «Métricas › Cobro por auto»: sólo día, resultados y
 * motivo de cierre (sin datos personales). Mismo corte que el resto del panel:
 * sin duplicados/pruebas, cuentas internas ni cuentas admin. Sólo lectura. `null` sin la tabla.
 */
export async function listCobroQuoteRows(): Promise<Array<CobroQuoteRow> | null> {
  const availability = await quoteRequestsAvailability()
  if (!availability.available) return null
  // «Fue y no gastó» (051): sin la tabla, `null` para todos.
  const spend = await quoteSpendAvailable()
  const rows = await sql<{ day: string; outcome: string | null; user_outcome: string | null; close_reason: string | null; no_charge: boolean | null }>(
    `select to_char(qr.created_at at time zone 'America/Argentina/Buenos_Aires', 'YYYY-MM-DD') as day,
            qr.outcome::text as outcome, qr.user_outcome::text as user_outcome,
            qr.close_reason_code::text as close_reason,
            ${spend ? 'sp.no_charge' : 'null::boolean'} as no_charge
       from quote_requests qr
       left join users u on u.id = qr.user_id
       ${spend ? 'left join ops.quote_request_spend sp on sp.quote_request_id = qr.id' : ''}
      where ${notDuplicatePredicate('qr.')}
        and not (qr.user_id is not null and ${INTERNAL_PREDICATE})
        -- 2026-12-09: el mismo corte que Seguimiento y el Plan del día (admins y pedidos de prueba afuera).
        and coalesce(u.role::text, 'user') <> 'admin'
        and coalesce(qr.internal_notes, '') not ilike '%pedido de prueba%'`,
  )
  return rows.map((r) => ({ createdDay: r.day, outcome: r.outcome, userOutcome: r.user_outcome, closeReason: r.close_reason, noCharge: r.no_charge }))
}
