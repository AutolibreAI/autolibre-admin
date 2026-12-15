import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { previewScheduleOverlapFn } from '~/fn/notification-calendar'
import { Button } from '~/components/ui/button'
import type { ScheduleFormValues } from '~/components/ScheduleForm'
import { formatInt } from '~/lib/format'

/**
 * «¿Sube la superposición?» al crear o editar una regla (2026-12-09): calcula
 * el mes actual con y sin esta regla (con su audiencia de HOY) y dice cuántas
 * personas pasan de más de 1 aviso por día o más de 3 por semana. A pedido (es
 * una consulta pesada: resuelve la audiencia de todas las reglas activas).
 */
export function ScheduleOverlapCheck({ values, scheduleId }: { values: ScheduleFormValues; scheduleId?: string }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<Awaited<ReturnType<typeof previewScheduleOverlapFn>> | null>(null)

  async function run() {
    setBusy(true)
    setError(null)
    try {
      const r = await previewScheduleOverlapFn({
        data: {
          scheduleId,
          name: values.name.trim(),
          recurrence: values.recurrence,
          startsOn: values.startsOn,
          endsOn: values.endsOn === '' ? null : values.endsOn,
          maxPerUser: values.maxPerUser === '' ? null : Number.parseInt(values.maxPerUser, 10),
          requireDevice: values.requireDevice,
          excludeInternal: values.excludeInternal,
          conditions: values.conditions,
        },
      })
      setResult(r)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  const up =
    result && result.before
      ? result.after.overDay > result.before.overDay || result.after.overWeek > result.before.overWeek
      : false

  return (
    <div className="space-y-1.5 rounded-md border border-border px-3 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" variant="outline" disabled={busy || values.conditions.length === 0} onClick={() => void run()}>
          {busy ? 'Calculando…' : '¿Sube la superposición?'}
        </Button>
        <span className="text-xs text-muted-foreground">
          Compara el mes con y sin esta regla. Detalle en{' '}
          <Link to="/notificaciones/calendario" className="text-brand hover:underline">
            Calendario
          </Link>
          .
        </span>
      </div>
      {error ? <p className="text-xs text-destructive">{error}</p> : null}
      {result && result.before ? (
        <p className={up ? 'text-xs font-medium text-status-yellow' : 'text-xs text-muted-foreground'}>
          {up ? 'Sube la superposición. ' : 'No sube la superposición. '}
          Con más de 1 por día: {formatInt(result.before.overDay)} → {formatInt(result.after.overDay)} · con más de 3 por
          semana: {formatInt(result.before.overWeek)} → {formatInt(result.after.overWeek)} · esta regla manda{' '}
          {formatInt(result.draftTotal)} en {result.month}.
        </p>
      ) : null}
    </div>
  )
}
