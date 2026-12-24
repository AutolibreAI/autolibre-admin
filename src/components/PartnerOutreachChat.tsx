import { Link } from '@tanstack/react-router'
import { ClipboardPaste, MessageCircle, RefreshCw } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { getPartnerOutreachChatFn } from '~/fn/partner-outreach-chat'
import { getWhatsAppThreadFn, sendWhatsAppMessageFn } from '~/fn/whatsapp-inbox'
import { formatArs, formatDateTimeBuenosAires } from '~/lib/format'
import { outreachStatusLabel } from '~/lib/partner-dispatch'
import {
  extractAmountSuggestion,
  outreachChatSince,
  splitBySince,
  textForDetail,
  type OutreachChatMessage,
  type OutreachChatResult,
} from '~/lib/partner-outreach-chat'
import { cn } from '~/lib/utils'
import { REPLY_STATE_LABELS, classifySendError, readableWhatsAppInboxError, WHATSAPP_TEXT_MAX_LENGTH } from '~/lib/whatsapp-inbox'
import { Button } from '~/components/ui/button'
import { Textarea } from '~/components/ui/textarea'

/**
 * El chat con el taller elegido en una propuesta, al lado del formulario
 * (versión 1, sin back nuevo). → `~/lib/partner-outreach-chat`
 *
 * Se pide al montar (el formulario se abre con un click, nunca en SSR). Copiar
 * un mensaje al detalle y sugerir el monto NO pisan lo escrito: el detalle se
 * agrega al final y el monto se ofrece como botón, sólo si «Precio desde» está
 * vacío.
 */
export function PartnerOutreachChat({
  quoteRequestId,
  partnerId,
  amountEmpty,
  onCopyToDetail,
  onUseAmount,
}: {
  quoteRequestId: string
  partnerId: string
  /** «Precio desde» está vacío y la propuesta no va por ítems: se puede sugerir un monto. */
  amountEmpty: boolean
  onCopyToDetail: (text: string) => void
  onUseAmount: (amount: number) => void
}) {
  const [state, setState] = useState<OutreachChatResult | null>(null)
  const [loading, setLoading] = useState(true)
  const [showBefore, setShowBefore] = useState(false)
  const [older, setOlder] = useState<{ cursor: string | null; loading: boolean; error: string | null }>({ cursor: null, loading: false, error: null })
  const seq = useRef(0)

  const load = useCallback(async () => {
    const mine = ++seq.current
    setLoading(true)
    const res = await getPartnerOutreachChatFn({ data: { quoteRequestId, partnerId } }).catch(
      (e): OutreachChatResult => ({ kind: 'error', message: e instanceof Error ? e.message : String(e) }),
    )
    if (mine !== seq.current) return
    setState(res)
    setOlder({ cursor: res.kind === 'ok' ? res.olderCursor : null, loading: false, error: null })
    setLoading(false)
  }, [quoteRequestId, partnerId])

  useEffect(() => {
    void load()
  }, [load])

  const loadOlder = async () => {
    if (state?.kind !== 'ok' || !state.conversationId || !older.cursor) return
    setOlder((o) => ({ ...o, loading: true, error: null }))
    try {
      const page = await getWhatsAppThreadFn({ data: { conversationId: state.conversationId, cursor: older.cursor } })
      const extra: Array<OutreachChatMessage> = page.items.map((m) => ({
        id: m.id,
        direction: m.direction,
        kind: m.kind,
        text: m.text,
        label: m.template?.label ?? m.buttonTitle ?? null,
        createdAt: m.createdAt,
        status: m.status,
        sentByName: m.sentBy?.name ?? null,
      }))
      const ids = new Set(state.messages.map((m) => m.id))
      setState({
        ...state,
        messages: [...extra.filter((m) => !ids.has(m.id)), ...state.messages].sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
      })
      setShowBefore(true)
      setOlder({ cursor: page.nextCursor, loading: false, error: null })
    } catch (e) {
      setOlder((o) => ({ ...o, loading: false, error: readableWhatsAppInboxError(e instanceof Error ? e.message : String(e)) }))
    }
  }

  return (
    <aside className="flex min-h-0 flex-col rounded-md border border-border bg-surface" aria-label="Chat con el taller">
      <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2">
        <h4 className="flex items-center gap-1.5 text-xs font-medium uppercase tracking-wider text-muted-foreground">
          <MessageCircle className="size-3.5" aria-hidden /> Chat con el taller
        </h4>
        <Button type="button" size="sm" variant="ghost" className="h-6 gap-1 px-1.5 text-xs" disabled={loading} onClick={() => void load()}>
          <RefreshCw className={cn('size-3.5', loading && 'animate-spin')} aria-hidden /> Actualizar
        </Button>
      </div>
      <ChatBody
        state={state}
        loading={loading}
        showBefore={showBefore}
        setShowBefore={setShowBefore}
        older={older}
        loadOlder={() => void loadOlder()}
        amountEmpty={amountEmpty}
        onCopyToDetail={onCopyToDetail}
        onUseAmount={onUseAmount}
        onSent={() => void load()}
      />
    </aside>
  )
}

function ChatBody({
  state,
  loading,
  showBefore,
  setShowBefore,
  older,
  loadOlder,
  amountEmpty,
  onCopyToDetail,
  onUseAmount,
  onSent,
}: {
  state: OutreachChatResult | null
  loading: boolean
  showBefore: boolean
  setShowBefore: (v: boolean) => void
  older: { cursor: string | null; loading: boolean; error: string | null }
  loadOlder: () => void
  amountEmpty: boolean
  onCopyToDetail: (text: string) => void
  onUseAmount: (amount: number) => void
  onSent: () => void
}) {
  if (!state) return <p className="p-3 text-xs text-muted-foreground">{loading ? 'Cargando el chat…' : ''}</p>
  if (state.kind === 'unavailable')
    return <p className="p-3 text-xs text-muted-foreground">Esta base no tiene el despacho por WhatsApp (0142): no hay chat registrado.</p>
  if (state.kind === 'no_outreach')
    return <p className="p-3 text-xs text-muted-foreground">No hay chat registrado para este taller en este pedido.</p>
  if (state.kind === 'error')
    return <p className="p-3 text-xs text-status-yellow">No se pudo traer el chat: {readableWhatsAppInboxError(state.message)}</p>

  const since = outreachChatSince(state.outreach)
  const { before, after } = splitBySince(state.messages, since)

  return (
    <div className="flex min-h-0 flex-col">
      <p className="border-b border-border px-3 py-1.5 text-xs text-muted-foreground">
        Despacho: {outreachStatusLabel(state.outreach.status)}
        {state.outreach.templateSentAt ? ` · enviado el ${formatDateTimeBuenosAires(state.outreach.templateSentAt)}` : ' · sin enviar todavía'}
      </p>
      {state.others.length > 0 && (
        <p className="border-b border-status-yellow/30 bg-status-yellow-bg px-3 py-1.5 text-xs text-status-yellow">
          Este taller tiene {state.others.length === 1 ? 'otro pedido abierto' : 'otros pedidos abiertos'} (
          {state.others.map((o, i) => (
            <span key={o.quoteRequestId}>
              {i > 0 ? ', ' : ''}
              <Link to="/leads/pedidos/$quoteRequestId" params={{ quoteRequestId: o.quoteRequestId }} className="underline" target="_blank">
                AL-{o.publicNumber}
              </Link>
            </span>
          ))}
          ): algunos mensajes pueden ser de ese pedido.
        </p>
      )}
      {!state.conversationId ? (
        <p className="p-3 text-xs text-muted-foreground">Todavía no hay conversación con este número en la bandeja.</p>
      ) : (
        <>
          <div className="max-h-[28rem] min-h-0 space-y-2 overflow-y-auto bg-canvas px-3 py-2">
            {(before.length > 0 || older.cursor) && (
              <div className="text-center">
                {showBefore ? (
                  older.cursor ? (
                    <Button type="button" size="sm" variant="outline" className="h-6 text-xs" disabled={older.loading} onClick={loadOlder}>
                      {older.loading ? 'Cargando…' : 'Cargar más anteriores'}
                    </Button>
                  ) : null
                ) : (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-6 text-xs"
                    onClick={() => (before.length > 0 ? setShowBefore(true) : loadOlder())}
                  >
                    Ver mensajes anteriores{before.length > 0 ? ` (${before.length})` : ''}
                  </Button>
                )}
                {older.error && <p className="mt-1 text-xs text-status-yellow">{older.error}</p>}
              </div>
            )}
            {showBefore && before.map((m) => <Bubble key={m.id} m={m} muted amountEmpty={amountEmpty} onCopyToDetail={onCopyToDetail} onUseAmount={onUseAmount} />)}
            {showBefore && before.length > 0 && (
              <p className="border-t border-dashed border-border pt-1 text-center text-[11px] text-muted-foreground">Despacho de este pedido</p>
            )}
            {after.length === 0 ? (
              <p className="py-2 text-center text-xs text-muted-foreground">Sin mensajes desde el despacho.</p>
            ) : (
              after.map((m) => <Bubble key={m.id} m={m} amountEmpty={amountEmpty} onCopyToDetail={onCopyToDetail} onUseAmount={onUseAmount} />)
            )}
          </div>
          <Reply conversationId={state.conversationId} replyState={state.replyState} windowEnds={state.sessionWindowExpiresAt} onSent={onSent} />
        </>
      )}
    </div>
  )
}

function Bubble({
  m,
  muted,
  amountEmpty,
  onCopyToDetail,
  onUseAmount,
}: {
  m: OutreachChatMessage
  muted?: boolean
  amountEmpty: boolean
  onCopyToDetail: (text: string) => void
  onUseAmount: (amount: number) => void
}) {
  const inbound = m.direction === 'inbound'
  const body = m.text ?? m.label ?? (m.kind === 'unavailable' ? '(mensaje no disponible)' : `(${m.kind})`)
  const amount = inbound && amountEmpty ? extractAmountSuggestion(m.text) : null
  return (
    <div className={cn('flex', inbound ? 'justify-start' : 'justify-end')}>
      <div
        className={cn(
          'max-w-[90%] rounded-lg border px-2.5 py-1.5 text-xs',
          inbound ? 'border-border bg-card' : 'border-border bg-brand-soft',
          muted && 'opacity-70',
        )}
      >
        <p className="whitespace-pre-wrap wrap-anywhere">{body}</p>
        <p className="mt-0.5 text-[11px] text-muted-foreground">
          {formatDateTimeBuenosAires(m.createdAt)}
          {!inbound && m.sentByName ? ` · ${m.sentByName}` : ''}
        </p>
        {inbound && textForDetail(m) && (
          <div className="mt-1 flex flex-wrap gap-1">
            <Button type="button" size="sm" variant="outline" className="h-6 gap-1 px-1.5 text-[11px]" onClick={() => onCopyToDetail(textForDetail(m))}>
              <ClipboardPaste className="size-3" aria-hidden /> Al detalle
            </Button>
            {amount !== null && (
              <Button type="button" size="sm" variant="outline" className="h-6 px-1.5 text-[11px]" onClick={() => onUseAmount(amount)}>
                Usar {formatArs(amount)} como precio
              </Button>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

function Reply({
  conversationId,
  replyState,
  windowEnds,
  onSent,
}: {
  conversationId: string
  replyState: string | null
  windowEnds: string | null
  onSent: () => void
}) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  /** Se conserva ante un error: reintentar con el mismo id no duplica (idempotencia de la bandeja). */
  const pendingId = useRef<string | null>(null)
  const inFlight = useRef(false)
  const open = replyState === 'open' && (!windowEnds || Date.parse(windowEnds) > Date.now())

  const send = async () => {
    if (inFlight.current || !text.trim()) return
    inFlight.current = true
    setBusy(true)
    setError(null)
    pendingId.current ??= crypto.randomUUID()
    try {
      await sendWhatsAppMessageFn({ data: { conversationId, clientMessageId: pendingId.current, text } })
      pendingId.current = null
      setText('')
      onSent()
    } catch (e) {
      setError(classifySendError(e instanceof Error ? e.message : String(e)).text)
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  if (!open)
    return (
      <p className="border-t border-border px-3 py-2 text-xs text-muted-foreground">
        No se puede responder: {REPLY_STATE_LABELS[replyState ?? ''] ?? 'ventana cerrada'}. Se escribe cuando el taller
        vuelva a escribir.
      </p>
    )

  return (
    <div className="space-y-1.5 border-t border-border p-2">
      <Textarea
        rows={2}
        value={text}
        maxLength={WHATSAPP_TEXT_MAX_LENGTH}
        onChange={(e) => {
          setText(e.currentTarget.value)
          pendingId.current = null
        }}
        onKeyDown={(e) => {
          // Dentro del formulario de la propuesta: Enter no tiene que mandar el formulario.
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault()
            void send()
          }
        }}
        placeholder="Responderle al taller (sale por la línea de proveedores)"
        className="text-xs"
      />
      <div className="flex items-center gap-2">
        <Button type="button" size="sm" disabled={busy || !text.trim()} onClick={() => void send()}>
          {busy ? 'Enviando…' : 'Responder'}
        </Button>
        {error && <span className="text-xs text-destructive">{error}</span>}
      </div>
    </div>
  )
}
