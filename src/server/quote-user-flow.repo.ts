import '@tanstack/react-start/server-only'

import { sqlOne } from './db'
import { partnerFeesAvailable } from './partner-fees.repo'
import { listPartnerOptions } from './partners.repo'
import { quoteProposalsAvailability } from './quote-proposals.repo'
import type { QuoteHiredWorkshopContext, QuoteUserFlowProvenance, QuoteUserFlowSource } from '~/lib/quote-user-flow'

/**
 * La PROCEDENCIA de los dos pasos del flujo de la persona: quién eligió la
 * propuesta y quién declaró si fue (la persona en la app, o el equipo en su
 * nombre). Sólo lectura: las escrituras van por HTTP (`~/server/backend`), y
 * es el backend el que llena estas columnas.
 *
 * ── Los nombres de las columnas viven SÓLO acá ─────────────────────────────
 *
 * Al 2026-11-25 el backend los está escribiendo en paralelo y los nombres son
 * TENTATIVOS. Si cambian, se cambia este objeto y nada más: el SQL de abajo y
 * el guard de disponibilidad se arman desde él.
 *
 * `selected_at` y `user_outcome_at` no están: ya existían (0120–0122 y 0093) y
 * los leen `quote-proposals.repo.ts` y `quote-requests.repo.ts`.
 */
export const QUOTE_USER_FLOW_COLUMNS = {
  selectionSource: 'selection_source',
  selectedBy: 'selected_by',
  outcomeSource: 'user_outcome_source',
  outcomeDeclaredBy: 'user_outcome_declared_by',
  outcomePerformedOn: 'user_outcome_performed_on',
  // Motivo y observación de «No fue» (2026-11-25, también tentativos). Llegan
  // en OTRA migración que la procedencia: tienen su propio guard, y sin ellas
  // la procedencia sigue andando.
  notHiredReason: 'user_outcome_not_hired_reason',
  notHiredNote: 'user_outcome_not_hired_note',
} as const

const c0 = QUOTE_USER_FLOW_COLUMNS
const PROVENANCE_COLUMNS: ReadonlyArray<string> = [
  c0.selectionSource,
  c0.selectedBy,
  c0.outcomeSource,
  c0.outcomeDeclaredBy,
  c0.outcomePerformedOn,
]
const NOT_HIRED_COLUMNS: ReadonlyArray<string> = [c0.notHiredReason, c0.notHiredNote]

/**
 * ¿Tiene esta base la migración del backend? Mismo patrón que
 * `quoteProposalsAvailability()`: contar en `information_schema` las columnas
 * que se leen, NO un `select … limit 0` con try/catch (termina tragándose los
 * errores reales). Sin ellas la ficha anda igual y dice que falta la
 * migración: así se puede desarrollar contra una base local que todavía no la
 * tiene, sin flag ni configuración que haya que acordarse de prender.
 */
export async function quoteUserFlowColumnsAvailability(): Promise<{ provenance: boolean; notHired: boolean }> {
  const row = await sqlOne<{ present: Array<string> | null }>(
    `select array_agg(column_name::text) as present from information_schema.columns
      where table_schema = 'public' and table_name = 'quote_requests'
        and column_name = any($1::text[])`,
    [[...PROVENANCE_COLUMNS, ...NOT_HIRED_COLUMNS]],
  )
  const present = new Set(row?.present ?? [])
  return {
    provenance: PROVENANCE_COLUMNS.every((col) => present.has(col)),
    notHired: NOT_HIRED_COLUMNS.every((col) => present.has(col)),
  }
}

/** Sólo la procedencia (0169). El motivo de «No fue» tiene su propio guard. */
export async function quoteUserFlowProvenanceAvailable(): Promise<boolean> {
  return (await quoteUserFlowColumnsAvailability()).provenance
}

interface ProvenanceRow {
  selection_source: string | null
  selected_by: string | null
  selected_by_name: string | null
  selected_by_email: string | null
  outcome_source: string | null
  outcome_declared_by: string | null
  outcome_declared_by_name: string | null
  outcome_declared_by_email: string | null
  outcome_performed_on: string | null
  not_hired_reason: string | null
  not_hired_note: string | null
}

const toSource = (v: string | null): QuoteUserFlowSource | null => (v === 'user' || v === 'operator' ? v : null)

export async function getQuoteUserFlowProvenance(quoteRequestId: string): Promise<QuoteUserFlowProvenance> {
  const columns = await quoteUserFlowColumnsAvailability()
  if (!columns.provenance) return { available: false }

  // Los identificadores salen de la constante de arriba (cerrada, nunca del
  // request): interpolarlos es seguro. Los valores van por `$1`.
  const c = QUOTE_USER_FLOW_COLUMNS
  const row = await sqlOne<ProvenanceRow>(
    `select qr.${c.selectionSource}::text as selection_source,
            qr.${c.selectedBy} as selected_by,
            sb.name as selected_by_name, sb.email as selected_by_email,
            qr.${c.outcomeSource}::text as outcome_source,
            qr.${c.outcomeDeclaredBy} as outcome_declared_by,
            ob.name as outcome_declared_by_name, ob.email as outcome_declared_by_email,
            to_char(qr.${c.outcomePerformedOn}, 'YYYY-MM-DD') as outcome_performed_on,
            ${
              columns.notHired
                ? `qr.${c.notHiredReason}::text as not_hired_reason, qr.${c.notHiredNote} as not_hired_note`
                : 'null::text as not_hired_reason, null::text as not_hired_note'
            }
       from quote_requests qr
       left join users sb on sb.id = qr.${c.selectedBy}
       left join users ob on ob.id = qr.${c.outcomeDeclaredBy}
      where qr.id = $1`,
    [quoteRequestId],
  )
  if (!row) return { available: false }

  return {
    available: true,
    selection: {
      source: toSource(row.selection_source),
      by: row.selected_by
        ? { id: row.selected_by, name: row.selected_by_name, email: row.selected_by_email }
        : null,
    },
    outcome: {
      source: toSource(row.outcome_source),
      by: row.outcome_declared_by
        ? { id: row.outcome_declared_by, name: row.outcome_declared_by_name, email: row.outcome_declared_by_email }
        : null,
      performedOn: row.outcome_performed_on,
    },
    notHired: columns.notHired
      ? { available: true, reason: row.not_hired_reason, note: row.not_hired_note }
      : { available: false },
  }
}

/**
 * Lo que necesita «¿A qué taller fue?» al cerrar como «Fue»: si el pedido ya
 * tiene taller (propuesta elegida o atribución de Liquidaciones), sus
 * propuestas activas y los proveedores de la red. Cada pieza con su guard: sin
 * ella, esa lista sale vacía.
 */
export async function getQuoteHiredWorkshopContext(quoteRequestId: string): Promise<QuoteHiredWorkshopContext> {
  const [proposals, fees, options] = await Promise.all([
    quoteProposalsAvailability(),
    partnerFeesAvailable(),
    listPartnerOptions(),
  ])
  const row = await sqlOne<{
    selected_name: string | null
    attributed_name: string | null
    proposals: Array<{ id: string; partner_id: string | null; name: string }> | null
  }>(
    `select ${
      proposals
        ? `(select coalesce(pa.name, p.provider_name, 'taller sin nombre') from quote_request_proposals p
              left join partners pa on pa.id = p.partner_id where p.id = qr.selected_proposal_id)`
        : 'null::text'
    } as selected_name,
            ${
              fees
                ? `(select coalesce(pa.name, 'proveedor borrado') from ops.partner_fee_attribution fa
              left join partners pa on pa.id = fa.partner_id where fa.quote_request_id = qr.id)`
                : 'null::text'
            } as attributed_name,
            ${
              proposals
                ? `(select json_agg(json_build_object('id', p.id, 'partner_id', p.partner_id,
                             'name', coalesce(pa.name, p.provider_name, 'taller sin nombre')) order by p.position)
              from quote_request_proposals p left join partners pa on pa.id = p.partner_id
             where p.quote_request_id = qr.id and p.withdrawn_at is null)`
                : 'null::json'
            } as proposals
       from quote_requests qr where qr.id = $1`,
    [quoteRequestId],
  )
  return {
    selectedName: row?.selected_name ?? null,
    attributedName: row?.attributed_name ?? null,
    proposals: (row?.proposals ?? []).map((p) => ({ id: p.id, partnerId: p.partner_id, name: p.name })),
    partners: options.map((o) => ({ id: o.id, name: o.name, zone: o.coverageZone })),
    attributionAvailable: fees,
  }
}
