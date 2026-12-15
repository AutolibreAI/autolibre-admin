import { Fragment, useState } from 'react'
import { Link, useRouter } from '@tanstack/react-router'
import { ChevronDown, ChevronRight, ChevronUp, ChevronsUpDown } from 'lucide-react'
import { setRedemptionTestFn } from '~/fn/partner-referrals'
import { Badge } from '~/components/ui/badge'
import { Button } from '~/components/ui/button'
import { Input } from '~/components/ui/input'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '~/components/ui/table'
import { formatDateTimeBuenosAires, formatInt } from '~/lib/format'
import {
  REDEMPTION_EXCLUSION_LABELS,
  filterSortReferralPartners,
  redemptionExclusions,
  summarizeReferralCodes,
  summarizeReferralPartners,
  type ReferralCodeSummary,
  type ReferralPartnerSortKey,
  type ReferralRedemption,
  type ReferralRedemptionsResult,
} from '~/lib/partner-referrals'
import { cn } from '~/lib/utils'

/**
 * Taller de cabecera: por código y quién lo canjeó (2026-12-09). Se usa en
 * Partners › Taller de cabecera (todos los talleres) y en la ficha de cada
 * proveedor (`showPartner={false}`). Los conteos excluyen cuentas admin,
 * miembros del taller y canjes marcados «prueba» (049); la lista los muestra
 * igual, apagados y con el motivo.
 */
export function ReferralRedemptions({
  data,
  showPartner = true,
}: {
  data: ReferralRedemptionsResult
  showPartner?: boolean
}) {
  if (!data.available) {
    return <p className="text-sm text-muted-foreground">Falta el dato: {data.missing}.</p>
  }
  const summaries = summarizeReferralCodes(data.codes, data.redemptions)
  if (summaries.length === 0) {
    return <p className="text-sm text-muted-foreground">{showPartner ? 'Ningún taller tiene códigos de taller de cabecera.' : 'Este taller no tiene códigos de taller de cabecera.'}</p>
  }
  return (
    <div className="space-y-5">
      {!data.testsAvailable ? (
        <p className="text-xs text-status-yellow">
          Falta aplicar la migración 049 (<code className="font-mono">ops.referral_redemption_test</code>): no se puede
          marcar «prueba» en esta base. Admin y miembros del taller igual se excluyen.
        </p>
      ) : null}
      {showPartner ? (
        <ReferralsByPartner data={data} />
      ) : (
        <>
          <CodesTable summaries={summaries} showPartner={false} />
          <div>
            <h3 className="mb-1 font-heading text-sm font-semibold">Canjes ({formatInt(data.redemptions.length)})</h3>
            <p className="mb-2 text-xs text-muted-foreground">
              Pedidos después del canje sin duplicados. «Contrató con el taller» = un pedido posterior con la propuesta
              de este taller elegida y resultado «fue». Horas de Buenos Aires.
            </p>
            {data.redemptions.length === 0 ? (
              <p className="text-sm text-muted-foreground">Nadie canjeó un código todavía.</p>
            ) : (
              <RedemptionsTable redemptions={data.redemptions} showPartner={false} testsAvailable={data.testsAvailable} />
            )}
          </div>
        </>
      )}
    </div>
  )
}

function CodesTable({ summaries, showPartner }: { summaries: ReadonlyArray<ReferralCodeSummary>; showPartner: boolean }) {
  return (
    <div className="overflow-x-auto rounded-lg border border-border bg-card">
      <Table>
        <TableHeader>
          <TableRow>
            {showPartner ? <TableHead>Taller</TableHead> : null}
            <TableHead>Código</TableHead>
            <TableHead>Etiqueta</TableHead>
            <TableHead>Estado</TableHead>
            <TableHead>Alta</TableHead>
            <TableHead className="text-right">Canjes</TableHead>
            <TableHead className="text-right">Vigentes</TableHead>
            <TableHead className="text-right">Quitados</TableHead>
            <TableHead className="text-right">Excluidos</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {summaries.map((s) => (
            <TableRow key={s.codeId}>
              {showPartner ? (
                <TableCell>
                  <Link to="/partners/$partnerId" params={{ partnerId: s.partnerId }} className="text-brand hover:underline">
                    {s.partnerName}
                  </Link>
                </TableCell>
              ) : null}
              <TableCell className="font-mono font-semibold">{s.code}</TableCell>
              <TableCell className="text-sm text-muted-foreground">{s.label ?? '—'}</TableCell>
              <TableCell>
                <Badge variant="outline">{s.status === 'active' ? 'Activo' : s.status === 'disabled' ? 'Desactivado' : s.status}</Badge>
              </TableCell>
              <TableCell className="tabular-nums">{s.createdOn}</TableCell>
              <TableCell className="text-right font-medium tabular-nums">{formatInt(s.total)}</TableCell>
              <TableCell className="text-right tabular-nums">{formatInt(s.current)}</TableCell>
              <TableCell className="text-right tabular-nums">{formatInt(s.removed)}</TableCell>
              <TableCell className="text-right tabular-nums text-muted-foreground">{formatInt(s.rawTotal - s.total)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  )
}

function RedemptionsTable({
  redemptions,
  showPartner,
  testsAvailable,
}: {
  redemptions: ReadonlyArray<ReferralRedemption>
  showPartner: boolean
  testsAvailable: boolean
}) {
  return (
    <div className="overflow-x-auto rounded-lg border border-border bg-card">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Usuario</TableHead>
            {showPartner ? <TableHead>Taller</TableHead> : null}
            <TableHead>Código</TableHead>
            <TableHead>Canjeó</TableHead>
            <TableHead>Lo quitó</TableHead>
            <TableHead className="text-right">Autos activos</TableHead>
            <TableHead className="text-right">Pedidos después</TableHead>
            <TableHead>Contrató con el taller</TableHead>
            <TableHead>Cuenta</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {redemptions.map((r) => (
            <RedemptionRow key={r.id} r={r} showPartner={showPartner} testsAvailable={testsAvailable} />
          ))}
        </TableBody>
      </Table>
    </div>
  )
}

/**
 * Vista de Partners › Taller de cabecera (2026-12-09): una fila por TALLER,
 * con búsqueda por nombre, orden por columna y una flecha que despliega sus
 * códigos y quién los canjeó — el mismo patrón que el desplegable de
 * `/usuarios` y de `/vehiculos/catalogo`. Todo en el cliente: son pocos
 * talleres y los datos ya vinieron enteros en el loader.
 */
function ReferralsByPartner({ data }: { data: ReferralRedemptionsResult }) {
  const [q, setQ] = useState('')
  const [sort, setSort] = useState<ReferralPartnerSortKey>('total')
  const [dir, setDir] = useState<'asc' | 'desc'>('desc')
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set())
  const all = summarizeReferralPartners(data.codes, data.redemptions)
  const rows = filterSortReferralPartners(all, { q, sort, dir })
  const codeSummaries = summarizeReferralCodes(data.codes, data.redemptions)

  function toggleSort(key: ReferralPartnerSortKey) {
    if (key === sort) setDir(dir === 'asc' ? 'desc' : 'asc')
    else {
      setSort(key)
      setDir(key === 'partner' ? 'asc' : 'desc')
    }
  }
  function toggleRow(id: string) {
    const next = new Set(expanded)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    setExpanded(next)
  }
  const allOpen = rows.length > 0 && rows.every((r) => expanded.has(r.partnerId))

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Buscar taller…"
          aria-label="Buscar taller"
          className="h-8 w-64"
        />
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="h-8"
          disabled={rows.length === 0}
          onClick={() => setExpanded(allOpen ? new Set() : new Set(rows.map((r) => r.partnerId)))}
        >
          {allOpen ? 'Plegar todos' : 'Desplegar todos'}
        </Button>
        <span className="text-xs text-muted-foreground">
          {formatInt(rows.length)} de {formatInt(all.length)} talleres · {formatInt(data.redemptions.length)} canjes en
          total
        </span>
      </div>
      <div className="overflow-x-auto rounded-lg border border-border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-8" />
              <SortableHead label="Taller" k="partner" sort={sort} dir={dir} onSort={toggleSort} />
              <TableHead className="text-right">Códigos</TableHead>
              <SortableHead label="Canjes" k="total" sort={sort} dir={dir} onSort={toggleSort} align="right" />
              <SortableHead label="Vigentes" k="current" sort={sort} dir={dir} onSort={toggleSort} align="right" />
              <TableHead className="text-right">Quitados</TableHead>
              <TableHead className="text-right">Excluidos</TableHead>
              <SortableHead label="Contrataron" k="hired" sort={sort} dir={dir} onSort={toggleSort} align="right" />
              <SortableHead label="Último canje" k="last" sort={sort} dir={dir} onSort={toggleSort} />
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={9} className="py-6 text-center text-sm text-muted-foreground">
                  Ningún taller coincide con «{q}».
                </TableCell>
              </TableRow>
            ) : null}
            {rows.map((p) => {
              const open = expanded.has(p.partnerId)
              const mineCodes = codeSummaries.filter((c) => c.partnerId === p.partnerId)
              const mineRedemptions = data.redemptions.filter((r) => r.partnerId === p.partnerId)
              return (
                <Fragment key={p.partnerId}>
                  <TableRow>
                    <TableCell className="w-8">
                      <button
                        type="button"
                        onClick={() => toggleRow(p.partnerId)}
                        aria-expanded={open}
                        aria-label={open ? 'Ocultar canjes' : 'Ver canjes'}
                        className="flex size-6 items-center justify-center rounded text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                      >
                        {open ? <ChevronDown className="size-4" aria-hidden /> : <ChevronRight className="size-4" aria-hidden />}
                      </button>
                    </TableCell>
                    <TableCell>
                      <Link to="/partners/$partnerId" params={{ partnerId: p.partnerId }} className="font-medium text-brand hover:underline">
                        {p.partnerName}
                      </Link>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{formatInt(p.codes)}</TableCell>
                    <TableCell className="text-right font-medium tabular-nums">{formatInt(p.total)}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatInt(p.current)}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatInt(p.removed)}</TableCell>
                    <TableCell className="text-right tabular-nums text-muted-foreground">{formatInt(p.excluded)}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatInt(p.hired)}</TableCell>
                    <TableCell className="whitespace-nowrap tabular-nums text-sm">
                      {p.lastRedeemedAt ? formatDateTimeBuenosAires(p.lastRedeemedAt) : <span className="text-muted-foreground">nunca</span>}
                    </TableCell>
                  </TableRow>
                  {open ? (
                    <TableRow className="hover:bg-transparent">
                      <TableCell colSpan={9} className="bg-surface-2 p-3">
                        <div className="space-y-3">
                          <CodesTable summaries={mineCodes} showPartner={false} />
                          {mineRedemptions.length === 0 ? (
                            <p className="text-sm text-muted-foreground">Nadie canjeó un código de este taller todavía.</p>
                          ) : (
                            <RedemptionsTable redemptions={mineRedemptions} showPartner={false} testsAvailable={data.testsAvailable} />
                          )}
                        </div>
                      </TableCell>
                    </TableRow>
                  ) : null}
                </Fragment>
              )
            })}
          </TableBody>
        </Table>
      </div>
      <p className="text-xs text-muted-foreground">
        «Canjes» no cuenta cuentas admin, miembros del taller ni canjes marcados «prueba» (van en «Excluidos»).
        «Contrataron» = un pedido posterior con la propuesta de ese taller elegida y resultado «fue». Horas de Buenos
        Aires.
      </p>
    </div>
  )
}

function SortableHead({
  label,
  k,
  sort,
  dir,
  onSort,
  align,
}: {
  label: string
  k: ReferralPartnerSortKey
  sort: ReferralPartnerSortKey
  dir: 'asc' | 'desc'
  onSort: (k: ReferralPartnerSortKey) => void
  align?: 'right'
}) {
  const active = sort === k
  const Icon = !active ? ChevronsUpDown : dir === 'asc' ? ChevronUp : ChevronDown
  return (
    <TableHead className={align === 'right' ? 'text-right' : undefined} aria-sort={active ? (dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
      <button
        type="button"
        onClick={() => onSort(k)}
        className={cn(
          'inline-flex items-center gap-1 rounded outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring',
          active && 'text-foreground',
        )}
      >
        {label}
        <Icon className="size-3.5" aria-hidden />
      </button>
    </TableHead>
  )
}

function RedemptionRow({ r, showPartner, testsAvailable }: { r: ReferralRedemption; showPartner: boolean; testsAvailable: boolean }) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const excl = redemptionExclusions(r)
  async function toggle() {
    setBusy(true)
    setError(null)
    try {
      await setRedemptionTestFn({ data: { preferredPartnerId: r.id, test: !r.isTest } })
      await router.invalidate()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }
  return (
    <TableRow className={excl.length > 0 ? 'text-muted-foreground' : undefined}>
      <TableCell>
        {r.userId ? (
          <Link to="/usuarios/$userId" params={{ userId: r.userId }} className="text-brand hover:underline">
            {r.userLabel ?? r.userId}
          </Link>
        ) : (
          'usuario borrado'
        )}
        {r.userEmail && r.userEmail !== r.userLabel ? <div className="text-xs">{r.userEmail}</div> : null}
      </TableCell>
      {showPartner ? <TableCell>{r.partnerName}</TableCell> : null}
      <TableCell className="font-mono">{r.code}</TableCell>
      <TableCell className="tabular-nums">{formatDateTimeBuenosAires(r.redeemedAt)}</TableCell>
      <TableCell className="tabular-nums">{r.removedAt ? formatDateTimeBuenosAires(r.removedAt) : 'no'}</TableCell>
      <TableCell className="text-right tabular-nums">{formatInt(r.vehiclesActive)}</TableCell>
      <TableCell className="text-right tabular-nums">{formatInt(r.ordersAfter)}</TableCell>
      <TableCell>{r.hiredWithPartner ? <span className="font-medium text-status-green">Sí</span> : 'No'}</TableCell>
      <TableCell>
        <div className="flex flex-wrap items-center gap-1.5">
          {excl.length === 0 ? <span className="text-xs">Cuenta</span> : null}
          {excl.map((e) => (
            <Badge key={e} variant="outline" className="text-[11px]">
              {REDEMPTION_EXCLUSION_LABELS[e]}
            </Badge>
          ))}
          {testsAvailable ? (
            <Button type="button" size="sm" variant="ghost" className="h-6 px-2 text-xs" disabled={busy} onClick={() => void toggle()}>
              {r.isTest ? 'Quitar «prueba»' : 'Marcar prueba'}
            </Button>
          ) : null}
        </div>
        {error ? <p className="text-xs text-destructive">{error}</p> : null}
      </TableCell>
    </TableRow>
  )
}
