import { useMemo, useState, type ReactNode } from 'react'
import { Link, createFileRoute } from '@tanstack/react-router'
import { ArrowLeft, ChevronDown, ChevronRight, ChevronUp, Download } from 'lucide-react'
import { getHiredOrdersFn, type HiredOrdersData } from '~/fn/quote-hired'
import { classifyFeeJobs, feeDay } from '~/lib/partner-fees'
import { PARTNER_FEE_CONFIG } from '~/lib/partner-fees-config'
import type { PartnerOption } from '~/lib/partners'
import { downloadCsvFile } from '~/lib/csv'
import { formatArs, formatInt } from '~/lib/format'
import { QUOTE_REQUEST_CHANNELS, quoteChannelLabel, quotePublicCode } from '~/lib/quote-requests'
import {
  HIRED_CHARGE_LABELS,
  HIRED_CHARGE_STATES,
  HIRED_CSV_HEADER,
  HIRED_GROUP_SORTS,
  HIRED_GROUP_SORT_LABELS,
  groupHired,
  hiredCsvRows,
  hiredRows,
  hiredSearchSchema,
  hiredSummary,
  matchesHiredFilters,
  sortHiredRows,
  workshopLabel,
  type Budget,
  type HiredChargeState,
  type HiredGroup,
  type HiredRow,
  type HiredSearch,
  type HiredSort,
  type HiredTotals,
  type MoneyTotal,
} from '~/lib/quote-hired'
import { PageHeader, SsrTag } from '~/components/PageHeader'
import { AttributeForm, Field, NativeSelect } from '~/components/PartnerFeeAttributeForm'
import { Chip, FilterGroup, RangeFilter } from '~/components/Filters'
import { QuoteRequestsUnavailable } from '~/components/QuoteRequestsUnavailable'
import { SortHeader } from '~/components/SortHeader'
import { Badge } from '~/components/ui/badge'
import { Button } from '~/components/ui/button'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '~/components/ui/table'
import { cn } from '~/lib/utils'

/**
 * «Contratados» — el histórico de los pedidos que terminaron en contratación.
 *
 * Reemplaza armarlo a mano entre Liquidaciones (que los muestra sólo para
 * cobrar) y Resolución (todos los pedidos, sin agrupar). El universo es el de
 * Liquidaciones, con sus mismas funciones. → `~/lib/quote-hired`
 *
 * La única escritura es asignar el taller a un trabajo que no lo tiene, con el
 * formulario de Liquidaciones (`AttributeForm`).
 */
export const Route = createFileRoute('/_authed/leads/pedidos/contratados')({
  /**
   * SSR completo (heredado): una tabla de lectura, mismo criterio que
   * `/leads/pedidos/resolucion`. Sin `loaderDeps`: vista, filtros y orden se
   * resuelven en el cliente sobre las mismas filas.
   */
  validateSearch: hiredSearchSchema,
  loader: ({ abortController }) => getHiredOrdersFn({ signal: abortController.signal }),
  head: () => ({ meta: [{ title: 'Pedidos · Contratados — AutoLibre' }] }),
  component: HiredPage,
})

type Loaded = Extract<HiredOrdersData, { feesAvailable: true }>

function HiredPage() {
  const data = Route.useLoaderData()
  if (!data.availability.available) {
    return (
      <>
        <Header subtitle="Los pedidos que terminaron en contratación." />
        <QuoteRequestsUnavailable availability={data.availability} />
      </>
    )
  }
  if (!('feesAvailable' in data) || !data.feesAvailable) {
    return (
      <>
        <Header subtitle="Los pedidos que terminaron en contratación." />
        <p className="rounded-lg border border-border bg-card p-6 text-sm text-muted-foreground">
          Falta aplicar la migración 038 (liquidaciones) en esta base: «Contratados» usa los mismos trabajos.
        </p>
      </>
    )
  }
  return <HiredView data={data} />
}

function Header({ subtitle, actions }: { subtitle: string; actions?: ReactNode }) {
  return (
    <>
      <Link to="/leads/pedidos" className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="size-3.5" aria-hidden /> Pedidos
      </Link>
      <PageHeader
        title="Contratados"
        subtitle={subtitle}
        actions={
          <>
            {actions}
            <SsrTag>ssr: full</SsrTag>
          </>
        }
      />
    </>
  )
}

function HiredView({ data }: { data: Loaded }) {
  const search = Route.useSearch()
  const navigate = Route.useNavigate()
  const setSearch = (next: Partial<HiredSearch>) =>
    navigate({ search: { ...search, ...next }, replace: true, resetScroll: false })

  const all = useMemo(() => {
    const partners = new Map(data.partners.map((p) => [p.id, p]))
    const jobs = classifyFeeJobs(data.jobs, partners, PARTNER_FEE_CONFIG, data.packages)
    return hiredRows(jobs, data.extras, (id) => partners.get(id)?.name ?? 'Proveedor borrado')
  }, [data])

  const rows = all.filter((r) => matchesHiredFilters(r, search))
  const sorted = sortHiredRows(rows, search.hiredSort, search.hiredDir)
  const summary = hiredSummary(rows)
  const filtered = rows.length !== all.length
  // Las opciones salen de lo que hay, no del directorio entero.
  const workshops = [...new Map(all.flatMap((r) => (r.workshop.kind === 'partner' ? [[r.workshop.id, r.workshop.name] as const] : [])))].sort(
    (a, b) => a[1].localeCompare(b[1], 'es'),
  )
  const channels = [...new Set([...QUOTE_REQUEST_CHANNELS, ...all.map((r) => r.channel)])].filter(Boolean)

  return (
    <>
      <Header
        subtitle={`${formatInt(rows.length)}${filtered ? ` de ${formatInt(all.length)}` : ''} ${all.length === 1 ? 'pedido contratado' : 'pedidos contratados'}, los mismos trabajos que Liquidaciones.`}
        actions={
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={rows.length === 0}
            onClick={() =>
              downloadCsvFile('contratados.csv', HIRED_CSV_HEADER, hiredCsvRows(sorted, quoteChannelLabel, window.location.origin))
            }
          >
            <Download className="size-4" aria-hidden /> Bajar CSV
          </Button>
        }
      />

      {!data.finalAmountAvailable ? (
        <p className="mb-4 rounded-md border border-status-yellow/30 bg-status-yellow-bg px-3 py-2 text-xs text-status-yellow">
          Falta aplicar la migración 053 en esta base: no hay «pagado» ni «qué se hizo».
        </p>
      ) : null}

      <div className="mb-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Tile
          label="Contratados"
          value={formatInt(summary.count)}
          hint={
            [
              summary.disputes > 0 ? `${formatInt(summary.disputes)} en disputa` : null,
              summary.adminAccounts > 0 ? `${formatInt(summary.adminAccounts)} de cuentas admin` : null,
            ]
              .filter(Boolean)
              .join(' · ') || 'Sin duplicados ni cuentas internas'
          }
        />
        <Tile label="Talleres distintos" value={formatInt(summary.workshops)} hint="De la red y de afuera" />
        <Tile label="Total pagado" value={summary.paid.n > 0 ? formatArs(summary.paid.max) : 'Sin dato'} hint={over(summary.paid.n, summary.count)} />
        <Tile
          label="Sin taller asignado"
          value={formatInt(summary.withoutWorkshop)}
          hint="Sin taller no se puede liquidar"
          warn={summary.withoutWorkshop > 0}
        />
      </div>

      <div className="mb-5 flex flex-wrap items-end gap-5">
        <FilterGroup label="Vista">
          <Chip active={search.hiredView === 'proveedor'} onClick={() => setSearch({ hiredView: 'proveedor' })}>
            Por proveedor
          </Chip>
          <Chip active={search.hiredView === 'lista'} onClick={() => setSearch({ hiredView: 'lista' })}>
            Lista
          </Chip>
        </FilterGroup>
        <RangeFilter
          label="Fecha del trabajo"
          type="date"
          min={search.hiredFrom}
          max={search.hiredTo}
          onCommit={({ min, max }) => setSearch({ hiredFrom: min, hiredTo: max })}
        />
        <Field label="Proveedor">
          <NativeSelect
            value={search.hiredPartner ?? ''}
            onChange={(v) => setSearch({ hiredPartner: v || undefined })}
            className="max-w-64"
          >
            <option value="">Todos</option>
            <option value="none">Sin taller asignado</option>
            <option value="outside">Taller de afuera</option>
            {workshops.map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </NativeSelect>
        </Field>
        <Field label="Canal">
          <NativeSelect value={search.hiredChannel ?? ''} onChange={(v) => setSearch({ hiredChannel: v || undefined })}>
            <option value="">Todos</option>
            {channels.map((c) => (
              <option key={c} value={c}>
                {quoteChannelLabel(c)}
              </option>
            ))}
          </NativeSelect>
        </Field>
        <Field label="Estado del cobro">
          <NativeSelect
            value={search.hiredCharge ?? ''}
            onChange={(v) => setSearch({ hiredCharge: (v || undefined) as HiredChargeState | undefined })}
          >
            <option value="">Todos</option>
            {HIRED_CHARGE_STATES.map((c) => (
              <option key={c} value={c}>
                {HIRED_CHARGE_LABELS[c]}
              </option>
            ))}
          </NativeSelect>
        </Field>
        <Chip
          tone="warn"
          active={search.hiredPartner === 'none'}
          onClick={() => setSearch({ hiredPartner: search.hiredPartner === 'none' ? undefined : 'none' })}
        >
          Sin taller
        </Chip>
      </div>

      {rows.length === 0 ? (
        <p className="rounded-lg border border-border bg-card p-6 text-sm text-muted-foreground">
          {all.length === 0 ? 'Todavía no hay pedidos contratados.' : 'Ningún contratado con estos filtros.'}
        </p>
      ) : search.hiredView === 'lista' ? (
        <HiredTable rows={sorted} options={data.partnerOptions} sorting={search} />
      ) : (
        <>
          <GroupSortChips search={search} setSearch={setSearch} />
          <div className="space-y-3">
            {groupHired(rows, search.hiredGroupSort, search.hiredGroupDir).map((g) => (
              <GroupCard key={g.key} group={g} options={data.partnerOptions} />
            ))}
          </div>
        </>
      )}
    </>
  )
}

const over = (n: number, total: number) => (n === 0 ? `Ninguno de ${formatInt(total)} tiene el monto` : `Sobre ${formatInt(n)} de ${formatInt(total)} pedidos`)

function Tile({ label, value, hint, warn }: { label: string; value: string; hint: string; warn?: boolean }) {
  return (
    <div className={cn('rounded-lg border p-4', warn ? 'border-status-yellow/30 bg-status-yellow-bg' : 'border-border bg-card')}>
      <div className="text-xs font-medium uppercase tracking-wider text-muted-foreground">{label}</div>
      <div className="mt-1 font-heading text-2xl font-bold tracking-tight tabular-nums">{value}</div>
      <div className="mt-0.5 text-xs text-muted-foreground">{hint}</div>
    </div>
  )
}

function GroupSortChips({ search, setSearch }: { search: HiredSearch; setSearch: (n: Partial<HiredSearch>) => void }) {
  return (
    <div className="mb-3">
      <FilterGroup label="Ordenar por">
        {HIRED_GROUP_SORTS.map((s) => {
          const active = search.hiredGroupSort === s
          return (
            <Chip
              key={s}
              active={active}
              onClick={() =>
                setSearch({
                  hiredGroupSort: s,
                  hiredGroupDir: active ? (search.hiredGroupDir === 'desc' ? 'asc' : 'desc') : s === 'name' ? 'asc' : 'desc',
                })
              }
            >
              {HIRED_GROUP_SORT_LABELS[s]}
              {active ? (
                search.hiredGroupDir === 'desc' ? (
                  <ChevronDown className="size-3.5" aria-label="de mayor a menor" />
                ) : (
                  <ChevronUp className="size-3.5" aria-label="de menor a mayor" />
                )
              ) : null}
            </Chip>
          )
        })}
      </FilterGroup>
    </div>
  )
}

// ── Montos ───────────────────────────────────────────────────────────────────

const money = (n: number, currency: string) => (currency === 'USD' ? `US$ ${formatInt(Math.round(n))}` : formatArs(n))
const range = (min: number, max: number, currency: string) =>
  min === max ? money(min, currency) : `${money(min, currency)} a ${money(max, currency)}`

function NoData() {
  return <span className="text-muted-foreground/70">sin dato</span>
}

function BudgetCell({ budget }: { budget: Budget | null }) {
  return budget ? <>{range(budget.min, budget.max, budget.currency)}</> : <NoData />
}

function TotalLine({ label, parts, count }: { label: string; parts: ReadonlyArray<[MoneyTotal, string]>; count: number }) {
  const withData = parts.filter(([t]) => t.n > 0)
  return (
    <span className="tabular-nums">
      <span className="text-muted-foreground">{label}: </span>
      {withData.length === 0 ? (
        <NoData />
      ) : (
        withData.map(([t, currency], i) => (
          <span key={currency}>
            {i > 0 ? ' · ' : ''}
            {range(t.min, t.max, currency)} <span className="text-xs text-muted-foreground">({formatInt(t.n)} de {formatInt(count)})</span>
          </span>
        ))
      )}
    </span>
  )
}

// ── Por proveedor ────────────────────────────────────────────────────────────

function GroupCard({ group: g, options }: { group: HiredGroup; options: ReadonlyArray<PartnerOption> }) {
  // «Sin taller» arranca abierto: es lo que hay que resolver.
  const [open, setOpen] = useState(g.kind === 'none')
  const t: HiredTotals = g.totals
  const disputes = g.rows.filter((r) => r.dispute).length
  return (
    <section className={cn('rounded-lg border bg-card', g.kind === 'none' ? 'border-status-yellow/40' : 'border-border')}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex w-full flex-wrap items-center gap-x-5 gap-y-1 rounded-lg px-4 py-3 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className="flex min-w-56 flex-1 items-center gap-2 font-medium">
          {open ? <ChevronDown className="size-4 shrink-0" aria-hidden /> : <ChevronRight className="size-4 shrink-0" aria-hidden />}
          {g.title}
          <Badge variant="outline">
            {formatInt(t.count)} {t.count === 1 ? 'trabajo' : 'trabajos'}
          </Badge>
          {disputes > 0 ? <DisputeBadge n={disputes} /> : null}
        </span>
        <TotalLine label="Presupuestado" parts={[[t.budget.ARS, 'ARS'], [t.budget.USD, 'USD']]} count={t.count} />
        <TotalLine label="Pagado" parts={[[t.paid, 'ARS']]} count={t.count} />
        <span className="tabular-nums">
          <span className="text-muted-foreground">Último: </span>
          {t.lastDay ? feeDay(t.lastDay) : '—'}
        </span>
      </button>
      {open ? (
        <div className="border-t border-border">
          {g.kind === 'partner' ? (
            <p className="px-4 pt-3 text-xs">
              <Link to="/partners/$partnerId" params={{ partnerId: g.key }} className="text-brand hover:underline">
                Ver la ficha del proveedor
              </Link>
            </p>
          ) : null}
          <HiredTable rows={g.rows} options={options} hideWorkshop={g.kind === 'partner'} bare />
        </div>
      ) : null}
    </section>
  )
}

function DisputeBadge({ n }: { n?: number }) {
  return (
    <Badge variant="outline" className="border-status-red/30 bg-status-red-bg text-status-red" title="El cliente y el equipo dicen cosas distintas.">
      {n && n > 1 ? `${formatInt(n)} en disputa` : 'En disputa'}
    </Badge>
  )
}

// ── La tabla (las dos vistas) ────────────────────────────────────────────────

const SEARCH_KEYS = { sort: 'hiredSort', dir: 'hiredDir' }

function HiredTable({
  rows,
  options,
  sorting,
  hideWorkshop = false,
  bare = false,
}: {
  rows: ReadonlyArray<HiredRow>
  options: ReadonlyArray<PartnerOption>
  /** Con encabezados ordenables (vista Lista). */
  sorting?: HiredSearch
  hideWorkshop?: boolean
  bare?: boolean
}) {
  const head = (label: string, key: HiredSort, align?: 'right', firstClick: 'asc' | 'desc' = 'asc') =>
    sorting ? (
      <SortHeader
        label={label}
        sortKey={key}
        active={sorting.hiredSort === key}
        dir={sorting.hiredDir}
        to="/leads/pedidos/contratados"
        align={align}
        firstClick={firstClick}
        searchKeys={SEARCH_KEYS}
      />
    ) : (
      <TableHead className={align === 'right' ? 'text-right' : undefined}>{label}</TableHead>
    )
  return (
    <div className={cn('overflow-x-auto', !bare && 'rounded-lg border border-border bg-card')}>
      <Table>
        <TableHeader>
          <TableRow>
            {head('Pedido', 'code', undefined, 'desc')}
            {head('Fecha del trabajo', 'day', undefined, 'desc')}
            {hideWorkshop ? null : head('Taller', 'workshop')}
            {head('Vehículo', 'vehicle')}
            {head('Qué se hizo', 'work')}
            {head('Presupuestado', 'budget', 'right', 'desc')}
            {head('Pagado', 'paid', 'right', 'desc')}
            {head('Canal', 'channel')}
            {head('Cobro', 'charge')}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((r) => (
            <HiredTableRow key={r.job.quoteRequestId} row={r} options={options} hideWorkshop={hideWorkshop} />
          ))}
        </TableBody>
      </Table>
    </div>
  )
}

function HiredTableRow({ row: r, options, hideWorkshop }: { row: HiredRow; options: ReadonlyArray<PartnerOption>; hideWorkshop: boolean }) {
  const [assigning, setAssigning] = useState(false)
  return (
    <>
      <TableRow>
        <TableCell className="align-top">
          <Link
            to="/leads/pedidos/$quoteRequestId"
            params={{ quoteRequestId: r.job.quoteRequestId }}
            className="font-mono font-semibold text-brand hover:underline"
          >
            {quotePublicCode(r.job.publicNumber)}
          </Link>
          <div className="mt-1 flex flex-wrap gap-1">
            {r.dispute ? <DisputeBadge /> : null}
            {r.adminAccount ? (
              <Badge variant="outline" title="El pedido es de una cuenta admin del panel. Liquidaciones también lo cuenta.">
                Cuenta admin
              </Badge>
            ) : null}
          </div>
        </TableCell>
        <TableCell className="whitespace-nowrap align-top tabular-nums">
          {feeDay(r.job.jobDay)}
          {r.job.jobDaySource === 'performed_on' ? null : (
            <div className="text-xs text-muted-foreground">
              {r.job.jobDaySource === 'closed_at' ? 'día del cierre' : 'día del pedido'}
            </div>
          )}
        </TableCell>
        {hideWorkshop ? null : (
          <TableCell className="max-w-56 whitespace-normal align-top">
            {r.workshop.kind === 'partner' ? (
              <Link to="/partners/$partnerId" params={{ partnerId: r.workshop.id }} className="text-brand hover:underline">
                {r.workshop.name}
              </Link>
            ) : (
              workshopLabel(r.workshop)
            )}
            {r.workshop.kind === 'none' ? (
              <div className="mt-1">
                <Button type="button" size="sm" variant="outline" onClick={() => setAssigning(!assigning)} aria-expanded={assigning}>
                  {assigning ? 'Cancelar' : 'Asignar taller'}
                </Button>
              </div>
            ) : null}
          </TableCell>
        )}
        <TableCell className="max-w-48 whitespace-normal align-top">
          {r.job.vehicleLabel ?? <span className="text-muted-foreground/70">sin vehículo</span>}
          {r.plate ? <div className="font-mono text-xs tracking-wider text-muted-foreground">{r.plate}</div> : null}
        </TableCell>
        <TableCell className="max-w-72 whitespace-normal align-top">
          {r.work ? (
            <>
              <span className="line-clamp-3" title={r.work}>
                {r.work}
              </span>
              {r.workSource === 'service' ? <div className="text-xs text-muted-foreground">servicio pedido</div> : null}
            </>
          ) : (
            <NoData />
          )}
        </TableCell>
        <TableCell className="whitespace-nowrap text-right align-top tabular-nums">
          <BudgetCell budget={r.budget} />
        </TableCell>
        <TableCell className="whitespace-nowrap text-right align-top tabular-nums">
          {r.paid === null ? <NoData /> : formatArs(r.paid)}
          {r.paid === 0 ? <div className="text-xs text-muted-foreground">fue y no gastó</div> : null}
        </TableCell>
        <TableCell className="whitespace-nowrap align-top">{quoteChannelLabel(r.channel)}</TableCell>
        <TableCell className="whitespace-nowrap align-top">{HIRED_CHARGE_LABELS[r.charge]}</TableCell>
      </TableRow>
      {assigning ? (
        <TableRow>
          <TableCell colSpan={hideWorkshop ? 8 : 9} className="whitespace-normal bg-surface-2">
            <AttributeForm job={r.job} options={options} onDone={() => setAssigning(false)} />
          </TableCell>
        </TableRow>
      ) : null}
    </>
  )
}
