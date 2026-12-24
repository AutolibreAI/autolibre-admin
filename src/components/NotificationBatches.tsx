import { Link } from '@tanstack/react-router'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '~/components/ui/table'
import { formatDateTimeBuenosAires, formatInt } from '~/lib/format'
import { EFFECT_ACTION_LABELS, type EffectAction } from '~/lib/notification-effect'
import type { NotificationBatchSummary } from '~/lib/notification-batch'

const SOURCE_LABEL = { sinfotomultas: 'Sin Fotomultas', csv: 'CSV' } as const

/**
 * Los lotes personalizados (055) con su progreso: en cola (el cron del backend
 * todavía no los procesó, hasta 15 min), procesados, rechazados, sin token, y
 * de las notificaciones ya creadas cuántas se entregaron, leyeron o fallaron.
 * Un lote procesado también aparece como un envío más (su `batch_id` es el
 * `source_id`): el link abre su detalle.
 */
export function NotificationBatchList({ batches }: { batches: ReadonlyArray<NotificationBatchSummary> }) {
  if (batches.length === 0)
    return <p className="text-sm text-muted-foreground">Todavía no se mandó ningún envío en lote.</p>
  return (
    <div className="overflow-x-auto rounded-lg border border-border bg-card">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Envío</TableHead>
            <TableHead className="text-right">Personas</TableHead>
            <TableHead className="text-right">En cola</TableHead>
            <TableHead className="text-right">Procesadas</TableHead>
            <TableHead className="text-right">Entregadas · leídas</TableHead>
            <TableHead className="text-right">No llegaron</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {batches.map((b) => {
            const notDelivered = b.noToken + b.rejected + b.failed
            return (
              <TableRow key={b.id}>
                <TableCell>
                  {b.processed > 0 ? (
                    <Link
                      to="/notificaciones/envios/$broadcastId"
                      params={{ broadcastId: b.id }}
                      className="font-medium text-brand hover:underline"
                    >
                      {b.label}
                    </Link>
                  ) : (
                    <span className="font-medium">{b.label}</span>
                  )}
                  {b.scheduledAt ? <div className="text-xs">Programado para {formatDateTimeBuenosAires(b.scheduledAt)}</div> : null}
                  <div className="text-xs text-muted-foreground">
                    {SOURCE_LABEL[b.source]} · {formatDateTimeBuenosAires(b.createdAt)} · {b.createdBy ?? 'alguien'}
                    {b.targetAction
                      ? ` · objetivo: ${EFFECT_ACTION_LABELS[b.targetAction as EffectAction] ?? b.targetAction}`
                      : ''}
                  </div>
                </TableCell>
                <TableCell className="text-right tabular-nums">{formatInt(b.items)}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {b.pending > 0 ? <span className="text-status-yellow">{formatInt(b.pending)}</span> : '0'}
                </TableCell>
                <TableCell className="text-right tabular-nums">{formatInt(b.processed)}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatInt(b.delivered)} · {formatInt(b.read)}
                </TableCell>
                <TableCell className="text-right tabular-nums" title="Sin dispositivo + rechazadas por el backend + fallidas">
                  {notDelivered > 0 ? <span className="text-status-red">{formatInt(notDelivered)}</span> : '0'}
                  <div className="text-[11px] text-muted-foreground">
                    {formatInt(b.noToken)} sin token · {formatInt(b.rejected)} rechazadas · {formatInt(b.failed)} fallidas
                  </div>
                </TableCell>
              </TableRow>
            )
          })}
        </TableBody>
      </Table>
    </div>
  )
}
