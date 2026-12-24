/**
 * Reseñas de los talleres (`public.partner_reviews`) y la otra dirección, lo
 * que el taller opina del cliente (`public.customer_ratings`). Sólo lectura:
 * las escriben la persona y el taller desde la app, y la moderación de los
 * comentarios es del backend. → `.claude/rules/partner-reviews.md`
 */

export interface PartnerRating {
  /** 1 a 5, con un decimal. */
  average: number
  count: number
}

/**
 * El MISMO cálculo que el backend (`partner-public-rating.policy.ts`): recibe la
 * suma y redondea una sola vez, la mitad para arriba. Sin reseñas es `null`,
 * nunca 0: «0» se leería como «lo calificaron con cero».
 */
export function partnerRating(starsSum: number | null, count: number | null): PartnerRating | null {
  if (!count || count <= 0 || starsSum === null) return null
  return { average: Math.round((starsSum * 10) / count) / 10, count }
}

export const formatRating = (r: PartnerRating): string => r.average.toFixed(1).replace('.', ',')

export const REVIEW_COMMENT_STATUS_LABELS: Record<string, string> = {
  pending: 'Comentario sin moderar',
  approved: 'Comentario aprobado',
  rejected: 'Comentario rechazado',
}

/** Sin comentario no hay nada que moderar. Un estado desconocido sale crudo. */
export const reviewCommentStatusLabel = (s: string | null): string =>
  s === null ? 'Sin comentario' : (REVIEW_COMMENT_STATUS_LABELS[s] ?? s)

export interface PartnerReview {
  id: string
  stars: number
  comment: string | null
  commentStatus: string | null
  createdAt: string
  /** `null` = la cuenta se borró: la reseña queda, anónima. */
  userId: string | null
  userLabel: string | null
  quoteRequestId: string
  publicNumber: number
  /** Suma al promedio: el pedido HOY sigue como «contrató». */
  counts: boolean
}

export type PartnerReviewsResult =
  | { available: false }
  | { available: true; rating: PartnerRating | null; reviews: Array<PartnerReview> }

/** El umbral con el que la app le muestra a la persona su propio promedio. */
export const CUSTOMER_RATING_THRESHOLD = 3

export interface CustomerRating {
  id: string
  stars: number
  createdAt: string
  partnerId: string
  partnerName: string | null
  quoteRequestId: string
  publicNumber: number
}

export type CustomerRatingsResult =
  | { available: false }
  | { available: true; rating: PartnerRating | null; ratings: Array<CustomerRating> }
