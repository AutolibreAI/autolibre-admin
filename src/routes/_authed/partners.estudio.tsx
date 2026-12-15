import { Link, createFileRoute } from '@tanstack/react-router'
import { listPartnerProfileFactsFn } from '~/fn/partner-profile'
import { profileTipsBlock } from '~/lib/partner-profile-tips'
import type { PartnerProfileFacts } from '~/lib/partner-profile-tips'
import { Copy, FileText } from 'lucide-react'
import { useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { getServiceCatalog, listMarketplacePartners, listPartnerZonesFn } from '~/fn/partners'
import { listQuoteRequestRubrosFn, listQuoteRequestsFn } from '~/fn/quote-requests'
import { Chip, FilterGroup } from '~/components/Filters'
import { MockBanner } from '~/components/MockBanner'
import { MultiSelect } from '~/components/MultiSelect'
import { PageHeader, SsrTag } from '~/components/PageHeader'
import { ProposalLoadStatus } from '~/components/ProposalLoadStatus'
import { useProposalFacts } from '~/components/useProposalFacts'
import { Badge } from '~/components/ui/badge'
import { Button } from '~/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '~/components/ui/select'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '~/components/ui/sheet'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '~/components/ui/table'
import { Textarea } from '~/components/ui/textarea'
import { partnerStudyExtrasMock } from '~/mocks/partner-study'
import { formatDate, formatInt } from '~/lib/format'
import {
  PROPOSAL_COUNT_START,
  countableMonths,
  monthLabel,
} from '~/lib/partner-plans'
import {
  NORTH_STAR_MINUTES,
  NORTH_STAR_PROPOSALS,
  STUDY_PERIODS,
  formatMinutes,
  lastDaysRange,
  monthRange,
  northStar,
  partnerMonthlyReport,
  STUDY_DEPENDENCY_LABELS,
  STUDY_METRIC_DEPENDENCIES,
  partnerStudySearchSchema,
  confirmedStudy,
  outreachStudy,
  proposalsByRubro,
  studyRows,
} from '~/lib/partner-study'
import { getStudyRealDataFn, type StudyRealData } from '~/fn/partner-study'
import { quoteChannelLabel } from '~/lib/quote-requests'
import { cn } from '~/lib/utils'
import type { PartnerOutreachStudy, PartnerStudyRow, StudyPartnerRef } from '~/lib/partner-study'

/**
 * Estudio de proveedores: ranking, dormidos, y un reporte mensual por
 * proveedor listo para pegar en WhatsApp.
 *
 * Las propuestas son reales (las mismas que Partners › Propuestas, mismo hook y
 * misma cache). Desde el 2026-12-09 también son reales los despachos por
 * WhatsApp (`partner_outreach`: le llegaron, tasa y tiempo de respuesta,
 * vencidos), los confirmados y las disputas (`~/server/partner-study.repo`).
 * Siguen de ejemplo las vistas y clics del perfil. Sin planes: el filtro es
 * con / sin paquete vigente.
 *
 * `ssr: 'data-only'`: el período se mide contra el reloj del navegador y las
 * propuestas se cargan ahí.
 */
export const Route = createFileRoute('/_authed/partners/estudio')({
  validateSearch: partnerStudySearchSchema,
  ssr: 'data-only',
  loader: async ({ abortController }) => {
    const signal = abortController.signal
    const [quotes, partners, zones, catalog, profileFacts, real] = await Promise.all([
      listQuoteRequestsFn({ data: { quoteStatus: 'all', quoteShowDuplicates: false }, signal }),
      listMarketplacePartners({ data: {}, signal }),
      listPartnerZonesFn({ signal }),
      getServiceCatalog({ signal }),
      listPartnerProfileFactsFn({ signal }),
      // Despachos por WhatsApp, confirmados y paquetes vigentes (2026-12-09). Si
      // falla, las columnas dicen que falta el dato; el resto de la pantalla sigue.
      getStudyRealDataFn({ signal }).catch(() => ({ outreach: null, confirmed: null, withPackage: null })),
    ])
    const requests =
      'rows' in quotes
        ? quotes.rows
            .filter((r) => r.status !== 'closed' || (r.closedAt ?? '') >= PROPOSAL_COUNT_START)
            .map((r) => ({ id: r.id, createdAt: r.createdAt, channel: r.channel }))
        : null
    // El rubro de cada pedido (operador > IA). Sólo slugs: nada de la persona.
    const rubrosByRequest = requests
      ? await listQuoteRequestRubrosFn({ data: { quoteRequestIds: requests.map((r) => r.id) }, signal })
      : []
    const refs: Array<StudyPartnerRef> = partners.map((p) => ({
      id: p.id,
      name: p.name,
      tier: p.tier,
      status: p.status,
      coverageZone: p.coverageZone,
      categorySlugs: p.categories.map((c) => c.slug),
    }))
    return {
      requests,
      partners: refs,
      zones,
      rubros: catalog.map((f) => ({ slug: f.slug, name: f.name })),
      rubrosByRequest,
      profileFacts,
      real,
    }
  },
  head: () => ({ meta: [{ title: 'Partners · Estudio — AutoLibre' }] }),
  component: PartnerStudy,
})

const pct = (v: number | null) => (v === null ? '—' : `${Math.round(v)} %`)

/** Separa el resumen del mes y «Cómo mejorar tu perfil» en el reporte. */
const PARAGRAPH = '\n\n'

function PartnerStudy() {
  const { requests, partners, zones, rubros, rubrosByRequest, profileFacts, real } = Route.useLoaderData()
  const profileById = useMemo(() => new Map(profileFacts.map((f) => [f.partnerId, f])), [profileFacts])
  const search = Route.useSearch()
  const navigate = Route.useNavigate()
  const setSearch = (next: Partial<typeof search>) =>
    navigate({ search: { ...search, ...next }, replace: true, resetScroll: false })

  const load = useProposalFacts(requests ?? [])

  const now = useMemo(() => new Date(), [])
  const range = lastDaysRange(search.studyPeriod, now)
  const allRows = useMemo(() => studyRows(load.facts, partners, range), [load.facts, partners, range.from])
  const outreachBy = useMemo(() => (real.outreach ? outreachStudy(real.outreach, range) : null), [real.outreach, range.from])
  const confirmedBy = useMemo(() => (real.confirmed ? confirmedStudy(real.confirmed, range) : null), [real.confirmed, range.from])
  const withPackage = useMemo(() => (real.withPackage ? new Set(real.withPackage) : null), [real.withPackage])
  const star = useMemo(() => northStar(load.facts, range), [load.facts, range.from])
  const byRubro = useMemo(
    () =>
      proposalsByRubro(
        load.facts,
        new Map(rubrosByRequest.map((r) => [r.quoteRequestId, r])),
        new Map(rubros.map((r) => [r.slug, r.name])),
        range,
      ),
    [load.facts, rubrosByRequest, rubros, range.from],
  )

  const rows = allRows.filter(
    (r) =>
      (search.studyZones.length === 0 ||
        search.studyZones.some((z) => r.coverageZone.toLowerCase().includes(z.toLowerCase()))) &&
      (search.studyRubros.length === 0 || search.studyRubros.some((s) => r.categorySlugs.includes(s))) &&
      (search.studyPackage === 'all' ||
        withPackage === null ||
        (search.studyPackage === 'with') === withPackage.has(r.partnerId)),
  )
  const active = rows.filter((r) => !r.dormant)
  const dormant = rows.filter((r) => r.dormant && r.status === 'active')
  const [reportFor, setReportFor] = useState<PartnerStudyRow | null>(null)

  if (requests === null) {
    return (
      <>
        <PageHeader title="Estudio de proveedores" actions={<SsrTag>ssr: data-only</SsrTag>} />
        <p className="text-sm text-muted-foreground">Esta base no tiene la tabla de pedidos.</p>
      </>
    )
  }

  return (
    <>
      <PageHeader
        title="Estudio de proveedores"
        subtitle={`Últimos ${search.studyPeriod} días · desde el 27/10/2026 como máximo`}
        actions={<SsrTag>ssr: data-only</SsrTag>}
      />

      <MockBanner
        items={[
          'Propuestas, elegidas, sin decisión, tiempo de respuesta, canal, dormidos y el «3 en menos de 1 h» son reales.',
          'Pedidos que le llegaron, tasa y tiempo de respuesta y vencidos sin respuesta salen de los despachos por WhatsApp del sistema (partner_outreach): cubren SÓLO lo despachado por el sistema, no las derivaciones a mano.',
          'Confirmados = propuesta del taller elegida y resultado «fue» (según la persona o el equipo); en disputa, cuando uno dice «fue» y el otro «no fue». Vistas y clics del perfil siguen de ejemplo (en cursiva).',
          'Propuestas por rubro usa el rubro que guardó el operador o, si no hay, el que sugirió la IA. Por urgencia no se puede: el pedido no la guarda.',
        ]}
      />

      <div className="mb-4 flex flex-wrap items-end gap-5">
        <FilterGroup label="Período">
          {STUDY_PERIODS.map((p) => (
            <Chip key={p} active={search.studyPeriod === p} onClick={() => setSearch({ studyPeriod: p })}>
              {p} días
            </Chip>
          ))}
        </FilterGroup>
        <div className="w-56 space-y-1.5">
          <span className="text-xs font-medium uppercase tracking-wider text-muted-foreground">Zona</span>
          <MultiSelect
            label="Zona"
            options={zones.map((z) => ({ value: z, label: z }))}
            selected={search.studyZones}
            onChange={(v) => setSearch({ studyZones: v })}
            placeholder="Todas"
          />
        </div>
        <FilterGroup label="Paquete">
          {(
            [
              ['all', 'Todos'],
              ['with', 'Con paquete vigente'],
              ['without', 'Sin paquete'],
            ] as const
          ).map(([v, label]) => (
            <Chip
              key={v}
              active={search.studyPackage === v}
              onClick={() => setSearch({ studyPackage: v })}
            >
              {label}
            </Chip>
          ))}
        </FilterGroup>
        {withPackage === null ? (
          <span className="text-xs text-muted-foreground">Falta el dato de paquetes (migración 044).</span>
        ) : null}
        <div className="w-56 space-y-1.5">
          <span className="text-xs font-medium uppercase tracking-wider text-muted-foreground">Rubro</span>
          <MultiSelect
            label="Rubro"
            options={rubros.map((r) => ({ value: r.slug, label: r.name }))}
            selected={search.studyRubros}
            onChange={(v) => setSearch({ studyRubros: v })}
            placeholder="Todos"
          />
        </div>
      </div>

      <dl className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Tile
          label={`Pedidos con ${NORTH_STAR_PROPOSALS} propuestas en menos de ${NORTH_STAR_MINUTES} min`}
          value={`${formatInt(star.withThreeUnderHour)} de ${formatInt(star.requests)}`}
          hint={`${formatInt(star.withThree)} llegaron a ${NORTH_STAR_PROPOSALS} propuestas en algún momento`}
        />
        <Tile label="Propuestas en el período" value={formatInt(active.reduce((a, r) => a + r.sent + r.withdrawn, 0))} />
        <Tile label="Proveedores con propuestas" value={formatInt(active.length)} />
        <Tile label="Proveedores dormidos" value={formatInt(dormant.length)} hint="activos, sin propuestas en el período" />
      </dl>

      <ProposalLoadStatus load={load} />

      <div className="mb-8 overflow-x-auto rounded-lg border border-border bg-card">
        <Table className="min-w-[1240px]">
          <TableHeader>
            <TableRow>
              <TableHead>Proveedor</TableHead>
              <TableHead className="text-right">Enviadas</TableHead>
              <TableHead className="text-right">Elegida / otra / sin decisión</TableHead>
              <TableHead className="text-right">Mediana de respuesta</TableHead>
              <TableHead>Por canal</TableHead>
              <TableHead className="text-right" title="Despachos por WhatsApp del sistema">Le llegaron · respondió</TableHead>
              <TableHead className="text-right">Tiempo de respuesta</TableHead>
              <TableHead className="text-right">Vencidos sin respuesta</TableHead>
              <TableHead className="text-right">Confirmados · disputas</TableHead>
              <TableHead className="text-right italic">Vistas · clics</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {active.length === 0 ? (
              <TableRow>
                <TableCell colSpan={11} className="py-10 text-center text-sm text-muted-foreground">
                  {load.loading ? 'Cargando propuestas…' : 'Ningún proveedor con propuestas en este período y filtro.'}
                </TableCell>
              </TableRow>
            ) : (
              active.map((r) => (
                <StudyRow
                  key={r.partnerId}
                  row={r}
                  outreach={outreachBy === null ? undefined : (outreachBy.get(r.partnerId) ?? null)}
                  confirmed={confirmedBy === null ? undefined : (confirmedBy.get(r.partnerId) ?? { confirmed: 0, disputed: 0 })}
                  onReport={() => setReportFor(r)}
                />
              ))
            )}
          </TableBody>
        </Table>
      </div>

      <section className="mb-8">
        <h2 className="mb-2 font-heading text-base font-semibold">Propuestas por rubro del pedido</h2>
        <p className="mb-3 max-w-3xl text-sm text-muted-foreground">
          Últimos {search.studyPeriod} días, todos los proveedores (los filtros de arriba no aplican acá). Un pedido con
          dos rubros cuenta en los dos, así que la suma puede pasar el total. «Por IA» = pedidos cuyo rubro sólo lo
          sugirió el clasificador del backend y nadie lo confirmó; «del bot» = pedidos sin IA ni corrección cuyo rubro
          lo sugirió el bot de WhatsApp.
        </p>
        <div className="overflow-x-auto rounded-lg border border-border bg-card">
          <Table className="min-w-[560px]">
            <TableHeader>
              <TableRow>
                <TableHead>Rubro</TableHead>
                <TableHead className="text-right">Pedidos</TableHead>
                <TableHead className="text-right">Propuestas</TableHead>
                <TableHead className="text-right">Elegidas</TableHead>
                <TableHead className="text-right">Por IA</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {byRubro.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={5} className="py-8 text-center text-sm text-muted-foreground">
                    {load.loading ? 'Cargando propuestas…' : 'Sin propuestas en este período.'}
                  </TableCell>
                </TableRow>
              ) : (
                byRubro.map((r) => (
                  <TableRow key={r.slug ?? 'sin-rubro'}>
                    <TableCell className={cn(r.slug === null && 'text-muted-foreground')}>{r.name}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatInt(r.requests)}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatInt(r.proposals)}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatInt(r.selected)}</TableCell>
                    <TableCell className="text-right tabular-nums text-muted-foreground">
                      {r.slug === null ? '—' : formatInt(r.fromAi)}
                      {r.slug !== null && r.fromBot > 0 ? ` · ${formatInt(r.fromBot)} del bot` : ''}
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </div>
      </section>

      <section className="mb-8">
        <h2 className="mb-2 font-heading text-base font-semibold">Qué falta para cada métrica</h2>
        <div className="overflow-x-auto rounded-lg border border-border bg-card">
          <Table className="min-w-[860px]">
            <TableHeader>
              <TableRow>
                <TableHead>Métrica</TableHead>
                <TableHead>Hoy</TableHead>
                <TableHead>La frena</TableHead>
                <TableHead>Detalle</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {STUDY_METRIC_DEPENDENCIES.map((m) => (
                <TableRow key={m.metric}>
                  <TableCell className="text-sm font-medium">{m.metric}</TableCell>
                  <TableCell>
                    <Badge
                      variant="outline"
                      className={cn(
                        m.status === 'real' && 'border-status-green/30 bg-status-green-bg text-status-green',
                        m.status === 'partial' && 'border-status-yellow/30 bg-status-yellow-bg text-status-yellow',
                        m.status === 'blocked' && 'border-status-red/30 bg-status-red-bg text-status-red',
                      )}
                    >
                      {m.status === 'real' ? 'Real' : m.status === 'partial' ? 'Parcial' : 'Bloqueada'}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-xs">
                    {m.blockedBy.length === 0 ? '—' : m.blockedBy.map((d) => STUDY_DEPENDENCY_LABELS[d]).join(' · ')}
                  </TableCell>
                  <TableCell className="max-w-md text-xs text-muted-foreground">{m.note}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </section>

      <section>
        <h2 className="mb-2 font-heading text-base font-semibold">Proveedores dormidos ({formatInt(dormant.length)})</h2>
        <p className="mb-3 text-sm text-muted-foreground">
          Activos, que no recibieron ninguna propuesta en los últimos {search.studyPeriod} días.
        </p>
        <details className="rounded-lg border border-border bg-card px-4 py-3">
          <summary className="cursor-pointer text-sm">Ver la lista</summary>
          <ul className="mt-2 columns-1 gap-6 text-sm sm:columns-2 lg:columns-3">
            {dormant.map((r) => (
              <li key={r.partnerId} className="py-0.5">
                <Link to="/partners/$partnerId" params={{ partnerId: r.partnerId }} className="hover:underline">
                  {r.name}
                </Link>
                <span className="text-xs text-muted-foreground"> · {r.coverageZone}</span>
              </li>
            ))}
          </ul>
        </details>
      </section>

      <ReportSheet
        row={reportFor}
        real={real}
        facts={load.facts}
        partners={partners}
        profile={reportFor ? (profileById.get(reportFor.partnerId) ?? null) : null}
        onClose={() => setReportFor(null)}
      />
    </>
  )
}

function StudyRow({
  row: r,
  outreach,
  confirmed,
  onReport,
}: {
  row: PartnerStudyRow
  /** `undefined` = falta el dato (sin `partner_outreach`); `null` = no se le despachó nada. */
  outreach: PartnerOutreachStudy | null | undefined
  confirmed: { confirmed: number; disputed: number } | undefined
  onReport: () => void
}) {
  const total = r.sent + r.withdrawn
  const x = partnerStudyExtrasMock(r.partnerId, total)
  return (
    <TableRow>
      <TableCell>
        <div className="flex flex-wrap items-center gap-1.5">
          <Link to="/partners/$partnerId" params={{ partnerId: r.partnerId }} className="font-medium hover:underline">
            {r.name}
          </Link>
          {r.tier === 'founding' ? <Badge variant="outline">Aliado</Badge> : null}
        </div>
        <p className="text-xs text-muted-foreground">
          {r.coverageZone}
          {r.lastProposalAt ? ` · última ${formatDate(r.lastProposalAt)}` : ''}
        </p>
      </TableCell>
      <TableCell className="text-right tabular-nums">
        {formatInt(total)}
        {r.withdrawn > 0 ? <span className="block text-xs text-muted-foreground">{r.withdrawn} retirada(s)</span> : null}
      </TableCell>
      <TableCell className="text-right tabular-nums">
        {r.selected} / {r.notSelected} / {r.undecided}
      </TableCell>
      <TableCell className="text-right tabular-nums">{formatMinutes(r.medianResponseMinutes)}</TableCell>
      <TableCell className="text-xs">
        {Object.entries(r.byChannel)
          .map(([c, n]) => `${quoteChannelLabel(c)} ${n}`)
          .join(' · ')}
      </TableCell>
      {outreach === undefined ? (
        <TableCell colSpan={3} className="text-right text-xs text-muted-foreground">
          falta el dato (partner_outreach)
        </TableCell>
      ) : (
        <>
          <TableCell className="text-right tabular-nums">
            {outreach ? `${outreach.dispatched} · ${pct(outreach.responseRate)}` : '0'}
          </TableCell>
          <TableCell className="text-right tabular-nums">
            {outreach ? formatMinutes(outreach.medianResponseMinutes) : '—'}
          </TableCell>
          <TableCell className={cn('text-right tabular-nums', (outreach?.expired ?? 0) > 0 && 'text-status-yellow')}>
            {outreach ? outreach.expired : '—'}
          </TableCell>
        </>
      )}
      <TableCell className="text-right tabular-nums">
        {confirmed === undefined ? (
          <span className="text-xs text-muted-foreground">falta el dato</span>
        ) : (
          <>
            {confirmed.confirmed} · <span className={cn(confirmed.disputed > 0 && 'text-status-yellow')}>{confirmed.disputed}</span>
          </>
        )}
      </TableCell>
      <TableCell className="text-right tabular-nums italic">
        {x.profileViews} · {x.contactClicks}
      </TableCell>
      <TableCell>
        <Button size="xs" variant="outline" className="gap-1" onClick={onReport}>
          <FileText aria-hidden /> Reporte
        </Button>
      </TableCell>
    </TableRow>
  )
}

function ReportSheet({
  row,
  real,
  facts,
  partners,
  profile,
  onClose,
}: {
  row: PartnerStudyRow | null
  real: StudyRealData
  facts: ReturnType<typeof useProposalFacts>['facts']
  partners: Array<StudyPartnerRef>
  /** Qué tiene cargado su perfil, para «Cómo mejorar tu perfil». */
  profile: PartnerProfileFacts | null
  onClose: () => void
}) {
  const months = useMemo(() => countableMonths(new Date()), [])
  const [month, setMonth] = useState(months[0]!)
  const [copied, setCopied] = useState(false)

  // El reporte es por mes calendario, no por el período del ranking: las filas
  // se recalculan para ese mes, con los mismos datos.
  const monthRows = useMemo(() => studyRows(facts, partners, monthRange(month)), [facts, partners, month])
  const monthOutreach = useMemo(() => (real.outreach ? outreachStudy(real.outreach, monthRange(month)) : null), [real.outreach, month])
  const monthConfirmed = useMemo(() => (real.confirmed ? confirmedStudy(real.confirmed, monthRange(month)) : null), [real.confirmed, month])
  const mine = row ? monthRows.find((r) => r.partnerId === row.partnerId) : undefined
  const tips = profileTipsBlock(profile)
  const text =
    row && mine
      ? [
          partnerMonthlyReport(mine, month, monthRows, {
            outreach: monthOutreach ? (monthOutreach.get(mine.partnerId) ?? null) : null,
            confirmed: monthConfirmed ? (monthConfirmed.get(mine.partnerId)?.confirmed ?? 0) : null,
          }),
          tips,
        ]
          .filter(Boolean)
          .join(PARAGRAPH)
      : ''

  return (
    <Sheet open={row !== null} onOpenChange={(o) => (o ? null : onClose())}>
      <SheetContent side="right" className="w-full max-w-full overflow-y-auto bg-card sm:w-[32rem]">
        <div className="border-b border-border px-5 py-4 pr-10">
          <SheetTitle>Reporte para {row?.name}</SheetTitle>
          <SheetDescription className="mt-0.5 leading-relaxed">
            Texto para pegar en WhatsApp. No nombra clientes ni a otros proveedores: la zona va como mediana
            anónima, y sólo si hay 3 o más proveedores más en la misma zona. «Cómo mejorar tu perfil» sale de
            reglas fijas según lo que le falta cargar (servicios, ubicación, logo, descripción, horarios,
            dirección, WhatsApp y links).
          </SheetDescription>
        </div>
        <div className="space-y-3 px-5 py-5">
          <Select value={month} onValueChange={(v) => setMonth(v)}>
            <SelectTrigger className="w-full" aria-label="Mes">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {months.map((m) => (
                <SelectItem key={m} value={m}>
                  {monthLabel(m)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Textarea readOnly rows={14} value={text} className="font-mono text-xs" />
          <Button
            size="sm"
            className="gap-1.5"
            disabled={!text}
            onClick={() =>
              void navigator.clipboard.writeText(text).then(() => {
                setCopied(true)
                setTimeout(() => setCopied(false), 2000)
              })
            }
          >
            <Copy className="size-3.5" aria-hidden /> {copied ? 'Copiado' : 'Copiar'}
          </Button>
        </div>
      </SheetContent>
    </Sheet>
  )
}

function Tile({ label, value, hint }: { label: string; value: string; hint?: ReactNode }) {
  return (
    <div className="rounded-lg border border-border bg-card px-3 py-2">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="font-heading text-lg font-semibold tabular-nums">{value}</dd>
      {hint ? <dd className="text-xs text-muted-foreground">{hint}</dd> : null}
    </div>
  )
}
