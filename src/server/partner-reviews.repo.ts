import '@tanstack/react-start/server-only'

import { sql, sqlOne } from './db'
import { partnerRating, type CustomerRatingsResult, type PartnerReviewsResult } from '~/lib/partner-reviews'

/**
 * Reseñas de talleres y calificaciones de clientes. Sólo lectura.
 *
 * ── La ÚNICA definición de «cuenta» ─────────────────────────────────────────
 *
 * Una reseña suma mientras el pedido siga como «contrató» del lado de la
 * persona (`user_outcome = 'hired'`), igual que en la app: verificado contra
 * `DrizzlePartnerPublicRatingsReader` del backend (95ee3c0, 2026-12-24). No mira
 * `comment_status`: las estrellas cuentan aunque el comentario esté sin
 * moderar o rechazado. La usan el listado, Proveedores, la ficha y el mensaje
 * de propuestas (`partnerRatingColumns`).
 */
const COUNTS = `rq.user_outcome::text = 'hired'`

/** Las dos tablas son del backend y pueden no estar en una base vieja. */
export async function partnerReviewsAvailable(): Promise<boolean> {
  const row = await sqlOne<{ ok: boolean }>(`select to_regclass('public.partner_reviews') is not null as ok`)
  return row?.ok === true
}

/**
 * `rating_sum` y `rating_count` del partner, como subconsultas escalares. El
 * promedio lo hace `partnerRating()` en JS, con el redondeo del backend.
 * `partnerIdSql` es código nuestro (`pa.id`, `p.id`), nunca un dato.
 */
export function partnerRatingColumns(partnerIdSql: string, available: boolean): string {
  if (!available) return `null::int as rating_sum, null::int as rating_count`
  const from = `from partner_reviews r join quote_requests rq on rq.id = r.quote_request_id
                where r.partner_id = ${partnerIdSql} and ${COUNTS}`
  return `(select sum(r.stars)::int ${from}) as rating_sum, (select count(*)::int ${from}) as rating_count`
}

const iso = (v: Date | string): string => (v instanceof Date ? v.toISOString() : String(v))

export async function listPartnerReviews(partnerId: string): Promise<PartnerReviewsResult> {
  if (!(await partnerReviewsAvailable())) return { available: false }
  const rows = await sql<{
    id: string
    stars: number
    comment: string | null
    comment_status: string | null
    created_at: Date | string
    user_id: string | null
    user_label: string | null
    quote_request_id: string
    public_number: number | string
    counts: boolean | null
  }>(
    `select r.id, r.stars, nullif(btrim(r.comment), '') as comment, r.comment_status::text as comment_status,
            r.created_at, r.user_id, coalesce(nullif(btrim(u.name), ''), u.email) as user_label,
            r.quote_request_id, rq.public_number, ${COUNTS} as counts
       from partner_reviews r
       join quote_requests rq on rq.id = r.quote_request_id
       left join users u on u.id = r.user_id
      where r.partner_id = $1
      order by r.created_at desc, r.id desc`,
    [partnerId],
  )
  const reviews = rows.map((r) => ({
    id: r.id,
    stars: Number(r.stars),
    comment: r.comment,
    commentStatus: r.comment_status,
    createdAt: iso(r.created_at),
    userId: r.user_id,
    userLabel: r.user_label,
    quoteRequestId: r.quote_request_id,
    publicNumber: Number(r.public_number),
    counts: r.counts === true,
  }))
  const counted = reviews.filter((r) => r.counts)
  return { available: true, rating: partnerRating(counted.reduce((s, r) => s + r.stars, 0), counted.length), reviews }
}

/**
 * Lo que los talleres opinaron de una persona. A diferencia de las reseñas,
 * cuentan TODAS, aunque después haya dicho que no contrató (regla del backend,
 * `summarizeForUser`).
 */
export async function listCustomerRatings(userId: string): Promise<CustomerRatingsResult> {
  const guard = await sqlOne<{ ok: boolean }>(`select to_regclass('public.customer_ratings') is not null as ok`)
  if (guard?.ok !== true) return { available: false }
  const rows = await sql<{
    id: string
    stars: number
    created_at: Date | string
    partner_id: string
    partner_name: string | null
    quote_request_id: string
    public_number: number | string
  }>(
    `select c.id, c.stars, c.created_at, c.partner_id, p.name as partner_name, c.quote_request_id, rq.public_number
       from customer_ratings c
       join quote_requests rq on rq.id = c.quote_request_id
       left join partners p on p.id = c.partner_id
      where c.user_id = $1
      order by c.created_at desc, c.id desc`,
    [userId],
  )
  return {
    available: true,
    rating: partnerRating(rows.reduce((s, r) => s + Number(r.stars), 0), rows.length),
    ratings: rows.map((r) => ({
      id: r.id,
      stars: Number(r.stars),
      createdAt: iso(r.created_at),
      partnerId: r.partner_id,
      partnerName: r.partner_name,
      quoteRequestId: r.quote_request_id,
      publicNumber: Number(r.public_number),
    })),
  }
}
