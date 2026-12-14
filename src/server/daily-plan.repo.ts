import '@tanstack/react-start/server-only'
import { readDirectContacts } from './quote-direct-contact.repo'

import { sql, sqlOne } from './db'
import { INTERNAL_PREDICATE } from './ops.repo'
import { vehicleTextSource } from './quote-requests.repo'
import { availablePieces } from './quote-resolution.repo'
import {
  DAILY_PLAN_NETWORK_RADIUS_KM,
  type DailyPlanOrderFacts,
  type DailyPlanOutreach,
  type DailyPlanTaskState,
  type DuplicatePartnerPhone,
} from '~/lib/daily-plan'

/**
 * Plan del día — lectura de los hechos de cada pedido ABIERTO y del estado de
 * las tareas (048). No decide nada: las reglas están en `~/lib/daily-plan`.
 *
 * Mismos cortes que Seguimiento (`quote-followup.repo.ts`): sin duplicados ni
 * pedidos de prueba, sin cuentas admin ni internas, sin «creado por error».
 * Cada pieza opcional del backend va con su guard: sin ella, el dato sale
 * `null` y la regla que lo usa no dispara (nunca un 500).
 */

const BA = 'America/Argentina/Buenos_Aires'

let seen = false
export async function dailyPlanTasksAvailable(): Promise<boolean> {
  if (seen) return true
  const row = await sqlOne<{ ok: boolean }>(`select to_regclass('ops.daily_plan_task') is not null as ok`)
  seen = row?.ok === true
  return seen
}

interface Row {
  id: string
  n: number | string
  created_at: Date | string
  age_days: number | string
  vehicle: string | null
  locality: string | null
  needs: string
  plate: string | null
  timing: string | null
  preferred_date: string | null
  parts_supply: string | null
  contact_name: string | null
  contact_phone: string | null
  active_proposals: number | string
  proposal_partner_ids: Array<string> | null
  has_selection: boolean
  outreach: Array<{
    partner_id: string
    partner_name: string | null
    partner_whatsapp: string | null
    status: string
    template_sent_at: string | null
    responded_at: string | null
    failure_reason: string | null
  }> | null
  nearby: number | string | null
  ai_top_score: number | string | null
  ai_services: string | null
}

export async function listDailyPlanFacts(): Promise<{
  orders: Array<DailyPlanOrderFacts>
  pieces: { proposals: boolean; outreach: boolean; timing: boolean; ai: boolean }
}> {
  const [pieces, textSource, extra] = await Promise.all([
    availablePieces(),
    vehicleTextSource(),
    sqlOne<{ outreach: boolean; timing: boolean; catalog_id: boolean; geocoded: boolean }>(
      `select to_regclass('public.partner_outreach') is not null as outreach,
              (select count(*) = 3 from information_schema.columns
                where table_schema = 'public' and table_name = 'quote_requests'
                  and column_name in ('timing', 'preferred_date', 'parts_supply')) as timing,
              exists (select 1 from information_schema.columns
                       where table_schema = 'public' and table_name = 'quote_requests'
                         and column_name = 'vehicle_catalog_id') as catalog_id,
              exists (select 1 from information_schema.columns
                       where table_schema = 'public' and table_name = 'quote_requests'
                         and column_name = 'geocoded_latitude') as geocoded`,
    ),
  ])
  const hasProposals = pieces.proposals
  const hasOutreach = extra?.outreach === true
  const hasTiming = extra?.timing === true

  const vehicleText = textSource === 'column' ? `nullif(btrim(qr.vehicle_description), '')` : `null::text`
  const orderCatalog = extra?.catalog_id
    ? `(select nullif(btrim(concat_ws(' ', c2.brand, c2.model, c2.year::text)), '') from vehicle_catalogs c2 where c2.id = qr.vehicle_catalog_id)`
    : `null::text`
  const lat = extra?.geocoded ? `coalesce(qr.location_latitude, qr.geocoded_latitude)` : `qr.location_latitude`
  const lng = extra?.geocoded ? `coalesce(qr.location_longitude, qr.geocoded_longitude)` : `qr.location_longitude`
  const locality = extra?.geocoded ? `coalesce(qr.location_locality, qr.geocoded_locality)` : `qr.location_locality`

  // Los servicios del pedido: los del operador (0155) si hay; si no, los de la IA (0124).
  const orderServices = pieces.operatorServices
    ? pieces.ai
      ? `(select coalesce(
             nullif((select array_agg(service_id) from quote_request_operator_services where quote_request_id = qr.id), '{}'),
             (select array_agg(service_id) from quote_request_services where quote_request_id = qr.id)))`
      : `(select array_agg(service_id) from quote_request_operator_services where quote_request_id = qr.id)`
    : pieces.ai
      ? `(select array_agg(service_id) from quote_request_services where quote_request_id = qr.id)`
      : `null::uuid[]`

  const notDispatched = hasOutreach
    ? `and not exists (select 1 from partner_outreach po where po.quote_request_id = qr.id and po.partner_id = p.id)`
    : ''
  // Haversine inline (sin postgis), como `listPartnerCandidates`.
  const nearby = `(case when ${lat} is null or ${lng} is null or ${orderServices} is null then null else
      (select count(distinct p.id) from partners p
         join partner_services ps on ps.partner_id = p.id
        where p.status = 'active' and p.latitude is not null and p.longitude is not null
          and ps.service_id = any((${orderServices})::uuid[])
          ${notDispatched}
          and 2 * 6371 * asin(sqrt(
                power(sin(radians((p.latitude - ${lat}) / 2)), 2)
              + cos(radians(${lat})) * cos(radians(p.latitude)) * power(sin(radians((p.longitude - ${lng}) / 2)), 2)
              )) <= ${DAILY_PLAN_NETWORK_RADIUS_KM})
    end)`

  const proposals = hasProposals
    ? `(select count(*) from quote_request_proposals p where p.quote_request_id = qr.id and p.withdrawn_at is null)`
    : `0`
  const proposalPartners = hasProposals
    ? `(select array_agg(distinct p.partner_id::text) from quote_request_proposals p
         where p.quote_request_id = qr.id and p.withdrawn_at is null and p.partner_id is not null)`
    : `null::text[]`
  const selection = hasProposals ? `qr.selected_proposal_id is not null` : `false`
  const outreach = hasOutreach
    ? `(select json_agg(json_build_object(
              'partner_id', po.partner_id, 'partner_name', pa.name, 'partner_whatsapp', coalesce(po.partner_whatsapp, pa.whatsapp),
              'status', po.status::text, 'template_sent_at', po.template_sent_at, 'responded_at', po.responded_at,
              'failure_reason', po.failure_reason) order by po.approved_at)
          from partner_outreach po left join partners pa on pa.id = po.partner_id
         where po.quote_request_id = qr.id)`
    : `null::json`
  const timing = hasTiming
    ? `qr.timing::text as timing, to_char(qr.preferred_date, 'YYYY-MM-DD') as preferred_date, qr.parts_supply::text as parts_supply`
    : `null::text as timing, null::text as preferred_date, null::text as parts_supply`
  // La IA sólo cuenta si nadie corrigió los servicios.
  const ai = pieces.ai
    ? `(case when ${pieces.operatorServices ? `exists (select 1 from quote_request_operator_services where quote_request_id = qr.id)` : 'false'}
             then null else (select max(score) from quote_request_services where quote_request_id = qr.id) end) as ai_top_score,
       (select string_agg(s.name, ' + ' order by qs.score desc nulls last)
          from quote_request_services qs join services s on s.id = qs.service_id where qs.quote_request_id = qr.id) as ai_services`
    : `null::numeric as ai_top_score, null::text as ai_services`

  const rows = await sql<Row>(
    `select qr.id, qr.public_number as n, qr.created_at,
            floor(extract(epoch from (now() - qr.created_at)) / 86400)::int as age_days,
            coalesce(${orderCatalog}, nullif(btrim(concat_ws(' ', vc.brand, vc.model, vc.year::text)), ''), ${vehicleText}) as vehicle,
            ${locality} as locality,
            left(qr.description, 300) as needs,
            nullif(btrim(qr.plate), '') as plate,
            ${timing},
            coalesce(nullif(btrim(qr.contact_name), ''), u.name) as contact_name,
            coalesce(nullif(btrim(qr.contact_phone), ''), u.phone) as contact_phone,
            ${proposals} as active_proposals,
            ${proposalPartners} as proposal_partner_ids,
            ${selection} as has_selection,
            ${outreach} as outreach,
            ${nearby} as nearby,
            ${ai}
       from quote_requests qr
       left join users u on u.id = qr.user_id
       left join vehicles v on v.id = qr.vehicle_id
       left join vehicle_catalog_specs vs on vs.id = v.vehicle_catalog_spec_id
       left join vehicle_catalogs vc on vc.id = vs.vehicle_catalog_id
      where qr.status::text <> 'closed'
        and coalesce(qr.close_reason_code::text, '') not in ('duplicate', 'resolved', 'cancelled_by_user')
        and coalesce(qr.cancellation_reason::text, '') <> 'created_by_mistake'
        and coalesce(u.role::text, 'user') <> 'admin'
        and not (qr.user_id is not null and ${INTERNAL_PREDICATE})
        and coalesce(qr.internal_notes, '') not ilike '%pedido de prueba%'
      order by qr.created_at
      limit 500`,
  )

  // Contacto directo (054): talleres y fecha, para la tarea de seguimiento por hito.
  const direct = await readDirectContacts(rows.map((r) => r.id))

  return {
    pieces: { proposals: hasProposals, outreach: hasOutreach, timing: hasTiming, ai: pieces.ai },
    orders: rows.map((r) => ({
      directContact: direct.get(r.id) ?? null,
      id: r.id,
      publicNumber: Number(r.n),
      createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
      ageDays: Number(r.age_days),
      vehicle: r.vehicle,
      locality: r.locality,
      needs: r.needs,
      plate: r.plate,
      timing: r.timing,
      preferredDate: r.preferred_date,
      partsSupply: r.parts_supply,
      timingKnown: hasTiming,
      contactName: r.contact_name,
      contactPhone: r.contact_phone,
      activeProposals: Number(r.active_proposals),
      proposalPartnerIds: r.proposal_partner_ids ?? [],
      hasSelection: r.has_selection,
      outreach: (r.outreach ?? []).map(
        (o): DailyPlanOutreach => ({
          partnerId: o.partner_id,
          partnerName: o.partner_name,
          partnerWhatsapp: o.partner_whatsapp,
          status: o.status,
          templateSentAt: o.template_sent_at,
          respondedAt: o.responded_at,
          failureReason: o.failure_reason,
        }),
      ),
      nearbyNotDispatched: r.nearby === null ? null : Number(r.nearby),
      aiTopScore: r.ai_top_score === null ? null : Number(r.ai_top_score),
      aiServices: r.ai_services,
    })),
  }
}

/**
 * Talleres activos que comparten el número de WhatsApp (últimos 10 dígitos,
 * mismo corte que la cola de «Revisar cuentas»). Una cadena puede compartir
 * número a propósito: la tarea es revisarlo, no corregirlo solo.
 */
export async function listDuplicatePartnerPhones(): Promise<Array<DuplicatePartnerPhone>> {
  const rows = await sql<{ digits: string; partners: Array<{ id: string; name: string }> }>(
    `select right(regexp_replace(whatsapp, '\\D', '', 'g'), 10) as digits,
            json_agg(json_build_object('id', id, 'name', name) order by name) as partners
       from partners
      where status = 'active' and length(regexp_replace(coalesce(whatsapp, ''), '\\D', '', 'g')) >= 10
      group by 1
     having count(*) > 1
      order by 1`,
  )
  return rows
}

export async function listDailyPlanStates(
  planDay: string,
): Promise<Record<string, { state: DailyPlanTaskState; by: string | null; at: string }>> {
  if (!(await dailyPlanTasksAvailable())) return {}
  const rows = await sql<{ task_key: string; state: DailyPlanTaskState; by: string | null; at: Date | string }>(
    `select t.task_key, t.state, coalesce(nullif(btrim(u.name), ''), u.email) as by, t.updated_at as at
       from ops.daily_plan_task t left join users u on u.id = t.updated_by
      where t.plan_day = $1::date`,
    [planDay],
  )
  const out: Record<string, { state: DailyPlanTaskState; by: string | null; at: string }> = {}
  for (const r of rows) out[r.task_key] = { state: r.state, by: r.by, at: r.at instanceof Date ? r.at.toISOString() : String(r.at) }
  return out
}

export async function setDailyPlanTask(
  input: { planDay: string; taskKey: string; state: DailyPlanTaskState; expected: DailyPlanTaskState },
  actorId: string,
): Promise<DailyPlanTaskState> {
  if (!(await dailyPlanTasksAvailable())) throw new Error('DAILY_PLAN_UNAVAILABLE')
  const row = await sqlOne<{ state: DailyPlanTaskState }>(
    `select ops.set_daily_plan_task(p_plan_day => $1, p_task_key => $2, p_state => $3, p_expected => $4, p_actor_id => $5) as state`,
    [input.planDay, input.taskKey, input.state, input.expected, actorId],
  )
  return row?.state ?? input.state
}

export const todayBuenosAires = async () =>
  (await sqlOne<{ d: string }>(`select to_char(now() at time zone '${BA}', 'YYYY-MM-DD') as d`))?.d ?? ''
