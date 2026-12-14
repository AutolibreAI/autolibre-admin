import '@tanstack/react-start/server-only'

import { sql, sqlOne } from './db'
import { listPartnerProposalUsageMonthly } from './partner-quote-volume.repo'
import { PROPOSAL_COUNT_START, baMonthKey } from '~/lib/partner-plans'
import type { DispatchPartnerFactsResult } from '~/lib/partner-dispatch'

/**
 * Despacho por WhatsApp — el ÚNICO SQL de la feature, y es un guard.
 *
 * Todo lo demás (borrador, aprobación, seguimiento) va por HTTP al backend.
 * Esto sólo evita pegarle a un backend cuya base todavía no tiene la 0142:
 * sin `partner_outreach` la tarjeta dice "falta desplegar" sin hacer fetch.
 * Ni una lectura ni una escritura sobre `partner_outreach` desde el panel.
 * → `.claude/rules/partner-dispatch.md`
 */
export async function partnerDispatchAvailability(opts: { signal?: AbortSignal } = {}): Promise<boolean> {
  void opts.signal
  const row = await sqlOne<{ has_table: boolean }>(
    `select to_regclass('public.partner_outreach') is not null as has_table`,
  )
  return row?.has_table === true
}

/**
 * Lo que el borrador del backend no trae de cada taller ACTIVO: zona, horario,
 * Aliado, WhatsApp y propuestas enviadas este mes (2026-11-20; sin plan ni tope
 * desde el 2026-11-26). Sólo lectura, sobre `partners` + el conteo de
 * `/partners/propuestas` — no toca `partner_outreach`. Un taller del borrador
 * que no esté acá (se pausó entre medio) se muestra sin estos datos.
 */
export async function dispatchPartnerFacts(quoteRequestId?: string): Promise<DispatchPartnerFactsResult> {
  const month = baMonthKey(new Date())
  const [partners, usage] = await Promise.all([
    sql<{ id: string; tier: string | null; coverage_zone: string; hours: string | null; modality: string | null; whatsapp: string | null; vehicle_types: Array<string> | null; latitude: number | string | null; longitude: number | string | null }>(
      `select p.id, p.tier::text as tier, p.coverage_zone, nullif(btrim(p.hours), '') as hours,
              nullif(btrim(p.modality), '') as modality, nullif(btrim(p.whatsapp), '') as whatsapp,
              -- Tipos de vehículo de la solicitud de alta: vacío = sin confirmar.
              nullif(a.vehicle_types, '{}') as vehicle_types,
              p.latitude, p.longitude
         from partners p left join partner_applications a on a.id = p.application_id
        where p.status = 'active'`,
    ),
    listPartnerProposalUsageMonthly(PROPOSAL_COUNT_START),
  ])
  const used = new Map<string, number>()
  if (usage.available) {
    for (const r of usage.rows) {
      if (r.partnerId && r.month === month) used.set(r.partnerId, (used.get(r.partnerId) ?? 0) + r.sent + r.withdrawn)
    }
  }
  const byPartner: DispatchPartnerFactsResult['byPartner'] = {}
  for (const p of partners) {
    const n = usage.available ? (used.get(p.id) ?? 0) : null
    byPartner[p.id] = {
      tier: p.tier,
      coverageZone: p.coverage_zone,
      hours: p.hours,
      modality: p.modality,
      whatsapp: p.whatsapp,
      usedThisMonth: n,
      vehicleTypes: p.vehicle_types,
      location:
        p.latitude !== null && p.longitude !== null ? { lat: Number(p.latitude), lng: Number(p.longitude) } : null,
    }
  }
  const requestVehicle = quoteRequestId ? await requestVehicleForBody(quoteRequestId) : null
  return { month, usageAvailable: usage.available, byPartner, requestVehicle }
}

/**
 * El vehículo de un pedido, para el aviso de tipo: el modelo del PEDIDO (0136),
 * si no el del vehículo vinculado, y el texto escrito (0160) como etiqueta si no
 * hay catálogo. Las columnas opcionales se arman según existan.
 */
async function requestVehicleForBody(quoteRequestId: string): Promise<{ catalogType: string | null; label: string | null } | null> {
  const cols = await sqlOne<{ catalog: boolean; description: boolean }>(
    `select exists (select 1 from information_schema.columns where table_schema = 'public'
                     and table_name = 'quote_requests' and column_name = 'vehicle_catalog_id') as catalog,
            exists (select 1 from information_schema.columns where table_schema = 'public'
                     and table_name = 'quote_requests' and column_name = 'vehicle_description') as description`,
  )
  const ownCatalog = cols?.catalog ? `(select c2 from vehicle_catalogs c2 where c2.id = qr.vehicle_catalog_id)` : `null::vehicle_catalogs`
  const text = cols?.description ? `nullif(btrim(qr.vehicle_description), '')` : `null::text`
  const row = await sqlOne<{ catalog_type: string | null; label: string | null }>(
    `select coalesce((${ownCatalog}).vehicle_type::text, vc.vehicle_type::text) as catalog_type,
            coalesce(nullif(btrim(concat_ws(' ', (${ownCatalog}).brand, (${ownCatalog}).model, (${ownCatalog}).trim)), ''),
                     nullif(btrim(concat_ws(' ', vc.brand, vc.model, vc.trim)), ''),
                     ${text}) as label
       from quote_requests qr
       left join vehicles v on v.id = qr.vehicle_id
       left join vehicle_catalog_specs vs on vs.id = v.vehicle_catalog_spec_id
       left join vehicle_catalogs vc on vc.id = vs.vehicle_catalog_id
      where qr.id = $1`,
    [quoteRequestId],
  )
  return row ? { catalogType: row.catalog_type, label: row.label } : null
}
