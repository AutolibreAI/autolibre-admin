import '@tanstack/react-start/server-only'

import { sql, sqlOne } from './db'
import { lastSignalSql } from '~/lib/activity'
import { sinfotomultasDeliveryIssues } from './notification-batch.repo'
import {
  isContracted,
  parseSfmCsv,
  savings,
  sfmMessage,
  type SfmLead,
  type SfmQuote,
  type SfmState,
} from '~/lib/sinfotomultas'

/**
 * Sin Fotomultas — el segmento «cotizó y no contrató».
 *
 * El CSV del panel de socio se lee de `SINFOTOMULTAS_SOCIO_CSV_URL` (variable
 * del servidor, link secreto; se lee en cada llamada, nunca en scope de módulo).
 * Si un día aparece la tabla del import diario en la base, éste es el lugar
 * para leerla en vez del CSV. El cruce es por patente normalizada contra
 * `vehicles.plate` (no archivados): un mismo auto puede estar en varias cuentas
 * y sale una fila por cuenta.
 */

export type SfmSource =
  | { ok: true; quotes: Array<SfmQuote>; missingColumns: Array<string> }
  | { ok: false; reason: string }

async function loadCsv(): Promise<SfmSource> {
  const url = process.env.SINFOTOMULTAS_SOCIO_CSV_URL?.trim()
  if (!url) return { ok: false, reason: 'Falta el dato: configurar SINFOTOMULTAS_SOCIO_CSV_URL en el servidor.' }
  if (!/^https:\/\//.test(url)) return { ok: false, reason: 'SINFOTOMULTAS_SOCIO_CSV_URL tiene que ser una URL https.' }
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(30_000), cache: 'no-store' })
    if (!res.ok) return { ok: false, reason: `El panel de socio respondió ${res.status}.` }
    const text = new TextDecoder('utf-8').decode(await res.arrayBuffer())
    const { rows, missingColumns } = parseSfmCsv(text)
    return { ok: true, quotes: rows, missingColumns }
  } catch (cause) {
    // Nunca el link en el mensaje: es secreto.
    return { ok: false, reason: `No se pudo leer el CSV del panel de socio (${cause instanceof Error ? cause.name : 'error'}).` }
  }
}

let statesSeen = false
async function statesAvailable(): Promise<boolean> {
  if (statesSeen) return true
  const row = await sqlOne<{ ok: boolean }>(`select to_regclass('ops.sinfotomultas_lead') is not null as ok`)
  statesSeen = row?.ok === true
  return statesSeen
}

export interface SfmSegment {
  source: { ok: true; quotes: number; missingColumns: Array<string> } | { ok: false; reason: string }
  statesAvailable: boolean
  /** Cotizaciones que no contrataron, sin auto en la app. */
  unmatched: number
  leads: Array<SfmLead>
}

export async function sinfotomultasSegment(): Promise<SfmSegment> {
  const [csv, states] = await Promise.all([loadCsv(), statesAvailable()])
  if (!csv.ok) return { source: csv, statesAvailable: states, unmatched: 0, leads: [] }

  // Una cotización por patente (la de última consulta más reciente).
  const byPlate = new Map<string, SfmQuote>()
  for (const q of csv.quotes) {
    if (isContracted(q.result)) continue
    const prev = byPlate.get(q.plate)
    if (!prev || (q.lastQueryOn ?? '') > (prev.lastQueryOn ?? '')) byPlate.set(q.plate, q)
  }
  const plates = [...byPlate.keys()]
  if (plates.length === 0) {
    return { source: { ok: true, quotes: csv.quotes.length, missingColumns: csv.missingColumns }, statesAvailable: states, unmatched: 0, leads: [] }
  }

  const stateCols = states
    ? `sl.state as sfm_state, coalesce(nullif(btrim(su.name), ''), su.email) as sfm_by, sl.updated_at as sfm_at`
    : `null::text as sfm_state, null::text as sfm_by, null::timestamptz as sfm_at`
  const stateJoin = states
    ? `left join ops.sinfotomultas_lead sl on sl.user_id = u.id and sl.plate = x.plate
       left join users su on su.id = sl.updated_by`
    : ''
  const rows = await sql<{
    user_id: string
    email: string | null
    plate: string
    vehicle: string | null
    push_tokens: number | string
    app_fines: number | string
    app_fines_amount: string | number | null
    last_activity: Date | string | null
    sfm_state: string | null
    sfm_by: string | null
    sfm_at: Date | string | null
  }>(
    `select u.id as user_id, u.email, x.plate,
            nullif(btrim(concat_ws(' ', vc.brand, vc.model, vc.year::text)), '') as vehicle,
            (select count(*) from expo_push_tokens t where t.user_id = u.id) as push_tokens,
            (select count(*) from fines f where f.vehicle_id = v.id and f.status::text = 'pending') as app_fines,
            (select round(sum(f.amount)) from fines f where f.vehicle_id = v.id and f.status::text = 'pending') as app_fines_amount,
            ${lastSignalSql('u.id')} as last_activity,
            ${stateCols}
       from unnest($1::text[]) as x(plate)
       join vehicles v on upper(regexp_replace(v.plate, '[^A-Za-z0-9]', '', 'g')) = x.plate and not v.archived
       join users u on u.id = v.user_id
       left join vehicle_catalog_specs vcs on vcs.id = v.vehicle_catalog_spec_id
       left join vehicle_catalogs vc on vc.id = vcs.vehicle_catalog_id
       ${stateJoin}
      order by x.plate, u.email`,
    [plates],
  )
  const iso = (v: Date | string | null) => (v === null ? null : v instanceof Date ? v.toISOString() : new Date(v).toISOString())
  const issues = await sinfotomultasDeliveryIssues()
  const matched = new Set(rows.map((r) => r.plate))
  const leads: Array<SfmLead> = rows.map((r) => {
    const q = byPlate.get(r.plate)!
    const msg = sfmMessage(q)
    return {
      userId: r.user_id,
      email: r.email,
      plate: r.plate,
      vehicle: r.vehicle,
      debt: q.debt,
      onlineBudget: q.onlineBudget,
      savings: savings(q),
      timesQueried: q.timesQueried,
      lastQueryOn: q.lastQueryOn,
      result: q.result,
      pushTokens: Number(r.push_tokens),
      appFines: Number(r.app_fines),
      appFinesAmount: r.app_fines_amount === null ? null : Number(r.app_fines_amount),
      lastActivityAt: iso(r.last_activity),
      title: msg.title,
      body: msg.body,
      state: (r.sfm_state ?? 'pending') as SfmState,
      stateBy: r.sfm_by,
      stateAt: iso(r.sfm_at),
      deliveryIssue: issues.has(r.user_id),
    }
  })
  return {
    source: { ok: true, quotes: csv.quotes.length, missingColumns: csv.missingColumns },
    statesAvailable: states,
    unmatched: plates.filter((p) => !matched.has(p)).length,
    leads,
  }
}

export async function setSinfotomultasLead(
  input: { userId: string; plate: string; state: SfmState; expected: SfmState },
  actorId: string,
): Promise<SfmState> {
  if (!(await statesAvailable())) throw new Error('SFM_UNAVAILABLE')
  const row = await sqlOne<{ state: SfmState }>(
    `select ops.set_sinfotomultas_lead(p_user_id => $1, p_plate => $2, p_state => $3, p_expected => $4, p_actor_id => $5) as state`,
    [input.userId, input.plate, input.state, input.expected, actorId],
  )
  return row?.state ?? input.state
}
