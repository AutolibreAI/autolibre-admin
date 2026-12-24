import '@tanstack/react-start/server-only'
import { applicationLogoUrl } from '~/lib/application-logo'

import { partnerRatingColumns, partnerReviewsAvailable } from './partner-reviews.repo'
import { partnerRating } from '~/lib/partner-reviews'
import { sql, sqlOne, withTransaction } from './db'
import { sourcersByApplication, teamAvailable } from './team.repo'
import {
  APPLICATION_PATCH_KEYS,
  type ApplicationEdits,
  type EditApplicationInput,
  type ListPartnerCandidatesInput,
  type PartnerCandidate,
  type PartnerOption,
} from '~/lib/partners'
import { normalizeForMatch } from '~/lib/catalog'
import { APPROVAL_BAD_RESPONSE, backendApprovalSchema, type ApprovalResult } from '~/lib/partner-approval'
import { approvePartnerApplicationInBackend } from './backend'
import type {
  PartnerLink,
  PartnerListItem,
  PartnerListSortKey,
  PartnerSearch,
  PartnerServicesView,
  ServiceFamily,
  ServiceItem,
} from '~/lib/catalog'
import type {
  CoverageCategory,
  PartnerCoverageBoard,
} from '~/lib/partners-coverage'
import type {
  ApplicationDetail,
  ApplicationListItem,
  ApplicationSearch,
  ApplicationStatus,
  ManualStatus,
  PipelineHealth,
  ResolvedServices,
} from '~/lib/partners'

/**
 * Marketplace — el reemplazo del runbook de DBeaver
 * (`autolibre-backend-hex/scripts/sql/aprobar-partner-application.sql`).
 *
 * Ese archivo fue la spec; el backend lo borró el 2026-09-15 y se recupera con
 * `git -C ../autolibre-backend-hex show ccb1cb50:scripts/sql/aprobar-partner-application.sql`.
 * Cada función de acá dice qué consulta reemplaza, para
 * que se puedan comparar fila por fila la primera vez.
 */

// ── Resolución de lo declarado → rubros ──────────────────────────────────────

interface ExpandedRow {
  declared_slug: string
  service_slug: string
  family_slug: string
  family_name: string
  family_position: number
}

/**
 * Expande cada slug declarado a los RUBROS que la aprobación va a cargar.
 *
 * ── Por qué acepta rubro Y familia ──────────────────────────────────────────
 *
 * Porque `declared_services` es un histórico heterogéneo, y no por indecisión:
 * el formulario de la landing declaró familias durante un tramo y hoy declara
 * rubros. Las dos formas están escritas en filas reales que esta pantalla tiene
 * que saber leer.
 *
 * Ojo con la tentación de "unificar el criterio" acá: el backend rechaza con
 * 400 un slug de familia, y hace bien — eso valida ENTRADA NUEVA, donde hay una
 * sola forma correcta. Esto LEE lo ya escrito, donde hay tres. Son problemas
 * distintos y la respuesta correcta es distinta en cada uno. Angostar esto a
 * rubros no "limpiaría" nada: dejaría las solicitudes viejas sin aprobar
 * marcadas como irreconocibles.
 *
 * ── Sigue siendo un JOIN y no un mapa a mano ────────────────────────────────
 *
 * El catálogo ya sabe qué rubro cuelga de qué familia vía `services.category_id`.
 * El archivo original tuvo una tabla de mapeo escrita a mano y se sacó para que
 * un rubro nuevo entre solo. Reintroducirla sería volver a meter esa clase de
 * bug.
 *
 * Un rubro resuelve a sí mismo (una fila); una familia se expande a todos sus
 * rubros activos (N filas). Las dos condiciones exigen familia activa: un rubro
 * activo colgando de una familia retirada no se carga, igual que en el catálogo
 * que ve el formulario.
 *
 * ── Espeja la regla del BACKEND, que es el que carga de verdad ──────────────
 *
 * Desde el 2026-11-05 los rubros los inserta el backend al aprobar
 * (`DrizzleServiceCatalogReader.findActiveServiceIdsForDeclaredSlugs`, rama
 * `redesign` 92de7865): servicio activo de familia activa, matcheando por el
 * slug del servicio O el de su familia. Es exactamente este JOIN — verificado
 * leyendo ese archivo. Lo que la pantalla PROMETE cargar y lo que el backend
 * carga son la misma pregunta: si uno de los dos cambia, se toca el otro.
 */
async function expandDeclaredSlugs(
  slugs: ReadonlyArray<string>,
): Promise<Array<ExpandedRow>> {
  if (slugs.length === 0) return []

  return sql<ExpandedRow>(
    `SELECT d.slug       AS declared_slug,
            s.slug       AS service_slug,
            sc.slug      AS family_slug,
            sc.name      AS family_name,
            sc."position" AS family_position
       FROM unnest($1::text[]) AS d(slug)
       JOIN service_categories sc ON sc.active
       JOIN services s ON s.category_id = sc.id AND s.active
      WHERE s.slug = d.slug OR sc.slug = d.slug`,
    [[...new Set(slugs)]],
  )
}

/**
 * Arma el resumen para UN conjunto de slugs declarados, a partir de filas ya
 * expandidas.
 *
 * Recibe las filas en vez de consultarlas para que la cola pueda resolver N
 * solicitudes con una sola query. Separar el I/O del cálculo es lo que evita el
 * N+1 sin duplicar la lógica en dos lados.
 */
function summarize(
  slugs: ReadonlyArray<string>,
  rows: ReadonlyArray<ExpandedRow>,
): ResolvedServices {
  const declared = new Set(slugs)
  const relevant = rows.filter((r) => declared.has(r.declared_slug))

  /**
   * Se cuentan rubros ÚNICOS, y esto no es una precaución teórica: alguien que
   * declaró la familia `motor` Y el rubro `gnc` —que cuelga de motor— tiene dos
   * slugs que resuelven al mismo rubro. Contando filas, la pantalla prometería
   * cargar un rubro que el `ON CONFLICT DO NOTHING` de la aprobación no va a
   * insertar dos veces, y el número mostrado no coincidiría con la realidad.
   */
  const seen = new Set<string>()
  const byFamily = new Map<
    string,
    { slug: string; name: string; serviceCount: number; position: number }
  >()

  for (const row of relevant) {
    if (seen.has(row.service_slug)) continue
    seen.add(row.service_slug)

    const family = byFamily.get(row.family_slug) ?? {
      slug: row.family_slug,
      name: row.family_name,
      serviceCount: 0,
      position: row.family_position,
    }
    family.serviceCount += 1
    byFamily.set(row.family_slug, family)
  }

  const resolvedSlugs = new Set(relevant.map((r) => r.declared_slug))

  return {
    /**
     * Por `position` y no alfabetico, igual que `loadCatalog()`. Es el orden que
     * definio el equipo y el mismo en el que el taller vio las familias en el
     * formulario: ordenar distinto acá haria que el operador y el taller esten
     * mirando dos listas que no se corresponden.
     */
    matchedFamilies: [...byFamily.values()]
      .sort((a, b) => a.position - b.position)
      .map(({ slug, name, serviceCount }) => ({ slug, name, serviceCount })),
    unknownSlugs: slugs.filter((s) => !resolvedSlugs.has(s)),
    totalServices: seen.size,
  }
}

/**
 * Resolución para una sola solicitud.
 *
 * El caso de cero slugs se responde sin ir a la base, y ademas es el que la
 * consulta 4 del runbook NO detecta: `unnest('{}')` produce cero filas, así que
 * una solicitud que no declaró nada nunca aparece ahí. Igual produce un partner
 * invisible. Acá sí se ve.
 */
async function resolveDeclared(
  slugs: ReadonlyArray<string>,
): Promise<ResolvedServices> {
  return summarize(slugs, await expandDeclaredSlugs(slugs))
}

// ── Consulta 1: la cola ──────────────────────────────────────────────────────

interface QueueRow {
  id: string
  business_name: string
  email: string
  whatsapp: string
  address: string
  status: ApplicationStatus
  next_step: string | null
  follow_up_date: string | null
  declared_services: Array<string>
  how_found: string | null
  created_at: string
  already_published: boolean
}

/**
 * `status IS NULL` ("Todos") excluye `discarded` por default — ver el
 * comentario en `applicationSearchSchema.status`. El primer término de la
 * disyunción es el que decide eso; el segundo (`status = $1`) es el filtro
 * exacto de siempre y no cambió: elegir el chip `Descartado` sigue mostrando
 * sólo descartadas, sin necesidad de un control nuevo.
 */
export async function listApplications(
  search: ApplicationSearch,
  opts: { signal?: AbortSignal } = {},
): Promise<Array<ApplicationListItem>> {
  void opts.signal // `pg` no acepta signal; queda documentado el hueco.

  // "Alta por" (035): el filtro sólo existe si la tabla existe — un SELECT a
  // `ops.partner_application_sourcer` en una base sin la 035 explota al
  // planificarse. Se compara por `::text` para que `'none'` no se castee a uuid.
  const sourcerFilter =
    search.applicationSourcer && (await teamAvailable())
      ? `AND (CASE WHEN $4::text = 'none'
                   THEN NOT EXISTS (SELECT 1 FROM ops.partner_application_sourcer s WHERE s.application_id = v_partner_application_queue.id)
                   ELSE EXISTS (SELECT 1 FROM ops.partner_application_sourcer s
                                 WHERE s.application_id = v_partner_application_queue.id AND s.member_id::text = $4::text)
              END)`
      : ''
  const rows = await sql<QueueRow>(
    `SELECT id, business_name, email, whatsapp, address, status, next_step,
            follow_up_date, declared_services, how_found, created_at,
            already_published
       FROM v_partner_application_queue
      WHERE (
              ($1::partner_application_status IS NULL AND status <> 'discarded')
              OR status = $1
            )
        AND ($2::boolean OR NOT already_published)
        AND ($3::text IS NULL OR business_name ILIKE '%' || $3 || '%'
                              OR email         ILIKE '%' || $3 || '%')
        ${sourcerFilter}`,
    sourcerFilter
      ? [search.status ?? null, search.published === 'show', search.q ?? null, search.applicationSourcer]
      : [search.status ?? null, search.published === 'show', search.q ?? null],
  )

  /**
   * Una sola consulta para TODOS los slugs en juego, y despues el resumen por
   * fila en memoria.
   *
   * Antes esto era un `Map` de slug-declarado -> familia, que funcionaba solo
   * porque lo declarado ERA una familia. Hoy un slug declarado puede expandirse
   * a varios rubros, asi que la relacion dejo de ser 1:1 y el mapa no alcanza:
   * lo que se comparte entre filas son las filas expandidas, no el resultado.
   */
  const expanded = await expandDeclaredSlugs(
    rows.flatMap((r) => r.declared_services),
  )

  /**
   * `v_partner_application_queue` no trae `service_other`/`how_found_other`
   * —es una vista del backend, y este repo no la migra— así que se completa
   * con una segunda consulta chica sobre `partner_applications`, en vez de
   * repetir el JOIN a `partners` que ya hace la vista.
   */
  const otherRows =
    rows.length === 0
      ? []
      : await sql<{ id: string; declared_other: boolean }>(
          `SELECT id,
                  (coalesce(service_other, '') <> '' OR coalesce(how_found_other, '') <> '') AS declared_other
             FROM partner_applications
            WHERE id = ANY($1::uuid[])`,
          [rows.map((r) => r.id)],
        )
  const declaredOtherById = new Map(otherRows.map((r) => [r.id, r.declared_other]))
  const sourcers = await sourcersByApplication(rows.map((r) => r.id))

  return rows.map((r) => {
    return {
      id: r.id,
      businessName: r.business_name,
      email: r.email,
      whatsapp: r.whatsapp,
      address: r.address,
      status: r.status,
      nextStep: r.next_step,
      followUpDate: r.follow_up_date,
      declaredServices: r.declared_services,
      howFound: r.how_found,
      declaredOther: declaredOtherById.get(r.id) ?? false,
      createdAt: r.created_at,
      alreadyPublished: r.already_published,
      resolved: summarize(r.declared_services, expanded),
      sourcer: sourcers.get(r.id) ?? null,
    }
  })
}

// ── Detalle ──────────────────────────────────────────────────────────────────

interface DetailRow extends QueueRow {
  logo_url: string | null
  brand_specialized: boolean
  declared_brands: Array<string>
  declared_fuel_types: Array<string>
  vehicle_types: Array<string>
  service_other: string | null
  how_found_other: string | null
  contact_channel: string | null
  whatsapp_message: string | null
  first_contacted_at: string | null
  agreement_type: string | null
  agreement_detail: string | null
  internal_notes: string | null
  review_note: string | null
  reviewed_at: string | null
  partner_id: string | null
  partner_name: string | null
  partner_coverage_zone: string | null
  partner_service_count: number | null
  suggested_coverage_zone: string | null
  partner_status: string | null
}

/**
 * ¿La base tiene `partner_applications.submitted_by_user_id` (0149 del
 * backend)? Se pregunta a `information_schema` en vez de leerla a ciegas: en
 * una base sin la 0149 el SELECT explotaría al planificarse y la ficha de la
 * solicitud daría un 500. Se cachea sólo el `true` — una base que migra en
 * caliente empieza a mostrarlo sin reiniciar el proceso.
 */
let submittedByColumnSeen = false
async function submittedByAvailable(): Promise<boolean> {
  if (submittedByColumnSeen) return true
  const row = await sqlOne<{ ok: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'partner_applications'
          AND column_name = 'submitted_by_user_id'
     ) AS ok`,
  )
  submittedByColumnSeen = row?.ok === true
  return submittedByColumnSeen
}

/** Quién registró la solicitud logueado (0149). `LEFT JOIN`: la cuenta pudo borrarse. */
async function findSubmittedBy(
  applicationId: string,
): Promise<{ userId: string; email: string | null } | null> {
  if (!(await submittedByAvailable())) return null
  const row = await sqlOne<{ user_id: string | null; email: string | null }>(
    `SELECT a.submitted_by_user_id AS user_id, u.email
       FROM partner_applications a
       LEFT JOIN users u ON u.id = a.submitted_by_user_id
      WHERE a.id = $1`,
    [applicationId],
  )
  return row?.user_id ? { userId: row.user_id, email: row.email } : null
}

export async function findApplication(
  id: string,
  opts: { signal?: AbortSignal } = {},
): Promise<ApplicationDetail | null> {
  void opts.signal

  const row = await sqlOne<DetailRow>(
    `SELECT a.id, a.business_name, a.email, a.whatsapp, a.address, a.status,
            a.next_step, a.follow_up_date, a.declared_services, a.how_found,
            a.created_at,
            a.raw_submission->>'logoUrl' AS logo_url,
            a.brand_specialized, a.declared_brands, a.declared_fuel_types,
            a.vehicle_types, a.service_other, a.how_found_other, a.contact_channel,
            a.whatsapp_message,
            a.first_contacted_at, a.agreement_type, a.agreement_detail,
            a.internal_notes, a.review_note, a.reviewed_at,
            (p.id IS NOT NULL)                       AS already_published,
            p.id                                     AS partner_id,
            p.name                                   AS partner_name,
            p.coverage_zone                          AS partner_coverage_zone,
            p.status::text                           AS partner_status,
            (SELECT count(*)::int FROM partner_services ps
              WHERE ps.partner_id = p.id)            AS partner_service_count,
            -- La planilla vieja traía la zona escrita; el formulario nuevo,
            -- localidad y provincia. Sólo para precargar el campo.
            coalesce(
              nullif(btrim(a.raw_submission->>'Zona de cobertura'), ''),
              nullif(concat_ws(', ',
                nullif(btrim(a.raw_submission->>'locality'), ''),
                nullif(btrim(a.raw_submission->>'province'), '')), '')
            )                                        AS suggested_coverage_zone
       FROM partner_applications a
       LEFT JOIN partners p ON p.application_id = a.id
      WHERE a.id = $1`,
    [id],
  )

  if (!row) return null

  const [resolved, submittedBy, slugs, sourcers] = await Promise.all([
    resolveDeclared(row.declared_services),
    findSubmittedBy(row.id),
    currentPartnerSlugs(row.partner_id ? [row.partner_id] : []),
    sourcersByApplication([row.id]),
  ])

  return {
    id: row.id,
    businessName: row.business_name,
    email: row.email,
    whatsapp: row.whatsapp,
    address: row.address,
    status: row.status,
    nextStep: row.next_step,
    followUpDate: row.follow_up_date,
    declaredServices: row.declared_services,
    howFound: row.how_found,
    declaredOther: Boolean(row.service_other?.trim()) || Boolean(row.how_found_other?.trim()),
    createdAt: row.created_at,
    alreadyPublished: row.already_published,
    resolved,
    sourcer: sourcers.get(row.id) ?? null,
    logoUrl: applicationLogoUrl(row.logo_url),
    brandSpecialized: row.brand_specialized,
    declaredBrands: row.declared_brands,
    declaredFuelTypes: row.declared_fuel_types,
    vehicleTypes: row.vehicle_types,
    serviceOther: row.service_other,
    howFoundOther: row.how_found_other,
    contactChannel: row.contact_channel,
    whatsappMessage: row.whatsapp_message,
    firstContactedAt: row.first_contacted_at,
    agreementType: row.agreement_type,
    agreementDetail: row.agreement_detail,
    internalNotes: row.internal_notes,
    reviewNote: row.review_note,
    reviewedAt: row.reviewed_at,
    partner: row.partner_id
      ? {
          id: row.partner_id,
          name: row.partner_name ?? '',
          coverageZone: row.partner_coverage_zone ?? '',
          serviceCount: row.partner_service_count ?? 0,
          status: row.partner_status ?? 'active',
          publicSlug: slugs.get(row.partner_id) ?? null,
        }
      : null,
    submittedBy,
    suggestedCoverageZone: row.suggested_coverage_zone?.slice(0, 200) ?? null,
  }
}

// ── Consultas 4, 5 y 6: salud del pipeline ───────────────────────────────────

/**
 * Los tres chequeos que el runbook deja como "acordate de correr esto".
 *
 * Acá son un indicador permanente, que es la diferencia entre un panel y una
 * carpeta de SQL.
 */
export async function pipelineHealth(
  opts: { signal?: AbortSignal } = {},
): Promise<PipelineHealth> {
  void opts.signal

  const row = await sqlOne<{
    stuck: number
    invisible: number
  }>(
    `SELECT
       (SELECT count(*)::int
          FROM partner_applications a
         WHERE a.status = 'verbal_agreement'
           AND NOT EXISTS (SELECT 1 FROM partners p WHERE p.application_id = a.id)
       ) AS stuck,
       (SELECT count(*)::int
          FROM partners p
         WHERE NOT EXISTS (SELECT 1 FROM partner_services ps WHERE ps.partner_id = p.id)
       ) AS invisible`,
  )

  /**
   * Solicitudes pendientes que HOY producirían un partner invisible.
   *
   * Cubre dos casos, y el segundo es el que la consulta 4 del runbook no ve:
   *  - declaró slugs que no resuelven a ningún servicio activo (labels viejos,
   *    familias o servicios de baja)
   *  - no declaró nada: `unnest('{}')` da cero filas, así que nunca aparece en
   *    la consulta 4, pero igual termina invisible.
   *
   * Misma regla que `expandDeclaredSlugs` y que el backend al aprobar: slug de
   * servicio activo O de familia activa. Hasta el 2026-11-05 miraba sólo
   * familias, y contaba como "invisible" a toda solicitud que declaró rubros.
   */
  const wouldBeInvisible = await sqlOne<{ n: number }>(
    `SELECT count(*)::int AS n
       FROM partner_applications a
      WHERE NOT EXISTS (SELECT 1 FROM partners p WHERE p.application_id = a.id)
        AND a.status <> 'discarded'
        AND NOT EXISTS (
          SELECT 1
            FROM unnest(a.declared_services) AS decl(slug)
            JOIN service_categories sc ON sc.active
            JOIN services s ON s.category_id = sc.id AND s.active
           WHERE s.slug = decl.slug OR sc.slug = decl.slug
        )`,
  )

  return {
    stuckApplications: row?.stuck ?? 0,
    invisiblePartners: row?.invisible ?? 0,
    wouldBeInvisible: wouldBeInvisible?.n ?? 0,
  }
}

// ── Aprobar: el backend (0149/0150) ──────────────────────────────────────────

/**
 * Aprueba una solicitud. Desde el 2026-11-05 la hace el BACKEND:
 * `POST /admin/partner-applications/:id/approval` (`approvePartnerApplicationInBackend`
 * en `~/server/backend`). En una transacción suya pasa la solicitud a
 * `verbal_agreement`, crea el partner, le carga los rubros y copia la
 * coordenada; después del commit asigna el dueño. Re-aprobar es idempotente.
 *
 * Lo que se SACÓ de acá, porque ahora lo hace el backend: la llamada a
 * `approve_partner_application()`, el `INSERT INTO partner_services` y la
 * copia de `raw_submission->latitude/longitude` por `ops.set_partner_location`.
 * Si alguno vuelve a aparecer acá, hay dos escritores para lo mismo.
 *
 * Lo que QUEDA en el panel:
 *
 *  - **Paso 0**: lo tipeado en el editor y sin guardar, por
 *    `ops.update_partner_application` (010) con nota «Guardado al aprobar».
 *    Va ANTES porque el backend copia la solicitud al partner. Ya NO es la
 *    misma transacción que la aprobación (son dos sistemas): si el backend
 *    falla, la edición queda guardada — `readableApprovalError` lo dice.
 *  - **El conteo de rubros**, por SQL después de la llamada. `servicesLoaded`
 *    del backend son las filas insertadas por ESTA llamada (0 en un
 *    reintento); "invisible" se decide con `totalServices`.
 *  - **El email del dueño**, por SQL sobre `ownerUserId`.
 */
export async function approveApplication(
  applicationId: string,
  reviewerId: string,
  coverageZone: string,
  edits?: ApplicationEdits,
): Promise<ApprovalResult> {
  if (edits) {
    await sql(
      `SELECT ops.update_partner_application($1::uuid, $2::uuid, $3::jsonb, $4)`,
      [applicationId, reviewerId, applicationPatchJson(edits), 'Guardado al aprobar'],
    )
  }

  const raw = await approvePartnerApplicationInBackend({ applicationId, coverageZone })
  const parsed = backendApprovalSchema.safeParse(raw)
  if (!parsed.success) throw new Error(APPROVAL_BAD_RESPONSE)
  const res = parsed.data

  const after = await sqlOne<{ total: number; owner_email: string | null }>(
    `SELECT (SELECT count(*)::int FROM partner_services WHERE partner_id = $1::uuid) AS total,
            (SELECT email FROM users WHERE id = $2::uuid)                          AS owner_email`,
    [res.partnerId, res.ownerUserId],
  )

  return {
    partnerId: res.partnerId,
    alreadyApproved: res.alreadyApproved,
    servicesLoaded: res.servicesLoaded,
    totalServices: after?.total ?? 0,
    locationCopied: res.locationCopied,
    ownerGrant: res.ownerGrant,
    ownerUserId: res.ownerUserId,
    ownerEmail: after?.owner_email ?? null,
  }
}

/**
 * Mueve la solicitud por el embudo.
 *
 * `ManualStatus` excluye `verbal_agreement` a nivel de tipo, y la guarda de
 * abajo lo vuelve a chequear en runtime: el tipo protege a quien escribe código,
 * no a un payload que llega por HTTP.
 */
export async function updateApplicationStatus(
  applicationId: string,
  status: ManualStatus,
): Promise<void> {
  if ((status as ApplicationStatus) === 'verbal_agreement') {
    throw new Error('MANUAL_VERBAL_AGREEMENT_FORBIDDEN')
  }

  await sql(
    `UPDATE partner_applications
        SET status = $2::partner_application_status,
            updated_at = now()
      WHERE id = $1`,
    [applicationId, status],
  )
}

/**
 * Editar los campos del formulario de una solicitud — migración 010.
 *
 * ── POR QUÉ VÍA STORED PROCEDURE Y NO UN UPDATE ACÁ ─────────────────────────
 *
 * `updateApplicationStatus` de arriba es un UPDATE directo, y esta función NO lo
 * es, a propósito. El status es un movimiento de una sola columna por un embudo;
 * esto reescribe todo el formulario del taller —contacto, lo que declaró, notas
 * internas— y eso necesita auditoría. `ops.update_partner_application` graba
 * `before`/`after` completos en `ops.action_log` DENTRO de su transacción. Un
 * UPDATE acá más un INSERT de log serían separables, y el modo de falla es el
 * peor: el cambio queda y el registro de quién lo hizo no.
 *
 * El `actorId` llega de la sesión (ver `src/fn/partners.ts`), nunca del payload.
 *
 * `p_patch` es un jsonb con TODAS las claves editables en snake_case
 * (`APPLICATION_PATCH_KEYS` hace la traducción camelCase → snake_case, explícita
 * — una clave mal mapeada es un campo que no se guarda en silencio). Se manda
 * con `JSON.stringify` explícito, mismo cuidado que `setPartnerLinks`: `pg`
 * serializaría un objeto de JS a algo que `jsonb` no reconoce.
 *
 * Devuelve el `ApplicationDetail` fresco —re-consultado con `findApplication`—
 * porque la UI necesita `resolved` recalculado sobre los `declared_services`
 * nuevos, y eso el SP no lo da.
 */
/** Campos del editor → el `p_patch` (snake_case, JSON explícito) del SP de la 010. */
function applicationPatchJson(fields: ApplicationEdits): string {
  const patch: Record<string, unknown> = {}
  for (const [camel, snake] of Object.entries(APPLICATION_PATCH_KEYS)) {
    patch[snake] = (fields as Record<string, unknown>)[camel]
  }
  return JSON.stringify(patch)
}

export async function updatePartnerApplication(
  input: EditApplicationInput,
  actorId: string,
): Promise<ApplicationDetail> {
  const { applicationId, ...fields } = input

  const row = await sqlOne<{ id: string }>(
    `SELECT (ops.update_partner_application($1::uuid, $2::uuid, $3::jsonb, $4))->>'id' AS id`,
    [applicationId, actorId, applicationPatchJson(fields), null],
  )
  if (!row) throw new Error(`APPLICATION_NOT_FOUND:${applicationId}`)

  const fresh = await findApplication(applicationId)
  if (!fresh) throw new Error(`APPLICATION_NOT_FOUND:${applicationId}`)
  return fresh
}

/**
 * Consulta 5: destraba solicitudes marcadas a mano.
 *
 * El `NOT EXISTS` no es decorativo — sin él le devolvés el estado a partners YA
 * publicados, y al re-aprobarlos los duplicás.
 */
export async function unstickApplication(applicationId: string): Promise<boolean> {
  const rows = await sql<{ id: string }>(
    `UPDATE partner_applications
        SET status = 'in_conversation', updated_at = now()
      WHERE id = $1
        AND status = 'verbal_agreement'
        AND NOT EXISTS (
          SELECT 1 FROM partners p WHERE p.application_id = partner_applications.id
        )
      RETURNING id`,
    [applicationId],
  )
  return rows.length > 0
}

// ── Consulta 7: qué rubros tiene cada partner ────────────────────────────────

interface PartnerRow {
  id: string
  name: string
  status: string
  coverage_zone: string
  service_count: number
  category_count: number
  categories: Array<{ slug: string; name: string; position: number }>
  invisible: boolean
  tier: string
  latitude: string | number | null
  longitude: string | number | null
  created_at: Date
  vehicle_types: Array<string> | null
  rating_sum: number | null
  rating_count: number | null
}

/**
 * Mapa cerrado `PartnerListSortKey → columna del SELECT interno`. Seguro de
 * interpolar en el `ORDER BY` porque los tipos obligan a cubrir cada clave —
 * mismo patrón que `SORT_COLUMNS` de `users.repo.ts` / `notifications.repo.ts`.
 * El desempate por `name` va SIEMPRE al final: es lo que preserva el orden
 * histórico "invisibles primero, después alfabético" cuando `sort = services`.
 */
const PARTNER_SORT_COLUMNS: Record<PartnerListSortKey, string> = {
  services: 'service_count',
  categories: 'category_count',
  name: 'name',
  zone: 'coverage_zone',
  status: 'status',
  // Con el redondeo de lo que se muestra; sin reseñas es NULL y va al final.
  rating: 'round(rating_sum::numeric / nullif(rating_count, 0), 1)',
  reviews: 'nullif(rating_count, 0)',
}

/**
 * Consulta 7 del runbook, ampliada: qué rubros (categorías) y cuántos servicios
 * tiene cada partner, filtrable y ordenable por esas columnas.
 *
 * Va envuelta en `select * from (...) t` —igual que `listUsers` y `listChats`—
 * porque `category_count`, `categories` y el flag `invisible` son agregados o
 * subconsultas que el `where`/`order by` del nivel de afuera necesita ver como
 * alias. `q` es la excepción: busca sobre `p.name`, columna cruda, así que acota
 * el barrido en el `where` interno.
 *
 * `invisible` se define como `NOT EXISTS (partner_services)` — SIN filtro de
 * `services.active` — para que coincida exacto con `pipelineHealth.invisible` y
 * con la card de Inicio. Los chips de rubro sí filtran por `s.active`, que es lo
 * que la app usa.
 *
 * ── Multiselect desde el 2026-09-17 ─────────────────────────────────────────
 *
 * `partnerStatuses` / `partnerCategories` / `partnerServices` / `partnerZones`
 * son arrays. **Array vacío = sin filtro, nunca "cero resultados"** — cada
 * condición es `cardinality($n::text[]) = 0 OR …`. Dentro de un grupo la
 * semántica es O (`= any(...)`, o un `EXISTS` sobre `unnest` para la zona, que
 * necesita CONTENCIÓN y no igualdad); entre grupos es Y. Los paréntesis los
 * pone el código y son fijos — no hay riesgo de que un operador arme un `OR`
 * mal puesto, a diferencia del armador de audiencias de `/notificaciones`.
 */
export async function listPartners(
  search: PartnerSearch,
  opts: { signal?: AbortSignal } = {},
): Promise<Array<PartnerListItem>> {
  void opts.signal

  const orderBy = PARTNER_SORT_COLUMNS[search.sort]
  const ratingColumns = partnerRatingColumns('p.id', await partnerReviewsAvailable())

  const rows = await sql<PartnerRow>(
    `SELECT * FROM (
       SELECT p.id,
              p.name,
              p.status::text AS status,
              p.coverage_zone,
              p.tier::text AS tier,
              p.latitude,
              p.longitude,
              p.created_at,
              count(DISTINCT ps.service_id)::int AS service_count,
              count(DISTINCT sc.id)::int AS category_count,
              coalesce(
                jsonb_agg(DISTINCT jsonb_build_object(
                  'slug', sc.slug, 'name', sc.name, 'position', sc."position"))
                  FILTER (WHERE sc.id IS NOT NULL),
                '[]'::jsonb) AS categories,
              NOT EXISTS (
                SELECT 1 FROM partner_services x WHERE x.partner_id = p.id
              ) AS invisible,
              -- Tipos de vehículo de la solicitud de alta (sin solicitud = NULL).
              (SELECT a.vehicle_types FROM partner_applications a WHERE a.id = p.application_id) AS vehicle_types,
              ${ratingColumns}
         FROM partners p
         LEFT JOIN partner_services ps ON ps.partner_id = p.id
         LEFT JOIN services s ON s.id = ps.service_id AND s.active
         LEFT JOIN service_categories sc ON sc.id = s.category_id AND sc.active
        WHERE ($1::text IS NULL OR p.name ILIKE '%' || $1 || '%')
        GROUP BY p.id
     ) t
      WHERE (NOT $2::boolean OR t.invisible)
        AND (cardinality($3::text[]) = 0 OR t.status = any($3))
        AND (cardinality($4::text[]) = 0 OR EXISTS (
              SELECT 1
                FROM partner_services ps2
                JOIN services s2 ON s2.id = ps2.service_id AND s2.active
                JOIN service_categories sc2 ON sc2.id = s2.category_id
               WHERE ps2.partner_id = t.id AND sc2.slug = any($4)))
        AND (cardinality($5::text[]) = 0 OR EXISTS (
              SELECT 1
                FROM partner_services ps3
                JOIN services s3 ON s3.id = ps3.service_id
               WHERE ps3.partner_id = t.id AND s3.slug = any($5)))
        AND (cardinality($6::text[]) = 0 OR EXISTS (
              SELECT 1 FROM unnest($6::text[]) AS z
               WHERE t.coverage_zone ILIKE '%' || z || '%'))
        -- Mismo corte que normalizeDeclaredKinds (~/lib/vehicle-body).
        AND (cardinality($7::text[]) = 0 OR EXISTS (
              SELECT 1 FROM unnest($7::text[]) AS k
               WHERE (k = 'sin_dato' AND coalesce(cardinality(t.vehicle_types), 0) = 0)
                  OR EXISTS (
                       SELECT 1 FROM unnest(t.vehicle_types) AS v
                        WHERE (k = 'motos' AND v ILIKE '%moto%')
                           OR (k = 'pickups' AND v NOT ILIKE '%moto%' AND (v ILIKE '%pick%' OR v ILIKE '%camioneta%'))
                           OR (k = 'suvs' AND v NOT ILIKE '%moto%' AND v ILIKE '%suv%')
                           OR (k = 'autos' AND v NOT ILIKE '%moto%' AND v ILIKE '%auto%'))))
      ORDER BY ${orderBy} ${search.dir} NULLS LAST, t.name ASC`,
    [
      search.q ?? null,
      search.onlyInvisible,
      search.partnerStatuses,
      search.partnerCategories,
      search.partnerServices,
      search.partnerZones,
      search.partnerVehicleTypes,
    ],
  )

  const slugs = await currentPartnerSlugs(rows.map((r) => r.id))

  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    status: r.status,
    coverageZone: r.coverage_zone,
    serviceCount: r.service_count,
    categoryCount: r.category_count,
    categories: [...r.categories]
      .sort((a, b) => a.position - b.position)
      .map(({ slug, name }) => ({ slug, name })),
    invisible: r.invisible,
    tier: r.tier,
    // El par va junto o no va: `set_partner_location` (007) rechaza uno incompleto.
    location:
      r.latitude === null || r.longitude === null ? null : { lat: Number(r.latitude), lng: Number(r.longitude) },
    publicSlug: slugs.get(r.id) ?? null,
    createdAt: new Date(r.created_at).toISOString(),
    vehicleTypes: r.vehicle_types ?? [],
    rating: partnerRating(r.rating_sum, r.rating_count),
  }))
}

/**
 * El slug VIGENTE del perfil público de cada partner pedido.
 *
 * `partner_slugs` es del BACKEND (drizzle 0107): una base que no la migró no la
 * tiene, y nombrarla sin que exista explota al planificarse — por eso el
 * `to_regclass` antes, mismo guard que `quote-responses.repo.ts`. Consulta
 * aparte y no columna del SELECT de `listPartners`, para no condicionar esa
 * sentencia entera al guard. El índice único parcial
 * `idx_partner_slugs_current_unique` garantiza a lo sumo una fila por partner.
 */
async function currentPartnerSlugs(partnerIds: ReadonlyArray<string>): Promise<Map<string, string>> {
  if (partnerIds.length === 0) return new Map()
  const guard = await sqlOne<{ ok: boolean }>(`select to_regclass('public.partner_slugs') is not null as ok`)
  if (guard?.ok !== true) return new Map()
  const rows = await sql<{ partner_id: string; slug: string }>(
    `select ps.partner_id, ps.slug from partner_slugs ps where ps.is_current and ps.partner_id = any($1::uuid[])`,
    [partnerIds],
  )
  return new Map(rows.map((r) => [r.partner_id, r.slug]))
}

/**
 * Las zonas que hoy declaran los partners, para los chips del filtro.
 *
 * `select distinct` sobre la base, no una lista a mano — mismo patrón que
 * `listDistinctChatModels` (`chats.md`), `listFineJurisdictions` (`leads.md`) y
 * `listNotificationFacets` (`notifications.md`). Una zona nueva aparece sola.
 *
 * **No se normaliza a zonas canónicas.** Es la decisión que ya tomó
 * `.claude/rules/partners-coverage.md` para el tablero de cobertura, y este
 * filtro la hereda: 30 valores para 46 partners es una lista larga pero
 * honesta, y un mapeo `"Pacheco" → "Zona Norte"` a mano reintroduciría
 * exactamente lo que se decidió no hacer.
 */
export async function listPartnerZones(
  opts: { signal?: AbortSignal } = {},
): Promise<Array<string>> {
  void opts.signal

  const rows = await sql<{ zone: string }>(
    `SELECT DISTINCT btrim(coverage_zone) AS zone
       FROM partners
      WHERE btrim(coalesce(coverage_zone, '')) <> ''
      ORDER BY 1`,
  )
  return rows.map((r) => r.zone)
}

/**
 * Los partners ACTIVOS, para el selector de taller al cargar un presupuesto
 * (`.claude/rules/leads.md`, sección Presupuestos).
 *
 * Sólo `active`, y acá sí es lo correcto aunque `ops.add_quote_request_proposal`
 * acepte un partner pausado: el SP valida REPRESENTABILIDAD (que la fila
 * exista) y este selector es una decisión de producto sobre qué ofrecer. Un
 * presupuesto viejo de un taller que después se pausó se sigue leyendo y
 * editando bien — el `LEFT JOIN` de `quote-responses.repo.ts` trae su nombre y
 * su estado igual, y la ficha avisa. Lo que no se ofrece es EMPEZAR a derivarle
 * trabajo nuevo.
 *
 * El orden es el mismo del marketplace (`idx_partners_active_tier_name`):
 * aliados primero, después alfabético.
 */
export async function listPartnerOptions(
  opts: { signal?: AbortSignal } = {},
): Promise<Array<PartnerOption>> {
  void opts.signal

  const rows = await sql<{ id: string; name: string; coverage_zone: string; tier: string; has_whatsapp: boolean }>(
    `SELECT p.id, p.name, btrim(coalesce(p.coverage_zone, '')) AS coverage_zone, p.tier::text AS tier,
            coalesce(btrim(p.whatsapp), '') <> '' AS has_whatsapp
       FROM partners p
      WHERE p.status = 'active'
      ORDER BY (p.tier = 'founding') DESC, p.name ASC`,
  )
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    coverageZone: r.coverage_zone,
    tier: r.tier,
    hasWhatsapp: r.has_whatsapp === true,
  }))
}

// ── Tablero de cobertura ────────────────────────────────────────────────────

/**
 * El cruce cobertura × zona para `/partners/cobertura`.
 *
 * Son tres consultas y no una porque contestan cosas de grano distinto (la
 * lista de categorías, la matriz, los totales por zona) y unirlas en un
 * `GROUPING SETS` haría el mapper ilegible para 40 partners. El `now()` no
 * entra en juego acá —no hay nada derivado del reloj— así que no hace falta el
 * snapshot único que sí exige `ops.repo.ts`.
 *
 * `coverage_zone` es texto crudo (ver `~/lib/partners-coverage`). La única
 * normalización es `btrim` + fallback a "Sin zona".
 *
 * Como cada partner tiene UNA sola `coverage_zone`, `categoryTotals` se arma
 * sumando las celdas a lo ancho: un partner nunca aparece en dos filas.
 */
export async function partnerCoverageBoard(
  opts: { signal?: AbortSignal } = {},
): Promise<PartnerCoverageBoard> {
  void opts.signal

  const ZONE = `coalesce(nullif(btrim(p.coverage_zone), ''), 'Sin zona')`

  const [categoryRows, matrixRows, zoneRows, totalRow] = await Promise.all([
    sql<{ slug: string; name: string; position: number }>(
      `SELECT sc.slug, sc.name, sc."position"
         FROM service_categories sc
        WHERE sc.active
          AND EXISTS (SELECT 1 FROM services s
                       WHERE s.category_id = sc.id AND s.active)
        ORDER BY sc."position", sc.name`,
    ),
    sql<{ zone: string; category_slug: string; partners: number }>(
      `SELECT ${ZONE} AS zone,
              sc.slug AS category_slug,
              count(DISTINCT p.id)::int AS partners
         FROM partners p
         JOIN partner_services ps ON ps.partner_id = p.id
         JOIN services s ON s.id = ps.service_id AND s.active
         JOIN service_categories sc ON sc.id = s.category_id AND sc.active
        WHERE p.status = 'active'
        GROUP BY 1, 2`,
    ),
    sql<{ zone: string; total: number; invisible: number }>(
      `SELECT ${ZONE} AS zone,
              count(*)::int AS total,
              count(*) FILTER (
                WHERE NOT EXISTS (
                  SELECT 1 FROM partner_services ps WHERE ps.partner_id = p.id
                )
              )::int AS invisible
         FROM partners p
        WHERE p.status = 'active'
        GROUP BY 1`,
    ),
    sqlOne<{ n: number }>(
      `SELECT count(*)::int AS n FROM partners WHERE status = 'active'`,
    ),
  ])

  const categories: Array<CoverageCategory> = categoryRows.map((r) => ({
    slug: r.slug,
    name: r.name,
    position: r.position,
  }))

  const cellByZone = new Map<string, Record<string, number>>()
  for (const m of matrixRows) {
    const byCat = cellByZone.get(m.zone) ?? {}
    byCat[m.category_slug] = m.partners
    cellByZone.set(m.zone, byCat)
  }

  const zones = zoneRows
    .map((z) => ({
      zone: z.zone,
      partnersTotal: z.total,
      invisible: z.invisible,
      byCategory: cellByZone.get(z.zone) ?? {},
    }))
    .sort((a, b) => b.partnersTotal - a.partnersTotal || a.zone.localeCompare(b.zone, 'es'))

  const categoryTotals: Record<string, number> = {}
  for (const cat of categories) {
    categoryTotals[cat.slug] = zones.reduce(
      (acc, z) => acc + (z.byCategory[cat.slug] ?? 0),
      0,
    )
  }

  return {
    categories,
    zones,
    categoryTotals,
    emptyCategories: categories.filter((c) => (categoryTotals[c.slug] ?? 0) === 0),
    totalActivePartners: totalRow?.n ?? 0,
  }
}

// ── El catálogo completo ─────────────────────────────────────────────────────

interface CatalogRow {
  family_slug: string
  family_name: string
  id: string
  slug: string
  name: string
}

/**
 * Las 16 familias con sus 79 rubros, en el orden del catálogo.
 *
 * Se trae entero y no filtrado: el editor tiene que poder agregar CUALQUIER
 * rubro, no solo los de las familias que el taller declaró. Ese es justamente
 * el caso de la consulta 8 — resolver lo que la carga automática no pudo.
 */
export async function loadCatalog(): Promise<Array<ServiceFamily>> {
  const rows = await sql<CatalogRow>(
    `SELECT sc.slug AS family_slug, sc.name AS family_name,
            s.id, s.slug, s.name
       FROM services s
       JOIN service_categories sc ON sc.id = s.category_id
      WHERE s.active AND sc.active
      ORDER BY sc.position, s.position`,
  )

  const families = new Map<string, ServiceFamily>()
  for (const r of rows) {
    const family =
      families.get(r.family_slug) ??
      { slug: r.family_slug, name: r.family_name, services: [] }
    family.services.push({ id: r.id, slug: r.slug, name: r.name })
    families.set(r.family_slug, family)
  }
  return [...families.values()]
}

export async function getPartnerServices(
  partnerId: string,
  opts: { signal?: AbortSignal } = {},
): Promise<PartnerServicesView | null> {
  void opts.signal

  const partner = await sqlOne<{
    id: string
    name: string
    status: string
    tier: string
    coverage_zone: string
    description: string | null
    application_id: string | null
    declared_services: Array<string> | null
    application_service_other: string | null
    application_declared_brands: Array<string> | null
    application_declared_fuel_types: Array<string> | null
    application_vehicle_types: Array<string> | null
    application_brand_specialized: boolean | null
    application_how_found: string | null
    application_how_found_other: string | null
    application_created_at: Date | null
    application_raw: Record<string, unknown> | null
    whatsapp: string | null
    email: string | null
    redirect_link: string | null
    hours: string | null
    address: string | null
    latitude: number | null
    longitude: number | null
    links: Array<PartnerLink> | null
    name_collisions: number | string
    logo_url: string | null
    application_logo_url: string | null
    modality: string | null
    whatsapp_message: string | null
    whatsapp_opted_out_at: string | null
    ficha_029: boolean
  }>(
    /**
     * Los links vienen por SUBCONSULTA, no por `LEFT JOIN` + `group by`.
     *
     * Con un join, cada fila de `partner_links` multiplicaría la fila del
     * partner y habría que agrupar por sus quince columnas. Es el fan-out, y su
     * modo de falla es el de siempre acá: no rompe, devuelve un número más
     * grande. Mismo criterio que las subconsultas escalares de `fleetMetrics`
     * en `vehicles.repo.ts`.
     *
     * El `order by` no es cosmético: sin él Postgres puede devolver los links
     * en cualquier orden entre dos requests, y la lista de "otros" del
     * formulario se reordenaría sola mientras alguien la está editando.
     */
    `SELECT p.id, p.name, p.status::text AS status, p.tier::text AS tier,
            p.coverage_zone, p.description, p.application_id, a.declared_services,
            a.service_other AS application_service_other,
            a.declared_brands AS application_declared_brands,
            a.declared_fuel_types AS application_declared_fuel_types,
            a.vehicle_types AS application_vehicle_types,
            a.brand_specialized AS application_brand_specialized,
            a.how_found AS application_how_found,
            a.how_found_other AS application_how_found_other,
            a.created_at AS application_created_at,
            a.raw_submission AS application_raw,
            p.whatsapp, p.email, p.redirect_link, p.hours, p.address,
            p.latitude, p.longitude,
            p.logo_url, a.raw_submission->>'logoUrl' AS application_logo_url,
            p.modality,
            -- Por to_jsonb y no por columna: el mensaje y la baja de WhatsApp
            -- son columnas más nuevas del backend, y en una base que no las
            -- tenga esto da NULL en vez de tirar la ficha entera.
            to_jsonb(p) ->> 'whatsapp_message' AS whatsapp_message,
            to_jsonb(p) ->> 'whatsapp_opted_out_at' AS whatsapp_opted_out_at,
            -- Migración 029: sin ella la ficha no ofrece modalidad ni mensaje.
            to_regprocedure('ops.set_partner_modality(uuid,uuid,text,text)') IS NOT NULL
              AS ficha_029,
            (SELECT coalesce(
                      jsonb_agg(jsonb_build_object('kind', l.kind::text, 'url', l.url)
                                ORDER BY l.kind::text, l.url),
                      '[]'::jsonb)
               FROM partner_links l
              WHERE l.partner_id = p.id) AS links,
            -- Otros partners con el MISMO nombre.
            --
            -- partners.name no tiene índice único, así que un duplicado es
            -- representable y ops.set_partner_profile no lo rechaza. Este
            -- contador es lo que permite avisar en la ficha.
            --
            -- Se normaliza con lower(btrim(...)) de los dos lados: "Taller
            -- Norte" y "taller norte " son el mismo taller para un usuario que
            -- lee la lista, y una comparación exacta no los vería.
            --
            -- (Comentario SQL y no JSDoc: esto vive ADENTRO del template
            -- literal, donde un backtick cierra el string. Ese fue el error.)
            (SELECT count(*)::int
               FROM partners o
              WHERE o.id <> p.id
                AND lower(btrim(o.name)) = lower(btrim(p.name))) AS name_collisions
       FROM partners p
       LEFT JOIN partner_applications a ON a.id = p.application_id
      WHERE p.id = $1`,
    [partnerId],
  )

  if (!partner) return null

  const [families, assigned, slugs] = await Promise.all([
    loadCatalog(),
    sql<{ service_id: string }>(
      `SELECT service_id FROM partner_services WHERE partner_id = $1`,
      [partnerId],
    ),
    currentPartnerSlugs([partnerId]),
  ])

  const declaredServices = partner.declared_services ?? []

  /**
   * Sugerencias para lo que la carga automática ignoró.
   *
   * Caso real que motivó esto: "Batata Taller" declaró `"Chapa y pintura"` —un
   * label del formulario viejo, con espacios y mayúsculas—, que no resuelve a
   * nada. Pero `chapa-y-pintura` SÍ existe como rubro, bajo "Carrocería y
   * cristales". El runbook te deja buscándolo a mano en la consulta 8; acá se
   * ofrece resuelto.
   *
   * ── El filtro es "no resolvió", no "no es familia" ──────────────────────────
   *
   * Decía `!familySlugs.has(slug)`, que alcanzaba cuando lo declarado eran
   * familias. Con rubros declarados ese filtro deja pasar TODO, y cada rubro
   * perfectamente cargado aparecería igual como una sugerencia pendiente de
   * confirmar — ruido sobre ruido, justo en la pantalla que existe para separar
   * lo que anduvo de lo que no.
   *
   * Ahora se sugiere solo sobre lo que la carga automática realmente ignoró, que
   * es lo mismo que `unknownSlugs`.
   *
   * Se sugiere, no se aplica solo: el operador confirma. Una coincidencia de
   * texto no es una decisión de negocio.
   */
  const allServices: Array<ServiceItem> = families.flatMap((f) => f.services)
  const unresolved = new Set(
    (await resolveDeclared(declaredServices)).unknownSlugs,
  )

  const suggestions = declaredServices
    .filter((slug) => unresolved.has(slug))
    .map((declaredSlug) => {
      const needle = normalizeForMatch(declaredSlug)
      const matches = allServices.filter(
        (s) =>
          normalizeForMatch(s.slug) === needle ||
          normalizeForMatch(s.name) === needle ||
          normalizeForMatch(s.name).includes(needle),
      )
      return { declaredSlug, matches }
    })
    .filter((s) => s.matches.length > 0)

  return {
    partner: {
      id: partner.id,
      name: partner.name,
      status: partner.status,
      tier: partner.tier,
      coverageZone: partner.coverage_zone,
      description: partner.description,
      applicationId: partner.application_id,
      declaredServices,
      applicationServiceOther: partner.application_service_other,
      applicationDeclaredBrands: partner.application_declared_brands ?? [],
      applicationDeclaredFuelTypes: partner.application_declared_fuel_types ?? [],
      applicationVehicleTypes: partner.application_vehicle_types ?? [],
      applicationBrandSpecialized: partner.application_brand_specialized,
      applicationHowFound: partner.application_how_found,
      applicationHowFoundOther: partner.application_how_found_other,
      applicationCreatedAt: partner.application_created_at ? new Date(partner.application_created_at).toISOString() : null,
      applicationExtras: applicationExtras(partner.application_raw),
      whatsapp: partner.whatsapp,
      email: partner.email,
      redirectLink: partner.redirect_link,
      hours: partner.hours,
      address: partner.address,
      // `double precision` sí llega como number desde `pg`; el cast defensivo
      // es por si alguien cambia la columna a `numeric`, que llegaría string.
      latitude: partner.latitude === null ? null : Number(partner.latitude),
      longitude: partner.longitude === null ? null : Number(partner.longitude),
      // `coalesce(..., '[]')` en el SQL garantiza el array; el `?? []` cubre el
      // caso de que alguien saque ese coalesce y no toque este archivo.
      links: partner.links ?? [],
      // `count(*)::int` ya viene como number desde `pg`; el cast es la red doble
      // que este repo usa en todos lados, por si el `::int` se cae del SQL.
      nameCollisions: Number(partner.name_collisions ?? 0),
      publicSlug: slugs.get(partner.id) ?? null,
      logoUrl: applicationLogoUrl(partner.logo_url),
      applicationLogoUrl: applicationLogoUrl(partner.application_logo_url),
      modality: partner.modality,
      whatsappMessage: partner.whatsapp_message,
      whatsappOptedOutAt: partner.whatsapp_opted_out_at,
      canEditModalityAndMessage: partner.ficha_029 === true,
    },
    families,
    assignedServiceIds: assigned.map((a) => a.service_id),
    suggestions,
  }
}

/**
 * Las claves de `raw_submission` que ya se muestran por columna, o que son
 * datos de contacto / internos: no se repiten en «Otros datos del formulario».
 * Comparación sin mayúsculas, espacios ni signos (la planilla vieja usaba
 * «WhatsApp/Tel.», «Contacto (persona)»…).
 */
const RAW_HIDDEN_KEYS = new Set(
  [
    'businessName', 'whatsapp', 'WhatsApp/Tel.', 'email', 'Email', 'address', 'Direccion', 'latitude', 'longitude',
    'logoUrl', 'logoKey', 'Logo', 'Contacto (persona)', 'declaredServices', 'declaredBrands', 'declaredFuelTypes',
    'vehicleTypes', 'serviceOther', 'howFound', 'howFoundOther', 'Servicio/rubro', 'Especializado en marcas',
    'Tipo de combustible', 'ID', 'Estado', 'Notas', 'Proximo paso', 'Fecha 1er contacto', 'Fecha seguimiento',
    'Tipo de acuerdo', 'Detalle del acuerdo', 'Canal de contacto', 'Founding partner', 'Proveedor',
  ].map((k) => k.toLowerCase().replace(/[^a-z0-9]/g, '')),
)

function applicationExtras(raw: Record<string, unknown> | null): Array<{ key: string; value: string }> {
  if (!raw || typeof raw !== 'object') return []
  const out: Array<{ key: string; value: string }> = []
  for (const [key, v] of Object.entries(raw)) {
    if (RAW_HIDDEN_KEYS.has(key.toLowerCase().replace(/[^a-z0-9]/g, ''))) continue
    const value = Array.isArray(v)
      ? v.map((x) => (typeof x === 'object' ? JSON.stringify(x) : String(x))).join(', ')
      : v !== null && typeof v === 'object'
        ? JSON.stringify(v)
        : v === null || v === undefined
          ? ''
          : typeof v === 'boolean'
            ? v ? 'sí' : 'no'
            : String(v)
    if (value.trim()) out.push({ key, value: value.length > 300 ? `${value.slice(0, 297)}…` : value })
  }
  return out.sort((a, b) => a.key.localeCompare(b.key))
}

// ── Consultas 7 y 8: editar los rubros ───────────────────────────────────────

export interface EditServicesResult {
  added: number
  removed: number
  total: number
}

/**
 * Agrega y saca rubros en una sola operación.
 *
 * Reemplaza dos cosas del runbook que allá son consultas sueltas:
 *  - Consulta 8, el INSERT manual, para lo que la carga automática no resolvió
 *    (declaró algo que no es familia activa, o no declaró nada).
 *  - El DELETE de la consulta 7, para corregir la SOBRE-DECLARACIÓN: la carga
 *    automática mete todos los rubros de cada familia declarada, así que un
 *    taller de service básico sale también bajo "rectificación de motores".
 *
 * Van juntos y en una transacción porque una corrección típica es las dos cosas
 * a la vez: sacar tres que no hace y agregar uno que sí. Aplicarlas por separado
 * deja al partner en un estado intermedio que nadie eligió.
 *
 * `ON CONFLICT DO NOTHING` en el insert: la PK es `(partner_id, service_id)`, y
 * reenviar un rubro que ya está no es un error del operador.
 */
export async function editPartnerServices(
  partnerId: string,
  add: ReadonlyArray<string>,
  remove: ReadonlyArray<string>,
): Promise<EditServicesResult> {
  return withTransaction(async (client) => {
    let added = 0
    let removed = 0

    if (remove.length > 0) {
      const res = await client.query(
        `DELETE FROM partner_services
          WHERE partner_id = $1 AND service_id = ANY($2::uuid[])`,
        [partnerId, remove],
      )
      removed = res.rowCount ?? 0
    }

    if (add.length > 0) {
      /**
       * El JOIN contra `services` no es decorativo: filtra ids inexistentes o
       * de rubros dados de baja antes de que la FK tire. Un id inválido en el
       * payload es un 0 en el contador, no un 500.
       */
      const res = await client.query(
        `INSERT INTO partner_services (partner_id, service_id)
         SELECT $1, s.id
           FROM services s
          WHERE s.id = ANY($2::uuid[]) AND s.active
         ON CONFLICT DO NOTHING`,
        [partnerId, add],
      )
      added = res.rowCount ?? 0
    }

    const total = await client.query<{ n: string }>(
      `SELECT count(*)::int AS n FROM partner_services WHERE partner_id = $1`,
      [partnerId],
    )

    return { added, removed, total: Number(total.rows[0]?.n ?? 0) }
  })
}

// ── Acciones sobre la ficha — migración 007 ──────────────────────────────────
//
// Las tres invocan un stored procedure de `ops` y no arman el UPDATE acá, y el
// motivo es la auditoría: `ops.set_partner_*` escribe la fila en
// `ops.action_log` DENTRO de la misma transacción implícita de la función. Un
// UPDATE desde este archivo más un INSERT de log serían dos sentencias que
// pueden separarse, y el modo de falla es el peor posible: el cambio queda y el
// registro de quién lo hizo no.
//
// El `actorId` llega SIEMPRE desde la sesión (ver `src/fn/partners.ts`). Este
// módulo no sabe leer sesiones y no debería aprender.
//
// El error de Postgres se propaga tal cual. Los SP tiran sentinelas legibles
// (`PARTNER_NOT_FOUND:`, `INCOMPLETE_COORDINATES`, `LEAD_ALREADY_OPEN`…) que la
// UI traduce, igual que ya hace con `UNAUTHENTICATED` y `FORBIDDEN` en
// `src/components/Fallbacks.tsx`.

/** El estado nuevo del partner, tal como lo devolvió el SP. */
export interface PartnerWriteResult {
  id: string
  name: string
  status: string
  whatsapp: string | null
  email: string | null
  redirectLink: string | null
  hours: string | null
  address: string | null
  latitude: number | null
  longitude: number | null
}

/** El `jsonb` que devuelven los tres SP es la fila entera de `partners`. */
interface PartnerJson {
  id: string
  name: string
  status: string
  whatsapp: string | null
  email: string | null
  redirect_link: string | null
  hours: string | null
  address: string | null
  latitude: number | null
  longitude: number | null
}

function toWriteResult(row: PartnerJson): PartnerWriteResult {
  return {
    id: row.id,
    name: row.name,
    status: row.status,
    whatsapp: row.whatsapp,
    email: row.email,
    redirectLink: row.redirect_link,
    hours: row.hours,
    address: row.address,
    latitude: row.latitude === null ? null : Number(row.latitude),
    longitude: row.longitude === null ? null : Number(row.longitude),
  }
}

export async function setPartnerStatus(
  input: { partnerId: string; status: string; note?: string },
  actorId: string,
  opts: { signal?: AbortSignal } = {},
): Promise<PartnerWriteResult> {
  void opts.signal

  const row = await sqlOne<{ p: PartnerJson }>(
    'SELECT ops.set_partner_status($1, $2, $3, $4) AS p',
    [input.partnerId, input.status, actorId, input.note ?? null],
  )
  if (!row) throw new Error(`PARTNER_NOT_FOUND:${input.partnerId}`)
  return toWriteResult(row.p)
}

export async function setPartnerLocation(
  input: { partnerId: string; latitude: number | null; longitude: number | null },
  actorId: string,
  opts: { signal?: AbortSignal } = {},
): Promise<PartnerWriteResult> {
  void opts.signal

  const row = await sqlOne<{ p: PartnerJson }>(
    'SELECT ops.set_partner_location($1, $2, $3, $4) AS p',
    [input.partnerId, input.latitude, input.longitude, actorId],
  )
  if (!row) throw new Error(`PARTNER_NOT_FOUND:${input.partnerId}`)
  return toWriteResult(row.p)
}

/**
 * Los cinco campos van SIEMPRE, como string.
 *
 * El SP interpreta `NULL` como "no toques este campo" y `''` como "borralo".
 * Mandar los cinco desde un formulario que los muestra los cinco significa que
 * lo que se ve en pantalla es exactamente lo que queda guardado — el modo de
 * parche parcial existe para otros llamadores, no para esta pantalla.
 */
export async function setPartnerContact(
  input: {
    partnerId: string
    whatsapp: string
    email: string
    redirectLink: string
    hours: string
    address: string
    /** Migración 029. Ausente = no tocar (y la llamada no nombra el parámetro). */
    whatsappMessage?: string
  },
  actorId: string,
  opts: { signal?: AbortSignal } = {},
): Promise<PartnerWriteResult> {
  void opts.signal

  const params: Array<string | null> = [
    input.partnerId,
    actorId,
    input.whatsapp,
    input.email,
    input.redirectLink,
    input.hours,
    input.address,
  ]
  // Sólo se nombra `p_whatsapp_message` si viene: una base sin la 029 no
  // conoce el parámetro, y nombrarlo ahí sería "function does not exist" para
  // el guardado de contacto entero, no sólo para el mensaje.
  const message =
    input.whatsappMessage === undefined
      ? ''
      : `,\n       p_whatsapp_message => $${params.push(input.whatsappMessage)}`

  const row = await sqlOne<{ p: PartnerJson }>(
    `SELECT ops.set_partner_contact(
       p_partner_id    => $1,
       p_actor_id      => $2,
       p_whatsapp      => $3,
       p_email         => $4,
       p_redirect_link => $5,
       p_hours         => $6,
       p_address       => $7${message}
     ) AS p`,
    params,
  )
  if (!row) throw new Error(`PARTNER_NOT_FOUND:${input.partnerId}`)
  return toWriteResult(row.p)
}

// ── Migración 029: modalidad de atención ─────────────────────────────────────

/**
 * Si atiende en su local, a domicilio, las dos, o a distancia. `''` borra.
 *
 * SP propio y no adentro del perfil: cambia a qué pedidos se lo ofrece (los
 * remotos van aparte en `PartnerCandidates`) y cómo lo ve la gente en su perfil
 * público. Guardar sin cambios no deja entrada en `ops.action_log`.
 */
export async function setPartnerModality(
  input: { partnerId: string; modality: string },
  actorId: string,
  opts: { signal?: AbortSignal } = {},
): Promise<PartnerWriteResult> {
  void opts.signal

  const row = await sqlOne<{ p: PartnerJson }>(
    `SELECT ops.set_partner_modality(
       p_partner_id => $1,
       p_actor_id   => $2,
       p_modality   => $3
     ) AS p`,
    [input.partnerId, actorId, input.modality],
  )
  if (!row) throw new Error(`PARTNER_NOT_FOUND:${input.partnerId}`)
  return toWriteResult(row.p)
}

// ── Migración 008: perfil y links ────────────────────────────────────────────

/**
 * Zona de cobertura, descripción y tier.
 *
 * Los tres van SIEMPRE, igual que los cinco de `setPartnerContact` y por el
 * mismo motivo: lo que el operador ve en pantalla es exactamente lo que queda
 * guardado. El SP sabe interpretar `NULL` como "no toques", pero esta pantalla
 * no usa ese modo — un formulario que manda parches parciales es imposible de
 * leer cuando algo sale mal.
 */
export async function setPartnerProfile(
  input: {
    partnerId: string
    name: string
    coverageZone: string
    description: string
    tier: string
  },
  actorId: string,
  opts: { signal?: AbortSignal } = {},
): Promise<PartnerWriteResult> {
  void opts.signal

  const row = await sqlOne<{ p: PartnerJson }>(
    /**
     * La llamada va por parámetros NOMBRADOS, y con la 009 eso pasó de ser
     * cómodo a ser el motivo por el que esa migración hace `DROP` + `CREATE` en
     * vez de un `CREATE OR REPLACE`: agregarle un parámetro a una función crea
     * una SOBRECARGA, y con las dos firmas vivas una llamada nombrada puede
     * matchear las dos. Postgres responde `function ... is not unique`, en
     * runtime y en el primer guardado de un operador.
     */
    `SELECT ops.set_partner_profile(
       p_partner_id    => $1,
       p_actor_id      => $2,
       p_name          => $3,
       p_coverage_zone => $4,
       p_description   => $5,
       p_tier          => $6
     ) AS p`,
    [
      input.partnerId,
      actorId,
      input.name,
      input.coverageZone,
      input.description,
      input.tier,
    ],
  )
  if (!row) throw new Error(`PARTNER_NOT_FOUND:${input.partnerId}`)
  return toWriteResult(row.p)
}

/**
 * El juego completo de links.
 *
 * Se manda como UN parámetro jsonb y no como N filas, porque el reemplazo tiene
 * que ser atómico: el SP borra lo que sobra y escribe lo que falta adentro de la
 * misma transacción. Partirlo en varias sentencias desde acá dejaría al partner
 * sin links si la segunda falla.
 *
 * `JSON.stringify` explícito: `pg` serializa un array de JS a un array de
 * Postgres (`{...}`), no a jsonb. Sin esto el SP recibe algo que
 * `jsonb_typeof` no reconoce como `'array'` y rebota con `LINKS_NOT_AN_ARRAY` —
 * un error correcto, disparado por la razón equivocada.
 */
export async function setPartnerLinks(
  input: { partnerId: string; links: Array<{ kind: string; url: string }> },
  actorId: string,
  opts: { signal?: AbortSignal } = {},
): Promise<Array<{ kind: string; url: string }>> {
  void opts.signal

  const row = await sqlOne<{ links: Array<{ kind: string; url: string }> | null }>(
    `SELECT ops.set_partner_links(
       p_partner_id => $1,
       p_actor_id   => $2,
       p_links      => $3::jsonb
     ) AS links`,
    [input.partnerId, actorId, JSON.stringify(input.links)],
  )
  if (!row) throw new Error(`PARTNER_NOT_FOUND:${input.partnerId}`)
  return row.links ?? []
}

// ── Derivación: candidatos para un pedido de presupuesto ────────────────────
//
// `.claude/plans/partners-derivacion.md`, Fase 2. Dado el rubro de un pedido y
// (si existe) su coordenada, qué partners activos lo cubren, ordenados por
// cercanía. Sólo LEE — no escribe `partners` ni `quote_requests`.

interface CandidateRow {
  id: string
  name: string
  coverage_zone: string
  tier: string
  modality: string | null
  hours: string | null
  whatsapp: string | null
  address: string | null
  matched_categories: Array<{ slug: string; name: string }>
  matched_services: Array<{ slug: string; name: string }>
  matched_category_count: number | string
  distance_km: string | number | null
  latitude: string | number | null
  longitude: string | number | null
  vehicle_types: Array<string> | null
}

/**
 * Haversine inline, sin extensión — `postgis`/`earthdistance` están
 * DISPONIBLES en el servidor pero no instaladas (verificado con
 * `pg_extension`), e instalarlas es DDL global que cae en `public`, del
 * backend. Con 46 partners la diferencia de performance es cero.
 *
 * `least(1, greatest(-1, …))` no es decorativo: el error de punto flotante
 * puede empujar el argumento de `acos` apenas arriba de 1.0 para dos puntos
 * casi idénticos, y `acos(1.0000000001)` es `NaN` en Postgres — un partner en
 * la misma esquina que el pedido saldría con distancia nula en vez de ~0.
 *
 * ── Multiselect desde la 016 ────────────────────────────────────────────────
 *
 * `categorySlugs` es un array: el candidato correcto es el que cubre el
 * MÁXIMO de rubros que el pedido pide, así que el orden principal pasa a ser
 * `matched_category_count DESC` — antes de la distancia, no después. Un
 * partner que cubre 2 de 2 rubros pedidos conviene más que uno más cercano
 * que sólo cubre 1, porque evita derivar a dos talleres distintos.
 *
 * Desde el 2026-10-03 la PANTALLA ordena por distancia por default (pedido
 * explícito) y deja "más rubros cubiertos" como segundo criterio a un click —
 * ese orden lo arma `<PartnerCandidates/>` en el cliente sobre esta misma
 * lista. Este `ORDER BY` queda como el orden estable de partida.
 *
 * Las coordenadas del partner viajan para el mapa del mismo componente. Son
 * del TALLER (dato público de un negocio), no de una persona.
 */
export async function listPartnerCandidates(
  input: ListPartnerCandidatesInput,
  opts: { signal?: AbortSignal } = {},
): Promise<Array<PartnerCandidate>> {
  void opts.signal

  const rows = await sql<CandidateRow>(
    `SELECT p.id, p.name, p.coverage_zone, p.tier::text AS tier, p.modality, p.hours,
            p.whatsapp, p.address, p.latitude, p.longitude,
            (SELECT a.vehicle_types FROM partner_applications a WHERE a.id = p.application_id) AS vehicle_types,
            coalesce(
              jsonb_agg(DISTINCT jsonb_build_object('slug', sc.slug, 'name', sc.name))
                FILTER (WHERE sc.id IS NOT NULL),
              '[]'::jsonb) AS matched_categories,
            coalesce(
              jsonb_agg(DISTINCT jsonb_build_object('slug', s.slug, 'name', s.name))
                FILTER (WHERE s.id IS NOT NULL),
              '[]'::jsonb) AS matched_services,
            count(DISTINCT sc.id) AS matched_category_count,
            CASE
              WHEN p.latitude IS NOT NULL AND $2::float8 IS NOT NULL THEN
                6371 * acos(least(1, greatest(-1,
                  sin(radians($2::float8)) * sin(radians(p.latitude)) +
                  cos(radians($2::float8)) * cos(radians(p.latitude)) *
                  cos(radians(p.longitude) - radians($3::float8)))))
            END AS distance_km
       FROM partners p
       JOIN partner_services ps ON ps.partner_id = p.id
       JOIN services s ON s.id = ps.service_id AND s.active
       JOIN service_categories sc ON sc.id = s.category_id AND sc.active
      WHERE p.status = 'active' AND sc.slug = ANY($1::text[])
      GROUP BY p.id
      ORDER BY matched_category_count DESC,
               distance_km NULLS LAST,
               -- founding antes que standard, a igualdad de lo anterior.
               (p.tier = 'founding') DESC,
               p.name ASC`,
    [input.categorySlugs, input.lat, input.lng],
  )

  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    coverageZone: r.coverage_zone,
    tier: r.tier,
    modality: r.modality,
    hours: r.hours,
    whatsapp: r.whatsapp,
    address: r.address,
    matchedCategories: [...r.matched_categories].sort((a, b) => a.name.localeCompare(b.name, 'es')),
    matchedServices: [...r.matched_services].sort((a, b) => a.name.localeCompare(b.name, 'es')),
    vehicleTypes: r.vehicle_types ?? [],
    distanceKm: r.distance_km === null ? null : Number(r.distance_km),
    // El par va junto o no va: `set_partner_location` (007) rechaza uno incompleto.
    location:
      r.latitude === null || r.longitude === null
        ? null
        : { lat: Number(r.latitude), lng: Number(r.longitude) },
  }))
}

// ── Revisión de solicitudes (AUT-135, 0187 del backend) ──────────────────────

/**
 * ¿La base tiene las columnas de la 0187? Mismo criterio que
 * `submittedByAvailable`: sin ellas el SELECT explotaría al planificarse y
 * `/solicitudes/otros` daría 500 contra un backend sin desplegar. Se cachea
 * sólo el `true`.
 */
let serviceOtherReviewColumnsSeen = false
async function serviceOtherReviewAvailable(): Promise<boolean> {
  if (serviceOtherReviewColumnsSeen) return true
  const row = await sqlOne<{ ok: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'partner_applications'
          AND column_name = 'service_other_reviewed_at'
     ) AS ok`,
  )
  serviceOtherReviewColumnsSeen = row?.ok === true
  return serviceOtherReviewColumnsSeen
}

export interface ServiceOtherReviewRow {
  applicationId: string
  reviewedAt: string
  reviewedBy: string | null
  note: string | null
}

/**
 * Las solicitudes ya revisadas, con el nombre de quien revisó. Las tres
 * columnas son contrato con el backend (`contracts/service-other-review.md`
 * de su spec 004): pendiente = `service_other_reviewed_at IS NULL`.
 * `LEFT JOIN`: la FK es SET NULL, así que puede haber fecha sin autor.
 */
export async function listServiceOtherReviews(opts: { signal?: AbortSignal } = {}): Promise<Array<ServiceOtherReviewRow>> {
  void opts.signal
  if (!(await serviceOtherReviewAvailable())) return []
  const rows = await sql<{
    id: string
    reviewed_at: Date | string
    reviewed_by: string | null
    note: string | null
  }>(
    `SELECT a.id,
            a.service_other_reviewed_at                  AS reviewed_at,
            coalesce(nullif(btrim(u.name), ''), u.email) AS reviewed_by,
            a.service_other_review_note                  AS note
       FROM partner_applications a
       LEFT JOIN users u ON u.id = a.service_other_reviewed_by
      WHERE a.service_other_reviewed_at IS NOT NULL`,
  )
  return rows.map((r) => ({
    applicationId: r.id,
    // `pg` entrega el timestamptz como `Date`: se normaliza acá.
    reviewedAt: new Date(r.reviewed_at).toISOString(),
    reviewedBy: r.reviewed_by,
    note: r.note,
  }))
}
