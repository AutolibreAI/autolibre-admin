import { Link } from '@tanstack/react-router'
import { Star } from 'lucide-react'
import { Card, CardContent, CardHeader, CardTitle } from '~/components/ui/card'
import { formatDate, formatInt } from '~/lib/format'
import {
  CUSTOMER_RATING_THRESHOLD,
  formatRating,
  reviewCommentStatusLabel,
  type CustomerRatingsResult,
  type PartnerRating,
  type PartnerReviewsResult,
} from '~/lib/partner-reviews'
import { cn } from '~/lib/utils'

/** Las reseñas de un taller y las calificaciones de un cliente. Sólo lectura. */

export function Stars({ value }: { value: number }) {
  return (
    <span className="inline-flex shrink-0" role="img" aria-label={`${value} de 5 estrellas`}>
      {[1, 2, 3, 4, 5].map((n) => (
        <Star
          key={n}
          className={cn('size-3.5', n <= value ? 'fill-status-yellow text-status-yellow' : 'text-border')}
          aria-hidden
        />
      ))}
    </span>
  )
}

/** El promedio en una celda de tabla. Sin reseñas, «—»: nunca 0. */
export function RatingValue({ rating }: { rating: PartnerRating | null }) {
  if (!rating) return <span className="text-muted-foreground">—</span>
  return (
    <span className="inline-flex items-center gap-1 tabular-nums">
      <Star className="size-3.5 fill-status-yellow text-status-yellow" aria-hidden />
      {formatRating(rating)}
    </span>
  )
}

function Summary({ rating, one, many }: { rating: PartnerRating | null; one: string; many: string }) {
  if (!rating) return <span className="text-sm text-muted-foreground">Sin promedio</span>
  return (
    <span className="flex items-baseline gap-2">
      <span className="font-heading text-lg font-bold">
        <RatingValue rating={rating} />
      </span>
      <span className="text-sm text-muted-foreground">
        {formatInt(rating.count)} {rating.count === 1 ? one : many}
      </span>
    </span>
  )
}

/** `null` = la lectura falló: se dice, no se esconde. */
export function PartnerReviewsCard({ result }: { result: PartnerReviewsResult | null }) {
  return (
    <Card className="mb-4">
      <CardHeader className="flex flex-row flex-wrap items-baseline justify-between gap-2 space-y-0">
        <CardTitle className="text-base">Reseñas</CardTitle>
        {result?.available ? <Summary rating={result.rating} one="reseña" many="reseñas" /> : null}
      </CardHeader>
      <CardContent>
        {result === null ? (
          <p className="text-sm text-status-yellow">No se pudieron leer las reseñas. Recargá la pantalla.</p>
        ) : !result.available ? (
          <p className="text-sm text-status-yellow">
            Esta base no tiene las reseñas (<code className="font-mono">partner_reviews</code>, del backend).
          </p>
        ) : result.reviews.length === 0 ? (
          <p className="text-sm text-muted-foreground">Todavía no tiene reseñas.</p>
        ) : (
          <ul className="divide-y divide-border">
            {result.reviews.map((r) => (
              <li key={r.id} className="space-y-1 py-3 first:pt-0 last:pb-0">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                  <Stars value={r.stars} />
                  {r.userId ? (
                    <Link to="/usuarios/$userId" params={{ userId: r.userId }} className="text-brand hover:underline">
                      {r.userLabel ?? r.userId}
                    </Link>
                  ) : (
                    <span className="text-muted-foreground">sin cuenta (anónima)</span>
                  )}
                  <Link
                    to="/leads/pedidos/$quoteRequestId"
                    params={{ quoteRequestId: r.quoteRequestId }}
                    className="font-mono text-xs font-semibold text-brand hover:underline"
                  >
                    AL-{r.publicNumber}
                  </Link>
                  <span className="text-xs text-muted-foreground">{formatDate(r.createdAt)}</span>
                  <span
                    className={cn(
                      'text-xs',
                      r.commentStatus === 'pending'
                        ? 'text-status-yellow'
                        : r.commentStatus === 'rejected'
                          ? 'text-status-red'
                          : 'text-muted-foreground',
                    )}
                  >
                    {reviewCommentStatusLabel(r.commentStatus)}
                  </span>
                </div>
                {r.comment ? <p className="whitespace-pre-wrap text-sm wrap-anywhere">{r.comment}</p> : null}
                {!r.counts ? (
                  <p className="text-xs text-status-yellow">No suma al promedio: el pedido ya no figura como «contrató».</p>
                ) : null}
              </li>
            ))}
          </ul>
        )}
        <p className="mt-3 text-xs text-muted-foreground">
          El mismo promedio que muestra la app. Los comentarios no se moderan desde acá.
        </p>
      </CardContent>
    </Card>
  )
}

export function CustomerRatingsCard({ result }: { result: CustomerRatingsResult | null }) {
  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-baseline justify-between gap-2 space-y-0">
        <CardTitle className="text-base">Lo que opinan los talleres</CardTitle>
        {result?.available ? <Summary rating={result.rating} one="calificación" many="calificaciones" /> : null}
      </CardHeader>
      <CardContent>
        <p className="mb-3 text-xs text-status-yellow">
          Interno: la app lo muestra recién con {CUSTOMER_RATING_THRESHOLD} calificaciones.
        </p>
        {result === null ? (
          <p className="text-sm text-status-yellow">No se pudieron leer las calificaciones. Recargá la pantalla.</p>
        ) : !result.available ? (
          <p className="text-sm text-status-yellow">
            Esta base no tiene las calificaciones (<code className="font-mono">customer_ratings</code>, del backend).
          </p>
        ) : result.ratings.length === 0 ? (
          <p className="text-sm text-muted-foreground">Ningún taller lo calificó.</p>
        ) : (
          <ul className="divide-y divide-border">
            {result.ratings.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm">
                <Stars value={r.stars} />
                <Link to="/partners/$partnerId" params={{ partnerId: r.partnerId }} className="text-brand hover:underline">
                  {r.partnerName ?? 'taller borrado'}
                </Link>
                <Link
                  to="/leads/pedidos/$quoteRequestId"
                  params={{ quoteRequestId: r.quoteRequestId }}
                  className="font-mono text-xs font-semibold text-brand hover:underline"
                >
                  AL-{r.publicNumber}
                </Link>
                <span className="text-xs text-muted-foreground">{formatDate(r.createdAt)}</span>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  )
}
