import { useRef, useState } from 'react'
import { Link, createFileRoute, useRouter } from '@tanstack/react-router'
import { Copy, Download, Send } from 'lucide-react'
import { getSinfotomultasSegmentFn, setSinfotomultasLeadFn } from '~/fn/sinfotomultas'
import { sendSinfotomultasFn } from '~/fn/notification-batch'
import { brevoRows, readableBatchError, type EnqueueBatchResult } from '~/lib/notification-batch'
import { downloadCsvFile } from '~/lib/csv'
import { PageHeader, SsrTag } from '~/components/PageHeader'
import { Button } from '~/components/ui/button'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '~/components/ui/table'
import { formatArs, formatDate, formatDateTimeBuenosAires, formatInt } from '~/lib/format'
import { EFFECT_ACTION_LABELS } from '~/lib/notification-effect'
import {
  SFM_BODY_MAX,
  SFM_STATES,
  SFM_STATE_LABELS,
  SFM_TITLE_MAX,
  effectiveSfmState,
  type SfmLead,
  type SfmState,
} from '~/lib/sinfotomultas'
import { cn } from '~/lib/utils'

/**
 * Notificaciones › Sin Fotomultas (2026-12-09): primer segmento para notificar
 * — usuarios que cotizaron en Sin Fotomultas y no contrataron. Fuente: el CSV
 * del panel de socio (variable del servidor), cruzado por patente. Estados en
 * `ops.sinfotomultas_lead` (052). Objetivo: «Tocar Reclamar multas».
 *
 * Desde el 2026-12-14 MANDA desde acá (migración 055): «Enviar a los
 * pendientes» o «Enviar» por fila encolan un push personalizado por persona en
 * `notification_dispatch_requests` (lo entrega el cron del backend, cada 15
 * min). Cada patente pasa sola a «Notificado», o a «Sin token» si no tiene
 * dispositivo o si su fila termina rechazada / sin token. → `~/lib/notification-batch`
 *
 * `ssr: 'data-only'`: detrás de auth, y el loader baja el CSV del socio.
 */
export const Route = createFileRoute('/_authed/notificaciones/sinfotomultas')({
  ssr: 'data-only',
  loader: () => getSinfotomultasSegmentFn(),
  head: () => ({ meta: [{ title: 'Sin Fotomultas — Notificaciones' }] }),
  component: SfmPage,
})

const STATE_CLASSES: Record<SfmState, string> = {
  pending: 'border-border text-muted-foreground',
  notified: 'border-status-green/30 bg-status-green-bg text-status-green',
  no_token: 'border-status-yellow/30 bg-status-yellow-bg text-status-yellow',
  contracted: 'border-brand/30 bg-brand-soft text-brand',
  discarded: 'border-border bg-surface-2 text-muted-foreground',
}

function SfmPage() {
  const data = Route.useLoaderData()
  const [filter, setFilter] = useState<SfmState | 'all'>('pending')
  const leads = data.leads.filter((l) => filter === 'all' || effectiveSfmState(l) === filter)
  const count = (s: SfmState) => data.leads.filter((l) => effectiveSfmState(l) === s).length
  const pendingPeople = new Set(data.leads.filter((l) => l.state === 'pending').map((l) => l.userId)).size
  const noTokenLeads = data.leads.filter((l) => effectiveSfmState(l) === 'no_token')

  return (
    <>
      <PageHeader
        title="Sin Fotomultas: cotizó y no contrató"
        subtitle={`Objetivo de estas notificaciones: ${EFFECT_ACTION_LABELS.fines_claim}`}
        actions={<SsrTag>ssr: data-only</SsrTag>}
      />

      {!data.source.ok ? (
        <p className="mb-4 rounded-lg border border-status-yellow/30 bg-status-yellow-bg px-4 py-2 text-sm text-status-yellow">
          {data.source.reason}
        </p>
      ) : (
        <p className="mb-4 text-sm text-muted-foreground">
          {formatInt(data.source.quotes)} cotizaciones en el CSV del socio · {formatInt(data.leads.length)} personas con el
          auto en la app · {formatInt(data.unmatched)} patentes sin auto en la app.
          {data.source.missingColumns.length > 0 ? ` Faltan columnas: ${data.source.missingColumns.join(', ')}.` : ''}
        </p>
      )}
      {!data.statesAvailable ? (
        <p className="mb-4 text-xs text-status-yellow">
          Falta aplicar la migración 052 (<code className="font-mono">ops.sinfotomultas_lead</code>): los estados no se
          pueden guardar en esta base.
        </p>
      ) : null}

      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <SendAllButton pendingPeople={pendingPeople} disabled={!data.statesAvailable} />
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="gap-1.5"
          disabled={noTokenLeads.length === 0}
          onClick={() => {
            const { header, rows } = brevoRows(
              noTokenLeads.map((l) => ({ name: null, email: l.email, title: l.title, body: l.body, ref: l.plate })),
            )
            downloadCsvFile(`sinfotomultas-sin-token-${new Date().toISOString().slice(0, 10)}.csv`, header, rows)
          }}
        >
          <Download className="size-3.5" aria-hidden />
          Sin token: CSV para Brevo ({formatInt(noTokenLeads.length)})
        </Button>
      </div>

      <div className="mb-4 flex flex-wrap gap-1.5">
        {(['all', ...SFM_STATES] as const).map((s) => (
          <button
            key={s}
            type="button"
            aria-pressed={filter === s}
            onClick={() => setFilter(s)}
            className={cn(
              'rounded-full border px-3 py-1 text-sm',
              filter === s ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-card',
            )}
          >
            {s === 'all' ? `Todos (${data.leads.length})` : `${SFM_STATE_LABELS[s]} (${count(s)})`}
          </button>
        ))}
      </div>

      <div className="overflow-x-auto rounded-lg border border-border bg-card">
        <Table className="min-w-[1200px]">
          <TableHeader>
            <TableRow>
              <TableHead>Persona</TableHead>
              <TableHead>Patente · vehículo</TableHead>
              <TableHead className="text-right">Deuda</TableHead>
              <TableHead className="text-right">Presupuesto</TableHead>
              <TableHead className="text-right">Ahorro</TableHead>
              <TableHead className="text-right">Multas en la app</TableHead>
              <TableHead>Último ingreso</TableHead>
              <TableHead>Aviso</TableHead>
              <TableHead>Estado</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {leads.length === 0 ? (
              <TableRow>
                <TableCell colSpan={9} className="py-8 text-center text-sm text-muted-foreground">
                  Nadie en este estado.
                </TableCell>
              </TableRow>
            ) : (
              leads.map((l) => <LeadRow key={`${l.userId}-${l.plate}`} lead={l} canSave={data.statesAvailable} />)
            )}
          </TableBody>
        </Table>
      </div>
      <p className="mt-2 text-xs text-muted-foreground">
        «Cotizó y no contrató» = la columna Resultado del CSV no dice que contrató o pagó (se muestra cruda). Ahorro =
        deuda − presupuesto online. Un mismo auto en varias cuentas sale una vez por cuenta.
      </p>
    </>
  )
}

function LeadRow({ lead: l, canSave }: { lead: SfmLead; canSave: boolean }) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)

  async function setState(state: SfmState) {
    setBusy(true)
    setError(null)
    try {
      await setSinfotomultasLeadFn({ data: { userId: l.userId, plate: l.plate, state, expected: l.state } })
      await router.invalidate()
    } catch (cause) {
      const msg = cause instanceof Error ? cause.message : String(cause)
      setError(msg.includes('SFM_LEAD_CHANGED') ? 'Otra persona lo cambió; se recargó.' : msg)
      await router.invalidate()
    } finally {
      setBusy(false)
    }
  }

  return (
    <TableRow className={cn(l.state === 'discarded' && 'text-muted-foreground')}>
      <TableCell>
        <Link to="/usuarios/$userId" params={{ userId: l.userId }} className="text-brand hover:underline">
          {l.email ?? l.userId}
        </Link>
        {l.pushTokens === 0 ? <div className="text-xs text-status-yellow">sin dispositivo</div> : null}
      </TableCell>
      <TableCell>
        <span className="font-mono font-semibold">{l.plate}</span>
        <div className="text-xs text-muted-foreground">{l.vehicle ?? 'sin modelo'}</div>
        <div className="text-[11px] text-muted-foreground">
          {l.result || 'sin resultado'}
          {l.lastQueryOn ? ` · ${l.lastQueryOn}` : ''}
        </div>
      </TableCell>
      <TableCell className="text-right tabular-nums">{l.debt === null ? '—' : formatArs(l.debt)}</TableCell>
      <TableCell className="text-right tabular-nums">{l.onlineBudget === null ? '—' : formatArs(l.onlineBudget)}</TableCell>
      <TableCell className="text-right font-medium tabular-nums">{l.savings === null ? '—' : formatArs(l.savings)}</TableCell>
      <TableCell className="text-right tabular-nums">
        {formatInt(l.appFines)}
        {l.appFinesAmount !== null ? <div className="text-xs text-muted-foreground">{formatArs(l.appFinesAmount)}</div> : null}
      </TableCell>
      <TableCell className="text-xs">{l.lastActivityAt ? formatDate(l.lastActivityAt) : 'nunca'}</TableCell>
      <TableCell className="max-w-xs">
        <div className="text-sm font-medium">
          {l.title} <span className="text-[11px] font-normal text-muted-foreground">{l.title.length}/{SFM_TITLE_MAX}</span>
        </div>
        <div className="text-xs">
          {l.body} <span className="text-[11px] text-muted-foreground">{l.body.length}/{SFM_BODY_MAX}</span>
        </div>
        <div className="mt-1 flex gap-1.5">
          <Button
            type="button"
            size="xs"
            variant="ghost"
            className="gap-1"
            onClick={() => {
              void navigator.clipboard.writeText(`${l.title}\n${l.body}`).then(() => setCopied(true))
            }}
          >
            <Copy aria-hidden /> {copied ? 'Copiado' : 'Copiar'}
          </Button>
          <RowSendButton lead={l} disabled={!canSave} />
        </div>
      </TableCell>
      <TableCell>
        <select
          aria-label="Estado"
          value={l.state}
          disabled={!canSave || busy}
          onChange={(e) => void setState(e.currentTarget.value as SfmState)}
          className={cn('h-7 rounded-full border px-2 text-xs', STATE_CLASSES[l.state])}
        >
          {SFM_STATES.map((s) => (
            <option key={s} value={s}>
              {SFM_STATE_LABELS[s]}
            </option>
          ))}
        </select>
        {l.stateAt ? (
          <div className="mt-0.5 text-[11px] text-muted-foreground">
            {l.stateBy ?? 'alguien'}, {formatDateTimeBuenosAires(l.stateAt)}
          </div>
        ) : null}
        {l.deliveryIssue && l.state === 'notified' ? (
          <div className="mt-0.5 text-[11px] text-status-yellow">No le llegó: se lee «Sin token».</div>
        ) : null}
        {error ? <p className="text-xs text-destructive">{error}</p> : null}
      </TableCell>
    </TableRow>
  )
}

/** Mismo ciclo que `broadcastId`: el id del lote se genera al abrir y se conserva ante un error. */
function useBatchSend() {
  const router = useRouter()
  const [batchId, setBatchId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<EnqueueBatchResult | null>(null)
  const inFlight = useRef(false)

  async function send(userIds: Array<string> | null) {
    if (inFlight.current) return
    inFlight.current = true
    const id = batchId ?? crypto.randomUUID()
    setBatchId(id)
    setBusy(true)
    setError(null)
    try {
      const result = await sendSinfotomultasFn({ data: { batchId: id, userIds } })
      setDone(result)
      setBatchId(null)
      await router.invalidate()
    } catch (cause) {
      setError(readableBatchError(cause))
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }
  return { send, busy, error, done }
}

function SendAllButton({ pendingPeople, disabled }: { pendingPeople: number; disabled: boolean }) {
  const [confirming, setConfirming] = useState(false)
  const { send, busy, error, done } = useBatchSend()
  return (
    <div className="max-w-xl space-y-1.5">
      {confirming ? (
        <div className="rounded-md border border-status-yellow/30 bg-status-yellow-bg p-3 text-xs text-status-yellow">
          Se encola un push personalizado a {formatInt(pendingPeople)} {pendingPeople === 1 ? 'persona' : 'personas'} (una por
          persona, aunque tenga varias patentes; el texto del mayor ahorro). Sale en el próximo tick del backend (hasta 15
          minutos). Quien no tiene dispositivo pasa a «Sin token». No se puede deshacer.
          <div className="mt-2 flex gap-2">
            <Button
              type="button"
              size="sm"
              disabled={busy}
              onClick={() => void send(null).then(() => setConfirming(false))}
            >
              {busy ? 'Encolando…' : 'Sí, mandar'}
            </Button>
            <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setConfirming(false)}>
              Volver
            </Button>
          </div>
        </div>
      ) : (
        <Button
          type="button"
          size="sm"
          className="gap-1.5"
          disabled={disabled || pendingPeople === 0}
          onClick={() => setConfirming(true)}
        >
          <Send className="size-3.5" aria-hidden />
          Enviar a los pendientes ({formatInt(pendingPeople)})
        </Button>
      )}
      {done ? (
        <p role="status" className="text-xs text-status-green">
          {done.created ? 'Encolado' : 'Ese envío ya estaba encolado'}: {formatInt(done.queued)} con dispositivo ·{' '}
          {formatInt(done.noToken)} sin token. Se ve en Notificaciones › Envíos.
        </p>
      ) : null}
      {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
    </div>
  )
}

function RowSendButton({ lead: l, disabled }: { lead: SfmLead; disabled: boolean }) {
  const { send, busy, error, done } = useBatchSend()
  const sendable = l.state === 'pending' || l.state === 'no_token'
  return (
    <span className="inline-flex flex-col">
      <Button
        type="button"
        size="xs"
        variant="outline"
        className="gap-1"
        disabled={disabled || busy || !sendable || done !== null}
        title={sendable ? 'Encola un push con este texto a esta persona' : 'Sólo «Pendiente» o «Sin token»'}
        onClick={() => void send([l.userId])}
      >
        <Send aria-hidden /> {busy ? 'Enviando…' : done ? (done.queued > 0 ? 'Encolado' : 'Sin token') : 'Enviar'}
      </Button>
      {error ? <span className="text-[11px] text-destructive">{error}</span> : null}
    </span>
  )
}
