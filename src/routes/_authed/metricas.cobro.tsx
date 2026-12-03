import { Link, createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { getCobroMetricsFn } from '~/fn/cobro-metrics'
import { PageHeader, SsrTag } from '~/components/PageHeader'
import { COBRO_PERIODS, COBRO_PERIOD_LABELS, type CobroMetric } from '~/lib/cobro-metrics'
import { formatDate } from '~/lib/format'
import { cn } from '~/lib/utils'

/**
 * Métricas › Cobro por auto: las métricas de las pruebas del cobro por auto
 * que va, con su objetivo y semáforo. Definiciones provisorias, en UN lugar:
 * `~/lib/cobro-metrics`. Sólo lectura.
 *
 * SSR: `true` (heredado). Todo se calcula en el servidor y la pantalla es una
 * tabla chica; "hoy" sale del servidor (hora de Buenos Aires).
 *
 * `cobroPeriod` calificado (regla de `notifications.md`): cambiar de período no
 * relanza el loader, los tres vienen calculados.
 */
const searchSchema = z.object({
  cobroPeriod: z.enum(COBRO_PERIODS).catch('mes').default('mes'),
})

export const Route = createFileRoute('/_authed/metricas/cobro')({
  validateSearch: searchSchema,
  head: () => ({ meta: [{ title: 'Cobro por auto · Métricas — AutoLibre' }] }),
  loader: () => getCobroMetricsFn(),
  component: CobroTab,
})

function CobroTab() {
  const data = Route.useLoaderData()
  const { cobroPeriod } = Route.useSearch()
  const navigate = Route.useNavigate()

  if (!data.available)
    return (
      <>
        <PageHeader title="Cobro por auto que va" actions={<SsrTag>ssr: full</SsrTag>} />
        <p className="rounded-lg border border-status-yellow/30 bg-status-yellow-bg px-4 py-3 text-sm text-status-yellow">{data.reason}</p>
      </>
    )

  const r = data.byPeriod[cobroPeriod]

  return (
    <>
      <PageHeader
        title="Cobro por auto que va"
        subtitle="Las métricas de las pruebas del modelo de cobro, con su objetivo."
        actions={<SsrTag>ssr: full</SsrTag>}
      />

      <p className="mb-4 rounded-lg border border-status-yellow/30 bg-status-yellow-bg px-4 py-2 text-sm text-status-yellow">
        <strong className="font-semibold">Definiciones provisorias.</strong> Se cierran en la tarjeta «Ordenar las métricas y
        definir las del cobro por auto que va». Cada fórmula está en «¿cómo se calcula?».
      </p>

      <div className="mb-6 flex flex-wrap items-center gap-1.5">
        {COBRO_PERIODS.map((p) => (
          <button
            key={p}
            type="button"
            aria-pressed={cobroPeriod === p}
            onClick={() => void navigate({ search: { cobroPeriod: p }, replace: true, resetScroll: false })}
            className={cn(
              'rounded-full border px-3 py-1 text-sm',
              cobroPeriod === p ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-card',
            )}
          >
            {COBRO_PERIOD_LABELS[p]}
          </button>
        ))}
        {cobroPeriod === 'desde_inicio' && (
          <span className="text-xs text-muted-foreground">
            {data.inicio
              ? `desde el ${formatDate(data.inicio)}`
              : 'La fecha de inicio del cobro está a definir: se cuenta desde el primer dato.'}
          </span>
        )}
      </div>

      <h2 className="mb-2 font-heading text-base font-semibold">Pruebas (con objetivo)</h2>
      <div className="mb-8 grid gap-3 md:grid-cols-2">
        {r.tests.map((m) => (
          <MetricCard key={m.key} m={m} />
        ))}
      </div>

      <h2 className="mb-2 font-heading text-base font-semibold">Base del modelo</h2>
      <div className="mb-8 grid gap-3 md:grid-cols-3">
        {r.base.map((m) => (
          <MetricCard key={m.key} m={m} />
        ))}
      </div>

      <h2 className="mb-2 font-heading text-base font-semibold">Autos confirmados por taller y mes</h2>
      {r.perPartnerMonth.length === 0 ? (
        <p className="mb-8 text-sm text-muted-foreground">No hay trabajos confirmados con proveedor en este período.</p>
      ) : (
        <div className="mb-8 overflow-x-auto rounded-lg border border-border">
          <table className="w-full text-sm">
            <thead className="bg-surface-2 text-left text-xs uppercase tracking-wider text-muted-foreground">
              <tr>
                <th className="px-3 py-2">Mes</th>
                <th className="px-3 py-2">Taller</th>
                <th className="px-3 py-2 text-right">Autos</th>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody>
              {r.perPartnerMonth.map((c) => (
                <tr key={`${c.partnerId}-${c.month}`} className="border-t border-border">
                  <td className="px-3 py-2 tabular-nums">{c.month.slice(5, 7)}/{c.month.slice(0, 4)}</td>
                  <td className="px-3 py-2">
                    <Link to="/partners/$partnerId" params={{ partnerId: c.partnerId }} className="hover:underline">
                      {c.name}
                    </Link>
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums">{c.count}</td>
                  <td className="px-3 py-2 text-xs">
                    {c.count >= 2 ? <span className="font-medium text-status-green">2 o más: ofrecerle la bolsa</span> : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <h2 className="mb-2 font-heading text-base font-semibold">Bolsas compradas en el período</h2>
      {!data.packagesAvailable ? (
        <p className="text-sm text-muted-foreground">Falta la migración 044 (paquetes) en esta base.</p>
      ) : r.bolsas.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          Ninguna. Los paquetes se cargan en <Link to="/partners/paquetes" className="underline">Partners › Paquetes</Link>.
        </p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-border">
          <table className="w-full text-sm">
            <thead className="bg-surface-2 text-left text-xs uppercase tracking-wider text-muted-foreground">
              <tr>
                <th className="px-3 py-2">Taller</th>
                <th className="px-3 py-2">Compra</th>
                <th className="px-3 py-2">Vence</th>
                <th className="px-3 py-2 text-right">Descontados</th>
                <th className="px-3 py-2">Estado</th>
              </tr>
            </thead>
            <tbody>
              {r.bolsas.map((b) => (
                <tr key={b.id} className="border-t border-border">
                  <td className="px-3 py-2">{b.partnerName}</td>
                  <td className="px-3 py-2 tabular-nums">{formatDate(b.purchasedOn)}</td>
                  <td className="px-3 py-2 tabular-nums">{formatDate(b.expiresOn)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">
                    {b.used} de {b.jobs}
                  </td>
                  <td className="px-3 py-2">{b.status}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  )
}

function MetricCard({ m }: { m: CobroMetric }) {
  const tone = m.value === null ? 'none' : m.ok === null ? 'neutral' : m.ok ? 'ok' : 'off'
  return (
    <article className="rounded-lg border border-border bg-card p-4">
      <div className="flex items-start justify-between gap-2">
        <h3 className="text-sm font-medium">{m.title}</h3>
        {tone === 'ok' || tone === 'off' ? (
          <span
            className={cn(
              'shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-medium',
              tone === 'ok' ? 'border-status-green/30 bg-status-green-bg text-status-green' : 'border-status-red/30 bg-status-red-bg text-status-red',
            )}
          >
            {tone === 'ok' ? 'En objetivo' : 'Fuera de objetivo'}
          </span>
        ) : null}
      </div>
      <p className={cn('mt-1 font-heading text-3xl font-bold tabular-nums', m.value === null && 'text-muted-foreground')}>
        {m.value ?? 'Sin dato'}
      </p>
      {m.detail ? <p className="text-xs text-muted-foreground">{m.detail}</p> : null}
      {m.noDataReason ? <p className="mt-1 text-xs text-status-yellow">{m.noDataReason}</p> : null}
      {m.target ? <p className="mt-2 text-xs">Objetivo: {m.target}</p> : null}
      <details className="mt-2 text-xs">
        <summary className="cursor-pointer text-muted-foreground hover:text-foreground">¿Cómo se calcula?</summary>
        <p className="mt-1 leading-relaxed text-muted-foreground">{m.how}</p>
      </details>
    </article>
  )
}
