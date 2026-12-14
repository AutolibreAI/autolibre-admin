import { createContext, useContext, useEffect, useReducer, useRef, useState, type ReactNode } from 'react'
import { Link, useRouter } from '@tanstack/react-router'
import { MapPin, MessageCircle, RefreshCw, Search, Send, Undo2, X } from 'lucide-react'
import { Badge } from '~/components/ui/badge'
import { isRemoteModality, partnerWhatsAppUrl } from '~/lib/partners'
import { quotePublicCode } from '~/lib/quote-requests'
import { approvePartnerDispatchFn } from '~/fn/partner-dispatch'
import { getWhatsAppConversationsByPartnerFn } from '~/fn/whatsapp-inbox'
import { repliedSince } from '~/lib/partner-outreach-chat'
import { VehicleTypeLine } from '~/components/VehicleTypeLine'
import {
  MAX_DISPATCH_SLOTS,
  READINESS_REASON_HINTS,
  defaultDispatchSelection,
  deliveryStatusLabel,
  discardReducer,
  dispatchRows,
  exclusionReasonLabel,
  failureReasonLabel,
  formatDispatchDistance,
  messageDirectionLabel,
  messageKindLabel,
  outreachStatusLabel,
  piiKindLabel,
  readablePartnerDispatchError,
  readinessReasonLabel,
  readinessStatusLabel,
  resolvedDistanceKm,
  type DispatchCandidate,
  type DispatchDraft,
  type DispatchPartnerFacts,
  type DispatchPartnerFactsResult,
  type OutreachRow,
  type OutreachTone,
  type PartnerDispatchResult,
  DISPATCHED_STATES,
  DISPATCHED_STATE_LABELS,
  DISPATCHED_STATE_TONES,
  OUTREACH_DECLINE_AVAILABLE,
  OUTREACH_DECLINE_REASONS,
  OUTREACH_DECLINE_REASON_LABELS,
  dispatchedState,
  sortDispatched,
  type DispatchedState,
  type OutreachDeclineReason,
} from '~/lib/partner-dispatch'
import { isDirectedQuote, quoteMapLocation, requestedPartnerNames, type QuoteRequestDetail } from '~/lib/quote-requests'
import { Button } from '~/components/ui/button'
import { Card, CardContent } from '~/components/ui/card'
import { Checkbox } from '~/components/ui/checkbox'
import { Input } from '~/components/ui/input'
import { formatDateTime, formatInt } from '~/lib/format'
import { cn } from '~/lib/utils'

/**
 * «Despacho por WhatsApp» — el backend le manda a hasta 10 talleres un template
 * de WhatsApp con el pedido (sin datos de la persona), y el que acepta recibe
 * los detalles. Acá se ve el borrador, se aprueba y se sigue cada contacto.
 * → `.claude/rules/partner-dispatch.md`
 *
 * ── Lee y escribe por HTTP ─────────────────────────────────────────────────
 *
 * El borrador y el seguimiento vienen del loader (`getPartnerDispatchFn`), la
 * aprobación va al backend con el token del admin, y después se RELEE el
 * loader (`router.invalidate()`): sin movimiento optimista.
 *
 * ── `dispatchId`: lo genera el CLIENTE ─────────────────────────────────────
 *
 * Mismo ciclo que `sendId` en `QuoteProposals`: se genera al abrir la
 * confirmación (en el handler, nunca en SSR), se conserva ante un error o un
 * doble click, y se regenera SÓLO después de un éxito. Un timeout pudo haber
 * aprobado: reintentar con el mismo id y los mismos talleres devuelve lo mismo
 * sin duplicar. Si después de un fallo cambió la selección, se arma un id
 * nuevo: el mismo id con otros talleres sería `DISPATCH_ID_CONFLICT`.
 *
 * ── Sugeridos, otros, búsqueda y descartes ────────────────────────────────
 *
 * Además de los sugeridos (`candidates`: a ≤ 5 km y con algún rubro pedido),
 * el borrador trae `otherPartners`: TODOS los demás activos despachables, y se
 * eligen igual. La búsqueda por nombre filtra las dos listas y muestra en gris
 * los excluidos que coinciden, con su motivo. «Descartar» esconde un taller y
 * lo saca de la selección: es del cliente, sin persistir ni motivo, y vuelve
 * con «Actualizar» o al recargar (`refreshNonce` remonta la sección).
 *
 * ── El mensaje sobrevive a la relectura ───────────────────────────────────
 *
 * El componente queda montado en todos los estados (la ruta lo monta con
 * `key` por pedido), así que un `router.invalidate()` después de un error o de
 * un éxito no se lleva el aviso — misma lección que `QuoteRequestActions`.
 */
/**
 * Plan, propuestas del mes y contacto de cada taller (2026-11-20), para que la
 * lista se lea como «Talleres candidatos». Contexto y no prop: lo leen las filas
 * de las dos listas sin pasar por `DraftSection`. `null` = no se pudo leer.
 */
const FactsContext = createContext<{
  facts: DispatchPartnerFactsResult | null
  publicNumber: number
  /** El punto del pedido (`quoteMapLocation`), para el km de cada taller. */
  pedidoPoint: { lat: number; lng: number } | null
}>({
  facts: null,
  publicNumber: 0,
  pedidoPoint: null,
})

export function PartnerDispatch({
  quoteRequestId,
  publicNumber,
  data,
  facts,
  detail,
  proposalPartnerIds,
}: {
  quoteRequestId: string
  publicNumber: number
  data: PartnerDispatchResult
  facts: DispatchPartnerFactsResult | null
  /** Si es un pedido dirigido (cambia la pista de `missing_location`) y su punto, para el km. */
  detail: Pick<QuoteRequestDetail, 'requestedPartners' | 'locationLatitude' | 'locationLongitude' | 'geocode'>
  /** Partners con una propuesta ACTIVA cargada en este pedido: su fila dice «Propuesta cargada». */
  proposalPartnerIds?: ReadonlyArray<string>
}) {
  const proposalIds = new Set((proposalPartnerIds ?? []).map((id) => id.toLowerCase()))
  const directedTo = isDirectedQuote(detail) ? requestedPartnerNames(detail) : null
  const router = useRouter()
  const [refreshing, setRefreshing] = useState(false)
  // El último resultado de una aprobación. Vive acá, no en el bloque de
  // candidatos, para que una relectura que cambia el borrador no lo borre.
  const [notice, setNotice] = useState<Notice | null>(null)
  // Cada «Actualizar» de esta tarjeta remonta el borrador aunque no haya
  // cambiado: los descartes (del cliente, sin persistir) vuelven, igual que al
  // recargar la página.
  const [refreshNonce, setRefreshNonce] = useState(0)

  const refresh = async () => {
    setRefreshing(true)
    try {
      await router.invalidate()
      setRefreshNonce((n) => n + 1)
    } finally {
      setRefreshing(false)
    }
  }

  return (
    <FactsContext.Provider value={{ facts, publicNumber, pedidoPoint: quoteMapLocation(detail) }}>
    <Card className="mb-4">
      <CardContent className="space-y-4 pt-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-1.5 font-heading text-base font-semibold">
              <Send className="size-4 text-muted-foreground" aria-hidden />
              Despacho por WhatsApp
            </h2>
            <p className="mt-0.5 max-w-prose text-sm text-muted-foreground">
              El backend le manda el pedido a hasta {formatInt(MAX_DISPATCH_SLOTS)} talleres cercanos, sin datos de la
              persona. El que acepta recibe los detalles. Vos elegís a quiénes y aprobás.
            </p>
          </div>
          {data.available ? (
            <Button type="button" variant="outline" size="sm" onClick={refresh} disabled={refreshing}>
              <RefreshCw className={cn('size-3.5', refreshing && 'animate-spin')} aria-hidden />
              Actualizar
            </Button>
          ) : null}
        </div>

        {!data.available ? (
          <p className="max-w-prose text-sm text-muted-foreground">
            Falta desplegar la migración 0142 del backend (<code className="font-mono">partner_outreach</code>). Hasta
            entonces no se puede despachar desde acá; derivá a mano desde «Talleres candidatos».
          </p>
        ) : (
          <>
            {notice ? <NoticeBox notice={notice} /> : null}

            {data.draft.ok ? (
              <DraftSection
                key={`${draftKey(data.draft.data)}#${refreshNonce}`}
                quoteRequestId={quoteRequestId}
                draft={data.draft.data}
                directedTo={directedTo}
                staleIds={notice?.kind === 'error' ? notice.staleIds : []}
                onNotice={setNotice}
                onRefresh={refresh}
              />
            ) : (
              <ErrorBlock error={data.draft.error} what="el borrador" />
            )}

            <section className="space-y-2 border-t border-border pt-4">
              <h3 className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                Talleres despachados{data.outreach.ok && data.outreach.data.length > 0 ? ` (${formatInt(data.outreach.data.length)})` : ''}
              </h3>
              {data.outreach.ok ? (
                data.outreach.data.length === 0 ? (
                  <p className="text-sm text-muted-foreground">Todavía no se despachó este pedido.</p>
                ) : (
                  <>
                    <DispatchedSummary rows={data.outreach.data} proposalIds={proposalIds} />
                    <ul className="space-y-2">
                      {sortDispatched(data.outreach.data, proposalIds).map((row) => (
                        <li key={row.id}>
                          <OutreachBlock row={row} state={dispatchedState(row, proposalIds)} />
                        </li>
                      ))}
                    </ul>
                  </>
                )
              ) : (
                <ErrorBlock error={data.outreach.error} what="el seguimiento" />
              )}
              <p className="text-xs leading-relaxed text-muted-foreground">
                No se actualiza solo: el backend recibe las respuestas de los talleres y vence los contactos sin
                respuesta, pero esta tarjeta no sondea. Tocá «Actualizar» para ver el estado más reciente. Las horas son
                UTC.
              </p>
            </section>
          </>
        )}
      </CardContent>
    </Card>
    </FactsContext.Provider>
  )
}

/**
 * La firma del borrador: cuando cambian los candidatos o los lugares (una
 * relectura), la sección se remonta y la selección vuelve al default. Lo que
 * tiene que sobrevivir —el aviso— vive en el padre.
 */
const draftKey = (d: DispatchDraft) =>
  `${d.readiness.status}|${d.freeSlots}|${d.candidates.map((c) => c.partnerId).join(',')}|${d.otherPartners.map((c) => c.partnerId).join(',')}`

type Notice =
  | { kind: 'success'; text: string }
  | { kind: 'error'; text: string; staleIds: Array<string> }
  | { kind: 'disabled'; text: string }

function NoticeBox({ notice }: { notice: Notice }) {
  if (notice.kind === 'success')
    return (
      <p role="status" className="rounded-md border border-status-green/30 bg-status-green-bg px-3 py-2 text-sm text-status-green">
        {notice.text}
      </p>
    )
  if (notice.kind === 'disabled')
    return (
      <p role="status" className="rounded-md border border-border bg-secondary px-3 py-2 text-sm leading-relaxed">
        {notice.text}
      </p>
    )
  return (
    <p role="alert" className="rounded-md border border-destructive/30 px-3 py-2 text-sm leading-relaxed text-destructive">
      {notice.text}
    </p>
  )
}

function ErrorBlock({ error, what }: { error: string; what: string }) {
  const readable = readablePartnerDispatchError(new Error(error))
  return readable.disabled ? (
    <p className="rounded-md border border-border bg-secondary px-3 py-2 text-sm leading-relaxed">{readable.text}</p>
  ) : (
    <p role="alert" className="text-sm leading-relaxed text-destructive">
      No pudimos leer {what}. {readable.text}
    </p>
  )
}

function Warn({ children }: { children: ReactNode }) {
  return (
    <div className="rounded-md border border-status-yellow/30 bg-status-yellow-bg px-3 py-2 text-sm leading-relaxed text-status-yellow">
      {children}
    </div>
  )
}

// ── El borrador ─────────────────────────────────────────────────────────────

function DraftSection({
  quoteRequestId,
  draft,
  directedTo,
  staleIds,
  onNotice,
  onRefresh,
}: {
  quoteRequestId: string
  draft: DispatchDraft
  /** Los talleres que eligió la persona («A» y «B»), o `null` si el pedido es abierto. */
  directedTo: string | null
  staleIds: Array<string>
  onNotice: (n: Notice | null) => void
  onRefresh: () => Promise<void>
}) {
  const ready = draft.readiness.status === 'ready'
  const maxSelectable = Math.max(0, Math.min(draft.freeSlots, MAX_DISPATCH_SLOTS))

  // Default: los primeros sugeridos tildados cuando está listo, como mucho
  // `DEFAULT_PRESELECTED_DISPATCH` (3) aunque haya 10 lugares: el resto se suma a mano.
  const [selected, setSelected] = useState<Array<string>>(() =>
    defaultDispatchSelection({ ready, freeSlots: draft.freeSlots, candidates: draft.candidates }),
  )
  const [reviewed, setReviewed] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [dispatchId, setDispatchId] = useState<string | null>(null)
  // La selección con la que falló el último intento: si cambia, el id viejo no sirve.
  const [failedSelection, setFailedSelection] = useState<string | null>(null)
  const inFlight = useRef(false)
  // Búsqueda por nombre y descartes: del CLIENTE, no se guardan en ningún lado.
  const [query, setQuery] = useState('')
  const [discarded, dispatchDiscard] = useReducer(discardReducer, [])
  const [showDiscarded, setShowDiscarded] = useState(false)

  // Sugeridos primero, después los otros: es también el orden de `partnerIds`.
  const selectable = [...draft.candidates, ...draft.otherPartners]
  const { facts: ctxFacts, pedidoPoint } = useContext(FactsContext)
  const distanceOf = (c: DispatchCandidate) =>
    resolvedDistanceKm(c, ctxFacts?.byPartner[c.partnerId]?.location, pedidoPoint)
  const rows = dispatchRows(draft, { query, discarded, distanceOf })
  const searching = query.trim() !== ''

  const selectionKey = [...selected].sort().join(',')
  const canApprove = ready && reviewed && selected.length >= 1 && selected.length <= maxSelectable

  const toggle = (id: string, on: boolean) => {
    setSelected((prev) => (on ? (prev.includes(id) ? prev : [...prev, id]) : prev.filter((x) => x !== id)))
    setConfirming(false)
  }

  const discard = (id: string) => {
    dispatchDiscard({ type: 'discard', partnerId: id })
    setSelected((prev) => prev.filter((x) => x !== id))
    setConfirming(false)
  }

  const rowDisabled = (id: string) => !ready || busy || (!selected.includes(id) && selected.length >= maxSelectable)

  const openConfirm = () => {
    // En el handler, nunca en el render: `crypto.randomUUID()` no corre en SSR.
    if (!dispatchId || (failedSelection !== null && failedSelection !== selectionKey)) {
      setDispatchId(crypto.randomUUID())
      setFailedSelection(null)
    }
    setConfirming(true)
  }

  const approve = async () => {
    if (!canApprove || !dispatchId || inFlight.current) return
    inFlight.current = true
    setBusy(true)
    // El orden de la selección es el del borrador: sugeridos, después otros.
    const partnerIds = selectable.map((c) => c.partnerId).filter((id) => selected.includes(id))
    try {
      const result = await approvePartnerDispatchFn({ data: { quoteRequestId, dispatchId, partnerIds } })
      const n = result.outreach.length
      onNotice({
        kind: 'success',
        text: `Despacho aprobado: ${n === 1 ? 'un taller' : `${formatInt(n)} talleres`}. El backend manda los WhatsApp en segundo plano; el seguimiento está abajo.`,
      })
      setDispatchId(null)
      setFailedSelection(null)
      setConfirming(false)
      await onRefresh()
    } catch (cause) {
      const readable = readablePartnerDispatchError(cause)
      setFailedSelection(selectionKey)
      onNotice(
        readable.disabled
          ? { kind: 'disabled', text: readable.text }
          : {
              kind: 'error',
              text: `${readable.text} Si reintentás con los mismos talleres no se duplica; si cambiás la selección, el panel arma un despacho nuevo.`,
              staleIds: readable.staleIds,
            },
      )
      setConfirming(false)
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  const reasons = draft.readiness.reasons
  // Un pedido dirigido llega sin ubicación A PROPÓSITO (la app no la pide), pero
  // el backend la exige igual para despachar: sólo pone primero al elegido.
  const hints = reasons
    .map((r) =>
      r === 'missing_location' && directedTo !== null
        ? `Es normal que no tenga ubicación: la persona eligió ${directedTo} desde la app y en ese caso la app no la pide. El despacho automático la exige igual, así que derivalo a mano desde «Talleres candidatos», o cargá la ubicación con «Corregir ubicación» (tarjeta Pedido).`
        : READINESS_REASON_HINTS[r],
    )
    .filter((h): h is string => h !== undefined)
  const selectedNames = selectable.filter((c) => selected.includes(c.partnerId)).map((c) => c.name)

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm">
        <span>
          <span className="text-muted-foreground">Rubros: </span>
          {draft.rubros.length === 0 ? (
            <span className="text-muted-foreground">sin clasificar</span>
          ) : (
            draft.rubros.map((r, i) => (
              <span key={r.slug}>
                {i > 0 ? ', ' : ''}
                <span className={r.primary ? 'font-medium' : undefined}>{r.name}</span>
                {r.primary ? <span className="text-xs text-muted-foreground"> (principal)</span> : null}
              </span>
            ))
          )}
        </span>
        <span>
          <span className="text-muted-foreground">Zona: </span>
          {draft.locality ?? <span className="text-muted-foreground">sin localidad</span>}
        </span>
        <span className="text-muted-foreground">
          {formatInt(draft.freeSlots)} {draft.freeSlots === 1 ? 'lugar libre' : 'lugares libres'} de {formatInt(MAX_DISPATCH_SLOTS)}
        </span>
      </div>

      {draft.readiness.status === 'needs_info' ? (
        <Warn>
          <p className="font-medium">{readinessStatusLabel('needs_info')} para despachar:</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-5">
            {reasons.map((r) => (
              <li key={r}>{readinessReasonLabel(r)}</li>
            ))}
          </ul>
          {hints.length > 0 ? <p className="mt-1.5">{hints.join(' ')}</p> : null}
        </Warn>
      ) : draft.readiness.status !== 'ready' ? (
        <div className="rounded-md border border-border bg-secondary px-3 py-2 text-sm leading-relaxed">
          <p className="font-medium">{readinessStatusLabel(draft.readiness.status)}</p>
          {reasons.length > 0 ? (
            <ul className="mt-1 list-disc space-y-0.5 pl-5 text-muted-foreground">
              {reasons.map((r) => (
                <li key={r}>{readinessReasonLabel(r)}</li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      {draft.piiWarning ? (
        <Warn>
          <p>{draft.piiWarning.message}</p>
          {draft.piiWarning.kinds.length > 0 ? (
            <p className="mt-1">Detectado: {draft.piiWarning.kinds.map(piiKindLabel).join(', ')}. Se reemplazó por «[dato oculto]».</p>
          ) : null}
        </Warn>
      ) : null}

      <section className="space-y-1">
        <h3 className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
          Lo que recibe el taller que acepta
        </h3>
        <p className="whitespace-pre-wrap rounded-md border border-border bg-surface-2 px-3 py-2 text-sm leading-relaxed">
          {draft.detailsPreview.text}
        </p>
      </section>

      <div className="flex flex-wrap items-center gap-3">
        <div className="relative w-full max-w-xs">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Buscar taller por nombre…"
            aria-label="Buscar taller por nombre"
            className="h-8 pl-8 text-sm"
          />
        </div>
        <span className="text-xs tabular-nums text-muted-foreground">
          {formatInt(selected.length)} de {formatInt(maxSelectable)} elegidos
        </span>
        {discarded.length > 0 ? (
          <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => setShowDiscarded((v) => !v)}>
            {showDiscarded ? 'Ocultar descartados' : `Mostrar descartados (${formatInt(discarded.length)})`}
          </Button>
        ) : null}
      </div>

      {showDiscarded && rows.discardedRows.length > 0 ? (
        <section className="space-y-1 rounded-md border border-dashed border-border px-3 py-2">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
              Descartados (sólo en esta pantalla)
            </h3>
            <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => dispatchDiscard({ type: 'restoreAll' })}>
              Restaurar todos
            </Button>
          </div>
          <ul className="space-y-0.5 text-sm">
            {rows.discardedRows.map((c) => (
              <li key={c.partnerId} className="flex items-center justify-between gap-2">
                <span className="text-muted-foreground">
                  {c.name} · <span className="tabular-nums">{formatDispatchDistance(c)}</span>
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-7 gap-1 px-2 text-xs"
                  onClick={() => dispatchDiscard({ type: 'restore', partnerId: c.partnerId })}
                >
                  <Undo2 className="size-3.5" aria-hidden />
                  Restaurar
                </Button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className="space-y-2">
        <h3 className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
          Sugeridos{draft.candidates.length > 0 ? ` (${formatInt(rows.suggested.length)})` : ''}
        </h3>
        {draft.candidates.length === 0 ? (
          <p className="text-sm text-muted-foreground">Sin talleres sugeridos a 5 km o menos que cubran algún rubro pedido.</p>
        ) : rows.suggested.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {searching ? 'Ningún sugerido con ese nombre.' : 'Descartaste todos los sugeridos.'}
          </p>
        ) : (
          <ul className="space-y-2">
            {rows.suggested.map((c) => (
              <li key={c.partnerId}>
                <CandidateRow
                  candidate={c}
                  checked={selected.includes(c.partnerId)}
                  disabled={rowDisabled(c.partnerId)}
                  stale={staleIds.includes(c.partnerId)}
                  onChange={(on) => toggle(c.partnerId, on)}
                  onDiscard={busy ? null : () => discard(c.partnerId)}
                />
              </li>
            ))}
          </ul>
        )}
      </section>

      {draft.otherPartners.length > 0 ? (
        // Plegado por default (2026-12-09): son todos los demás activos y alargaban la ficha.
        // Buscando por nombre se abre solo, para que el resultado se vea.
        <details className="space-y-2" open={searching || undefined}>
          <summary className="cursor-pointer select-none text-xs font-medium uppercase tracking-wider text-muted-foreground hover:text-foreground">
            Otros talleres ({formatInt(rows.others.length)})
          </summary>
          <p className="text-xs leading-relaxed text-muted-foreground">
            Activos, fuera de los 5 km, sin el rubro pedido o sin ubicación, ordenados como en «Derivar a un taller»: del
            más cercano al más lejano, los sin ubicación al final. Los rubros son los del pedido (los corregidos a mano, si
            los hay). Se pueden elegir igual que los sugeridos.
          </p>
          {rows.others.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {searching ? 'Ningún otro taller con ese nombre.' : 'Descartaste todos los otros talleres.'}
            </p>
          ) : (
            <ul className="max-h-[28rem] space-y-2 overflow-y-auto pr-1">
              {rows.others.map((c) => (
                <li key={c.partnerId}>
                  <CandidateRow
                    candidate={c}
                    checked={selected.includes(c.partnerId)}
                    disabled={rowDisabled(c.partnerId)}
                    stale={staleIds.includes(c.partnerId)}
                    onChange={(on) => toggle(c.partnerId, on)}
                    onDiscard={busy ? null : () => discard(c.partnerId)}
                  />
                </li>
              ))}
            </ul>
          )}
        </details>
      ) : null}

      {searching && rows.excludedMatches.length > 0 ? (
        <section className="space-y-1">
          <h3 className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
            No se les puede mandar
          </h3>
          <ul className="space-y-1">
            {rows.excludedMatches.map((x) => (
              <li
                key={`${x.partnerId}-${x.reason}`}
                className="rounded-md border border-border bg-secondary px-3 py-2 text-sm text-muted-foreground"
                aria-disabled
              >
                <span>{x.name ?? 'Taller sin nombre'}</span>
                {x.distanceKm !== undefined ? <span className="tabular-nums"> · {formatDispatchDistance(x)}</span> : null}
                <span> · {exclusionReasonLabel(x.reason)}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {!searching && draft.excluded.length > 0 ? (
        <section className="space-y-1">
          <h3 className="text-xs font-medium uppercase tracking-wider text-muted-foreground">Excluidos</h3>
          <ul className="space-y-0.5 text-sm">
            {draft.excluded.map((x) => (
              <li key={`${x.partnerId}-${x.reason}`}>
                <span className={x.name ? undefined : 'text-muted-foreground'}>{x.name ?? 'Taller sin nombre'}</span>
                {x.distanceKm !== undefined ? (
                  <span className="tabular-nums text-muted-foreground"> · {formatDispatchDistance(x)}</span>
                ) : null}
                <span className="text-muted-foreground"> · {exclusionReasonLabel(x.reason)}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {ready ? (
        <div className="space-y-3 rounded-md border border-border px-3 py-3">
          <label className="flex items-start gap-2 text-sm">
            <Checkbox
              className="mt-0.5"
              checked={reviewed}
              onCheckedChange={(v) => {
                setReviewed(v === true)
                setConfirming(false)
              }}
              disabled={busy}
            />
            <span>Revisé la descripción que va a recibir el taller.</span>
          </label>

          {confirming ? (
            <div className="space-y-2">
              <p className="text-sm leading-relaxed">
                Se le manda el primer contacto por WhatsApp a{' '}
                <span className="font-medium">{selectedNames.join(', ')}</span>. Ocupa{' '}
                {selected.length === 1 ? 'un lugar' : `${formatInt(selected.length)} lugares`} del pedido y no cambia su
                estado. No se puede deshacer.
              </p>
              <div className="flex flex-wrap gap-2">
                <Button type="button" size="sm" onClick={approve} disabled={!canApprove || busy}>
                  {busy ? 'Aprobando…' : 'Sí, despachar'}
                </Button>
                <Button type="button" size="sm" variant="outline" onClick={() => setConfirming(false)} disabled={busy}>
                  Cancelar
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-3">
              <Button type="button" size="sm" onClick={openConfirm} disabled={!canApprove || busy}>
                Aprobar despacho
              </Button>
              {!canApprove ? (
                <span className="text-xs text-muted-foreground">
                  {!reviewed
                    ? 'Tildá que revisaste la descripción.'
                    : selected.length === 0
                      ? 'Elegí al menos un taller.'
                      : `Como mucho ${formatInt(maxSelectable)} ${maxSelectable === 1 ? 'taller' : 'talleres'}.`}
                </span>
              ) : null}
            </div>
          )}
        </div>
      ) : null}
    </div>
  )
}

function CandidateRow({
  candidate: c,
  checked,
  disabled,
  stale,
  onChange,
  onDiscard,
}: {
  candidate: DispatchCandidate
  checked: boolean
  disabled: boolean
  stale: boolean
  onChange: (on: boolean) => void
  /** Esconderlo de la lista (del cliente, sin motivo). `null` = no se ofrece. */
  onDiscard: (() => void) | null
}) {
  const { facts, publicNumber, pedidoPoint } = useContext(FactsContext)
  const f = facts?.byPartner[c.partnerId] ?? null
  // El km del backend o, si no lo manda, Haversine con las coordenadas del taller.
  const km = resolvedDistanceKm(c, f?.location, pedidoPoint)
  const covers = c.coveredRubros.length > 0
  const remote = f ? isRemoteModality(f.modality) : false
  const whatsAppUrl = f?.whatsapp ? partnerWhatsAppUrl(f.whatsapp, c.name, quotePublicCode(publicNumber)) : null

  return (
    <div
      className={cn(
        'rounded-md border bg-card px-3 py-2.5',
        stale ? 'border-destructive/40' : 'border-border',
      )}
    >
      <div className="flex items-start gap-2">
        <Checkbox
          className="mt-1"
          checked={checked}
          disabled={disabled}
          onCheckedChange={(v) => onChange(v === true)}
          aria-label={`Elegir ${c.name}`}
        />
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <Link to="/partners/$partnerId" params={{ partnerId: c.partnerId }} className="font-medium text-brand hover:underline">
              {c.name}
            </Link>
            {f?.tier === 'founding' ? (
              <Badge variant="outline" className="border-brand/30 bg-brand-soft text-brand">
                Aliado
              </Badge>
            ) : null}
            {remote && f?.modality ? (
              <Badge variant="outline" className="border-border text-muted-foreground">
                {f.modality}
              </Badge>
            ) : null}
            {stale ? <span className="text-xs text-destructive">ya no es candidato — actualizá</span> : null}
          </div>
          {f ? (
            <div className="text-xs text-muted-foreground">
              {f.coverageZone}
              {f.hours ? ` · ${f.hours}` : ''}
            </div>
          ) : null}
          {c.coveredRubros.length > 0 ? (
            <div className="flex flex-wrap gap-1 pt-0.5">
              {c.coveredRubros.map((r) => (
                <Badge key={r} variant="outline" className="border-brand/30 bg-brand-soft text-brand">
                  {r}
                </Badge>
              ))}
              {c.uncoveredRubros.length > 0 ? (
                <span className="self-center text-xs text-status-yellow">No cubre: {c.uncoveredRubros.join(', ')}</span>
              ) : null}
            </div>
          ) : (
            <div className="text-xs text-status-yellow">No cubre ningún rubro pedido</div>
          )}
          <VehicleTypeLine
            declared={f ? f.vehicleTypes : null}
            requestVehicle={facts?.requestVehicle ?? null}
            known={f !== null}
          />
          <PlanLine facts={f} />
        </div>

        <div className="flex shrink-0 flex-col items-end gap-1.5">
          <span
            className={cn(
              'inline-flex items-center gap-1 text-xs tabular-nums',
              typeof km === 'number' ? 'text-foreground' : 'text-muted-foreground',
            )}
          >
            <MapPin className="size-3" aria-hidden />
            {formatDispatchDistance({ distanceKm: km, distanceBucket: c.distanceBucket })}
          </span>
          {/* La marca de rubro, a la altura del km: se lee de una pasada al recorrer la lista. */}
          <span
            className={cn(
              'rounded-full border px-1.5 text-[11px] leading-4',
              covers
                ? c.coversAllRubros
                  ? 'border-brand/30 bg-brand-soft text-brand'
                  : 'border-status-yellow/30 bg-status-yellow-bg text-status-yellow'
                : 'border-status-red/30 bg-status-red-bg text-status-red',
            )}
          >
            {covers ? (c.coversAllRubros ? 'Cubre el rubro' : 'Cubre en parte') : 'No cubre el rubro'}
          </span>
          <div className="flex items-center gap-1">
            {whatsAppUrl ? (
              <a
                href={whatsAppUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex h-7 items-center gap-1.5 rounded-md border border-status-green/30 bg-status-green-bg px-2.5 text-xs text-status-green hover:brightness-95"
              >
                <MessageCircle className="size-3.5" aria-hidden />
                WhatsApp
              </a>
            ) : null}
            {onDiscard ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-7 shrink-0 gap-1 px-2 text-xs text-muted-foreground"
                onClick={onDiscard}
              >
                <X className="size-3.5" aria-hidden />
                Descartar
              </Button>
            ) : null}
          </div>
        </div>
      </div>
      <details className="mt-1.5 pl-6 text-xs">
        <summary className="cursor-pointer text-muted-foreground hover:text-foreground">Ver el mensaje que recibe</summary>
        <p className="mt-1 whitespace-pre-wrap rounded-md border border-border bg-surface-2 px-3 py-2 text-sm leading-relaxed">
          {c.templatePreview.text}
        </p>
      </details>
    </div>
  )
}

/**
 * Las propuestas enviadas este mes (enviadas + retiradas, mes de Buenos
 * Aires). Sin plan ni tope desde el 2026-11-26: nadie tiene límite.
 */
function PlanLine({ facts: f }: { facts: DispatchPartnerFacts | null }) {
  if (!f) return null
  return (
    <div className="pt-0.5 text-xs tabular-nums text-muted-foreground">
      {f.usedThisMonth === null ? 'propuestas del mes: sin dato' : `${formatInt(f.usedThisMonth)} propuestas este mes`}
    </div>
  )
}

// ── El seguimiento ──────────────────────────────────────────────────────────

const TONE_CLASSES: Record<OutreachTone, string> = {
  success: 'border-status-green/30 bg-status-green-bg text-status-green',
  warn: 'border-status-yellow/30 bg-status-yellow-bg text-status-yellow',
  danger: 'border-status-red/30 bg-status-red-bg text-status-red',
  neutral: 'border-border bg-secondary text-muted-foreground',
}

/**
 * «Respondió / sin respuesta»: hubo un mensaje ENTRANTE de ese número después
 * del envío del template. Primero mira los mensajes que ya trae el seguimiento
 * (el «Sí»/«No» del botón); si no alcanza, el `lastInboundAt` de la
 * conversación de la bandeja (una respuesta de texto libre). El hilo es por
 * número, no por pedido: con otro pedido abierto puede ser de ése.
 */
function ReplyIndicator({ row }: { row: OutreachRow }) {
  const since = row.templateSentAt
  const fromMessages = since ? row.messages.some((m) => m.direction === 'inbound' && Date.parse(m.at) >= Date.parse(since)) : false
  const [fromInbox, setFromInbox] = useState<boolean | null>(null)
  useEffect(() => {
    if (!since || fromMessages || row.respondedAt) return
    let alive = true
    getWhatsAppConversationsByPartnerFn({ data: { partnerId: row.partnerId } })
      .then((r) => {
        if (alive) setFromInbox(r.items.some((c) => repliedSince(c.lastInboundAt, since) === true))
      })
      .catch(() => {
        if (alive) setFromInbox(null)
      })
    return () => {
      alive = false
    }
  }, [since, fromMessages, row.respondedAt, row.partnerId])
  if (!since) return null
  const replied = fromMessages || row.respondedAt !== null || fromInbox === true
  if (!replied && fromInbox === null) return null
  return (
    <span
      className={cn(
        'rounded-full border px-2 py-0.5 text-[11px] font-medium',
        replied ? TONE_CLASSES.success : TONE_CLASSES.neutral,
      )}
    >
      {replied ? 'respondió' : 'sin respuesta'}
    </span>
  )
}

function DispatchedSummary({ rows, proposalIds }: { rows: Array<OutreachRow>; proposalIds: ReadonlySet<string> }) {
  const counts = new Map<DispatchedState, number>()
  for (const r of rows) {
    const st = dispatchedState(r, proposalIds)
    counts.set(st, (counts.get(st) ?? 0) + 1)
  }
  return (
    <p className="flex flex-wrap gap-x-3 text-xs text-muted-foreground">
      {DISPATCHED_STATES.filter((st) => counts.has(st)).map((st) => (
        <span key={st}>
          {DISPATCHED_STATE_LABELS[st]}:{' '}
          <span className="font-medium tabular-nums text-foreground">{formatInt(counts.get(st) ?? 0)}</span>
        </span>
      ))}
    </p>
  )
}

/**
 * «No lo toma»: el taller respondió (incluso «Sí, me interesa») y después no lo
 * hace. Hoy el backend no tiene cómo pasar el contacto a `declined` desde el
 * admin, así que el botón está DESHABILITADO con el motivo en el tooltip.
 * Cuando exista el endpoint, `OUTREACH_DECLINE_AVAILABLE` pasa a `true` y se
 * cablea el POST con el motivo. → `docs/pedido-backend-outreach-declined.md`
 */
function DeclineButton({ row }: { row: OutreachRow }) {
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState<OutreachDeclineReason | ''>('')
  if (row.status === 'declined' || row.status === 'cancelled') return null
  const disabledReason =
    'Todavía no se puede guardar: el backend no tiene un endpoint para marcar que el taller no lo toma (docs/pedido-backend-outreach-declined.md).'
  if (!OUTREACH_DECLINE_AVAILABLE) {
    return (
      <span title={disabledReason} className="inline-flex">
        <Button type="button" size="sm" variant="outline" disabled className="h-6 px-2 text-xs">
          No lo toma
        </Button>
        <span className="sr-only">{disabledReason}</span>
      </span>
    )
  }
  return open ? (
    <span className="inline-flex items-center gap-1.5">
      <select
        aria-label="Motivo (opcional)"
        value={reason}
        onChange={(e) => setReason(e.currentTarget.value as OutreachDeclineReason | '')}
        className="h-6 rounded-md border border-border bg-card px-1 text-xs"
      >
        <option value="">Sin motivo</option>
        {OUTREACH_DECLINE_REASONS.map((r) => (
          <option key={r} value={r}>
            {OUTREACH_DECLINE_REASON_LABELS[r]}
          </option>
        ))}
      </select>
      <Button type="button" size="sm" variant="ghost" className="h-6 px-2 text-xs" onClick={() => setOpen(false)}>
        Cancelar
      </Button>
    </span>
  ) : (
    <Button type="button" size="sm" variant="outline" className="h-6 px-2 text-xs" onClick={() => setOpen(true)}>
      No lo toma
    </Button>
  )
}

function OutreachBlock({ row, state }: { row: OutreachRow; state: DispatchedState }) {
  const stamps: Array<[string, string | null]> = [
    ['aprobado', row.approvedAt],
    ['enviado', row.templateSentAt],
    ['respondió', row.respondedAt],
    ['vence', row.expiresAt],
  ]
  return (
    <div className="rounded-md border border-border px-3 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className={cn('text-sm font-medium', row.partnerName ? undefined : 'text-muted-foreground')}>
          {row.partnerName ?? 'Taller borrado'}
        </span>
        <span className={cn('rounded-full border px-2 py-0.5 text-[11px] font-medium', TONE_CLASSES[DISPATCHED_STATE_TONES[state]])}>
          {DISPATCHED_STATE_LABELS[state]}
        </span>
        <span className="text-[11px] text-muted-foreground" title="Estado del contacto en el backend (partner_outreach)">
          {outreachStatusLabel(row.status)}
        </span>
        {row.deliveryStatus ? (
          <span className="text-xs text-muted-foreground">entrega: {deliveryStatusLabel(row.deliveryStatus)}</span>
        ) : null}
        {row.failureReason ? (
          <span className="text-xs text-status-red">{failureReasonLabel(row.failureReason)}</span>
        ) : null}
        <ReplyIndicator row={row} />
        <DeclineButton row={row} />
        {row.whatsappConversationId ? (
          // Al hilo por el UUID de la conversación: el número NUNCA va a la URL.
          <Link
            to="/whatsapp/$conversationId"
            params={{ conversationId: row.whatsappConversationId }}
            className="ml-auto text-xs text-brand hover:underline"
          >
            Abrir conversación
          </Link>
        ) : null}
      </div>
      <p className="mt-1 flex flex-wrap gap-x-3 text-xs tabular-nums text-muted-foreground">
        {stamps
          .filter((s): s is [string, string] => s[1] !== null)
          .map(([what, at]) => (
            <span key={what}>
              {what} {formatDateTime(at)}
            </span>
          ))}
      </p>
      {row.messages.length > 0 ? (
        // Plegado por default (2026-11-20): con varios talleres los chats
        // abiertos alargaban la ficha hasta tapar las propuestas.
        <details className="mt-1.5">
          <summary className="cursor-pointer text-xs text-muted-foreground hover:text-foreground">
            Ver chat ({formatInt(row.messages.length)} {row.messages.length === 1 ? 'mensaje' : 'mensajes'})
          </summary>
        <ol className="mt-2 space-y-1.5">
          {row.messages.map((m, i) => {
            const outbound = m.direction === 'outbound'
            return (
              <li key={`${m.at}-${i}`} className={cn('flex', outbound ? 'justify-end' : 'justify-start')}>
                <div
                  className={cn(
                    'max-w-[85%] rounded-md border px-3 py-1.5',
                    outbound ? 'border-border bg-surface-2' : 'border-border bg-card',
                  )}
                >
                  <p className="text-[11px] text-muted-foreground">
                    {messageDirectionLabel(m.direction)} · {messageKindLabel(m.kind)} · {formatDateTime(m.at)}
                  </p>
                  <p className={cn('whitespace-pre-wrap text-sm', m.text === null && 'text-muted-foreground')}>
                    {m.text ?? '(sin texto)'}
                  </p>
                </div>
              </li>
            )
          })}
        </ol>
        </details>
      ) : null}
    </div>
  )
}
