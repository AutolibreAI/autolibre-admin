import '@tanstack/react-start/server-only'
import { directContactAvailable, saveDirectContactInTx } from './quote-direct-contact.repo'

import { sql, sqlOne, withTransaction } from './db'
import { readQuoteGeocode } from './quote-geocode.repo'
import { quoteResponsesAvailable } from './quote-responses.repo'
import { quoteProposalsAvailability } from './quote-proposals.repo'
import { QUOTE_USER_FLOW_COLUMNS, quoteUserFlowProvenanceAvailable } from './quote-user-flow.repo'
import { mapTaskRow, type TaskRow } from './users.repo'
import { lookupDtc } from './dtc-catalog'
import { METRICS_TZ, type GrowthUnit } from '~/lib/ops'
import { ORIGIN_TO_GROUP } from '~/lib/quote-source'
import {
  AI_SERVICE_LOW_SCORE,
  QUOTE_CAMPAIGN_UNAVAILABLE,
  QUOTE_UNCONTACTED_AFTER_HOURS,
  normalizeQuoteCampaign,
  type QuoteAttribution,
  type AddQuoteRequestInternalNoteInput,
  type CloseQuoteRequestInput,
  type CreateQuoteRequestInput,
  type MarkQuoteRequestAnsweredInput,
  type MarkQuoteRequestContactedInput,
  type QuoteRequestWriteResult,
  type QuoteRequestDetail,
  type QuoteRequestListItem,
  type QuoteRequestPulse,
  type QuoteRequestSearch,
  type QuoteRequestSeries,
  type QuoteRequestSeriesBucket,
  type QuoteRequestStatusSummary,
  type QuoteRequestsAvailability,
  type QuoteAiClassification,
  type QuoteRequestedPartner,
  type QuoteTimingAndParts,
  type QuoteTemplateFacts,
  type QuoteRequestVehicleCatalog,
  type QuoteSortKey,
  type SetQuoteRequestRubrosInput,
  type UpdateQuoteRequestInput,
  QUOTE_CONCIERGE_SOURCE,
  quoteUncontactedSql,
} from '~/lib/quote-requests'
import type { QuoteVehicleProfile } from '~/lib/quote-vehicle-profile'
import type { QuoteRequestRubros, QuoteSuggestedService } from '~/lib/quote-requests'
import { QUOTE_SUGGESTED_SERVICES_KEY, parseSuggestedServiceSlugs, quoteServicesInEffect } from '~/lib/quote-services'

/**
 * Pedidos de presupuesto.
 *
 * ── Las escrituras son SÓLO llamadas a los SP de `ops` (migración 011) ──────
 *
 * Contactado / respondido / cerrar / agregar nota: el backend no expone un
 * endpoint con `AdminGuard` en `quotes/`, así que el panel llama a
 * `ops.mark_quote_request_contacted` y compañía con el actor de la sesión
 * (`.claude/rules/ops-write-actions.md`). La guarda de estado, el `FOR UPDATE`
 * y la fila de `ops.action_log` viven adentro del SP. Si aparece un
 * `UPDATE quote_requests` acá, está mal.
 *
 * ── Columnas explícitas, nunca `select qr.*` ───────────────────────────────
 *
 * Misma disciplina que `DrizzleQuoteRequestReader` del backend: lo que no está
 * nombrado no sale de Postgres. Acá además importa por la disponibilidad — la
 * lista de columnas que se LEEN es la misma que `quoteRequestsAvailability()`
 * verifica que existan.
 */

const toInt = (v: unknown): number => Number(v ?? 0)
const toIntOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v))
/**
 * `numeric` llega como STRING desde `pg`. `Number()` directo convertiría `null`
 * en `0`, y acá `null` ("no declaró monto") no es `$0`. Mismo par que
 * `chats.repo.ts`.
 */
const toNum = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v))
const toIso = (v: unknown): string | null =>
  v instanceof Date ? v.toISOString() : v === null || v === undefined ? null : String(v)

// ── Disponibilidad ─────────────────────────────────────────────────────────

/**
 * Toda columna de `quote_requests` que este repo lee. Si falta una, el SELECT
 * explota — así que se verifica ANTES de correrlo. Las que se agregaron en la
 * migración 0093 del backend son las que en la práctica pueden faltar
 * (`public_number`, `close_reason_code`, `cancellation_*`, `proposals_count`,
 * `user_outcome*`); el resto se lista igual porque el chequeo es "¿corre el
 * SELECT?", no "¿qué migración hay?". `location_address` es de una migración
 * de `location_*` posterior a la 0093 (no versionada en este repo — vive en
 * `autolibre-backend-hex`) y se lista por el mismo motivo.
 */
const READ_COLUMNS = [
  'id',
  'public_number',
  'channel',
  'user_id',
  'contact_name',
  'contact_phone',
  'contact_email',
  'plate',
  'vehicle_id',
  'description',
  'declared_amount',
  'status',
  'contacted_at',
  'answered_at',
  'closed_at',
  'proposals_count',
  'close_reason_code',
  'closed_reason',
  'cancellation_reason',
  'cancellation_comment',
  'outcome',
  'outcome_note',
  'user_outcome',
  'user_outcome_at',
  'internal_notes',
  'raw_submission',
  'created_at',
  'updated_at',
  'location_address',
  'location_latitude',
  'location_longitude',
  'location_locality',
  'location_source',
  'location_province',
] as const

/**
 * ¿Existe la tabla, y con todas las columnas que se leen?
 *
 * Existe porque la pantalla se escribió ANTES de que el flujo llegue a
 * producción: al 2026-09-14 `to_regclass('public.quote_requests')` es `NULL`
 * en producción. Sin este guard, `/leads/pedidos` ahí sería un 500 — y `pg`
 * tira el error en la PRIMERA consulta, no al cargar el módulo, así que ni el
 * typecheck ni el build lo ven.
 *
 * `to_regclass` y no `select … from quote_requests limit 0` con try/catch: un
 * error de relación inexistente dentro de una transacción la aborta, y un
 * catch que se traga errores de SQL termina tragándose también los reales.
 */
/**
 * ¿Está aplicada la migración 018 (vehículo escrito + edición)? Se mira la
 * tabla y no la función: las dos llegan en la misma migración, que el runner
 * aplica en UNA transacción. Mismo patrón que `quoteResponsesAvailable()`.
 */
export async function quoteEditAvailable(opts: { signal?: AbortSignal } = {}): Promise<boolean> {
  void opts.signal

  const row = await sqlOne<{ ok: boolean }>(
    `select to_regclass('ops.quote_request_vehicle_text') is not null as ok`,
  )
  return row?.ok === true
}

/**
 * De dónde se LEE el vehículo escrito, según la base.
 *
 * - `'column'`: la 032 está aplicada y el vehículo escrito vive en
 *   `quote_requests.vehicle_description` (0160 del backend), que es lo que lee
 *   el despacho a talleres. Se reconoce porque la 032 dropea
 *   `ops._set_quote_request_vehicle_text`, el único que escribía la tabla de
 *   `ops`. NO alcanza con que exista la columna: si el backend ya desplegó la
 *   0160 pero el panel todavía no migró la 032, los SPs siguen escribiendo en
 *   `ops` y leer la columna haría desaparecer el texto de la pantalla.
 * - `'ops'`: base sin la 032 (con la 018): la tabla vieja, como hasta ahora.
 * - `null`: ni una cosa ni la otra.
 *
 * La tabla de `ops` quedó SIN USO con la 032 pero no se dropeó. El día que se
 * dropee, la rama `'ops'` y este guard se van con ella.
 */
export async function vehicleTextSource(): Promise<'column' | 'ops' | null> {
  const row = await sqlOne<{ has_column: boolean; has_ops: boolean }>(
    `select exists (select 1 from information_schema.columns
                     where table_schema = 'public' and table_name = 'quote_requests'
                       and column_name = 'vehicle_description')
            and to_regprocedure('ops._set_quote_request_vehicle_text(uuid,uuid,text)') is null as has_column,
            to_regclass('ops.quote_request_vehicle_text') is not null as has_ops`,
  )
  if (row?.has_column === true) return 'column'
  if (row?.has_ops === true) return 'ops'
  return null
}

/**
 * La clasificación por IA del backend (migración 0124): `quote_requests.classified_at`
 * + `quote_request_services`. Guard propio, como las propuestas: sin la 0124
 * (producción hasta su deploy) la tabla no existe y un SELECT explotaría al
 * planificarse. NO va en `READ_COLUMNS`: una columna nueva ahí apagaría la
 * pantalla entera de pedidos en una base sin la 0124.
 *
 * Sólo lectura: `quote_request_services` es output del clasificador y la escribe
 * únicamente el backend. Un `INSERT`/`UPDATE` ahí desde el panel está mal.
 */
/**
 * La corrección de servicios del operador que lee el backend (0155), en su
 * orden. La escribe SÓLO el backend (`PUT /admin/quote-requests/:id/services`);
 * acá se lee para saber qué está guardado. `null` sin la tabla.
 */
async function readOperatorServiceSlugs(id: string): Promise<Array<string> | null> {
  const guard = await sqlOne<{ ok: boolean }>(
    `select to_regclass('public.quote_request_operator_services') is not null as ok`,
  )
  if (guard?.ok !== true) return null
  const rows = await sql<{ slug: string }>(
    `select s.slug
       from quote_request_operator_services qos
       join services s on s.id = qos.service_id
      where qos.quote_request_id = $1
      order by qos.position`,
    [id],
  )
  return rows.map((r) => r.slug)
}

/**
 * Los talleres que la persona eligió desde su ficha en la app
 * (`quote_request_partners`, lo escribe SÓLO el alta del backend). La tabla no
 * guarda el orden de elección; `raw_submission->'requestedPartnerIds'` sí (el
 * controller del backend copia el body tal cual), así que se ordena por ahí.
 * Sin el partner (borrado) la fila no sale. `null` sin la tabla.
 */
async function readRequestedPartners(id: string): Promise<Array<QuoteRequestedPartner> | null> {
  const guard = await sqlOne<{ ok: boolean }>(
    `select to_regclass('public.quote_request_partners') is not null as ok`,
  )
  if (guard?.ok !== true) return null
  const rows = await sql<{ id: string; name: string; status: string; coverage_zone: string | null }>(
    `select p.id, p.name, p.status::text as status, p.coverage_zone
       from quote_request_partners qrp
       join partners p on p.id = qrp.partner_id
       join quote_requests qr on qr.id = qrp.quote_request_id
       left join lateral (
         select o.ord
           from jsonb_array_elements_text(
                  case when jsonb_typeof(qr.raw_submission->'requestedPartnerIds') = 'array'
                       then qr.raw_submission->'requestedPartnerIds' else '[]'::jsonb end
                ) with ordinality as o(pid, ord)
          where lower(o.pid) = lower(qrp.partner_id::text)
          limit 1
       ) o on true
      where qrp.quote_request_id = $1
      order by o.ord nulls last, qrp.created_at, p.name`,
    [id],
  )
  return rows.map((r) => ({ id: r.id, name: r.name, status: r.status, coverageZone: r.coverage_zone }))
}

/** Lo que hay en `raw_submission.suggestedServiceSlugs`, sin mirar nada más. */
function suggestedKeyOf(rawSubmission: unknown): unknown {
  return rawSubmission !== null && typeof rawSubmission === 'object'
    ? (rawSubmission as Record<string, unknown>)[QUOTE_SUGGESTED_SERVICES_KEY]
    : undefined
}

/**
 * Los servicios activos del catálogo con esos slugs, con su rubro. Un slug que
 * no está (o está inactivo) no vuelve: así se descartan los desconocidos, igual
 * que en el backend.
 */
async function activeServicesBySlug(slugs: ReadonlyArray<string>): Promise<Map<string, QuoteSuggestedService>> {
  if (slugs.length === 0) return new Map()
  const rows = await sql<{ service_slug: string; service_name: string; category_slug: string; category_name: string }>(
    `select s.slug as service_slug, s.name as service_name,
            c.slug as category_slug, c.name as category_name
       from services s
       join service_categories c on c.id = s.category_id
      where s.slug = any($1::text[]) and s.active and c.active`,
    [slugs],
  )
  return new Map(
    rows.map((r) => [
      r.service_slug,
      { serviceSlug: r.service_slug, serviceName: r.service_name, categorySlug: r.category_slug, categoryName: r.category_name },
    ]),
  )
}

/**
 * Los servicios que sugirió el bot, SÓLO si están en efecto: sin corrección
 * del operador (backend u `ops`) y sin servicios de la IA. La precedencia la
 * decide `quoteServicesInEffect`, no este SQL.
 */
async function readSuggestedServices(
  rawSubmission: unknown,
  context: {
    operatorServiceSlugs: Array<string> | null
    operatorCategorySlugs: Array<string>
    ai: QuoteAiClassification
  },
): Promise<Array<QuoteSuggestedService>> {
  const raw = suggestedKeyOf(rawSubmission)
  const candidates = parseSuggestedServiceSlugs(raw)
  const input = {
    operatorServiceSlugs: context.operatorServiceSlugs,
    operatorCategorySlugs: context.operatorCategorySlugs,
    aiServiceSlugs: context.ai.available ? context.ai.services.map((s) => s.serviceSlug) : [],
    rawSuggested: raw,
  }
  // Primero sin catálogo: si mandan la corrección o la IA, ni se consulta.
  if (quoteServicesInEffect({ ...input, activeServiceSlugs: new Set(candidates) }).source !== 'suggested') return []
  const active = await activeServicesBySlug(candidates)
  const effect = quoteServicesInEffect({ ...input, activeServiceSlugs: new Set(active.keys()) })
  return effect.source === 'suggested' ? effect.serviceSlugs.map((slug) => active.get(slug)!) : []
}

async function readAiClassification(id: string): Promise<QuoteAiClassification> {
  const guard = await sqlOne<{ ok: boolean }>(
    `select to_regclass('public.quote_request_services') is not null
            and exists (select 1 from information_schema.columns
                         where table_schema = 'public' and table_name = 'quote_requests'
                           and column_name = 'classified_at') as ok`,
  )
  if (guard?.ok !== true) return { available: false }

  const head = await sqlOne<{ classified_at: Date | string | null }>(
    `select classified_at from quote_requests where id = $1`,
    [id],
  )
  const classifiedAt = toIso(head?.classified_at ?? null)
  // Sin clasificar no hay nada que leer: no se preselecciona nada.
  if (!classifiedAt) return { available: true, classifiedAt: null, services: [] }

  const rows = await sql<{
    service_slug: string
    service_name: string
    category_slug: string
    category_name: string
    score: string
  }>(
    `select s.slug as service_slug, s.name as service_name,
            c.slug as category_slug, c.name as category_name,
            qrs.score
       from quote_request_services qrs
       join services s           on s.id = qrs.service_id
       join service_categories c on c.id = s.category_id
      where qrs.quote_request_id = $1
        and s.active and c.active
      order by qrs.score desc, s.name`,
    [id],
  )
  return {
    available: true,
    classifiedAt,
    services: rows.map((r) => ({
      serviceSlug: r.service_slug,
      serviceName: r.service_name,
      categorySlug: r.category_slug,
      categoryName: r.category_name,
      score: Number(r.score),
    })),
  }
}

/**
 * "¿Para cuándo?" y repuestos (backend, migración 0143). Guard propio, como la
 * 0124: NO va en `READ_COLUMNS`, que es el guard de TODA `/leads/pedidos` —una
 * columna nueva ahí apagaría el listado y la ficha en una base sin la 0143
 * (producción hasta su deploy). Sin la 0143 la ficha simplemente no los muestra.
 *
 * `preferred_date` sale como texto `YYYY-MM-DD` armado en SQL: `pg` entrega un
 * `date` a la medianoche LOCAL del proceso y `toISOString()` devolvería el día
 * anterior. Los enums con `::text`, como el resto del SELECT.
 */
async function readTimingAndParts(id: string): Promise<QuoteTimingAndParts> {
  const guard = await sqlOne<{ ok: boolean }>(
    `select count(*) = 3 as ok
       from information_schema.columns
      where table_schema = 'public' and table_name = 'quote_requests'
        and column_name in ('timing', 'preferred_date', 'parts_supply')`,
  )
  if (guard?.ok !== true) return { available: false }

  const row = await sqlOne<{
    timing: string | null
    preferred_date: string | null
    parts_supply: string | null
  }>(
    `select timing::text as timing,
            to_char(preferred_date, 'YYYY-MM-DD') as preferred_date,
            parts_supply::text as parts_supply
       from quote_requests
      where id = $1`,
    [id],
  )
  return {
    available: true,
    timing: row?.timing ?? null,
    preferredDate: row?.preferred_date ?? null,
    partsSupply: row?.parts_supply ?? null,
  }
}

/**
 * El catálogo DEL PEDIDO (backend 0136, `quote_requests.vehicle_catalog_id`).
 * Guard propio, como la 0143: NO va en `READ_COLUMNS`, que apagaría toda
 * `/leads/pedidos` en una base sin la 0136. Sólo lectura: lo escribe el backend
 * (alta de la app o `PUT /admin/quote-requests/:id/plate`).
 */
async function readRequestVehicleCatalog(id: string): Promise<QuoteRequestVehicleCatalog> {
  const guard = await sqlOne<{ ok: boolean }>(
    `select exists (select 1 from information_schema.columns
                    where table_schema = 'public' and table_name = 'quote_requests'
                      and column_name = 'vehicle_catalog_id') as ok`,
  )
  if (guard?.ok !== true) return { available: false }

  const row = await sqlOne<{ vehicle_catalog_id: string | null; label: string | null }>(
    `select qr.vehicle_catalog_id,
            nullif(concat_ws(' ', vc.brand, vc.model, vc.trim, vc.year::text), '') as label
       from quote_requests qr
       left join vehicle_catalogs vc on vc.id = qr.vehicle_catalog_id
      where qr.id = $1`,
    [id],
  )
  return { available: true, vehicleCatalogId: row?.vehicle_catalog_id ?? null, label: row?.label ?? null }
}

// ── Migración 036: para cuándo, repuestos, origen y el vehículo identificado ──

/** ¿Están los tres SP de la 036? Por firma, como la 028. */
export async function quote036Available(): Promise<boolean> {
  const row = await sqlOne<{ ok: boolean }>(
    `select to_regprocedure('ops.set_quote_request_timing_and_parts(uuid,uuid,text,text,text,text)') is not null
        and to_regprocedure('ops.set_quote_request_vehicle_description(uuid,uuid,text,text,text)') is not null
        and to_regprocedure('ops.set_quote_request_origin(uuid,uuid,text,text)') is not null as ok`,
  )
  return row?.ok === true
}

async function readOrigin(id: string, available: boolean): Promise<QuoteRequestDetail['origin']> {
  if (!available) return { available: false }
  const row = await sqlOne<{ origin: string }>(
    `select origin from ops.quote_request_origin where quote_request_id = $1`,
    [id],
  )
  return { available: true, origin: row?.origin ?? null }
}

// ── Migración 046: la campaña (`raw_submission.attribution.utm_campaign`) ────

/** ¿Está `ops.set_quote_request_campaign`? Por firma, como la 036. */
export async function quoteCampaignAvailable(): Promise<boolean> {
  const row = await sqlOne<{ ok: boolean }>(
    `select to_regprocedure('ops.set_quote_request_campaign(uuid,uuid,text,text)') is not null as ok`,
  )
  return row?.ok === true
}

/**
 * `raw_submission.attribution` → lo que muestra la ficha. Tolerante: una clave
 * que no es string se ignora, y sin ninguna clave útil es `null` (la ficha
 * esconde el bloque). Los click ids no salen: sólo si están.
 */
export function readAttribution(raw: unknown): QuoteAttribution | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const a = (raw as Record<string, unknown>).attribution
  if (!a || typeof a !== 'object' || Array.isArray(a)) return null
  const rec = a as Record<string, unknown>
  const str = (k: string): string | null => {
    const v = rec[k]
    return typeof v === 'string' && v.trim() !== '' ? v.trim() : null
  }
  const out: QuoteAttribution = {
    source: str('utm_source'),
    medium: str('utm_medium'),
    campaign: str('utm_campaign'),
    content: str('utm_content'),
    term: str('utm_term'),
    hasGclid: str('gclid') !== null,
    hasFbclid: str('fbclid') !== null,
    landingUrl: str('landing_url'),
    referrer: str('referrer'),
    capturedAt: str('captured_at'),
  }
  const any =
    out.hasGclid ||
    out.hasFbclid ||
    [out.source, out.medium, out.campaign, out.content, out.term, out.landingUrl, out.referrer].some((v) => v !== null)
  return any ? out : null
}

/**
 * Las campañas ya usadas, para el `<datalist>` de «Campaña». Una pasada sobre
 * `quote_requests` (tabla chica, miles de filas): no amerita índice. Tope de
 * 50, las más recientes primero.
 */
export async function listQuoteCampaigns(): Promise<Array<string>> {
  const rows = await sql<{ campaign: string }>(
    `select campaign
       from (select btrim(raw_submission->'attribution'->>'utm_campaign') as campaign,
                    max(created_at) as last_at
               from quote_requests
              where jsonb_typeof(raw_submission->'attribution') = 'object'
                and nullif(btrim(raw_submission->'attribution'->>'utm_campaign'), '') is not null
              group by 1) c
      order by last_at desc
      limit 50`,
  )
  return rows.map((r) => r.campaign)
}

/** SQL copiado LITERAL en la integración de `046_….test.sql` (`PREPARE p046_campaign`). */
const SET_CAMPAIGN_SQL = `SELECT ops.set_quote_request_campaign(
  p_quote_request_id => $1,
  p_actor_id         => $2,
  p_campaign         => $3
) AS r`

const FUEL_LABELS: Record<string, string> = {
  gasoline: 'Nafta',
  diesel: 'Diésel',
  cng: 'GNC',
  electric: 'Eléctrico',
  hybrid: 'Híbrido',
}
const TRANSMISSION_LABELS: Record<string, string> = { manual: 'Manual', automatic: 'Automática', cvt: 'CVT' }

/**
 * Lo que las plantillas necesitan y la ficha no trae por otro lado.
 *
 * - Servicios: la corrección del operador (0155) si la hay; si no, la IA (0124)
 *   sin los dudosos (`AI_SERVICE_LOW_SCORE`). Mismo orden que lee el despacho.
 * - Motor: el SPEC del vehículo VINCULADO (`vehicles` → `vehicle_catalog_specs`).
 *   Un catálogo de pedido tiene varios specs y elegir uno sería adivinar.
 * - Fotos: sólo `problem_photo`. Son privadas (URL firmada de 15 minutos), así
 *   que la plantilla dice cuántas hay y nunca manda un link.
 */
async function readTemplateFacts(
  id: string,
  vehicleId: string | null,
  operatorServiceSlugs: Array<string> | null,
  ai: QuoteAiClassification,
  suggestedServices: Array<QuoteSuggestedService>,
): Promise<QuoteTemplateFacts> {
  let serviceNames: Array<string> = []
  if (operatorServiceSlugs && operatorServiceSlugs.length > 0) {
    const rows = await sql<{ name: string }>(
      `select s.name
         from quote_request_operator_services qos
         join services s on s.id = qos.service_id
        where qos.quote_request_id = $1
        order by qos.position`,
      [id],
    )
    serviceNames = rows.map((r) => r.name)
  } else if (ai.available) {
    serviceNames = ai.services.filter((s) => s.score >= AI_SERVICE_LOW_SCORE).map((s) => s.serviceName)
  }
  // Sin corrección ni IA, lo que sugirió el bot (vacío en cualquier otro caso).
  if (serviceNames.length === 0) serviceNames = suggestedServices.map((s) => s.serviceName)

  let motor: string | null = null
  if (vehicleId) {
    const spec = await sqlOne<{
      engine: string | null
      fuel_type: string | null
      transmission: string | null
      gear_count: number | null
    }>(
      `select nullif(btrim(coalesce(vcs.engine, '')), '') as engine,
              vcs.fuel_type::text as fuel_type,
              vcs.transmission::text as transmission,
              vcs.gear_count
         from vehicles v
         join vehicle_catalog_specs vcs on vcs.id = v.vehicle_catalog_spec_id
        where v.id = $1`,
      [vehicleId],
    )
    if (spec) {
      const gearbox = spec.transmission
        ? `${TRANSMISSION_LABELS[spec.transmission] ?? spec.transmission}${spec.gear_count ? ` ${spec.gear_count} marchas` : ''}`
        : null
      const parts = [spec.engine, spec.fuel_type ? (FUEL_LABELS[spec.fuel_type] ?? spec.fuel_type) : null, gearbox]
      const text = parts.filter((p): p is string => !!p).join(' · ')
      motor = text === '' ? null : text
    }
  }

  const files = await sqlOne<{ ok: boolean }>(`select to_regclass('public.quote_request_files') is not null as ok`)
  const problemPhotoCount =
    files?.ok === true
      ? Number(
          (
            await sqlOne<{ n: number }>(
              `select count(*)::int as n from quote_request_files where quote_request_id = $1 and purpose = 'problem_photo'`,
              [id],
            )
          )?.n ?? 0,
        )
      : null

  return { serviceNames, motor, problemPhotoCount }
}

/** `NISSAN NOTE ADVANCE` → `Nissan Note Advance`, con los tokens cortos (VW) y los que tienen números (1.6L, 8V) intactos. */
function titleCaseVehicle(raw: string): string {
  return raw
    .split(/([\s-]+)/)
    .map((t) =>
      /^[\s-]+$/.test(t) || t.length <= 3 || /\d/.test(t) ? t : t.charAt(0).toUpperCase() + t.slice(1).toLowerCase(),
    )
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200)
}

/**
 * El vehículo IDENTIFICADO de un pedido, como texto para `vehicle_description`.
 *
 * 1. El modelo de catálogo del pedido (`quote_requests.vehicle_catalog_id`,
 *    lo resuelve «Identificar vehículo» o el alta de la app).
 * 2. Si no hay catálogo (`not_found` no, pero `insufficient_data` sí: el
 *    proveedor encontró la patente y no alcanzó para un modelo), lo que guardó
 *    el cache del backend (`vehicle_plate_lookups`): marca, modelo y año.
 *
 * Sólo lectura. La patente se compara normalizada (mayúsculas, sin separadores),
 * como la guarda el backend.
 */
export async function readVehicleSuggestion(
  id: string,
): Promise<{ text: string; source: 'catalog' | 'lookup' } | null> {
  const guard = await sqlOne<{ has_catalog: boolean; has_lookups: boolean }>(
    `select exists (select 1 from information_schema.columns
                     where table_schema = 'public' and table_name = 'quote_requests'
                       and column_name = 'vehicle_catalog_id') as has_catalog,
            to_regclass('public.vehicle_plate_lookups') is not null as has_lookups`,
  )
  if (guard?.has_catalog) {
    const row = await sqlOne<{ label: string | null }>(
      `select nullif(concat_ws(' ', vc.brand, vc.model, vc.trim, vc.year::text), '') as label
         from quote_requests qr
         join vehicle_catalogs vc on vc.id = qr.vehicle_catalog_id
        where qr.id = $1`,
      [id],
    )
    if (row?.label) return { text: titleCaseVehicle(row.label), source: 'catalog' }
  }
  if (guard?.has_lookups) {
    const row = await sqlOne<{ label: string | null }>(
      `select nullif(concat_ws(' ',
                vpl.payload->'data'->>'make',
                vpl.payload->'data'->>'model',
                vpl.payload->'data'->>'year'), '') as label
         from quote_requests qr
         join vehicle_plate_lookups vpl
           on vpl.plate = upper(regexp_replace(coalesce(qr.plate, ''), '[^A-Za-z0-9]', '', 'g'))
        where qr.id = $1
          and jsonb_typeof(vpl.payload->'data') = 'object'`,
      [id],
    )
    if (row?.label) return { text: titleCaseVehicle(row.label), source: 'lookup' }
  }
  return null
}

/** ¿La patente ya está en el cache POSITIVO del backend? Entonces identificarla no cuesta. */
export async function plateIsCached(plate: string): Promise<boolean> {
  const row = await sqlOne<{ ok: boolean }>(
    `select to_regclass('public.vehicle_plate_lookups') is not null as ok`,
  )
  if (row?.ok !== true) return false
  const hit = await sqlOne<{ hit: boolean }>(
    `select exists (select 1 from vehicle_plate_lookups
                     where plate = upper(regexp_replace($1, '[^A-Za-z0-9]', '', 'g'))) as hit`,
    [plate],
  )
  return hit?.hit === true
}

/** La patente, el catálogo y el vehículo escrito del pedido, como están ahora. */
export async function readQuoteVehicleState(
  id: string,
): Promise<{ plate: string | null; vehicleCatalogId: string | null; vehicleDescription: string | null; status: string } | null> {
  const r = await sqlOne<{
    plate: string | null
    vehicle_catalog_id: string | null
    vehicle_description: string | null
    status: string
  }>(
    `select plate, vehicle_catalog_id, vehicle_description, status::text as status
       from quote_requests where id = $1`,
    [id],
  )
  return r
    ? {
        plate: r.plate,
        vehicleCatalogId: r.vehicle_catalog_id,
        vehicleDescription: r.vehicle_description,
        status: r.status,
      }
    : null
}

/**
 * Escribe `vehicle_description` sólo si su valor actual es `expected` (036):
 * no pisa lo que alguien escribió a mano mientras tanto. SQL copiado LITERAL en
 * la integración de `036_….test.sql` (`PREPARE p036_vehicle`).
 */
export async function setQuoteRequestVehicleDescription(
  quoteRequestId: string,
  actorId: string,
  text: string,
  expected: string | null,
): Promise<{ vehicleDescription: string | null; changed: boolean }> {
  const row = await sqlOne<{ r: { vehicle_description: string | null; changed: boolean } }>(
    `SELECT ops.set_quote_request_vehicle_description(
  p_quote_request_id => $1,
  p_actor_id         => $2,
  p_vehicle_text     => $3,
  p_expected         => $4
) AS r`,
    [quoteRequestId, actorId, text, expected],
  )
  return { vehicleDescription: row?.r.vehicle_description ?? null, changed: row?.r.changed === true }
}

export async function quoteRequestsAvailability(
  opts: { signal?: AbortSignal } = {},
): Promise<QuoteRequestsAvailability> {
  void opts.signal

  const row = await sqlOne<{ has_table: boolean; missing: Array<string> | null }>(
    `select
       to_regclass('public.quote_requests') is not null as has_table,
       (select array_agg(c.col order by c.ord)
          from unnest($1::text[]) with ordinality as c(col, ord)
         where not exists (
           select 1 from information_schema.columns ic
            where ic.table_schema = 'public'
              and ic.table_name = 'quote_requests'
              and ic.column_name = c.col)) as missing`,
    [READ_COLUMNS],
  )

  if (!row?.has_table) return { available: false, reason: 'no_table' }
  const missing = row.missing ?? []
  if (missing.length > 0) return { available: false, reason: 'missing_0093', missingColumns: missing }
  return { available: true }
}

// ── El SELECT compartido por listado y detalle ─────────────────────────────

/**
 * "Sin contactar" — la definición vive en `~/lib/quote-requests`
 * (`quoteUncontactedSql`), al lado de `quoteNeedsManualContact`: deja afuera
 * la app y, desde el 2026-12-03, los pedidos que armó el bot de WhatsApp.
 */
const uncontactedPredicate = quoteUncontactedSql

/**
 * "Es un pedido REAL" — no está cerrado como `duplicate`. El operador usa ese
 * código para dos cosas: el duplicado de verdad (la persona reenvió, doble
 * submit) y **los pedidos de PRUEBA que manda el propio equipo** (dato de
 * producto del 2026-09-25). Así que ningún número que se use para medir los
 * cuenta: la card "Pedidos totales", la serie de `/metricas`, el resumen de
 * `/leads/pedidos` y el feed de `/actividad` importan ESTE predicado.
 *
 * Al 2026-09-25 en producción: 25 de 32. Si divergiera entre dos pantallas,
 * "pedidos de esta semana" contaría distinto en cada una sin ningún error que
 * lo delate. `alias` con el punto incluido (`'qr.'`) o vacío.
 */
export const notDuplicatePredicate = (alias = '') =>
  `${alias}close_reason_code is distinct from 'duplicate'`

const NOT_DUPLICATE_PREDICATE = notDuplicatePredicate()

/**
 * ── LEFT en las cuatro patas ───────────────────────────────────────────────
 *
 * `user_id` es nullable (web y WhatsApp no tienen cuenta, y un POST público con
 * `channel = app` tampoco): un `JOIN` a `users` haría desaparecer esos pedidos.
 * `vehicle_id` también es nullable (lo vincula el operador, a veces nunca), y
 * `vehicles` apunta al SPEC, no al catálogo — dos saltos, y la FK del spec
 * garantiza el spec, no el catálogo. Misma trampa que `chats.md` y
 * `vehicle-manuals.md` (trampa 3).
 *
 * ── `vehicle_owner_mismatch` sólo con los dos lados ────────────────────────
 *
 * El operador puede vincular un vehículo de OTRO usuario (o archivado). Eso se
 * marca, no se esconde. Pero sin cuenta en el pedido (`user_id` NULL) no hay
 * contra qué comparar: un pedido de WhatsApp con auto vinculado no es un
 * mismatch, es lo normal.
 *
 * ── Tiempos en minutos, contra un solo reloj ───────────────────────────────
 *
 * `floor(extract(epoch …) / 60)::int`. Se castea en SQL porque `extract`
 * devuelve `numeric` y `pg` lo manda como string.
 */
const SELECT_COLUMNS = `
  qr.id,
  qr.public_number,
  qr.created_at,
  floor(extract(epoch from (now() - qr.created_at)) / 3600)::int as age_hours,
  qr.status::text as status,
  qr.channel::text as channel,
  qr.contact_name,
  qr.contact_phone,
  qr.contact_email,
  qr.user_id,
  u.email as user_email,
  u.name as user_name,
  qr.plate,
  qr.vehicle_id,
  v.plate as vehicle_plate,
  v.archived as vehicle_archived,
  nullif(concat_ws(' ', vc.brand, vc.model, vc.trim, vc.year), '') as catalog_label,
  (qr.user_id is not null and v.id is not null
    and v.user_id is distinct from qr.user_id) as vehicle_owner_mismatch,
  -- Normalizadas: la persona tipea "ab 123 cd", el vehiculo guarda "AB123CD".
  coalesce(v.id is not null
    and upper(regexp_replace(qr.plate, '[^A-Za-z0-9]', '', 'g'))
     <> upper(regexp_replace(coalesce(v.plate, ''), '[^A-Za-z0-9]', '', 'g')), false) as plate_mismatch,
  qr.description,
  qr.declared_amount,
  qr.proposals_count,
  qr.contacted_at,
  qr.answered_at,
  qr.closed_at,
  floor(extract(epoch from (qr.contacted_at - qr.created_at)) / 60)::int as minutes_to_contact,
  floor(extract(epoch from (qr.answered_at - qr.created_at)) / 60)::int as minutes_to_answer,
  qr.close_reason_code::text as close_reason_code,
  qr.cancellation_reason::text as cancellation_reason,
  qr.outcome::text as outcome,
  qr.user_outcome::text as user_outcome,
  -- Lineas no vacias del log. chr(10)/chr(13) y no escapes: el SQL vive en un
  -- template literal de JS y un backslash ahi es una trampa de doble escape.
  (select count(*)::int
     from regexp_split_to_table(coalesce(qr.internal_notes, ''), chr(10)) as l(line)
    where btrim(replace(l.line, chr(13), '')) <> '') as note_count,
  ${uncontactedPredicate('qr.', '$1')} as uncontacted,
  -- ops.create_quote_request (migracion 012) marca las filas que cargo un
  -- admin a mano asi, en vez de una columna aparte que el backend tendria que
  -- agregar. Ver el comentario de cabecera de esa migracion.
  (qr.raw_submission->>'source' = 'admin_manual_entry') as entered_manually,
  -- Los arma el bot de WhatsApp de clientes (customer-concierge del backend).
  coalesce(qr.raw_submission->>'source' = '${QUOTE_CONCIERGE_SOURCE}', false) as built_by_bot
`

const FROM_JOINS = `
  from quote_requests qr
  left join users u on u.id = qr.user_id
  left join vehicles v on v.id = qr.vehicle_id
  left join vehicle_catalog_specs vcs on vcs.id = v.vehicle_catalog_spec_id
  left join vehicle_catalogs vc on vc.id = vcs.vehicle_catalog_id
`

interface ListRow {
  id: string
  public_number: number | string
  created_at: Date | string
  age_hours: number | string
  status: string
  channel: string
  contact_name: string | null
  contact_phone: string
  contact_email: string | null
  user_id: string | null
  user_email: string | null
  user_name: string | null
  plate: string | null
  vehicle_id: string | null
  vehicle_plate: string | null
  vehicle_archived: boolean | null
  catalog_label: string | null
  vehicle_owner_mismatch: boolean
  plate_mismatch: boolean
  description: string
  declared_amount: string | number | null
  proposals_count: number | string | null
  contacted_at: Date | string | null
  answered_at: Date | string | null
  closed_at: Date | string | null
  minutes_to_contact: number | string | null
  minutes_to_answer: number | string | null
  close_reason_code: string | null
  cancellation_reason: string | null
  outcome: string | null
  user_outcome: string | null
  note_count: number | string
  uncontacted: boolean
  entered_manually: boolean
  built_by_bot: boolean
  whatsapp_opt_in: boolean | null
  /** Sólo las trae `listQuoteRequests` (`listExtraColumns`); el detalle las lee aparte. */
  vehicle_text?: string | null
  response_count?: number | string | null
  source_group?: string | null
  photo_count?: number | string | null
  location_address?: string | null
  location_locality?: string | null
  first_proposal_at?: Date | string | null
  has_selection?: boolean | null
  user_outcome_source?: string | null
  followup_sent_at?: Date | string | null
}

/** Campo por campo, nunca un spread de la fila — mismo criterio que `mapCensus`. */
function mapListRow(r: ListRow): QuoteRequestListItem {
  return {
    id: r.id,
    publicNumber: toInt(r.public_number),
    createdAt: toIso(r.created_at) ?? '',
    ageHours: toInt(r.age_hours),
    status: r.status,
    channel: r.channel,
    contactName: r.contact_name,
    contactPhone: r.contact_phone,
    contactEmail: r.contact_email,
    userId: r.user_id,
    userEmail: r.user_email,
    userName: r.user_name,
    plate: r.plate,
    vehicleId: r.vehicle_id,
    vehiclePlate: r.vehicle_plate,
    vehicleArchived: r.vehicle_archived,
    catalogLabel: r.catalog_label,
    vehicleOwnerMismatch: r.vehicle_owner_mismatch,
    plateMismatch: r.plate_mismatch,
    description: r.description,
    declaredAmount: toNum(r.declared_amount),
    proposalsCount: toIntOrNull(r.proposals_count),
    responseCount: toIntOrNull(r.response_count),
    sourceGroup: r.source_group ?? null,
    photoCount: toIntOrNull(r.photo_count),
    vehicleText: r.vehicle_text ?? null,
    locationAddress: r.location_address ?? null,
    locationLocality: r.location_locality ?? null,
    contactedAt: toIso(r.contacted_at),
    answeredAt: toIso(r.answered_at),
    closedAt: toIso(r.closed_at),
    minutesToContact: toIntOrNull(r.minutes_to_contact),
    minutesToAnswer: toIntOrNull(r.minutes_to_answer),
    closeReasonCode: r.close_reason_code,
    cancellationReason: r.cancellation_reason,
    outcome: r.outcome,
    userOutcome: r.user_outcome,
    noteCount: toInt(r.note_count),
    uncontacted: r.uncontacted,
    enteredManually: r.entered_manually,
    builtByBot: r.built_by_bot,
    whatsappOptIn: r.whatsapp_opt_in,
    firstProposalAt: toIso(r.first_proposal_at ?? null),
    hasSelection: r.has_selection === true,
    userOutcomeSource: r.user_outcome_source === 'operator' || r.user_outcome_source === 'user' ? r.user_outcome_source : null,
    followupSentAt: toIso(r.followup_sent_at ?? null),
  }
}

// ── Listado ──────────────────────────────────────────────────────────────────

/**
 * Mapa cerrado `QuoteSortKey → expresión SQL` sobre los alias del envoltorio.
 * Es lo que hace seguro interpolar columna y `dir` en el `ORDER BY` — mismo
 * patrón que `SORT_COLUMNS` de `fines.repo.ts`.
 *
 * `status` ordena por el RECORRIDO (recibido → cerrado), no alfabético: "answered"
 * antes que "closed" y "contacted" antes que "received" no le dice nada a nadie.
 * Un valor que el backend agregue da `array_position = NULL` y va al final.
 */
const SORT_COLUMNS: Record<QuoteSortKey, string> = {
  createdAt: 'created_at',
  code: 'public_number',
  status: `array_position(array['received','contacted','answered','closed']::text[], status)`,
  channel: 'channel',
  contact: 'lower(coalesce(contact_name, contact_phone))',
  account: 'user_email',
  plate: 'plate',
  declaredAmount: 'declared_amount',
  proposals: 'proposals_count',
  responses: 'response_count',
  location: 'lower(coalesce(location_locality, location_address))',
  toContact: 'minutes_to_contact',
  toAnswer: 'minutes_to_answer',
  notes: 'note_count',
  // La acción no es una columna: la ordena el server function sobre las filas.
  action: 'created_at',
}

/**
 * ── Envuelto en `select * from (...) s` ────────────────────────────────────
 *
 * `note_count`, `uncontacted`, los tiempos y los flags de vehículo son
 * expresiones del SELECT; `q` además busca sobre `user_email` y
 * `vehicle_plate`, que salen de los joins. Todos los filtros van en el `where`
 * de AFUERA, igual que `chats.repo.ts`.
 *
 * `$1` es SIEMPRE el umbral de "sin contactar" (lo usa `SELECT_COLUMNS`); los
 * filtros empujan sus parámetros después.
 *
 * Corta en 500 y no pagina — mismo criterio que `/usuarios`: si molesta, el
 * arreglo es buscar mejor.
 */
/**
 * Tope de la CONSULTA. Lo que viaja a la pantalla se corta en
 * `QUOTE_LIST_LIMIT` en el server function, DESPUÉS de calcular la acción de
 * cada pedido: es una regla en TypeScript (`~/lib/quote-next-action`), así que
 * filtrar, ordenar y contar por acción tiene que ver todas las filas.
 */
const LIST_QUERY_LIMIT = 5000

export async function listQuoteRequests(
  search: QuoteRequestSearch,
  opts: { signal?: AbortSignal } = {},
): Promise<Array<QuoteRequestListItem>> {
  void opts.signal

  const params: Array<unknown> = [QUOTE_UNCONTACTED_AFTER_HOURS]
  const where: Array<string> = []

  if (search.q) {
    params.push(`%${search.q}%`)
    const p = `$${params.length}`
    const ors = [
      `('AL-' || public_number) ilike ${p}`,
      `plate ilike ${p}`,
      `coalesce(vehicle_plate, '') ilike ${p}`,
      `contact_phone ilike ${p}`,
      `coalesce(contact_email, '') ilike ${p}`,
      `coalesce(contact_name, '') ilike ${p}`,
      `coalesce(user_email, '') ilike ${p}`,
      `description ilike ${p}`,
      `coalesce(location_address, '') ilike ${p}`,
      `coalesce(location_locality, '') ilike ${p}`,
    ]
    // El teléfono se guarda canónico (`5491125120472`) y el operador lo tipea
    // como lo dicta la persona ("11 2512-0472"). Se compara sólo por dígitos.
    const digits = search.q.replace(/\D/g, '')
    if (digits.length >= 3) {
      params.push(`%${digits}%`)
      ors.push(`contact_phone like $${params.length}`)
    }
    where.push(`(${ors.join(' or ')})`)
  }

  if (search.quoteStatus === 'open') {
    where.push(`status <> 'closed'`)
  } else if (search.quoteStatus === 'cancelled_by_user') {
    where.push(`close_reason_code = 'cancelled_by_user'`)
  } else if (search.quoteStatus !== 'all') {
    params.push(search.quoteStatus)
    where.push(`status = $${params.length}`)
  }

  if (search.quoteChannel !== 'all') {
    params.push(search.quoteChannel)
    where.push(`channel = $${params.length}`)
  }

  if (search.quoteOutcome === 'unasked') {
    where.push('outcome is null')
  } else if (search.quoteOutcome !== 'all') {
    params.push(search.quoteOutcome)
    where.push(`outcome = $${params.length}`)
  }

  if (search.quoteUncontacted) where.push('uncontacted')

  // El mismo corte que `hasIncompleteUserFlow` de `~/lib/quote-user-flow`.
  if (search.quoteIncompleteFlow)
    where.push(
      `answered_at is not null and user_outcome is null
       and close_reason_code is distinct from 'cancelled_by_user'`,
    )

  if (!search.quoteShowDuplicates) where.push(NOT_DUPLICATE_PREDICATE)
  // `source_group` es un alias del SELECT interno: va en el where de afuera.
  if (search.quoteSources.length > 0) {
    params.push(search.quoteSources)
    where.push(`source_group = any($${params.length}::text[])`)
  }

  const { columns: extra, proposalsAvailable } = await listExtraColumns()

  // Propuestas activas: `response_count` es un alias del SELECT interno, así que
  // va en el where de AFUERA. Sin 0120–0122 la columna es NULL para todos y el
  // filtro vaciaría la lista: se ignora (la pantalla esconde el slider).
  if (search.quoteMaxProposals !== undefined && proposalsAvailable) {
    params.push(search.quoteMaxProposals)
    where.push(`response_count <= $${params.length}`)
  }

  const rows = await sql<ListRow>(
    `
    select * from (
      select ${SELECT_COLUMNS}${extra}
      ${FROM_JOINS}
    ) s
    ${where.length ? `where ${where.join(' and ')}` : ''}
    order by ${SORT_COLUMNS[search.sort]} ${search.dir} nulls last, created_at, id
    limit ${LIST_QUERY_LIMIT}
    `,
    params,
  )

  return rows.map(mapListRow)
}

/**
 * Las dos columnas de `ops` que sólo el listado necesita: el vehículo escrito
 * (018) y cuántas propuestas activas tiene (0120–0122 del backend; hasta el
 * 2026-10-27 contaba los presupuestos de la 015). Van como subconsultas
 * ESCALARES, no como JOINs: una fila de `quote_requests` no se multiplica.
 *
 * Cada tabla puede no existir en esta base (la migración todavía no corrió), y
 * referenciar una relación inexistente explota al planificar la sentencia — por
 * eso se mira con `to_regclass` ANTES y, sin tabla, la columna sale `NULL` en
 * vez de romper el listado. Mismo criterio que `quoteEditAvailable()`.
 * `NULL` ≠ `0`: sin 0120–0122 no sabemos cuántas hay; con ellas, cero es cero.
 * Las propuestas usan su PROPIO guard (`quoteProposalsAvailability`): en
 * producción la tabla existe vieja, sin `withdrawn_at`, y un `to_regclass` solo
 * diría "disponible".
 */
/**
 * El grupo de «Origen» de un pedido (`~/lib/quote-source`), la ÚNICA
 * definición: la columna y el filtro de `/leads/pedidos` leen esto. Cargado a
 * mano → su origen guardado (036/047) por `ORIGIN_TO_GROUP`; si no, el canal, y
 * en la web la atribución de la landing (`gclid`/`fbclid`/`utm_source`).
 * Ningún dato se reescribe.
 */
function sourceGroupSql(originAvailable: boolean): string {
  const origin = originAvailable
    ? `(select o.origin from ops.quote_request_origin o where o.quote_request_id = qr.id)`
    : `null::text`
  const cases = Object.entries(ORIGIN_TO_GROUP)
    .map(([o, g]) => `when '${o}' then '${g}'`)
    .join(' ')
  const attr = `qr.raw_submission->'attribution'`
  return `case
    when (qr.raw_submission->>'source') = 'admin_manual_entry'
      then coalesce(case ${origin} ${cases} else null end, case when ${origin} is null then 'sin_dato' else 'otro' end)
    when qr.channel::text = 'app' then 'app'
    when qr.channel::text = 'whatsapp' then 'whatsapp_directo'
    when qr.channel::text = 'web' then
      case
        when nullif(${attr}->>'gclid', '') is not null or lower(coalesce(${attr}->>'utm_source', '')) like '%google%' then 'google'
        when nullif(${attr}->>'fbclid', '') is not null
          or lower(coalesce(${attr}->>'utm_source', '')) in ('fb', 'ig', 'facebook', 'instagram', 'meta') then 'meta'
        else 'web_organica'
      end
    else 'otro'
  end`
}

/**
 * Si la persona eligió avisos por WhatsApp al pedir (backend,
 * `quote_requests.whatsapp_opt_in`), como expresión SQL para el listado y la
 * ficha. NO va en `READ_COLUMNS`: apagaría toda `/leads/pedidos` en una base sin
 * la columna; ahí sale `NULL`. `NULL` = no se le preguntó, que no es `false`.
 */
async function whatsappOptInSql(): Promise<string> {
  const row = await sqlOne<{ ok: boolean }>(
    `select exists (select 1 from information_schema.columns
                    where table_schema = 'public' and table_name = 'quote_requests'
                      and column_name = 'whatsapp_opt_in') as ok`,
  )
  return row?.ok === true ? 'qr.whatsapp_opt_in' : 'null::boolean'
}

async function listExtraColumns(): Promise<{ columns: string; proposalsAvailable: boolean }> {
  const [row, proposalsAvailable, textSource, whatsappOptIn, provenance] = await Promise.all([
    sqlOne<{ has_files: boolean; has_origin: boolean; has_followup: boolean }>(
      `select to_regclass('public.quote_request_files') is not null as has_files,
              to_regclass('ops.quote_request_origin') is not null as has_origin,
              to_regclass('ops.quote_followup_send') is not null as has_followup`,
    ),
    quoteProposalsAvailability(),
    vehicleTextSource(),
    whatsappOptInSql(),
    quoteUserFlowProvenanceAvailable(),
  ])
  // Con la 032, la columna del backend; sin ella, la tabla vieja de `ops`.
  const vehicleText =
    textSource === 'column'
      ? `qr.vehicle_description`
      : textSource === 'ops'
        ? `(select vt.vehicle_text from ops.quote_request_vehicle_text vt where vt.quote_request_id = qr.id)`
        : `null::text`
  // Propuestas ACTIVAS: las retiradas liberaron su lugar y no entran al mensaje.
  const responseCount = proposalsAvailable
    ? `(select count(*)::int from quote_request_proposals pr where pr.quote_request_id = qr.id and pr.withdrawn_at is null)`
    : `null::int`
  // Fotos de la persona (app) y las cargadas desde el panel (020). Todas las
  // de `quote_request_files`, también un presupuesto adjunto.
  const photoCount = row?.has_files
    ? `(select count(*)::int from quote_request_files qf where qf.quote_request_id = qr.id)`
    : `null::int`
  // Para la acción y los chips del listado (`~/lib/quote-next-action`).
  const firstProposalAt = proposalsAvailable
    ? `(select min(pr.created_at) from quote_request_proposals pr where pr.quote_request_id = qr.id and pr.withdrawn_at is null)`
    : `null::timestamptz`
  const hasSelection = proposalsAvailable ? `qr.selected_proposal_id is not null` : `false`
  const outcomeSource = provenance ? `qr.${QUOTE_USER_FLOW_COLUMNS.outcomeSource}::text` : `null::text`
  const followupSentAt = row?.has_followup
    ? `(select fs.sent_at from ops.quote_followup_send fs where fs.quote_request_id = qr.id)`
    : `null::timestamptz`
  return {
    proposalsAvailable,
    columns: `,
  ${firstProposalAt} as first_proposal_at,
  ${hasSelection} as has_selection,
  ${outcomeSource} as user_outcome_source,
  ${followupSentAt} as followup_sent_at,
  ${photoCount} as photo_count,
  ${whatsappOptIn} as whatsapp_opt_in,
  qr.location_address,
  qr.location_locality,
  ${vehicleText} as vehicle_text,
  ${responseCount} as response_count,
  ${sourceGroupSql(row?.has_origin === true)} as source_group`,
  }
}

// ── Resumen ─────────────────────────────────────────────────────────────────

/**
 * El panorama, SIN los filtros del listado: los cuatro estados siempre, aunque
 * sean cero — mismo criterio que las tarjetas de `/leads/seguros` y las de cola
 * de `/operacion`. Una sola sentencia, un solo `now()`.
 *
 * `cancelled_by_user` se cuenta aparte porque `closed` mezcla dos cosas muy
 * distintas: el operador cerró el caso, o la persona se fue sola.
 */
export async function quoteRequestStatusSummary(
  opts: { signal?: AbortSignal } = {},
): Promise<QuoteRequestStatusSummary> {
  void opts.signal

  const row = await sqlOne<{
    total: number | string
    duplicates: number | string
    received: number | string
    contacted: number | string
    answered: number | string
    closed: number | string
    cancelled_by_user: number | string
    uncontacted: number | string
  }>(
    // Todo contador va con el corte de pedido REAL; los duplicados se cuentan
    // aparte. Un solo SELECT, un solo snapshot: total = suma de los cuatro.
    `select
       count(*) filter (where ${NOT_DUPLICATE_PREDICATE})::int as total,
       count(*) filter (where not (${NOT_DUPLICATE_PREDICATE}))::int as duplicates,
       count(*) filter (where ${NOT_DUPLICATE_PREDICATE} and status = 'received')::int as received,
       count(*) filter (where ${NOT_DUPLICATE_PREDICATE} and status = 'contacted')::int as contacted,
       count(*) filter (where ${NOT_DUPLICATE_PREDICATE} and status = 'answered')::int as answered,
       count(*) filter (where ${NOT_DUPLICATE_PREDICATE} and status = 'closed')::int as closed,
       count(*) filter (where close_reason_code = 'cancelled_by_user')::int as cancelled_by_user,
       count(*) filter (where ${NOT_DUPLICATE_PREDICATE} and ${uncontactedPredicate('', '$1')})::int as uncontacted
     from quote_requests`,
    [QUOTE_UNCONTACTED_AFTER_HOURS],
  )

  return {
    total: toInt(row?.total),
    duplicates: toInt(row?.duplicates),
    byStatus: {
      received: toInt(row?.received),
      contacted: toInt(row?.contacted),
      answered: toInt(row?.answered),
      closed: toInt(row?.closed),
    },
    cancelledByUser: toInt(row?.cancelled_by_user),
    uncontacted: toInt(row?.uncontacted),
  }
}

/**
 * La card "Pedidos totales" del pulso (Inicio y `/metricas`).
 *
 * Chequea disponibilidad ANTES de contar — igual que `listQuoteRequestsFn`, y
 * por el mismo motivo: `quote_requests` puede no existir en esta base, y un
 * `SELECT` contra una tabla inexistente explota al analizarse, no en runtime
 * dentro de un `CASE`. Un `to_regclass` en la MISMA sentencia que
 * `count(*) from quote_requests` no salva nada — Postgres igual necesita
 * resolver esa tabla para planificar la consulta.
 */
export async function quoteRequestPulse(
  opts: { signal?: AbortSignal } = {},
): Promise<QuoteRequestPulse> {
  const availability = await quoteRequestsAvailability(opts)
  if (!availability.available) return { available: false, total: 0, duplicates: 0 }

  const row = await sqlOne<{ total: number | string; duplicates: number | string }>(`
    select
      count(*)::int as total,
      count(*) filter (where not (${NOT_DUPLICATE_PREDICATE}))::int as duplicates
    from quote_requests
  `)

  return {
    available: true,
    total: toInt(row?.total),
    duplicates: toInt(row?.duplicates),
  }
}

// ── Serie temporal (sección Pedidos de /metricas) ───────────────────────────

/**
 * `GrowthUnit → unidad de Postgres`. Mismo mapa que `PG_UNIT` de `ops.repo.ts`
 * — se repite acá en vez de importarlo porque es privado de ese archivo, y es
 * una tabla estática de tres líneas sin riesgo de divergencia (a diferencia de
 * un predicado de negocio como `INTERNAL_PREDICATE`, que sí se comparte).
 */
const PG_UNIT: Record<GrowthUnit, string> = {
  dia: 'day',
  semana: 'week',
  mes: 'month',
  anio: 'year',
}

interface SeriesRow {
  bucket: string
  received: number | string
  received_total: number | string
  proposals_total: number | string
  with_proposal: number | string
  network_total: number | string
  outside_total: number | string
  pending_contact: number | string
  pending_answer: number | string
  median_hours_to_contact: number | string | null
  median_hours_to_answer: number | string | null
}

/**
 * Las cuatro series de la sección Pedidos, en una sola sentencia cuando la 015
 * está aplicada — así los cuatro bloques comparten snapshot y se leen juntos
 * (mismo argumento que el `UNION ALL` único de `queueHealth` en `ops.repo.ts`).
 *
 * ── El universo, en las cuatro series ───────────────────────────────────────
 *
 * `NOT_DUPLICATE_PREDICATE` saca los duplicados — mismo corte que la card de
 * Inicio. Los cancelados por el usuario SÍ cuentan como recibidos (llegaron),
 * pero SALEN de `pendingContact`/`pendingAnswer`: un pedido que la persona
 * canceló antes de que el operador actúe no es un pendiente, está resuelto.
 *
 * ── El período es el de creación del PEDIDO, no el de la respuesta ─────────
 *
 * Así "los pedidos de esta semana" es el mismo conjunto en las cuatro series,
 * aunque una propuesta se haya cargado semanas después.
 *
 * ── `min(v.created_at)` no aplica acá, pero el mismo criterio de fan-out sí ─
 *
 * `ops.quote_request_response` es 1\:N por pedido — un `JOIN` directo
 * multiplicaría `received` por la cantidad de propuestas. Por eso `resp` se
 * agrega ANTES de unirse a `base`, uno por `quote_request_id`.
 *
 * ── Guard en dos niveles ─────────────────────────────────────────────────────
 *
 * Sin `quote_requests` (`!available`), no hay nada que graficar. Con
 * `quote_requests` pero sin la 015 aplicada (`!responsesAvailable`), esta
 * función corre una segunda forma de la consulta que NO referencia
 * `ops.quote_request_response` — no se puede meter esa tabla en la misma
 * sentencia y esperar que Postgres la ignore si no existe: igual explota al
 * planificarse, mismo motivo que documenta `quoteRequestsAvailability()`.
 */
export async function quoteRequestSeries(
  unit: GrowthUnit,
  opts: { signal?: AbortSignal } = {},
): Promise<QuoteRequestSeries> {
  const availability = await quoteRequestsAvailability(opts)
  if (!availability.available) {
    return { available: false, responsesAvailable: false, unit, buckets: [] }
  }

  const responsesAvailable = await quoteResponsesAvailable(opts)

  const baseCte = `
    base as (
      select
        qr.id,
        date_trunc($1, qr.created_at at time zone $2) as bucket,
        qr.close_reason_code::text as close_reason_code,
        (qr.contacted_at is null) as no_contact,
        (qr.answered_at is null) as no_answer,
        extract(epoch from (qr.contacted_at - qr.created_at)) / 3600.0 as hours_to_contact,
        extract(epoch from (qr.answered_at - qr.created_at)) / 3600.0 as hours_to_answer
      from quote_requests qr
      where ${NOT_DUPLICATE_PREDICATE}
    )
  `

  const rows = responsesAvailable
    ? await sql<SeriesRow>(
        `
        with ${baseCte},
        resp as (
          select
            r.quote_request_id,
            count(*)::int as proposals,
            count(*) filter (where r.partner_id is not null)::int as network,
            count(*) filter (where r.partner_id is null)::int as outside
          from ops.quote_request_response r
          group by r.quote_request_id
        ),
        per_request as (
          select b.*, coalesce(rp.proposals, 0) as proposals,
            coalesce(rp.network, 0) as network, coalesce(rp.outside, 0) as outside
          from base b
          left join resp rp on rp.quote_request_id = b.id
        ),
        counts as (
          select
            bucket,
            count(*)::int as received,
            sum(proposals)::int as proposals_total,
            count(*) filter (where proposals > 0)::int as with_proposal,
            sum(network)::int as network_total,
            sum(outside)::int as outside_total,
            count(*) filter (where no_contact and close_reason_code is distinct from 'cancelled_by_user')::int as pending_contact,
            count(*) filter (where no_answer and close_reason_code is distinct from 'cancelled_by_user')::int as pending_answer,
            percentile_cont(0.5) within group (order by hours_to_contact) filter (where hours_to_contact is not null) as median_hours_to_contact,
            percentile_cont(0.5) within group (order by hours_to_answer) filter (where hours_to_answer is not null) as median_hours_to_answer
          from per_request
          group by 1
        ),
        span as (select min(bucket) as lo, max(bucket) as hi from counts),
        buckets as (
          select generate_series(span.lo, span.hi, ('1 ' || $1)::interval) as bucket from span
        )
        select
          to_char(b.bucket, 'YYYY-MM-DD') as bucket,
          coalesce(c.received, 0) as received,
          (sum(coalesce(c.received, 0)) over (order by b.bucket))::int as received_total,
          coalesce(c.proposals_total, 0) as proposals_total,
          coalesce(c.with_proposal, 0) as with_proposal,
          coalesce(c.network_total, 0) as network_total,
          coalesce(c.outside_total, 0) as outside_total,
          coalesce(c.pending_contact, 0) as pending_contact,
          coalesce(c.pending_answer, 0) as pending_answer,
          c.median_hours_to_contact,
          c.median_hours_to_answer
        from buckets b
        left join counts c using (bucket)
        order by b.bucket
        `,
        [PG_UNIT[unit], METRICS_TZ],
      )
    : await sql<SeriesRow>(
        `
        with ${baseCte},
        counts as (
          select
            bucket,
            count(*)::int as received,
            count(*) filter (where no_contact and close_reason_code is distinct from 'cancelled_by_user')::int as pending_contact,
            count(*) filter (where no_answer and close_reason_code is distinct from 'cancelled_by_user')::int as pending_answer,
            percentile_cont(0.5) within group (order by hours_to_contact) filter (where hours_to_contact is not null) as median_hours_to_contact,
            percentile_cont(0.5) within group (order by hours_to_answer) filter (where hours_to_answer is not null) as median_hours_to_answer
          from base
          group by 1
        ),
        span as (select min(bucket) as lo, max(bucket) as hi from counts),
        buckets as (
          select generate_series(span.lo, span.hi, ('1 ' || $1)::interval) as bucket from span
        )
        select
          to_char(b.bucket, 'YYYY-MM-DD') as bucket,
          coalesce(c.received, 0) as received,
          (sum(coalesce(c.received, 0)) over (order by b.bucket))::int as received_total,
          0 as proposals_total,
          0 as with_proposal,
          0 as network_total,
          0 as outside_total,
          coalesce(c.pending_contact, 0) as pending_contact,
          coalesce(c.pending_answer, 0) as pending_answer,
          c.median_hours_to_contact,
          c.median_hours_to_answer
        from buckets b
        left join counts c using (bucket)
        order by b.bucket
        `,
        [PG_UNIT[unit], METRICS_TZ],
      )

  const buckets: Array<QuoteRequestSeriesBucket> = rows.map((r) => {
    const received = toInt(r.received)
    const proposalsTotal = toInt(r.proposals_total)
    const networkTotal = toInt(r.network_total)
    const pedidosConPropuesta = toInt(r.with_proposal)
    return {
      bucket: r.bucket,
      received,
      receivedTotal: toInt(r.received_total),
      proposalsTotal,
      pedidosConPropuesta,
      // Sobre los pedidos a los que SE LES MANDÓ algo, no sobre `received`: la
      // pregunta es "cuántas propuestas mandamos, en promedio, a quien le
      // mandamos" — no diluir con los que todavía no tienen ninguna. `null`
      // (no `0`) cuando nadie recibió propuesta en el bucket: el promedio no
      // está definido, no es cero. Mismo criterio que `medianHoursToContact`.
      avgProposalsPerRequest: pedidosConPropuesta === 0 ? null : proposalsTotal / pedidosConPropuesta,
      medianHoursToContact: toNum(r.median_hours_to_contact),
      medianHoursToAnswer: toNum(r.median_hours_to_answer),
      pendingContact: toInt(r.pending_contact),
      pendingAnswer: toInt(r.pending_answer),
      proposalsNetwork: networkTotal,
      proposalsOutside: toInt(r.outside_total),
      pctNetwork: proposalsTotal === 0 ? null : (networkTotal / proposalsTotal) * 100,
    }
  })

  return { available: true, responsesAvailable, unit, buckets }
}

// ── Detalle ─────────────────────────────────────────────────────────────────

interface DetailRow extends ListRow {
  updated_at: Date | string
  vehicle_owner_id: string | null
  vehicle_owner_email: string | null
  user_outcome_at: Date | string | null
  cancellation_comment: string | null
  outcome_note: string | null
  closed_reason: string | null
  internal_notes: string | null
  raw_submission: unknown
  /**
   * String armado por el backend a partir de `location_source` (device vs
   * typed) — ver `.claude/rules/leads.md`. `null` cuando el pedido no trae
   * ubicación (WhatsApp, o un `typed` sin dirección).
   */
  location_address: string | null
  /** Sólo con `location_source = 'device'`. Un `typed` no trae GPS. */
  location_latitude: string | number | null
  location_longitude: string | number | null
  /**
   * Localidad sola (sin calle/altura), para las plantillas que van al TALLER
   * y no a la persona: mandarle la dirección exacta a un tercero es la deuda
   * de Ley 25.326 que `.claude/rules/leads.md` marca como bloqueante. `null`
   * en la misma situación que `location_address`.
   */
  location_locality: string | null
  location_source: string | null
  location_province: string | null
  /** `MARCA MODELO`, sin versión ni año. Para el mensaje, no para la tarjeta. */
  catalog_short_label: string | null
}

interface RubroRow {
  category_slug: string
}

/**
 * El pedido entero. Mismo SELECT que el listado (una sola definición de los
 * flags y los tiempos) más lo que el listado no necesita: el texto largo, el
 * `raw_submission` y el DUEÑO del vehículo vinculado — que es lo que convierte
 * `vehicle_owner_mismatch` de un flag en algo que se puede ir a mirar.
 */
export async function findQuoteRequestDetail(
  id: string,
  opts: { signal?: AbortSignal } = {},
): Promise<QuoteRequestDetail | null> {
  void opts.signal

  const whatsappOptIn = await whatsappOptInSql()
  const r = await sqlOne<DetailRow>(
    `select ${SELECT_COLUMNS},
            ${whatsappOptIn} as whatsapp_opt_in,
            qr.updated_at,
            v.user_id as vehicle_owner_id,
            vu.email as vehicle_owner_email,
            qr.user_outcome_at,
            qr.cancellation_comment,
            qr.outcome_note,
            qr.closed_reason,
            qr.internal_notes,
            qr.raw_submission,
            qr.location_address,
            qr.location_latitude,
            qr.location_longitude,
            qr.location_locality,
            qr.location_source::text as location_source,
            qr.location_province,
            -- Sólo marca y modelo, para nombrar el auto en el mensaje que se
            -- le manda a la persona ("para el Nissan Note"). El catalog_label
            -- de arriba trae además versión y año, que en una tarjeta del
            -- panel son precisión y en un WhatsApp son ruido. Va SÓLO en el
            -- detalle: el listado no lo muestra, y este repo no lee columnas
            -- que ninguna pantalla usa.
            -- (Sin backticks: adentro de un template de SQL cierran el string.)
            nullif(concat_ws(' ', vc.brand, vc.model), '') as catalog_short_label
     ${FROM_JOINS}
     left join users vu on vu.id = v.user_id
     where qr.id = $2`,
    [QUOTE_UNCONTACTED_AFTER_HOURS, id],
  )
  if (!r) return null

  /**
   * Los rubros clasificados viven en `ops`, no en `quote_requests` — otra
   * consulta y no un LEFT JOIN en la de arriba: son opcionales (la mayoría de
   * los pedidos todavía no se clasificó) y este repo no necesita mezclar sus
   * columnas con el SELECT compartido de lista/detalle. → migración 016
   * (reemplaza a la 013 de un solo rubro).
   */
  const rubros = await sql<RubroRow>(
    `select category_slug from ops.quote_request_rubro where quote_request_id = $1 order by category_slug`,
    [id],
  )

  /**
   * El vehículo escrito, en su propia consulta: desde la 032 es
   * `quote_requests.vehicle_description` (0160 del backend), pero NO va en el
   * SELECT compartido de arriba — una columna inexistente ahí apagaría la ficha
   * entera en una base sin la 0160. Sin la 032 se lee la tabla vieja de `ops`
   * (018). → `vehicleTextSource()`
   */
  const [editAvailable, textSource] = await Promise.all([quoteEditAvailable(), vehicleTextSource()])
  const vehicleText =
    textSource === 'column'
      ? ((
          await sqlOne<{ vehicle_description: string | null }>(
            `select vehicle_description from quote_requests where id = $1`,
            [id],
          )
        )?.vehicle_description ?? null)
      : textSource === 'ops'
        ? ((
            await sqlOne<{ vehicle_text: string }>(
              `select vehicle_text from ops.quote_request_vehicle_text where quote_request_id = $1`,
              [id],
            )
          )?.vehicle_text ?? null)
        : null

  // Geocode del backend (0140) + el punto viejo de la 021 como fallback
  // transicional de lectura. → `~/server/quote-geocode.repo`
  const geocodeRead = await readQuoteGeocode(id, {
    source: r.location_source,
    address: r.location_address,
    locality: r.location_locality,
    province: r.location_province,
  })

  const aiClassification = await readAiClassification(id)
  const operatorServiceSlugs = await readOperatorServiceSlugs(id)
  const timingAndParts = await readTimingAndParts(id)
  const requestVehicleCatalog = await readRequestVehicleCatalog(id)
  const requestedPartners = await readRequestedPartners(id)
  const suggestedServices = await readSuggestedServices(r.raw_submission, {
    operatorServiceSlugs,
    operatorCategorySlugs: rubros.map((row) => row.category_slug),
    ai: aiClassification,
  })
  const templateFacts = await readTemplateFacts(id, r.vehicle_id, operatorServiceSlugs, aiClassification, suggestedServices)
  const has036 = await quote036Available()
  const origin = await readOrigin(id, has036)
  const campaignWritable = await quoteCampaignAvailable()
  const suggestion = await readVehicleSuggestion(id)

  return {
    ...mapListRow(r),
    geocode: geocodeRead.geocode,
    updatedAt: toIso(r.updated_at) ?? '',
    vehicleOwnerId: r.vehicle_owner_id,
    vehicleOwnerEmail: r.vehicle_owner_email,
    userOutcomeAt: toIso(r.user_outcome_at),
    cancellationComment: r.cancellation_comment,
    outcomeNote: r.outcome_note,
    closedReason: r.closed_reason,
    internalNotes: r.internal_notes,
    locationAddress: r.location_address,
    locationLatitude: toNum(r.location_latitude),
    locationLongitude: toNum(r.location_longitude),
    // Regla de lectura del backend: lo cargado gana, si no lo que devolvió el geocode.
    locationLocality: r.location_locality ?? geocodeRead.geocodedLocality,
    catalogShortLabel: r.catalog_short_label,
    rubroCategorySlugs: rubros.map((row) => row.category_slug),
    operatorServiceSlugs,
    vehicleText,
    locationSource: r.location_source,
    locationProvince: r.location_province ?? geocodeRead.geocodedProvince,
    editAvailable,
    aiClassification,
    suggestedServices,
    timingAndParts,
    requestVehicleCatalog,
    requestedPartners,
    templateFacts,
    origin,
    attribution: readAttribution(r.raw_submission),
    campaignWritable,
    timingWritable: has036 && timingAndParts.available,
    vehicleSuggestion: suggestion
      ? { ...suggestion, writable: has036 && textSource === 'column' }
      : null,
    // `pg` ya parsea `jsonb` a objeto. Se re-serializa acá, en el servidor, para
    // que viaje como string: un `unknown` arbitrario no es un tipo de retorno
    // que el server function pueda garantizar serializable.
    rawSubmissionJson: JSON.stringify(r.raw_submission ?? null, null, 2),
  }
}

// ── Escrituras: los SP de `ops` de la migración 011 ─────────────────────────
//
// Parámetros NOMBRADOS, igual que `setPartnerProfile`: la llamada no depende
// del orden de la firma, y `close_quote_request` tiene cuatro `text` opcionales
// seguidos que por posición se cruzan sin que nada avise.
//
// Este SQL está copiado LITERAL en el bloque de integración de
// `migrations/011_ops_pedidos_de_presupuesto.test.sql`, con `PREPARE` sin tipos
// —como los manda `pg`—. Si se toca uno, se toca el otro.
//
// Ninguna escribe `quote_requests` desde acá: la guarda de estado, el lock y la
// fila de `ops.action_log` son del SP, en la misma sentencia.

/** `''` y ausente viajan como NULL: el SP trata `''` igual, pero `p_note` no lo normaliza. */
const blankToNull = (v: string | undefined): string | null => (v === undefined || v === '' ? null : v)

function toWriteResult(q: { id?: unknown; status?: unknown } | null | undefined, id: string): QuoteRequestWriteResult {
  if (!q || typeof q.id !== 'string') throw new Error(`QUOTE_REQUEST_NOT_FOUND:${id}`)
  return { id: q.id, status: String(q.status) }
}

type SpRow = { q: { id?: unknown; status?: unknown } | null }

/** received → contacted. */
export async function markQuoteRequestContacted(
  input: MarkQuoteRequestContactedInput,
  actorId: string,
  opts: { signal?: AbortSignal } = {},
): Promise<QuoteRequestWriteResult> {
  void opts.signal

  const row = await sqlOne<SpRow>(
    `SELECT ops.mark_quote_request_contacted(
       p_quote_request_id => $1,
       p_actor_id         => $2,
       p_note             => $3
     ) AS q`,
    [input.quoteRequestId, actorId, blankToNull(input.auditNote)],
  )
  return toWriteResult(row?.q, input.quoteRequestId)
}

/** contacted → answered, con la cantidad de propuestas (0 es válido). */
export async function markQuoteRequestAnswered(
  input: MarkQuoteRequestAnsweredInput,
  actorId: string,
  opts: { signal?: AbortSignal } = {},
): Promise<QuoteRequestWriteResult> {
  void opts.signal

  const row = await sqlOne<SpRow>(
    `SELECT ops.mark_quote_request_answered(
       p_quote_request_id => $1,
       p_proposals_count  => $2,
       p_actor_id         => $3,
       p_note             => $4
     ) AS q`,
    [input.quoteRequestId, input.proposalsCount, actorId, blankToNull(input.auditNote)],
  )
  return toWriteResult(row?.q, input.quoteRequestId)
}

/**
 * Abierto → closed. `outcome` ausente viaja NULL ("no se preguntó"), nunca
 * `no_response`.
 */
export async function closeQuoteRequest(
  input: CloseQuoteRequestInput,
  actorId: string,
  opts: { signal?: AbortSignal } = {},
): Promise<QuoteRequestWriteResult> {
  void opts.signal

  const row = await sqlOne<SpRow>(
    `SELECT ops.close_quote_request(
       p_quote_request_id  => $1,
       p_close_reason_code => $2,
       p_actor_id          => $3,
       p_closed_reason     => $4,
       p_outcome           => $5,
       p_outcome_note      => $6,
       p_internal_note     => $7,
       p_note              => $8
     ) AS q`,
    [
      input.quoteRequestId,
      input.closeReasonCode,
      actorId,
      blankToNull(input.closedReason),
      input.outcome ?? null,
      blankToNull(input.outcomeNote),
      blankToNull(input.internalNote),
      blankToNull(input.auditNote),
    ],
  )
  return toWriteResult(row?.q, input.quoteRequestId)
}

/** Agrega una línea fechada (hora de Buenos Aires) al hilo de `internal_notes`. */
export async function addQuoteRequestInternalNote(
  input: AddQuoteRequestInternalNoteInput,
  actorId: string,
  opts: { signal?: AbortSignal } = {},
): Promise<QuoteRequestWriteResult> {
  void opts.signal

  const row = await sqlOne<SpRow>(
    `SELECT ops.add_quote_request_internal_note(
       p_quote_request_id => $1,
       p_text             => $2,
       p_actor_id         => $3
     ) AS q`,
    [input.quoteRequestId, input.text, actorId],
  )
  return toWriteResult(row?.q, input.quoteRequestId)
}

// ── Escritura: clasificar los rubros (migración 016) ────────────────────────

/**
 * Reemplazar el CONJUNTO de rubros de un pedido, vía
 * `ops.set_quote_request_rubros` (016, reemplaza a la 013 de un solo rubro).
 * Es un DELETE + INSERT sobre una tabla PROPIA de `ops` — no toca
 * `quote_requests` — así que no pasa por `assertQuoteRequestsAvailable` con
 * el mismo peso que las transiciones de la 011: el SP igual verifica que el
 * pedido exista (`QUOTE_REQUEST_NOT_FOUND`), pero la tabla de destino de esta
 * escritura es nuestra y no depende del deploy del backend.
 */
export async function setQuoteRequestRubros(
  input: SetQuoteRequestRubrosInput,
  actorId: string,
  opts: { signal?: AbortSignal } = {},
): Promise<{ categorySlugs: Array<string> }> {
  void opts.signal

  const row = await sqlOne<{ r: { category_slugs: Array<string> } }>(
    `SELECT ops.set_quote_request_rubros(
       p_quote_request_id => $1,
       p_actor_id         => $2,
       p_category_slugs   => $3::text[],
       p_note             => $4
     ) AS r`,
    [input.quoteRequestId, actorId, input.categorySlugs, input.auditNote ?? null],
  )
  if (!row) throw new Error(`QUOTE_REQUEST_NOT_FOUND:${input.quoteRequestId}`)
  return { categorySlugs: row.r.category_slugs }
}

// ── Escritura: cargar un pedido a mano ──────────────────────────────────────

/**
 * Cargar un pedido que llegó de forma informal (llamada, en persona, un
 * referido), vía `ops.create_quote_request` (migración 012).
 *
 * ── Por qué no es un INSERT desde acá ───────────────────────────────────────
 *
 * Mismo motivo que las transiciones de arriba: el SP escribe `ops.action_log`
 * en la MISMA unidad de trabajo que el `INSERT`, así que la fila y su
 * auditoría no se pueden separar.
 *
 * ── Por qué no es el POST público del backend ───────────────────────────────
 *
 * Ese endpoint es anónimo por diseño — así es como app/web/whatsapp aceptan
 * pedidos de gente sin cuenta. Llamarlo desde acá dejaría el pedido sin rastro
 * de qué admin lo tipeó. Ver el comentario de cabecera de la migración 012.
 *
 * ── Retorno mínimo, mismo criterio que las transiciones ────────────────────
 *
 * `{ id, publicNumber }` alcanza para que la UI arme el link a la ficha nueva
 * y muestre el código `AL-…`; el resto del estado calculado lo trae el loader
 * de `/leads/pedidos` cuando `router.invalidate()` lo vuelve a correr.
 *
 * Parámetros NOMBRADOS, igual que las transiciones: cuatro opcionales de texto
 * seguidos se cruzan por posición sin que nada avise. La firma es la de la
 * 018 (patente opcional + `p_vehicle_text`); la de la 012 ya no existe.
 */
export async function createQuoteRequest(
  input: CreateQuoteRequestInput,
  actorId: string,
  opts: { signal?: AbortSignal } = {},
): Promise<{ id: string; publicNumber: number; extrasSaved: boolean }> {
  void opts.signal

  const extras = await quoteExtrasAvailability()
  const campaign = normalizeQuoteCampaign(input.campaign ?? '')
  const campaignAvailable = campaign === '' ? true : await quoteCampaignAvailable()
  const directContactOk = input.directContact ? await directContactAvailable() : true

  // Alta + para cuándo/repuestos + origen + campaña, en UNA transacción: un pedido a
  // mano no queda creado sin su origen porque falló el segundo SP.
  return withTransaction(async (client) => {
  // Los diez primeros parámetros son la integración de
  // `018_ops_editar_pedido.test.sql` (`PREPARE p018_create`); los tres de zona
  // son de la 019 y van al final, así que esa suite sigue resolviendo.
  const res = await client.query<{ q: { id: string; public_number: number } }>(
    `SELECT ops.create_quote_request(
       p_actor_id        => $1,
       p_channel         => $2,
       p_contact_phone   => $3,
       p_description     => $4,
       p_plate           => $5,
       p_vehicle_text    => $6,
       p_contact_name    => $7,
       p_contact_email   => $8,
       p_declared_amount => $9,
       p_note            => $10,
       p_location_address  => $11,
       p_location_locality => $12,
       p_location_province => $13
     ) AS q`,
    [
      actorId,
      input.channel,
      input.contactPhone,
      input.description,
      blankToNull(input.plate),
      blankToNull(input.vehicleText),
      blankToNull(input.contactName),
      blankToNull(input.contactEmail),
      input.declaredAmount ?? null,
      blankToNull(input.note),
      blankToNull(input.locationAddress),
      blankToNull(input.locationLocality),
      blankToNull(input.locationProvince),
    ],
  )
  const row = res.rows[0]
  if (!row) throw new Error('QUOTE_REQUEST_CREATE_FAILED')
  const id = row.q.id
  if (extras.timing && (input.timing || input.partsSupply))
    await client.query(SET_TIMING_SQL, [id, actorId, input.timing ?? null, input.preferredDate ?? null, input.partsSupply ?? null])
  if (extras.origin) await client.query(SET_ORIGIN_SQL, [id, actorId, input.origin])
  if (campaign !== '' && campaignAvailable) await client.query(SET_CAMPAIGN_SQL, [id, actorId, campaign])
  if (input.directContact) {
    if (!directContactOk) throw new Error('DIRECT_CONTACT_UNAVAILABLE')
    await saveDirectContactInTx(client, id, input.directContact, actorId)
  }
  return {
    id,
    publicNumber: toInt(row.q.public_number),
    // Sin la 036 (o sin la 0143, o sin la 046 con campaña) el pedido se crea
    // igual; la UI avisa qué no se guardó.
    extrasSaved:
      extras.origin && (extras.timing || (!input.timing && !input.partsSupply)) && campaignAvailable,
  }
  })
}

// ── Escritura: editar los datos de un pedido (migración 018) ────────────────

/**
 * ¿Está aplicada la 028 (`ops.update_quote_request` SIN parámetros de
 * ubicación)? Se pregunta por la FIRMA exacta con `to_regprocedure`, no por
 * una tabla: la 028 no crea ninguna, sólo reemplaza la función.
 */
export async function quoteEditWithoutLocationAvailable(): Promise<boolean> {
  const row = await sqlOne<{ ok: boolean }>(
    `select to_regprocedure('ops.update_quote_request(uuid,uuid,text,text,text,text,text,text,numeric,text)') is not null as ok`,
  )
  return row?.ok === true
}

/**
 * Contacto, patente, vehículo escrito, descripción y monto declarado, vía
 * `ops.update_quote_request`. Reemplazo COMPLETO: `''` y `null` viajan como
 * NULL y el SP borra ese campo.
 *
 * LA UBICACIÓN NO VIAJA. Desde el 2026-11-09 se corrige por
 * `PUT /admin/quote-requests/:id/location` («Corregir ubicación»), y ése es su
 * ÚNICO camino de escritura. Mandar "la ubicación actual" por el SP no
 * alcanzaba: el formulario la lee al abrirse, y si alguien la corrigió (por
 * HTTP o desde la app) antes del Guardar, el SP la pisaba con la vieja.
 *
 * Dos firmas, según la base:
 *
 * - **Con la 028** (la que importa): la firma no tiene ubicación y el SP no
 *   toca ninguna columna `location_*`. SQL copiado LITERAL en
 *   `028_ops_editar_pedido_sin_ubicacion.test.sql` (`PREPARE p028_update`).
 * - **Sin la 028** (una base que todavía no migró): la firma de la 018 EXIGE
 *   la ubicación. Se manda la que está en la fila, leída en la MISMA sentencia
 *   (subconsulta), no la que leyó el formulario. La ventana de carrera queda en
 *   microsegundos en vez de "lo que tardó el operador en guardar"; no es cero,
 *   y por eso la 028 existe. Con GPS la 018 exige que no cambie: la subconsulta
 *   le da exactamente eso.
 *
 * El backend no tiene camino admin para el resto de estos campos. El vehículo
 * escrito, desde la 032, es `quote_requests.vehicle_description` (0160 del
 * backend, que lo usa en el despacho), y lo escribe este mismo SP: el backend
 * no tiene endpoint para él. Si un `UPDATE quote_requests` aparece suelto en
 * este archivo, está mal.
 */
export async function updateQuoteRequest(
  input: UpdateQuoteRequestInput,
  actorId: string,
  opts: { signal?: AbortSignal } = {},
): Promise<QuoteRequestWriteResult> {
  void opts.signal

  const params = [
    input.quoteRequestId,
    actorId,
    input.contactPhone,
    input.description,
    blankToNull(input.contactName),
    blankToNull(input.contactEmail),
    blankToNull(input.plate),
    blankToNull(input.vehicleText),
    input.declaredAmount,
    null,
  ]

  const row = (await quoteEditWithoutLocationAvailable())
    ? await sqlOne<SpRow>(
        `SELECT ops.update_quote_request(
    p_quote_request_id => $1,
    p_actor_id         => $2,
    p_contact_phone    => $3,
    p_description      => $4,
    p_contact_name     => $5,
    p_contact_email    => $6,
    p_plate            => $7,
    p_vehicle_text     => $8,
    p_declared_amount  => $9,
    p_note             => $10
  ) AS q`,
        params,
      )
    : await sqlOne<SpRow>(
        `SELECT ops.update_quote_request(
           p_quote_request_id  => $1::uuid,
           p_actor_id          => $2,
           p_contact_phone     => $3,
           p_description       => $4,
           p_contact_name      => $5,
           p_contact_email     => $6,
           p_plate             => $7,
           p_vehicle_text      => $8,
           p_declared_amount   => $9,
           p_location_address  => (SELECT location_address  FROM quote_requests WHERE id = $1::uuid),
           p_location_locality => (SELECT location_locality FROM quote_requests WHERE id = $1::uuid),
           p_location_province => (SELECT location_province FROM quote_requests WHERE id = $1::uuid),
           p_note              => $10
         ) AS q`,
        params,
      )
  const result = toWriteResult(row?.q, input.quoteRequestId)

  // Para cuándo, repuestos y origen (036). Van DESPUÉS del SP de la edición y
  // no en su transacción: `update_quote_request` ya es una sentencia atómica
  // con su log, y estos son reemplazos idempotentes con el suyo. Si fallan, el
  // error sale igual y reintentar «Guardar» no duplica nada.
  const touchesTiming = input.timing !== undefined || input.partsSupply !== undefined
  if (touchesTiming || input.origin !== undefined) {
    const extras = await quoteExtrasAvailability()
    if (touchesTiming && !extras.timing) throw new Error('QUOTE_TIMING_UNAVAILABLE')
    if (input.origin !== undefined && !extras.origin) throw new Error('QUOTE_TIMING_UNAVAILABLE')
    await withTransaction(async (client) => {
      if (touchesTiming)
        await client.query(SET_TIMING_SQL, [
          input.quoteRequestId,
          actorId,
          input.timing ?? null,
          input.preferredDate ?? null,
          input.partsSupply ?? null,
        ])
      if (input.origin !== undefined) await client.query(SET_ORIGIN_SQL, [input.quoteRequestId, actorId, input.origin])
    })
  }

  // Campaña (046): sólo si el formulario la mandó (cambió). Mismo criterio que
  // los extras de arriba: reemplazo idempotente con su propio log.
  if (input.campaign !== undefined) {
    if (!(await quoteCampaignAvailable())) throw new Error(QUOTE_CAMPAIGN_UNAVAILABLE)
    await sqlOne(SET_CAMPAIGN_SQL, [input.quoteRequestId, actorId, normalizeQuoteCampaign(input.campaign ?? '')])
  }
  return result
}

/** SQL copiado LITERAL en la integración de `036_….test.sql` (`PREPARE p036_timing`). */
const SET_TIMING_SQL = `SELECT ops.set_quote_request_timing_and_parts(
  p_quote_request_id => $1,
  p_actor_id         => $2,
  p_timing           => $3,
  p_preferred_date   => $4,
  p_parts_supply     => $5
) AS r`

/** SQL copiado LITERAL en la integración de `036_….test.sql` (`PREPARE p036_origin`). */
const SET_ORIGIN_SQL = `SELECT ops.set_quote_request_origin(
  p_quote_request_id => $1,
  p_actor_id         => $2,
  p_origin           => $3
) AS r`

/** Qué de la 036 se puede escribir en esta base: el origen (sólo la 036) y para cuándo (036 + 0143). */
export async function quoteExtrasAvailability(): Promise<{ origin: boolean; timing: boolean }> {
  const has036 = await quote036Available()
  if (!has036) return { origin: false, timing: false }
  const cols = await sqlOne<{ ok: boolean }>(
    `select count(*) = 3 as ok from information_schema.columns
      where table_schema = 'public' and table_name = 'quote_requests'
        and column_name in ('timing', 'preferred_date', 'parts_supply')`,
  )
  return { origin: true, timing: cols?.ok === true }
}

// ── Vehículo vinculado: la tarjeta de sólo lectura de la ficha ─────────────
//
// `.claude/plans/pedidos-ficha-2026-09-25.md`, Fase 4. No cuelga de
// `quote_requests` — es pura lectura de `vehicles` y lo que cuelga de un
// `vehicle_id`, así que no necesita `quoteRequestsAvailability()`.

interface VehicleProfileRow {
  vin: string | null
  vehicle_engine_number: string | null
  reg_card_engine_number: string | null
  insurance_engine_number: string | null
  /** NULL si `vehicle_last_dtc_scans` no tiene fila — "nunca se escaneó". */
  lds_vehicle_id: string | null
  dtc_scanned_at: Date | string | null
  /** El array de `session_dtc_snapshots.codes` para esa sesión. `NULL` si el snapshot no existe. */
  dtc_codes: Array<string> | null
}

interface OdometerRow {
  base_km: number | string | null
  ecu_delta_km: number | string | null
  ecu_at: Date | string | null
  created_at: Date | string
  manual_at: Date | string | null
  log_start_at: Date | string | null
  manual_source: 'reading' | 'alta' | 'unknown'
  days_since: number | string | null
  days_since_log_start: number | string | null
}

/**
 * El km del auto TAL CUAL lo ve la persona, y cuándo se cargó.
 *
 * El km es la fórmula de `Vehicle.currentOdometer` del backend, copiada: base
 * a mano + (lectura actual de la ECU − baseline). Mostrar `odometer_value` solo
 * —lo que hacía esta tarjeta hasta el 2026-10-27— daba de menos en los autos
 * escaneados (10 de 28 en producción ese día, hasta 841 km). Si el backend
 * cambia esa fórmula, esto se toca con ella.
 *
 * `vehicle_audit_logs` es del backend y puede no existir en una base vieja:
 * `to_regclass` antes, y sin ella la base queda `'unknown'`.
 * → `QuoteOdometerFreshness` en `~/lib/quote-vehicle-profile`.
 */
async function findVehicleOdometer(
  vehicleId: string,
): Promise<{ km: number | null; freshness: QuoteVehicleProfile['odometer'] }> {
  const audit = await sqlOne<{ ok: boolean }>(
    `select to_regclass('public.vehicle_audit_logs') is not null as ok`,
  )
  const manualAt =
    audit?.ok === true
      ? `(select max(a.changed_at) from vehicle_audit_logs a where a.vehicle_id = v.id and a.field = 'odometer')`
      : `null::timestamptz`
  const logStart =
    audit?.ok === true
      ? `(select min(a.changed_at) from vehicle_audit_logs a where a.field = 'odometer')`
      : `null::timestamptz`

  const row = await sqlOne<OdometerRow>(
    `with o as (
       select coalesce(v.odometer_value, 0) as base_km,
              case when v.current_distance_since_dtc_clear_km is null then 0
                   else v.current_distance_since_dtc_clear_km - coalesce(v.distance_since_dtc_clear_baseline_km, 0)
              end as ecu_delta_km,
              v.dtc_clear_reading_at as ecu_at,
              v.created_at,
              ${manualAt} as manual_at,
              ${logStart} as log_start_at
         from vehicles v
        where v.id = $1
     ), s as (
       select o.*,
              case when o.manual_at is not null then 'reading'
                   when o.log_start_at is not null and o.created_at >= o.log_start_at then 'alta'
                   else 'unknown' end as manual_source
         from o
     )
     select s.*,
            -- greatest() ignora los NULL: la fecha mas nueva que se conoce, base o escaner.
            ((now() at time zone $2)::date - (greatest(
               case when s.base_km > 0 then
                 case s.manual_source when 'reading' then s.manual_at when 'alta' then s.created_at end
               end,
               case when s.ecu_delta_km <> 0 then s.ecu_at end
             ) at time zone $2)::date) as days_since,
            ((now() at time zone $2)::date - (s.log_start_at at time zone $2)::date) as days_since_log_start
       from s`,
    [vehicleId, METRICS_TZ],
  )

  const base = toIntOrNull(row?.base_km) ?? 0
  const delta = toIntOrNull(row?.ecu_delta_km) ?? 0
  const total = base + delta
  const source = row?.manual_source ?? 'unknown'
  const daysSince = toIntOrNull(row?.days_since)
  // Sin fecha exacta de la base y sin escáner: lo único que se sabe es que es
  // anterior al registro de cambios — "hace más de N días", un piso.
  const lowerBound = daysSince === null && base > 0 && source === 'unknown' && delta === 0
  return {
    km: total > 0 ? total : null,
    freshness: {
      manualKm: base > 0 ? base : null,
      manualAt: source === 'reading' ? toIso(row?.manual_at ?? null) : source === 'alta' ? toIso(row?.created_at ?? null) : null,
      manualSource: source,
      vehicleCreatedAt: toIso(row?.created_at ?? null) ?? '',
      historyStartAt: toIso(row?.log_start_at ?? null),
      ecuDeltaKm: delta,
      ecuAt: delta !== 0 ? toIso(row?.ecu_at ?? null) : null,
      daysSince: lowerBound ? toIntOrNull(row?.days_since_log_start) : daysSince,
      daysSinceIsLowerBound: lowerBound,
    },
  }
}

/**
 * El vehículo de un pedido, para la tarjeta «Vehículo» de sólo lectura.
 *
 * ── El motor: `vehicles` → cédula → seguro, en ESE orden ────────────────────
 *
 * Relevado el 2026-09-25 contra los 8 pedidos `app` de producción (los únicos
 * con `vehicle_id` real): `vehicles.engine_number` vacío en los 8, la cédula
 * más reciente lo tenía en 4, el seguro más reciente en 7. Se muestra el
 * primero que aparece, CON la fuente — mostrarlo sin decir de dónde salió
 * dejaría creer que es un dato más confiable (el de `vehicles`) cuando en la
 * práctica siempre viene de un documento.
 *
 * ── Los DTCs activos usan `session_dtc_snapshots`, NO `diagnostic_dtcs` ────
 *
 * Mismo criterio que `.claude/rules/scan-detections.md` y el que se corrigió
 * el mismo día en `listUserVehicleSummaries` (`users.repo.ts`): `diagnostic_dtcs`
 * sólo tiene fila para los códigos que alguien BUSCÓ, no para todos los que
 * trajo la sesión.
 */
export async function findQuoteVehicleProfile(
  vehicleId: string,
  opts: { signal?: AbortSignal } = {},
): Promise<QuoteVehicleProfile> {
  void opts.signal

  const [row, taskRows, odometer] = await Promise.all([
    sqlOne<VehicleProfileRow>(
      `select
         nullif(btrim(v.vin), '') as vin,
         nullif(btrim(v.engine_number), '') as vehicle_engine_number,
         (select nullif(btrim(r.engine_number), '')
            from registration_cards r
           where r.vehicle_id = v.id and coalesce(btrim(r.engine_number), '') <> ''
           order by r.archived asc, r.created_at desc limit 1) as reg_card_engine_number,
         (select nullif(btrim(i.engine_number), '')
            from insurances i
           where i.vehicle_id = v.id and coalesce(btrim(i.engine_number), '') <> ''
           order by i.archived asc, i.created_at desc limit 1) as insurance_engine_number,
         lds.vehicle_id as lds_vehicle_id,
         lds.scanned_at as dtc_scanned_at,
         sds.codes as dtc_codes
       from vehicles v
       left join vehicle_last_dtc_scans lds on lds.vehicle_id = v.id
       left join session_dtc_snapshots sds on sds.session_id = lds.session_id
       where v.id = $1`,
      [vehicleId],
    ),
    sql<TaskRow>(
      `select o.id, v.plate as vehicle_plate, o.name, o.item_type::text as item_type,
              o.due_date, o.performed_at, o.archived, o.created_at
         from maintenance_occurrences o
         join vehicles v on v.id = o.vehicle_id
        where o.vehicle_id = $1
        order by coalesce(o.performed_at, o.due_date, o.created_at) desc`,
      [vehicleId],
    ),
    findVehicleOdometer(vehicleId),
  ])

  let engineNumber: string | null = null
  let engineNumberSource: QuoteVehicleProfile['engineNumberSource'] = null
  if (row?.vehicle_engine_number) {
    engineNumber = row.vehicle_engine_number
    engineNumberSource = 'vehicle'
  } else if (row?.reg_card_engine_number) {
    engineNumber = row.reg_card_engine_number
    engineNumberSource = 'registration_card'
  } else if (row?.insurance_engine_number) {
    engineNumber = row.insurance_engine_number
    engineNumberSource = 'insurance'
  }

  // `lds_vehicle_id` NULL ⇒ nunca se escaneó: ni fecha ni códigos. Con fila
  // en `vehicle_last_dtc_scans` pero sin snapshot (o con `codes` vacío), la
  // fecha SÍ está — "se escaneó, cero códigos" es distinto de "nunca".
  const dtcCodes =
    row?.lds_vehicle_id && row.dtc_codes
      ? row.dtc_codes.map((code) => ({ code, title: lookupDtc(code)?.title ?? null }))
      : []

  return {
    vin: row?.vin ?? null,
    engineNumber,
    engineNumberSource,
    odometerKm: odometer.km,
    odometer: odometer.freshness,
    dtcCodes,
    dtcScannedAt: row?.lds_vehicle_id ? toIso(row.dtc_scanned_at) : null,
    tasks: taskRows.map(mapTaskRow),
  }
}

// ── Rubro de cada pedido, para el Estudio de proveedores ─────────────────────

/**
 * Los rubros (`service_categories.slug`) de cada pedido pedido, con su fuente.
 *
 * Misma precedencia que `PartnerCandidates` (`.claude/rules/leads.md`,
 * clasificación por IA): lo que guardó el OPERADOR en `ops.quote_request_rubro`
 * (016) gana; si no hay, las categorías de los servicios que sugirió el
 * clasificador del backend (`quote_request_services`, 0124). Un pedido sin
 * ninguna de las dos no aparece en el resultado: es «sin rubro».
 *
 * Sin ninguna de las dos (ni corrección de servicios del backend, 0155), los
 * rubros de los servicios que SUGIRIÓ el bot de WhatsApp al cargarlo
 * (`raw_submission.suggestedServiceSlugs`), con fuente `suggested`. La
 * precedencia es `quoteServicesInEffect`, la misma del despacho.
 *
 * Las tablas tienen guard propio (`to_regclass`): una base sin la 016 o sin
 * la 0124 devuelve lo que pueda, nunca un 500. Sólo slugs: ni descripción ni
 * datos de la persona.
 */
export async function listQuoteRequestRubros(
  quoteRequestIds: ReadonlyArray<string>,
  opts: { signal?: AbortSignal } = {},
): Promise<Array<QuoteRequestRubros>> {
  void opts.signal
  if (quoteRequestIds.length === 0) return []

  const guard = await sqlOne<{ ops: boolean; ai: boolean; corrections: boolean }>(
    `select to_regclass('ops.quote_request_rubro') is not null as ops,
            to_regclass('public.quote_request_services') is not null as ai,
            to_regclass('public.quote_request_operator_services') is not null as corrections`,
  )
  const byRequest = new Map<string, QuoteRequestRubros>()

  if (guard?.ops) {
    const rows = await sql<{ quote_request_id: string; slugs: Array<string> }>(
      `select r.quote_request_id, array_agg(distinct r.category_slug order by r.category_slug) as slugs
         from ops.quote_request_rubro r
        where r.quote_request_id = any($1::uuid[])
        group by r.quote_request_id`,
      [quoteRequestIds],
    )
    for (const r of rows) byRequest.set(r.quote_request_id, { quoteRequestId: r.quote_request_id, categorySlugs: r.slugs, source: 'operator' })
  }

  if (guard?.ai) {
    const rows = await sql<{ quote_request_id: string; slugs: Array<string> }>(
      `select qs.quote_request_id, array_agg(distinct sc.slug order by sc.slug) as slugs
         from quote_request_services qs
         join services s on s.id = qs.service_id
         join service_categories sc on sc.id = s.category_id
        where qs.quote_request_id = any($1::uuid[])
        group by qs.quote_request_id`,
      [quoteRequestIds],
    )
    for (const r of rows) {
      if (!byRequest.has(r.quote_request_id)) {
        byRequest.set(r.quote_request_id, { quoteRequestId: r.quote_request_id, categorySlugs: r.slugs, source: 'ai' })
      }
    }
  }

  // Los sugeridos por el bot, sólo para los que quedaron sin rubro.
  const pending = quoteRequestIds.filter((id) => !byRequest.has(id))
  if (pending.length > 0) {
    const corrected = new Set(
      guard?.corrections
        ? (
            await sql<{ quote_request_id: string }>(
              `select distinct quote_request_id from quote_request_operator_services where quote_request_id = any($1::uuid[])`,
              [pending],
            )
          ).map((r) => r.quote_request_id)
        : [],
    )
    const rows = await sql<{ id: string; suggested: unknown }>(
      `select id, raw_submission->'${QUOTE_SUGGESTED_SERVICES_KEY}' as suggested
         from quote_requests
        where id = any($1::uuid[])
          and jsonb_typeof(raw_submission->'${QUOTE_SUGGESTED_SERVICES_KEY}') = 'array'`,
      [pending],
    )
    const active = await activeServicesBySlug([...new Set(rows.flatMap((r) => parseSuggestedServiceSlugs(r.suggested)))])
    for (const r of rows) {
      // Una corrección sin rubros en `ops` (el espejo falló) también apaga los sugeridos.
      if (corrected.has(r.id)) continue
      const effect = quoteServicesInEffect({
        operatorServiceSlugs: [],
        operatorCategorySlugs: [],
        aiServiceSlugs: [],
        rawSuggested: r.suggested,
        activeServiceSlugs: new Set(active.keys()),
      })
      if (effect.source !== 'suggested') continue
      const categorySlugs = [...new Set(effect.serviceSlugs.map((s) => active.get(s)!.categorySlug))].sort()
      byRequest.set(r.id, { quoteRequestId: r.id, categorySlugs, source: 'suggested' })
    }
  }

  return [...byRequest.values()]
}
