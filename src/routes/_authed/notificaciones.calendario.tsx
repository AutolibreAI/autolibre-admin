import { useState } from 'react'
import { Link, createFileRoute } from '@tanstack/react-router'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { getNotificationCalendarFn } from '~/fn/notification-calendar'
import { getSentHistoryFn } from '~/fn/notification-cap'
import { DeadTokensDownload, SentHistorySection, WeeklyCapControl } from '~/components/NotificationCap'
import { PageHeader, SsrTag } from '~/components/PageHeader'
import { Input } from '~/components/ui/input'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '~/components/ui/table'
import { formatInt } from '~/lib/format'
import { calendarSearchSchema, shiftMonth, type CalendarDay } from '~/lib/notification-calendar'
import { cn } from '~/lib/utils'

/**
 * Notificaciones › Calendario de envíos (2026-12-09): cuántas notificaciones van
 * a salir cada día del mes, por regla, y quién recibe demasiadas. Reemplaza el
 * cruce que nadie hacía entre las reglas del panel (`ops.notification_schedule`)
 * y los recordatorios de vencimiento del backend. → `~/lib/notification-calendar`
 *
 * `ssr: 'data-only'`: detrás de auth y el loader es pesado (resuelve la
 * audiencia de cada regla activa); el componente no tiene nada que ganar en SSR.
 */
export const Route = createFileRoute('/_authed/notificaciones/calendario')({
  validateSearch: calendarSearchSchema,
  loaderDeps: ({ search }) => search,
  ssr: 'data-only',
  loader: async ({ deps, abortController }) => {
    const signal = abortController.signal
    const sentPromise = getSentHistoryFn({ signal })
    const calendar = await getNotificationCalendarFn({ data: deps, signal })
    return { ...calendar, sent: await sentPromise }
  },
  head: () => ({ meta: [{ title: 'Calendario de envíos — Notificaciones' }] }),
  component: CalendarPage,
})

const WEEKDAYS = ['L', 'M', 'M', 'J', 'V', 'S', 'D']

function CalendarPage() {
  const { calendar: c, available, sent } = Route.useLoaderData()
  const search = Route.useSearch()
  const navigate = Route.useNavigate()
  const [selected, setSelected] = useState<string | null>(null)
  const setSearch = (patch: Partial<typeof search>) =>
    void navigate({ search: { ...search, ...patch }, replace: true, resetScroll: false })

  const max = Math.max(1, ...c.days.map((d) => d.total))
  const firstWeekday = (new Date(`${c.month}-01T00:00:00Z`).getUTCDay() + 6) % 7
  const sel = c.days.find((d) => d.day === selected) ?? null

  return (
    <>
      <PageHeader
        title="Calendario de envíos"
        subtitle="Proyección con la audiencia de hoy (reglas del panel activas + recordatorios de vencimiento) y lo que salió de verdad en los últimos 30 días"
        actions={<SsrTag>ssr: data-only</SsrTag>}
      />

      {!available.engine ? (
        <p className="mb-4 text-sm text-status-yellow">
          Falta el dato: el motor de envíos programados (migraciones 033/034 y la tabla del backend). Sólo se proyectan los
          vencimientos.
        </p>
      ) : null}

      <div className="mb-5 flex flex-wrap items-start justify-between gap-4 rounded-lg border border-border bg-card p-4">
        <WeeklyCapControl cap={sent.cap} available={sent.available.cap} />
        <DeadTokensDownload />
      </div>

      <div className="mb-4 flex flex-wrap items-end gap-4">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            aria-label="Mes anterior"
            className="rounded-md border border-border p-1 hover:bg-secondary"
            onClick={() => setSearch({ calendarMonth: shiftMonth(c.month, -1) })}
          >
            <ChevronLeft className="size-4" aria-hidden />
          </button>
          <span className="w-24 text-center font-heading font-semibold tabular-nums">{c.month}</span>
          <button
            type="button"
            aria-label="Mes siguiente"
            className="rounded-md border border-border p-1 hover:bg-secondary"
            onClick={() => setSearch({ calendarMonth: shiftMonth(c.month, 1) })}
          >
            <ChevronRight className="size-4" aria-hidden />
          </button>
        </div>
        <label className="text-xs text-muted-foreground">
          Saturado: más de
          <Input
            type="number"
            min={1}
            max={10}
            defaultValue={search.calendarPerDay}
            onBlur={(e) => setSearch({ calendarPerDay: Number(e.currentTarget.value) || 1 })}
            className="mx-1 inline-block h-7 w-14"
          />
          por día
        </label>
        <label className="text-xs text-muted-foreground">
          o más de
          <Input
            type="number"
            min={1}
            max={30}
            defaultValue={search.calendarPerWeek}
            onBlur={(e) => setSearch({ calendarPerWeek: Number(e.currentTarget.value) || 3 })}
            className="mx-1 inline-block h-7 w-14"
          />
          por semana (lunes a domingo)
        </label>
      </div>

      <dl className="mb-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="Personas con algún aviso" value={c.people} />
        <Stat label={`Con más de ${search.calendarPerDay} por día`} value={c.overDay} warn={c.overDay > 0} />
        <Stat label={`Con más de ${search.calendarPerWeek} por semana`} value={c.overWeek} warn={c.overWeek > 0} />
        <Stat label="Avisos proyectados" value={c.days.reduce((n, d) => n + d.total, 0)} />
      </dl>

      <div className="mb-2 grid grid-cols-7 gap-1 text-center text-[11px] uppercase tracking-wider text-muted-foreground">
        {WEEKDAYS.map((w, i) => (
          <span key={i}>{w}</span>
        ))}
      </div>
      <div className="mb-6 grid grid-cols-7 gap-1">
        {Array.from({ length: firstWeekday }, (_, i) => (
          <span key={`pad-${i}`} />
        ))}
        {c.days.map((d) => (
          <DayCell key={d.day} d={d} max={max} active={selected === d.day} onClick={() => setSelected(d.day)} />
        ))}
      </div>

      {sel ? (
        <section className="mb-6 rounded-lg border border-border bg-card p-4">
          <h2 className="font-heading text-sm font-semibold">
            {sel.day} · {formatInt(sel.total)} avisos {sel.past ? '(ya pasó)' : ''}
          </h2>
          {sel.byRule.length === 0 ? (
            <p className="text-sm text-muted-foreground">No sale nada.</p>
          ) : (
            <ul className="mt-2 space-y-1 text-sm">
              {sel.byRule.map((r) => (
                <li key={r.rule} className="flex justify-between gap-3">
                  <span>{r.rule}</span>
                  <span className="tabular-nums">{formatInt(r.count)}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}

      <SentHistorySection history={sent} />

      <section className="mb-6">
        <h2 className="mb-2 font-heading text-sm font-semibold">Por regla, en el mes (desde hoy)</h2>
        <div className="overflow-x-auto rounded-lg border border-border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Regla</TableHead>
                <TableHead>Origen</TableHead>
                <TableHead className="text-right">Avisos</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {c.rules.map((r) => (
                <TableRow key={r.rule}>
                  <TableCell>{r.rule}</TableCell>
                  <TableCell className="text-xs text-muted-foreground">
                    {r.source === 'schedule' ? 'Envío programado' : 'Vencimiento (backend)'}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{formatInt(r.total)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </section>

      <section className="mb-6">
        <h2 className="mb-1 font-heading text-sm font-semibold">Personas saturadas ({formatInt(c.saturated.length)})</h2>
        <p className="mb-2 text-xs text-muted-foreground">
          Las reglas que se le juntan en su peor semana (o su peor día). Máximo 200 en la lista.
        </p>
        {c.saturated.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nadie pasa los umbrales.</p>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Persona</TableHead>
                  <TableHead className="text-right">Peor día</TableHead>
                  <TableHead className="text-right">Peor semana</TableHead>
                  <TableHead>Reglas que se juntan</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {c.saturated.map((p) => (
                  <TableRow key={p.userId}>
                    <TableCell>
                      <Link to="/usuarios/$userId" params={{ userId: p.userId }} className="text-brand hover:underline">
                        {p.email ?? p.userId}
                      </Link>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{p.maxPerDay}</TableCell>
                    <TableCell className="text-right tabular-nums">{p.maxPerWeek}</TableCell>
                    <TableCell className="text-xs">{p.rules.join(' · ')}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </section>

      <div className="space-y-1 text-xs text-muted-foreground">
        <p>
          Envíos programados: cada ocurrencia del mes × la audiencia de hoy (con dispositivo y sin cuentas internas si la
          regla lo pide), descontando el tope por persona con lo que ya se le mandó. La audiencia real puede cambiar el
          día del envío.
        </p>
        <p>
          Vencimientos: fecha de vencimiento cargada (seguro, VTV, licencia, mantenimiento) menos los días de cada
          recordatorio activo. Los recordatorios por km no tienen fecha y no entran. Los días que ya pasaron no se
          proyectan.
        </p>
      </div>
    </>
  )
}

function DayCell({ d, max, active, onClick }: { d: CalendarDay; max: number; active: boolean; onClick: () => void }) {
  const share = d.total / max
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        'flex h-16 flex-col items-start rounded-md border p-1.5 text-left',
        active ? 'border-primary' : 'border-border',
        d.past ? 'bg-surface-2 text-muted-foreground' : share > 0.66 ? 'bg-status-yellow-bg' : 'bg-card',
      )}
    >
      <span className="text-[11px] tabular-nums">{Number(d.day.slice(8))}</span>
      {!d.past && d.total > 0 ? <span className="font-heading text-sm font-semibold tabular-nums">{formatInt(d.total)}</span> : null}
      {d.byRule[0] && !d.past ? <span className="w-full truncate text-[10px] text-muted-foreground">{d.byRule[0].rule}</span> : null}
    </button>
  )
}

function Stat({ label, value, warn = false }: { label: string; value: number; warn?: boolean }) {
  return (
    <div className="rounded-lg border border-border bg-card px-3 py-2">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className={cn('font-heading text-2xl font-semibold tabular-nums', warn && 'text-status-yellow')}>{formatInt(value)}</dd>
    </div>
  )
}
