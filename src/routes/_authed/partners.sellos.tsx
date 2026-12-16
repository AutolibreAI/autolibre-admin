import { useRef, useState } from 'react'
import { Link, createFileRoute } from '@tanstack/react-router'
import { Download } from 'lucide-react'
import { exportSealCodesFn, getSealsOverviewFn } from '~/fn/partner-seals'
import { Chip, FilterGroup } from '~/components/Filters'
import { PageHeader, SsrTag } from '~/components/PageHeader'
import { SealCodeGenerator } from '~/components/SealCodeGenerator'
import { Button } from '~/components/ui/button'
import { Card, CardContent } from '~/components/ui/card'
import { Input } from '~/components/ui/input'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '~/components/ui/table'
import { downloadCsvFile } from '~/lib/csv'
import { formatDateTimeBuenosAires, formatInt } from '~/lib/format'
import {
  SEAL_CODES_CSV_HEADER,
  SEAL_CODE_FILTERS,
  SEAL_CODE_FILTER_LABELS,
  SEAL_CODE_STATE_LABELS,
  SEAL_ORIGIN_LABELS,
  compareSealCodes,
  redeemedByLabel,
  sealCodesCsvRows,
  sealOriginLabel,
  sealSearchSchema,
  type Seal,
  type SealCodeRow,
  type SealCodeState,
  type SealSearch,
  type SealSummary,
  type SealedPartner,
} from '~/lib/partner-seals'
import { cn } from '~/lib/utils'

/**
 * Partners › Sellos: los códigos de un sello y quién lo tiene (0178 del backend,
 * AUT-149). Reemplaza el `select` sobre `seal_codes` para saber qué códigos
 * quedan libres y el `curl` a `POST /admin/seal-codes` para pedir una tanda.
 *
 * Lee por SQL, genera por HTTP. No hay otorgar, quitar ni anular: el backend no
 * tiene cómo. → `.claude/rules/partner-seals.md`
 *
 * SSR completo (`true`, el default): todo sale de tres consultas rápidas sobre
 * tablas chicas, los estados los calcula Postgres y las fechas se formatean con
 * la zona fija en Buenos Aires, así que el servidor y el navegador renderizan lo
 * mismo. No hay nada que dependa del navegador para el primer pintado.
 */
export const Route = createFileRoute('/_authed/partners/sellos')({
  validateSearch: sealSearchSchema,
  loaderDeps: ({ search }) => search,
  loader: ({ deps, abortController }) => getSealsOverviewFn({ data: deps, signal: abortController.signal }),
  head: () => ({ meta: [{ title: 'Partners · Sellos — AutoLibre' }] }),
  component: SealsView,
})

const STATE_CLASSES: Record<SealCodeState, string> = {
  free: 'border-brand/30 bg-brand-soft text-brand',
  reserved: 'border-status-yellow/40 bg-status-yellow-bg text-status-yellow',
  redeemed: 'border-status-green/30 bg-status-green-bg text-status-green',
  consumed: 'border-border bg-secondary text-muted-foreground',
}

function SealsView() {
  const data = Route.useLoaderData()
  const search = Route.useSearch()
  const navigate = Route.useNavigate()
  const setSearch = (patch: Partial<SealSearch>) =>
    void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true, resetScroll: false })

  if (!data.available || data.seal === null) {
    return (
      <>
        <PageHeader title="Sellos" actions={<SsrTag>ssr: full</SsrTag>} />
        <Card className="shadow-none">
          <CardContent className="py-6 text-sm">
            {data.available ? (
              <>No hay ningún sello cargado en esta base. Los sellos los da de alta el backend.</>
            ) : (
              <>
                Falta desplegar la migración 0178 del backend (<code>seals</code>, <code>seal_codes</code>,{' '}
                <code>partner_seals</code>) en esta base. Sin ella no se pueden ver ni generar códigos.
              </>
            )}
          </CardContent>
        </Card>
      </>
    )
  }

  const { seal, seals, summary, codes, matched, partners } = data

  return (
    <>
      <PageHeader
        title="Sellos"
        subtitle={`${seal.name} · ${formatInt(summary.total)} ${summary.total === 1 ? 'código' : 'códigos'} en total`}
        actions={<SsrTag>ssr: full</SsrTag>}
      />

      {seals.length > 1 ? (
        <div className="mb-4">
          <FilterGroup label="Sello">
            {seals.map((s) => (
              <Chip key={s.id} active={s.id === seal.id} onClick={() => setSearch({ sealSlug: s.slug })}>
                {s.name}
              </Chip>
            ))}
          </FilterGroup>
        </div>
      ) : null}

      <SummaryTiles summary={summary} />

      {/* `key`: al cambiar de sello, una confirmación a medias no puede quedar apuntando al otro. */}
      <SealCodeGenerator key={seal.id} seal={seal} total={summary.total} />

      <CodesSection seal={seal} codes={codes} matched={matched} search={search} setSearch={setSearch} />

      <PartnersSection seal={seal} partners={partners} />
    </>
  )
}

/** Siempre visibles, también en cero, y sin los filtros: es el panorama del sello. */
function SummaryTiles({ summary }: { summary: SealSummary }) {
  const tiles: Array<{ label: string; value: number; hint: string }> = [
    { label: 'Libres', value: summary.free, hint: 'sin usar' },
    { label: 'Reservados', value: summary.reserved, hint: 'esperan que se apruebe la solicitud' },
    { label: 'Canjeados', value: summary.redeemed, hint: 'ya usados por un taller' },
    { label: 'Consumidos', value: summary.consumed, hint: 'solicitud descartada; no se liberan' },
    { label: 'Talleres con el sello', value: summary.partners, hint: 'lo tienen hoy' },
  ]
  return (
    <dl className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
      {tiles.map((t) => (
        <div key={t.label} className="rounded-lg border border-border bg-card px-4 py-3">
          <dt className="text-xs font-medium text-muted-foreground">{t.label}</dt>
          <dd className="mt-1 font-heading text-2xl font-bold tabular-nums">{formatInt(t.value)}</dd>
          <dd className="text-xs text-muted-foreground">{t.hint}</dd>
        </div>
      ))}
    </dl>
  )
}

function CodesSection({
  seal,
  codes,
  matched,
  search,
  setSearch,
}: {
  seal: Seal
  codes: Array<SealCodeRow>
  matched: number
  search: SealSearch
  setSearch: (patch: Partial<SealSearch>) => void
}) {
  const status = search.sealCodeStatus ?? 'all'
  const filtered = status !== 'all' || Boolean(search.q)
  const exporting = useRef(false)
  const [exportState, setExportState] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null })

  /** Pide tandas hasta el final y recién ahí arma el archivo: nunca baja uno cortado. */
  async function exportCsv() {
    if (exporting.current) return
    exporting.current = true
    setExportState({ busy: true, error: null })
    try {
      const all: Array<SealCodeRow> = []
      let after: string | undefined
      do {
        const chunk = await exportSealCodesFn({
          data: { sealSlug: seal.slug, sealCodeStatus: search.sealCodeStatus, q: search.q, after },
        })
        all.push(...chunk.codes)
        after = chunk.next ?? undefined
      } while (after !== undefined)
      downloadCsvFile(
        `codigos-${seal.slug}${status === 'all' ? '' : `-${status}`}.csv`,
        SEAL_CODES_CSV_HEADER,
        sealCodesCsvRows(all.sort(compareSealCodes), formatDateTimeBuenosAires),
      )
      setExportState({ busy: false, error: null })
    } catch {
      setExportState({ busy: false, error: 'No se pudo armar el CSV completo, así que no se bajó nada. Probá de nuevo.' })
    } finally {
      exporting.current = false
    }
  }

  return (
    <section className="mb-6">
      <h2 className="mb-3 text-base font-semibold">Códigos</h2>

      <div className="mb-3 flex flex-wrap items-end gap-4">
        <label className="space-y-1.5">
          <span className="block text-xs font-medium uppercase tracking-wider text-muted-foreground">Buscar código</span>
          <Input
            key={search.q ?? ''}
            defaultValue={search.q ?? ''}
            placeholder="Con o sin guiones"
            className="h-8 w-48"
            onBlur={(e) => setSearch({ q: e.target.value.trim() || undefined })}
            onKeyDown={(e) => {
              if (e.key === 'Enter') setSearch({ q: e.currentTarget.value.trim() || undefined })
            }}
          />
        </label>
        <FilterGroup label="Estado">
          {SEAL_CODE_FILTERS.map((f) => (
            <Chip
              key={f}
              active={status === f}
              onClick={() => setSearch({ sealCodeStatus: f === 'all' ? undefined : f })}
            >
              {SEAL_CODE_FILTER_LABELS[f]}
            </Chip>
          ))}
        </FilterGroup>
        <Button
          size="sm"
          variant="outline"
          className="ml-auto"
          disabled={exportState.busy || matched === 0}
          onClick={() => void exportCsv()}
        >
          <Download className="size-3.5" aria-hidden />
          {exportState.busy ? 'Armando el CSV…' : `Exportar CSV (${formatInt(matched)})`}
        </Button>
      </div>

      {exportState.error ? (
        <p role="alert" className="mb-3 text-sm text-destructive">
          {exportState.error}
        </p>
      ) : null}

      {matched > codes.length ? (
        <p className="mb-3 rounded-md border border-status-yellow/40 bg-status-yellow-bg px-3 py-2 text-sm text-status-yellow">
          Se ven los {formatInt(codes.length)} más nuevos de {formatInt(matched)}. Buscá o filtrá para ver el resto; el
          CSV los trae todos.
        </p>
      ) : null}

      <div className="rounded-lg border border-border bg-card">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Código</TableHead>
              <TableHead>Estado</TableHead>
              <TableHead>Taller o solicitud</TableHead>
              <TableHead>Usado</TableHead>
              <TableHead>Generado</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {codes.length === 0 ? (
              <TableRow>
                <TableCell colSpan={5} className="py-6 text-center text-muted-foreground">
                  {filtered ? 'Ningún código coincide con los filtros.' : 'Todavía no se generaron códigos de este sello.'}
                </TableCell>
              </TableRow>
            ) : (
              codes.map((c) => <CodeTableRow key={c.id} code={c} />)
            )}
          </TableBody>
        </Table>
      </div>
      <p className="mt-2 text-xs text-muted-foreground">Las fechas están en hora de Buenos Aires.</p>
    </section>
  )
}

const LINK_CLASS = 'font-medium text-foreground underline-offset-2 hover:underline'

function CodeTableRow({ code: c }: { code: SealCodeRow }) {
  const redeemedBy = redeemedByLabel(c)
  return (
    <TableRow className="align-top">
      <TableCell className="font-mono">{c.code}</TableCell>
      <TableCell>
        <span className={cn('whitespace-nowrap rounded-md border px-2 py-0.5 text-xs', STATE_CLASSES[c.state])}>
          {SEAL_CODE_STATE_LABELS[c.state]}
        </span>
      </TableCell>
      <TableCell>
        {c.partnerId ? (
          <div>
            <Link to="/partners/$partnerId" params={{ partnerId: c.partnerId }} className={LINK_CLASS}>
              {c.partnerName ?? 'Taller sin nombre'}
            </Link>
          </div>
        ) : null}
        {c.applicationId ? (
          <div className={cn(c.partnerId && 'text-xs')}>
            <span className="text-muted-foreground">Solicitud: </span>
            <Link to="/solicitudes/$applicationId" params={{ applicationId: c.applicationId }} className={LINK_CLASS}>
              {c.applicationName ?? 'sin nombre'}
            </Link>
          </div>
        ) : null}
        {!c.partnerId && !c.applicationId ? <span className="text-muted-foreground">—</span> : null}
      </TableCell>
      <TableCell className="text-xs text-muted-foreground">
        {c.redeemedAt ? (
          <>
            <div className="text-foreground">Canjeado el {formatDateTimeBuenosAires(c.redeemedAt)}</div>
            {c.origin ? (
              <div>
                {SEAL_ORIGIN_LABELS[c.origin]}
                {redeemedBy ? ` · ${redeemedBy}` : ''}
              </div>
            ) : null}
          </>
        ) : null}
        {c.reservedAt ? <div>Reservado el {formatDateTimeBuenosAires(c.reservedAt)}</div> : null}
        {!c.redeemedAt && !c.reservedAt ? '—' : null}
      </TableCell>
      <TableCell className="text-xs text-muted-foreground">
        <div className="text-foreground">{formatDateTimeBuenosAires(c.createdAt)}</div>
        <div>{c.createdByEmail ?? 'admin borrado'}</div>
      </TableCell>
    </TableRow>
  )
}

function PartnersSection({ seal, partners }: { seal: Seal; partners: Array<SealedPartner> }) {
  return (
    <section>
      <h2 className="mb-3 text-base font-semibold">Talleres con el sello</h2>
      <div className="rounded-lg border border-border bg-card">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Taller</TableHead>
              <TableHead>Desde</TableHead>
              <TableHead>Origen</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {partners.length === 0 ? (
              <TableRow>
                <TableCell colSpan={3} className="py-6 text-center text-muted-foreground">
                  Ningún taller tiene «{seal.name}» todavía.
                </TableCell>
              </TableRow>
            ) : (
              partners.map((p) => (
                <TableRow key={p.partnerId}>
                  <TableCell>
                    <Link to="/partners/$partnerId" params={{ partnerId: p.partnerId }} className={LINK_CLASS}>
                      {p.partnerName}
                    </Link>
                  </TableCell>
                  <TableCell>{formatDateTimeBuenosAires(p.grantedAt)}</TableCell>
                  <TableCell className="text-muted-foreground">{sealOriginLabel(p.origin)}</TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>
    </section>
  )
}
