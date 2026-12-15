import { useState } from 'react'
import { Link, createFileRoute, useRouter } from '@tanstack/react-router'
import { ArrowLeft, MessageCircle } from 'lucide-react'
import { getDailyPlanFn, setDailyPlanTaskFn } from '~/fn/daily-plan'
import { PageHeader, SsrTag } from '~/components/PageHeader'
import { Button } from '~/components/ui/button'
import {
  DAILY_PLAN_STALE_DAYS,
  DAILY_PLAN_TASK_LABELS,
  DAILY_PLAN_TASK_STATE_LABELS,
  allTaskKeys,
  nextTaskState,
  progress,
  readableDailyPlanError,
  type DailyPlanOrder,
  type DailyPlanTask,
  type DailyPlanTaskState,
} from '~/lib/daily-plan'
import { formatDateTimeBuenosAires } from '~/lib/format'
import { quotePartsSupplyLabel, quoteTimingLabel } from '~/lib/quote-requests'
import { cn } from '~/lib/utils'

/**
 * Pedidos › Plan del día (`/leads/pedidos/plan`, 2026-12-09): el plan diario de
 * pedidos armado como tareas, que hasta acá llegaba por mail desde una tarea
 * programada. Reglas fijas en `~/lib/daily-plan`; estado de cada tarea en
 * `ops.daily_plan_task` (048), por día y para todo el equipo.
 *
 * SSR completo: el día del plan y la antigüedad los calcula el servidor (hora
 * de Buenos Aires), así no hay mismatch de hidratación.
 */
export const Route = createFileRoute('/_authed/leads/pedidos/plan')({
  loader: () => getDailyPlanFn(),
  head: () => ({ meta: [{ title: 'Plan del día — Pedidos' }] }),
  component: DailyPlanPage,
})

type StateMap = Record<string, { state: DailyPlanTaskState; by: string | null; at: string }>

function DailyPlanPage() {
  const data = Route.useLoaderData()
  const router = useRouter()
  const [hideDone, setHideDone] = useState(false)
  // Optimista por tarea: el toque cambia el estado al instante y se confirma
  // con la relectura. Un error (pisada) relee y lo dice.
  const [local, setLocal] = useState<Record<string, DailyPlanTaskState>>({})
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const states: StateMap = data.states
  const stateOf = (key: string): DailyPlanTaskState => local[key] ?? states[key]?.state ?? 'pending'
  const keys = allTaskKeys(data.plan)
  const merged = Object.fromEntries(keys.map((k) => [k, stateOf(k)]))
  const p = progress(keys, merged)

  async function rotate(key: string) {
    if (!data.tasksAvailable || busy) return
    const expected = stateOf(key)
    const next = nextTaskState(expected)
    setBusy(key)
    setError(null)
    setLocal((l) => ({ ...l, [key]: next }))
    try {
      await setDailyPlanTaskFn({ data: { planDay: data.planDay, taskKey: key, state: next, expected } })
    } catch (cause) {
      setError(readableDailyPlanError(cause))
      setLocal((l) => {
        const { [key]: _drop, ...rest } = l
        return rest
      })
    } finally {
      await router.invalidate()
      setLocal((l) => {
        const { [key]: _drop, ...rest } = l
        return rest
      })
      setBusy(null)
    }
  }

  const taskProps = { stateOf, states, onRotate: rotate, busy, hideDone, enabled: data.tasksAvailable }

  return (
    <>
      <Link to="/leads/pedidos" className="mb-3 inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="size-3.5" aria-hidden /> Pedidos
      </Link>
      <PageHeader
        title="Plan del día"
        subtitle={`${data.planDay} · pedidos abiertos, sin duplicados, pruebas ni cuentas internas (mismo corte que Seguimiento)`}
        actions={<SsrTag>ssr: full</SsrTag>}
      />

      {!data.tasksAvailable && (
        <p className="mb-4 rounded-lg border border-status-yellow/30 bg-status-yellow-bg px-4 py-2 text-xs text-status-yellow">
          Falta aplicar la migración 048 (<code className="font-mono">ops.daily_plan_task</code>): el plan se ve, pero
          el estado de las tareas no se puede guardar en esta base.
        </p>
      )}
      {!data.pieces.outreach && (
        <p className="mb-4 text-xs text-muted-foreground">
          Falta el dato del despacho por WhatsApp (<code className="font-mono">partner_outreach</code>): no se generan
          tareas de insistir ni de cargar propuestas.
        </p>
      )}

      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-3">
        <div className="flex items-baseline gap-2">
          <span className="font-heading text-4xl font-bold tabular-nums">{p.done}</span>
          <span className="text-sm text-muted-foreground">
            de {p.total} tareas hechas · {p.inProgress} en curso
          </span>
        </div>
        <Button type="button" size="sm" variant="outline" aria-pressed={hideDone} onClick={() => setHideDone((h) => !h)}>
          {hideDone ? 'Mostrar hechos' : 'Ocultar hechos'}
        </Button>
      </div>
      <div className="mb-6 flex h-2 overflow-hidden rounded-full border border-border bg-surface-2">
        <div className="h-full bg-status-green" style={{ width: p.total ? `${(100 * p.done) / p.total}%` : '0' }} />
        <div className="h-full bg-status-yellow" style={{ width: p.total ? `${(100 * p.inProgress) / p.total}%` : '0' }} />
      </div>

      {error ? (
        <p role="alert" className="mb-4 text-sm text-destructive">
          {error}
        </p>
      ) : null}

      {data.plan.directContacts.length > 0 ? (
        <PlanSection
          title="Contactos directos: ¿contrató?"
          hint="se le pasó el contacto de un taller; se pregunta a los 3, 7 y 14 días del contacto"
          orders={data.plan.directContacts}
          {...taskProps}
        />
      ) : null}
      <PlanSection
        title="1 · Sin propuestas"
        hint="arriba en rojo, los que no tienen red: todos los despachados lo rechazaron o no hay candidatos"
        orders={data.plan.noProposals}
        {...taskProps}
      />
      <PlanSection title="2 · Con 1 o 2 propuestas" orders={data.plan.fewProposals} {...taskProps} />
      <PlanSection
        title="3 · Admin y limpieza"
        hint={`rubro dudoso, WhatsApp fallido, 3+ propuestas sin elección, más de ${DAILY_PLAN_STALE_DAYS} días abiertos, talleres con el mismo número`}
        orders={data.plan.admin}
        loose={data.plan.adminLoose}
        {...taskProps}
      />
    </>
  )
}

interface TaskProps {
  stateOf: (key: string) => DailyPlanTaskState
  states: StateMap
  onRotate: (key: string) => void
  busy: string | null
  hideDone: boolean
  enabled: boolean
}

function PlanSection({
  title,
  hint,
  orders,
  loose = [],
  ...tp
}: TaskProps & { title: string; hint?: string; orders: Array<DailyPlanOrder>; loose?: Array<DailyPlanTask> }) {
  const visibleOrders = orders.filter((o) => !tp.hideDone || o.tasks.some((t) => tp.stateOf(t.key) !== 'done'))
  const visibleLoose = loose.filter((t) => !tp.hideDone || tp.stateOf(t.key) !== 'done')
  return (
    <section className="mb-8">
      <h2 className="font-heading text-base font-semibold">
        {title} <span className="text-sm font-normal text-muted-foreground">({orders.length + loose.length})</span>
      </h2>
      {hint ? <p className="mb-3 text-xs text-muted-foreground">{hint}</p> : null}
      {visibleOrders.length === 0 && visibleLoose.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nada pendiente acá.</p>
      ) : (
        <ul className="space-y-3">
          {visibleOrders.map((o) => (
            <li key={o.facts.id}>
              <OrderCard order={o} {...tp} />
            </li>
          ))}
          {visibleLoose.map((t) => (
            <li key={t.key} className="rounded-lg border border-border bg-card px-4 py-3">
              <TaskRow task={t} {...tp} />
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

function OrderCard({ order: o, ...tp }: TaskProps & { order: DailyPlanOrder }) {
  const f = o.facts
  const tasks = o.tasks.filter((t) => !tp.hideDone || tp.stateOf(t.key) !== 'done')
  const urgency =
    f.timing === null
      ? null
      : f.timing === 'date' && f.preferredDate
        ? `para el ${f.preferredDate}`
        : quoteTimingLabel(f.timing).toLowerCase()
  return (
    <article
      className={cn(
        'rounded-lg border bg-card px-4 py-3',
        o.noNetwork ? 'border-status-red/40 bg-status-red-bg' : 'border-border',
      )}
    >
      <header className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <Link
          to="/leads/pedidos/$quoteRequestId"
          params={{ quoteRequestId: f.id }}
          className="font-mono text-sm font-semibold text-brand hover:underline"
        >
          AL-{f.publicNumber}
        </Link>
        {o.noNetwork ? <span className="text-xs font-semibold uppercase tracking-wider text-status-red">sin red</span> : null}
        <span className="text-sm font-medium">{f.vehicle ?? 'vehículo sin cargar'}</span>
        <span className="text-xs text-muted-foreground">{f.locality ?? 'sin localidad'}</span>
        <span className="text-xs text-muted-foreground">
          hace {f.ageDays} {f.ageDays === 1 ? 'día' : 'días'}
          {urgency ? ` · ${urgency}` : ''}
          {f.partsSupply ? ` · repuestos: ${quotePartsSupplyLabel(f.partsSupply).toLowerCase()}` : ''}
        </span>
        <span className="ml-auto text-xs text-muted-foreground">
          {f.activeProposals} {f.activeProposals === 1 ? 'propuesta' : 'propuestas'}
        </span>
      </header>
      <p className="mt-1 line-clamp-2 text-sm text-muted-foreground">{f.needs}</p>
      {tasks.length > 0 ? (
        <ul className="mt-2 space-y-1.5 border-t border-border pt-2">
          {tasks.map((t) => (
            <li key={t.key}>
              <TaskRow task={t} {...tp} />
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-2 border-t border-border pt-2 text-xs text-muted-foreground">Sin tareas para hoy.</p>
      )}
    </article>
  )
}

const STATE_CLASSES: Record<DailyPlanTaskState, string> = {
  pending: 'border-border bg-card text-muted-foreground',
  in_progress: 'border-status-yellow/30 bg-status-yellow-bg text-status-yellow',
  done: 'border-status-green/30 bg-status-green-bg text-status-green',
}

function TaskRow({ task: t, stateOf, states, onRotate, busy, enabled }: TaskProps & { task: DailyPlanTask }) {
  const st = stateOf(t.key)
  const saved = states[t.key]
  return (
    <div className="flex flex-wrap items-start gap-2">
      <button
        type="button"
        onClick={() => onRotate(t.key)}
        disabled={!enabled || busy === t.key}
        title={enabled ? 'Tocá para pasar al siguiente estado' : 'Falta la migración 048'}
        className={cn('shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-medium', STATE_CLASSES[st])}
      >
        {DAILY_PLAN_TASK_STATE_LABELS[st]}
      </button>
      <div className={cn('min-w-0 flex-1 text-sm', st === 'done' && 'text-muted-foreground line-through')}>
        <span className="font-medium">{DAILY_PLAN_TASK_LABELS[t.kind]}.</span> {t.text}
        {saved ? (
          <span className="ml-1 text-[11px] text-muted-foreground no-underline">
            ({saved.by ?? 'alguien'}, {formatDateTimeBuenosAires(saved.at)})
          </span>
        ) : null}
      </div>
      {t.contacts.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {t.contacts.map((c, i) =>
            c.url ? (
              <a
                key={`${c.label}-${i}`}
                href={c.url}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-0.5 text-xs hover:bg-secondary"
              >
                <MessageCircle className="size-3" aria-hidden /> {c.label}
              </a>
            ) : (
              <span key={`${c.label}-${i}`} className="text-xs text-muted-foreground" title="Número que no se pudo normalizar">
                {c.label}: sin WhatsApp
              </span>
            ),
          )}
        </div>
      ) : null}
    </div>
  )
}
