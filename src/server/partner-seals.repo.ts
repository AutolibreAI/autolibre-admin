import '@tanstack/react-start/server-only'

import { sql, sqlOne } from './db'
import {
  SEAL_CODES_EXPORT_CHUNK,
  SEAL_CODES_PAGE_LIMIT,
  normalizeSealCodeSearch,
  type PartnerSeal,
  type Seal,
  type SealCodeFilter,
  type SealCodeRow,
  type SealCodeState,
  type SealSummary,
  type SealedPartner,
} from '~/lib/partner-seals'

/**
 * Sellos de partners — la LECTURA de `seals`, `seal_codes` y `partner_seals`
 * (0178 del backend). Ni una escritura: generar códigos va por HTTP
 * (`generateSealCodes` en `~/server/backend`). Si aparece un `INSERT`/`UPDATE`
 * sobre esas tablas acá, está mal. → `.claude/rules/partner-seals.md`
 */

const toIso = (v: unknown): string | null =>
  v instanceof Date ? v.toISOString() : v === null || v === undefined ? null : String(v)

/** Las columnas que este repo LEE. Se tocan junto con los SELECT. */
const READ_COLUMNS = [
  'seals.id',
  'seals.slug',
  'seals.name',
  'seals.created_at',
  'seal_codes.id',
  'seal_codes.seal_id',
  'seal_codes.code',
  'seal_codes.created_by_id',
  'seal_codes.reserved_by_application_id',
  'seal_codes.reserved_at',
  'seal_codes.redeemed_by_partner_id',
  'seal_codes.redeemed_by_user_id',
  'seal_codes.redeemed_at',
  'seal_codes.created_at',
  'partner_seals.partner_id',
  'partner_seals.seal_id',
  'partner_seals.source',
  'partner_seals.seal_code_id',
  'partner_seals.granted_at',
] as const

/**
 * ¿Tiene esta base la 0178? `to_regclass` de las tres tablas + las columnas que
 * se leen, por catálogo y no con un `select … limit 0` en try/catch (que termina
 * tragándose errores reales). Mismo patrón que `partnerMembersAvailability()`.
 */
export async function partnerSealsAvailability(): Promise<boolean> {
  const row = await sqlOne<{ has_tables: boolean; cols: number }>(
    `select to_regclass('public.seals') is not null
              and to_regclass('public.seal_codes') is not null
              and to_regclass('public.partner_seals') is not null as has_tables,
            (select count(*)::int from information_schema.columns
              where table_schema = 'public'
                and table_name || '.' || column_name = any($1::text[])) as cols`,
    [READ_COLUMNS],
  )
  return row?.has_tables === true && Number(row.cols) === READ_COLUMNS.length
}

/**
 * El estado derivado, en UN lugar: lo usan la lista, el filtro y el resumen. El
 * orden de los `when` importa: un canjeado por el registro también tiene
 * `reserved_at`. Un código de una solicitud descartada no se libera nunca (el
 * backend sólo toma los que tienen `reserved_at IS NULL`).
 *
 * Requiere `sc` (seal_codes) y `pa` (partner_applications, LEFT).
 */
const SEAL_CODE_STATE_SQL = `case
    when sc.redeemed_at is not null then 'redeemed'
    when sc.reserved_at is not null and pa.status::text = 'discarded' then 'consumed'
    when sc.reserved_at is not null then 'reserved'
    else 'free'
  end`

/** Requiere `sc`. Sólo tiene sentido con el código canjeado. */
const CODE_ORIGIN_SQL = `case when sc.reserved_by_application_id is not null then 'registration' else 'profile' end`

/** Requiere `ps` (partner_seals) y `sc` (LEFT). Un `source` nuevo sale crudo. */
const PARTNER_SEAL_ORIGIN_SQL = `case when ps.source = 'code' then ${CODE_ORIGIN_SQL} else ps.source end`

export async function listSeals(): Promise<Array<Seal>> {
  const rows = await sql<{ id: string; slug: string; name: string }>(
    `select id, slug, name from seals order by created_at, slug`,
  )
  return rows.map((r) => ({ id: r.id, slug: r.slug, name: r.name }))
}

/** Sin filtros a propósito: es el panorama del sello, no el resultado de la búsqueda. */
export async function sealSummary(sealId: string): Promise<SealSummary> {
  const row = await sqlOne<Record<keyof SealSummary, number>>(
    `select count(*)::int as total,
            (count(*) filter (where s.state = 'free'))::int as free,
            (count(*) filter (where s.state = 'reserved'))::int as reserved,
            (count(*) filter (where s.state = 'redeemed'))::int as redeemed,
            (count(*) filter (where s.state = 'consumed'))::int as consumed,
            (select count(*)::int from partner_seals ps where ps.seal_id = $1) as partners
       from (
         select ${SEAL_CODE_STATE_SQL} as state
           from seal_codes sc
           left join partner_applications pa on pa.id = sc.reserved_by_application_id
          where sc.seal_id = $1
       ) s`,
    [sealId],
  )
  return {
    total: Number(row?.total ?? 0),
    free: Number(row?.free ?? 0),
    reserved: Number(row?.reserved ?? 0),
    redeemed: Number(row?.redeemed ?? 0),
    consumed: Number(row?.consumed ?? 0),
    partners: Number(row?.partners ?? 0),
  }
}

interface CodeRow {
  id: string
  code: string
  state: SealCodeState
  created_at: unknown
  created_by_email: string | null
  application_id: string | null
  application_name: string | null
  reserved_at: unknown
  partner_id: string | null
  partner_name: string | null
  redeemed_at: unknown
  origin: 'registration' | 'profile' | null
  redeemed_by_email: string | null
}

export interface SealCodesFilter {
  sealId: string
  status?: SealCodeFilter
  q?: string
}

/**
 * Los códigos de un sello que pasan el filtro ($1 sello, $2 estado, $3 búsqueda
 * normalizada). `position` y no `like`: un `%` tipeado se busca literal. Todos
 * los joins son LEFT porque las cuatro FK son nullable.
 */
const FILTERED_CODES_SQL = `
  select s.*
    from (
      select sc.id,
             sc.code,
             ${SEAL_CODE_STATE_SQL} as state,
             sc.created_at,
             cb.email as created_by_email,
             sc.reserved_by_application_id as application_id,
             nullif(btrim(coalesce(pa.business_name, '')), '') as application_name,
             sc.reserved_at,
             sc.redeemed_by_partner_id as partner_id,
             p.name as partner_name,
             sc.redeemed_at,
             case when sc.redeemed_at is not null then ${CODE_ORIGIN_SQL} end as origin,
             rb.email as redeemed_by_email
        from seal_codes sc
        left join partner_applications pa on pa.id = sc.reserved_by_application_id
        left join partners p on p.id = sc.redeemed_by_partner_id
        left join users cb on cb.id = sc.created_by_id
        left join users rb on rb.id = sc.redeemed_by_user_id
       where sc.seal_id = $1
    ) s
   where ($2::text is null or s.state = $2::text)
     and ($3::text = '' or position($3::text in replace(s.code, '-', '')) > 0)`

const filterParams = (f: SealCodesFilter): Array<unknown> => [
  f.sealId,
  !f.status || f.status === 'all' ? null : f.status,
  normalizeSealCodeSearch(f.q),
]

// Mapeo explícito, campo por campo (mismo criterio que `mapCensus`).
const mapCode = (r: CodeRow): SealCodeRow => ({
  id: r.id,
  code: r.code,
  state: r.state,
  createdAt: toIso(r.created_at) ?? '',
  createdByEmail: r.created_by_email,
  applicationId: r.application_id,
  applicationName: r.application_name,
  reservedAt: toIso(r.reserved_at),
  partnerId: r.partner_id,
  partnerName: r.partner_name,
  redeemedAt: toIso(r.redeemed_at),
  origin: r.origin,
  redeemedByEmail: r.redeemed_by_email,
})

/** Una tanda comparte `created_at`: el desempate por `code` es lo que hace estable el orden. */
export async function listSealCodes(
  filter: SealCodesFilter,
  limit: number = SEAL_CODES_PAGE_LIMIT,
): Promise<{ codes: Array<SealCodeRow>; matched: number }> {
  const rows = await sql<CodeRow & { matched: number }>(
    `select f.*, (count(*) over ())::int as matched
       from (${FILTERED_CODES_SQL}) f
      order by f.created_at desc, f.code
      limit $4`,
    [...filterParams(filter), limit],
  )
  return { codes: rows.map(mapCode), matched: Number(rows[0]?.matched ?? 0) }
}

/**
 * Una tanda del CSV, avanzando por `code` (único). Por código y no por fecha:
 * `created_at` tiene microsegundos que un ISO de JS pierde, y con `offset` una
 * tanda nueva en el medio correría las filas. `next` null = no hay más.
 */
export async function exportSealCodesChunk(
  filter: SealCodesFilter,
  after: string | null,
  chunk: number = SEAL_CODES_EXPORT_CHUNK,
): Promise<{ codes: Array<SealCodeRow>; next: string | null }> {
  const rows = await sql<CodeRow>(
    `select f.*
       from (${FILTERED_CODES_SQL}) f
      where $4::text is null or f.code > $4::text
      order by f.code
      limit $5`,
    [...filterParams(filter), after, chunk + 1],
  )
  const codes = rows.slice(0, chunk).map(mapCode)
  return { codes, next: rows.length > chunk ? (codes.at(-1)?.code ?? null) : null }
}

/** Los talleres que tienen el sello. Sin tope: son, como mucho, los partners del directorio. */
export async function listSealedPartners(sealId: string): Promise<Array<SealedPartner>> {
  const rows = await sql<{ partner_id: string; partner_name: string; granted_at: unknown; origin: string }>(
    `select ps.partner_id, p.name as partner_name, ps.granted_at, ${PARTNER_SEAL_ORIGIN_SQL} as origin
       from partner_seals ps
       join partners p on p.id = ps.partner_id
       left join seal_codes sc on sc.id = ps.seal_code_id
      where ps.seal_id = $1
      order by ps.granted_at desc, p.name, ps.partner_id`,
    [sealId],
  )
  return rows.map((r) => ({
    partnerId: r.partner_id,
    partnerName: r.partner_name,
    grantedAt: toIso(r.granted_at) ?? '',
    origin: r.origin,
  }))
}

/** Los sellos de UN partner, para su ficha. */
export async function listPartnerSeals(partnerId: string): Promise<Array<PartnerSeal>> {
  const rows = await sql<{ seal_id: string; name: string; granted_at: unknown; origin: string; code: string | null }>(
    `select ps.seal_id, s.name, ps.granted_at, ${PARTNER_SEAL_ORIGIN_SQL} as origin, sc.code
       from partner_seals ps
       join seals s on s.id = ps.seal_id
       left join seal_codes sc on sc.id = ps.seal_code_id
      where ps.partner_id = $1
      order by ps.granted_at desc, s.name`,
    [partnerId],
  )
  return rows.map((r) => ({
    sealId: r.seal_id,
    name: r.name,
    grantedAt: toIso(r.granted_at) ?? '',
    origin: r.origin,
    code: r.code,
  }))
}
