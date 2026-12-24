import { Link } from '@tanstack/react-router'
import { AlertTriangle, ArrowLeft, Bot, Check, CheckCheck, HelpCircle, Paperclip } from 'lucide-react'
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  getWhatsAppThreadFn,
  markWhatsAppReadFn,
  releaseWhatsAppToBotFn,
  sendWhatsAppMessageFn,
  whatsappMessageChangesFn,
} from '~/fn/whatsapp-inbox'
import { cn } from '~/lib/utils'
import {
  afterHumanReply,
  botTakeoverNotice,
  canReleaseToBot,
  ATTACHMENT_FALLBACK_LABEL,
  classifySendError,
  compareMessages,
  conversationTitle,
  effectiveReplyState,
  formatPhone,
  formatWindowLeft,
  mergeMessages,
  MESSAGE_STATUS_LABELS,
  parseWhatsAppInboxError,
  readableWhatsAppInboxError,
  releaseToBotErrorText,
  REPLY_STATE_LABELS,
  WHATSAPP_TEXT_MAX_LENGTH,
  withAttachment,
  type ThreadPage,
  type WhatsAppAttachment as WhatsAppAttachmentData,
  type WhatsAppConversation,
  type WhatsAppMessage,
} from '~/lib/whatsapp-inbox'
import { HandlingBadge, useInbox, useServerClock } from '~/components/WhatsAppInbox'
import { WhatsAppAttachment } from '~/components/WhatsAppAttachment'
import { WhatsAppAttachmentAssign } from '~/components/WhatsAppAttachmentAssign'
import { Button } from '~/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '~/components/ui/dialog'
import { Textarea } from '~/components/ui/textarea'

/**
 * El hilo de una conversación de WhatsApp: burbujas, marca de leído y el
 * composer con envío optimista. → `.claude/plans/whatsapp-inbox.md`
 *
 * Se monta con `key={conversationId}`: cambiar de conversación arranca de cero.
 *
 * ── Envío ───────────────────────────────────────────────────────────────────
 *
 * `clientMessageId` se genera al apretar Enviar (nunca en el render: SSR) y es
 * la clave de idempotencia del backend. Ante red caída / timeout / 503 la
 * burbuja queda «sin confirmar» y «Reintentar» manda EL MISMO id con EL MISMO
 * texto: si el primero llegó, el backend contesta 200 (replay) y se reconcilia.
 * Un 422 deja la burbuja fallida con el motivo y traba el composer ya. Un
 * `unknown` NUNCA se reenvía solo.
 */

interface PendingMessage {
  clientMessageId: string
  text: string
  state: 'sending' | 'unconfirmed' | 'failed'
  error: string | null
}

const BA = 'America/Argentina/Buenos_Aires'
const timeFmt = new Intl.DateTimeFormat('es-AR', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: BA })
const dayLabelFmt = new Intl.DateTimeFormat('es-AR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: BA })
const dayKeyFmt = new Intl.DateTimeFormat('en-CA', { timeZone: BA })
const READ_DEBOUNCE_MS = 1_500
const AT_BOTTOM_PX = 48
const SYNC_TIMEOUT_MS = 30_000
const SYNC_RETRY_MS = 15_000

function usePageVisible() {
  const [visible, setVisible] = useState(() => typeof document === 'undefined' || !document.hidden)
  useEffect(() => {
    const on = () => setVisible(!document.hidden)
    document.addEventListener('visibilitychange', on)
    return () => document.removeEventListener('visibilitychange', on)
  }, [])
  return visible
}

/**
 * `onBack`: el panel flotante abre el hilo adentro y vuelve a SU lista (sin
 * navegar). Sin él, la flecha (sólo en mobile) lleva a `/whatsapp`.
 */
export function WhatsAppThread({ initial, onBack }: { initial: ThreadPage; onBack?: () => void }) {
  const inbox = useInbox()
  const conversationId = initial.conversation.id
  const conversation = inbox.get(conversationId) ?? initial.conversation
  const nowMs = useServerClock(inbox.clockOffsetMs)

  const [messages, setMessages] = useState(() => mergeMessages(new Map(), initial.items))
  const [pending, setPending] = useState<Array<PendingMessage>>([])
  const [olderCursor, setOlderCursor] = useState(initial.nextCursor)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const [syncError, setSyncError] = useState<string | null>(null)
  const changesCursor = useRef(initial.changesAfter)

  // La conversación del hilo entra al estado compartido: la lista y el hilo leen la misma.
  useEffect(() => {
    inbox.upsert(initial.conversation)
    inbox.setServerNow(initial.serverNow)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const applyMessages = useCallback((rows: Array<WhatsAppMessage>) => {
    if (rows.length === 0) return
    setMessages((prev) => mergeMessages(prev, rows))
    const ids = new Set(rows.map((r) => r.clientMessageId).filter(Boolean))
    if (ids.size) setPending((prev) => prev.filter((p) => !ids.has(p.clientMessageId)))
  }, [])

  /** Asignar/desasignar devuelve el adjunto actualizado: se reemplaza en su mensaje sin esperar al sondeo. */
  const applyAttachment = useCallback((a: WhatsAppAttachmentData) => {
    setMessages((prev) => {
      let changed = false
      const next = new Map(prev)
      for (const [id, m] of prev) {
        const updated = withAttachment(m, a)
        if (updated !== m) {
          next.set(id, updated)
          changed = true
        }
      }
      return changed ? next : prev
    })
  }, [])

  // ── Cambios del hilo: cuando el feed de la lista trae esta conversación ──
  const syncing = useRef(false)
  const dirty = useRef(false)
  const syncChanges = useCallback(async () => {
    if (syncing.current) {
      dirty.current = true
      return
    }
    syncing.current = true
    try {
      do {
        dirty.current = false
        let more = true
        while (more) {
          const res = await whatsappMessageChangesFn({
            data: { conversationId, after: changesCursor.current },
            signal: AbortSignal.timeout(SYNC_TIMEOUT_MS),
          })
          // Este feed NO trae la conversación: la trae el de la lista, que es el que disparó esto.
          applyMessages(res.items)
          inbox.setServerNow(res.serverNow)
          changesCursor.current = res.nextAfter
          more = res.hasMore
        }
      } while (dirty.current)
      setSyncError(null)
    } catch (cause) {
      const raw = cause instanceof Error ? cause.message : String(cause)
      if (parseWhatsAppInboxError(raw)?.code === 'INVALID_CURSOR') {
        // Cursor vencido: se rehace la primera página y se sigue desde ahí.
        const page = await getWhatsAppThreadFn({
          data: { conversationId },
          signal: AbortSignal.timeout(SYNC_TIMEOUT_MS),
        }).catch(() => null)
        if (page) {
          applyMessages(page.items)
          changesCursor.current = page.changesAfter
          // El cursor hacia atrás venció con el otro; si ya se llegó al principio, queda así.
          setOlderCursor((prev) => (prev ? page.nextCursor : prev))
          setSyncError(null)
          inbox.upsert(page.conversation)
          return
        }
      }
      setSyncError(readableWhatsAppInboxError(raw))
    } finally {
      syncing.current = false
    }
  }, [conversationId, applyMessages, inbox])

  const syncRef = useRef(syncChanges)
  syncRef.current = syncChanges

  /**
   * También al MONTAR, no sólo cuando cambia la señal. `initial` puede ser el
   * caché del router (30 s fresco, 5 min guardado): volver a un hilo ya abierto
   * lo montaba con los mensajes de la vez anterior, la señal de lo que llegó en
   * el medio ya se había consumido, y el mensaje nuevo no aparecía hasta
   * recargar la página. El cursor es el de ESA página, así que pedir desde ahí
   * trae todo lo que falta.
   */
  const signal = inbox.changeSignal[conversationId] ?? 0
  useEffect(() => {
    void syncRef.current()
  }, [signal])

  // Un sync que falló no puede esperar al próximo mensaje: se reintenta.
  useEffect(() => {
    if (!syncError) return
    const t = window.setInterval(() => {
      if (!document.hidden) void syncRef.current()
    }, SYNC_RETRY_MS)
    return () => window.clearInterval(t)
  }, [syncError])

  // La recarga de fondo del loader trae otra página: se mergea, sin mover el cursor.
  useEffect(() => applyMessages(initial.items), [initial, applyMessages])

  // ── Scroll ──
  const scroller = useRef<HTMLDivElement>(null)
  const [atBottom, setAtBottom] = useState(true)
  const atBottomRef = useRef(true)
  const onScroll = () => {
    const el = scroller.current
    if (!el) return
    const v = el.scrollHeight - el.scrollTop - el.clientHeight < AT_BOTTOM_PX
    atBottomRef.current = v
    setAtBottom(v)
  }
  const restoreFrom = useRef<number | null>(null)

  const sorted = useMemo(() => [...messages.values()].sort(compareMessages), [messages])
  const itemCount = sorted.length + pending.length

  useLayoutEffect(() => {
    const el = scroller.current
    if (!el) return
    if (restoreFrom.current !== null) {
      // Cargar anteriores: mantener lo que se estaba mirando.
      el.scrollTop += el.scrollHeight - restoreFrom.current
      restoreFrom.current = null
    } else if (atBottomRef.current) {
      el.scrollTop = el.scrollHeight
    }
  }, [itemCount])

  const loadOlder = async () => {
    if (!olderCursor || loadingOlder) return
    setLoadingOlder(true)
    try {
      const page = await getWhatsAppThreadFn({ data: { conversationId, cursor: olderCursor } })
      restoreFrom.current = scroller.current?.scrollHeight ?? null
      applyMessages(page.items)
      setOlderCursor(page.nextCursor)
    } catch (cause) {
      setSyncError(readableWhatsAppInboxError(cause instanceof Error ? cause.message : String(cause)))
    } finally {
      setLoadingOlder(false)
    }
  }

  // ── Marca de leído: el más nuevo RENDERIZADO, con la pestaña visible y abajo de todo ──
  const visible = usePageVisible()
  const newestId = sorted.at(-1)?.id
  const lastMarked = useRef<string | null>(null)
  useEffect(() => {
    if (!conversation.unread || !visible || !atBottom || !newestId || lastMarked.current === newestId) return
    const t = window.setTimeout(() => {
      lastMarked.current = newestId
      markWhatsAppReadFn({ data: { conversationId, readUpToMessageId: newestId } })
        .then((r) => {
          inbox.upsert(r.conversation)
          inbox.refresh()
        })
        .catch(() => {
          lastMarked.current = null // se reintenta en el próximo cambio
        })
    }, READ_DEBOUNCE_MS)
    return () => window.clearTimeout(t)
  }, [conversation.unread, visible, atBottom, newestId, conversationId, inbox])

  // ── Envío ──
  const inFlight = useRef(false)
  const [sending, setSending] = useState(false)
  const send = useCallback(
    async (text: string, retryId?: string) => {
      if (inFlight.current) return false
      inFlight.current = true
      setSending(true)
      // En el handler, nunca en el render: `crypto.randomUUID()` no corre en SSR.
      const clientMessageId = retryId ?? crypto.randomUUID()
      setPending((prev) => [
        ...prev.filter((p) => p.clientMessageId !== clientMessageId),
        { clientMessageId, text, state: 'sending', error: null },
      ])
      atBottomRef.current = true
      try {
        // 201 nuevo o 200 replay: los dos traen el mensaje guardado, y se reconcilia igual.
        const { outcome: _outcome, failureReason: _reason, serverNow, replayed: _replayed, ...message } =
          await sendWhatsAppMessageFn({ data: { conversationId, clientMessageId, text } })
        applyMessages([message])
        inbox.setServerNow(serverNow)
        // Clientes atendida por el bot: la respuesta es una toma humana. Se refleja
        // ya (el aviso se va, aparece «Devolver al bot»); el feed trae después la del backend.
        const current = inbox.get(conversationId) ?? conversation
        const taken = afterHumanReply(current)
        // `updatedAt` queda como estaba: adelantarlo descartaría la versión del backend que viene en camino.
        if (taken !== current) inbox.upsert(taken)
      } catch (cause) {
        const { kind, text: reason, detail } = classifySendError(cause instanceof Error ? cause.message : String(cause))
        if (detail?.replyState) {
          // El 422 trae el estado nuevo: el composer se traba sin esperar al sondeo.
          inbox.upsert({
            ...(inbox.get(conversationId) ?? conversation),
            replyState: detail.replyState,
            sessionWindowExpiresAt: detail.sessionWindowExpiresAt,
          })
        }
        setPending((prev) =>
          prev.map((p) =>
            p.clientMessageId === clientMessageId ? { ...p, state: kind === 'retryable' ? 'unconfirmed' : 'failed', error: reason } : p,
          ),
        )
      } finally {
        inFlight.current = false
        setSending(false)
      }
      return true
    },
    [conversationId, applyMessages, inbox, conversation],
  )
  const discard = (id: string) => setPending((prev) => prev.filter((p) => p.clientMessageId !== id))

  const replyState = effectiveReplyState(conversation, nowMs)

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col">
      <ThreadHeader
        onBack={onBack}
        conversation={conversation}
        replyState={replyState}
        nowMs={nowMs}
        waiting={inbox.waiting.ids.has(conversationId)}
      />

      <div ref={scroller} onScroll={onScroll} className="min-h-0 flex-1 overflow-y-auto bg-canvas px-4 py-3">
        {olderCursor ? (
          <div className="mb-3 text-center">
            <Button variant="outline" size="sm" onClick={() => void loadOlder()} disabled={loadingOlder}>
              {loadingOlder ? 'Cargando…' : 'Cargar mensajes anteriores'}
            </Button>
          </div>
        ) : (
          <p className="mb-3 text-center text-xs text-muted-foreground">Principio de la conversación</p>
        )}

        {sorted.map((m, i) => {
          const day = dayKeyFmt.format(new Date(m.createdAt))
          const prevDay = i > 0 ? dayKeyFmt.format(new Date(sorted[i - 1]!.createdAt)) : null
          return (
            <Fragment key={m.id}>
              {day !== prevDay ? <DaySeparator iso={m.createdAt} /> : null}
              <MessageBubble message={m} onAttachmentChange={applyAttachment} />
            </Fragment>
          )
        })}
        {pending.map((p) => (
          <PendingBubble
            key={p.clientMessageId}
            pending={p}
            busy={sending}
            onRetry={() => void send(p.text, p.clientMessageId)}
            onDiscard={() => discard(p.clientMessageId)}
          />
        ))}
      </div>

      {syncError ? (
        <p className="border-t border-border bg-status-yellow-bg px-4 py-1.5 text-xs text-status-yellow">{syncError}</p>
      ) : null}

      <Composer replyState={replyState} conversation={conversation} sending={sending} onSend={send} />
    </div>
  )
}

// ── Cabecera ────────────────────────────────────────────────────────────────

function ThreadHeader({
  conversation,
  replyState,
  nowMs,
  waiting,
  onBack,
}: {
  conversation: WhatsAppConversation
  replyState: string
  nowMs: number
  waiting: boolean
  onBack?: () => void
}) {
  return (
    <header className="flex shrink-0 flex-wrap items-start justify-between gap-3 border-b border-border px-4 py-3">
      <div className="flex min-w-0 items-start gap-2">
        {onBack ? (
          <button type="button" onClick={onBack} className="mt-0.5 text-muted-foreground hover:text-foreground" aria-label="Volver a la lista">
            <ArrowLeft className="size-4" />
          </button>
        ) : (
          <Link to="/whatsapp" className="mt-0.5 text-muted-foreground hover:text-foreground md:hidden" aria-label="Volver a la lista">
            <ArrowLeft className="size-4" />
          </Link>
        )}
        <div className="min-w-0">
          <h2 className="truncate text-base font-semibold">{conversationTitle(conversation)}</h2>
          <div className="flex flex-wrap items-center gap-x-3 text-xs text-muted-foreground">
            <span className="tabular-nums">{formatPhone(conversation.phone)}</span>
            {conversation.partners.map((p) => (
              <Link key={p.id} to="/partners/$partnerId" params={{ partnerId: p.id }} className="text-brand hover:underline">
                Ficha de {p.name}
              </Link>
            ))}
          </div>
          {conversation.handling ? (
            <div className="mt-1">
              <HandlingBadge conversation={conversation} waiting={waiting} nowMs={nowMs} />
            </div>
          ) : null}
        </div>
      </div>
      <div className="text-right text-xs">
        <span
          className={cn(
            'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-medium',
            replyState === 'open'
              ? 'border-status-green/30 bg-status-green-bg text-status-green'
              : replyState === 'opted_out'
                ? 'border-status-red/30 bg-status-red-bg text-status-red'
                : 'border-border bg-surface-2 text-muted-foreground',
          )}
        >
          {REPLY_STATE_LABELS[replyState] ?? replyState}
          {replyState === 'open' && conversation.sessionWindowExpiresAt
            ? ` · quedan ${formatWindowLeft(conversation.sessionWindowExpiresAt, nowMs)}`
            : ''}
        </span>
        {conversation.lastReadBy && !conversation.unread ? (
          <div className="mt-1 text-muted-foreground">Leído por {conversation.lastReadBy.name ?? 'un admin borrado'}</div>
        ) : null}
        {canReleaseToBot(conversation) ? (
          <div className="mt-2">
            <ReleaseToBotButton conversation={conversation} />
          </div>
        ) : null}
      </div>
    </header>
  )
}

/**
 * «Devolver al bot» (línea de clientes, atendida por una persona). Pide
 * confirmación con el `Dialog` del panel, como el tablero de pedidos: el bot
 * vuelve a contestar y eso la persona lo nota. Al confirmar se actualiza el
 * estado compartido ya (`handling: bot`, fuera de «esperando»), sin esperar
 * al sondeo; el feed de cambios trae después la versión del backend.
 */
function ReleaseToBotButton({ conversation }: { conversation: WhatsAppConversation }) {
  const inbox = useInbox()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const confirm = async () => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const res = await releaseWhatsAppToBotFn({ data: { conversationId: conversation.id } })
      inbox.setServerNow(res.serverNow)
      inbox.upsert({
        ...(inbox.get(conversation.id) ?? conversation),
        handling: res.handling,
        handoffRequestedAt: res.handoffRequestedAt,
      })
      inbox.dropWaiting(conversation.id)
      setOpen(false)
    } catch (cause) {
      setError(releaseToBotErrorText(cause instanceof Error ? cause.message : String(cause)))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="gap-1.5"
        onClick={() => {
          setError(null)
          setOpen(true)
        }}
      >
        <Bot className="size-3.5" aria-hidden />
        Devolver al bot
      </Button>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          // Mientras viaja el pedido no se cierra: el resultado se tiene que ver.
          if (!next && !busy) setOpen(false)
        }}
      >
        <DialogContent>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              void confirm()
            }}
          >
            <DialogTitle>¿Devolver la conversación al bot?</DialogTitle>
            <DialogDescription className="mt-1">{conversationTitle(conversation)}</DialogDescription>
            <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
              El bot vuelve a atender esta conversación. No le manda nada a la persona: contesta recién cuando vuelva a
              escribir, y no responde lo que ya se habló con el equipo. Si después hace falta, el bot la puede derivar de
              nuevo.
            </p>
            {error ? (
              <p role="alert" className="mt-3 text-xs leading-relaxed text-destructive">
                {error}
              </p>
            ) : null}
            <div className="mt-5 flex justify-end gap-2">
              <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => setOpen(false)}>
                No
              </Button>
              <Button type="submit" size="sm" disabled={busy}>
                {busy ? 'Devolviendo…' : 'Sí, devolver'}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </>
  )
}

function DaySeparator({ iso }: { iso: string }) {
  return (
    <div className="my-3 flex justify-center">
      <span className="rounded-full border border-border bg-surface px-3 py-0.5 text-xs text-muted-foreground first-letter:uppercase">
        {dayLabelFmt.format(new Date(iso))}
      </span>
    </div>
  )
}

// ── Burbujas ────────────────────────────────────────────────────────────────

function authorLabel(m: WhatsAppMessage): string {
  if (!m.sentBy) return 'AutoLibre (automático)'
  return m.sentBy.name ?? 'Admin (usuario borrado)'
}

/** Los adjuntos van debajo del cuerpo, sea cual sea el kind (texto + foto, `media`, uno nuevo). */
function MessageContent({ m, onAttachmentChange }: { m: WhatsAppMessage; onAttachmentChange: (a: WhatsAppAttachmentData) => void }) {
  return (
    <>
      <MessageBody m={m} />
      {m.attachments.length > 0 ? (
        <div className={cn(m.kind !== 'media' && 'mt-1.5')}>
          {m.attachments.map((a) => (
            <WhatsAppAttachment
              key={a.id}
              attachment={a}
              footer={<WhatsAppAttachmentAssign conversationId={m.conversationId} attachment={a} onChange={onAttachmentChange} />}
            />
          ))}
        </div>
      ) : null}
    </>
  )
}

function MessageBody({ m }: { m: WhatsAppMessage }) {
  switch (m.kind) {
    case 'text':
      return <p className="whitespace-pre-wrap wrap-anywhere">{m.text}</p>
    case 'media':
      // Sólo adjuntos: los dibuja `MessageContent`. Sin ninguno (no debería pasar) queda la etiqueta.
      return m.attachments.length > 0 ? null : (
        <p className="flex items-center gap-1.5 italic text-muted-foreground">
          <Paperclip className="size-3.5" aria-hidden /> {ATTACHMENT_FALLBACK_LABEL}
        </p>
      )
    case 'template': {
      const vars = Object.entries(m.template?.variables ?? {})
      return (
        <div>
          <p className="font-medium">Plantilla: {m.template?.label ?? m.template?.name ?? 'sin nombre'}</p>
          {vars.length > 0 ? (
            <dl className="mt-1 grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 text-xs text-muted-foreground">
              {vars.map(([k, v]) => (
                <Fragment key={k}>
                  <dt>{k}</dt>
                  <dd className="wrap-anywhere text-foreground">{v}</dd>
                </Fragment>
              ))}
            </dl>
          ) : null}
        </div>
      )
    }
    case 'button_reply':
      return (
        <p>
          <span className="rounded-md border border-border bg-surface-2 px-2 py-0.5 text-sm">{m.buttonTitle ?? 'Botón'}</span>
        </p>
      )
    case 'unsupported_media':
      return (
        <p className="flex items-center gap-1.5 italic text-muted-foreground">
          <Paperclip className="size-3.5" aria-hidden /> Adjunto no soportado
        </p>
      )
    case 'unavailable':
      return <p className="italic text-muted-foreground">Mensaje no disponible</p>
    default:
      return (
        <p className="italic text-muted-foreground">
          Tipo de mensaje «{m.kind}» {m.text ? `— ${m.text}` : ''}
        </p>
      )
  }
}

function StatusIcon({ status }: { status: string | null }) {
  const label = status ? (MESSAGE_STATUS_LABELS[status] ?? status) : ''
  const cls = 'size-3.5'
  const icon =
    status === 'read' ? (
      <CheckCheck className={cn(cls, 'text-brand')} />
    ) : status === 'delivered' ? (
      <CheckCheck className={cls} />
    ) : status === 'sent' || status === 'pending' ? (
      // `pending` = el backend lo aceptó y lo está pasando a Meta. Se muestra
      // ya con un tilde (optimista); el `title` dice el estado real, y si
      // después falla, el sondeo lo cambia a ⚠.
      <Check className={cls} />
    ) : status === 'failed' || status === 'undelivered' ? (
      <AlertTriangle className={cn(cls, 'text-status-red')} />
    ) : status === 'unknown' ? (
      <HelpCircle className={cn(cls, 'text-status-yellow')} />
    ) : null
  return icon ? (
    <span className="inline-flex items-center" title={label} aria-label={label}>
      {icon}
    </span>
  ) : null
}

function MessageBubble({
  message: m,
  onAttachmentChange,
}: {
  message: WhatsAppMessage
  onAttachmentChange: (a: WhatsAppAttachmentData) => void
}) {
  const out = m.direction === 'outbound'
  const failed = m.status === 'failed' || m.status === 'undelivered'
  return (
    <div className={cn('mb-2 flex', out ? 'justify-end' : 'justify-start')}>
      <div
        className={cn(
          'min-w-0 max-w-[75%] wrap-anywhere rounded-lg border px-3 py-2 text-sm',
          out ? 'border-brand-muted bg-brand-soft' : 'border-border bg-surface',
          failed && 'border-status-red/40',
        )}
      >
        {out ? <div className="mb-0.5 text-[11px] font-medium text-muted-foreground">{authorLabel(m)}</div> : null}
        <MessageContent m={m} onAttachmentChange={onAttachmentChange} />
        <div className="mt-1 flex items-center justify-end gap-1 text-[11px] text-muted-foreground tabular-nums">
          {timeFmt.format(new Date(m.createdAt))}
          {out ? <StatusIcon status={m.status} /> : null}
        </div>
        {out && failed ? (
          <p className="mt-1 text-xs text-status-red">
            {MESSAGE_STATUS_LABELS[m.status!]}
            {m.error ? `: ${m.error.message}` : ''}
          </p>
        ) : null}
        {out && m.status === 'unknown' ? (
          <p className="mt-1 text-xs text-status-yellow">No sabemos si salió. No se reenvía solo: revisalo antes de mandar de nuevo.</p>
        ) : null}
      </div>
    </div>
  )
}

function PendingBubble({
  pending: p,
  busy,
  onRetry,
  onDiscard,
}: {
  pending: PendingMessage
  busy: boolean
  onRetry: () => void
  onDiscard: () => void
}) {
  return (
    <div className="mb-2 flex justify-end">
      <div
        className={cn(
          'min-w-0 max-w-[75%] wrap-anywhere rounded-lg border px-3 py-2 text-sm',
          p.state === 'failed' ? 'border-status-red/40 bg-status-red-bg' : 'border-brand-muted bg-brand-soft',
        )}
      >
        <p className="whitespace-pre-wrap wrap-anywhere">{p.text}</p>
        <div className="mt-1 flex items-center justify-end gap-1 text-[11px] text-muted-foreground">
          {p.state === 'sending' ? (
            // Optimista: el tilde aparece al apretar Enviar. Si el envío falla,
            // la burbuja pasa a «no se pudo confirmar» / «falló» con su motivo.
            <span className="inline-flex items-center" title="Enviando…" aria-label="Enviando">
              <Check className="size-3.5" />
            </span>
          ) : null}
        </div>
        {p.state !== 'sending' ? (
          <div className="mt-1 space-y-1 text-xs">
            <p className={p.state === 'failed' ? 'text-status-red' : 'text-status-yellow'}>
              {p.error}
              {p.state === 'unconfirmed' ? ' Reintentar no lo duplica.' : ''}
            </p>
            <div className="flex justify-end gap-2">
              {p.state === 'unconfirmed' ? (
                <Button size="sm" variant="outline" onClick={onRetry} disabled={busy}>
                  Reintentar
                </Button>
              ) : null}
              <Button size="sm" variant="ghost" onClick={onDiscard} disabled={busy}>
                Descartar
              </Button>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  )
}

// ── Composer ────────────────────────────────────────────────────────────────

function disabledReason(replyState: string, conversation: WhatsAppConversation): string | null {
  switch (replyState) {
    case 'open':
      return null
    case 'window_closed':
      return 'La ventana de 24 h se cerró: solo se puede responder cuando el contacto vuelva a escribir.'
    case 'opted_out':
      return conversation.partners.length > 0
        ? 'Este taller pidió no ser contactado.'
        : 'Este contacto pidió no ser contactado.'
    case 'no_inbound_yet':
      return 'Este contacto todavía no escribió: sin una ventana abierta no se puede mandar texto libre.'
    default:
      return `No se puede responder (estado «${replyState}»).`
  }
}

function Composer({
  replyState,
  conversation,
  sending,
  onSend,
}: {
  replyState: string
  conversation: WhatsAppConversation
  sending: boolean
  onSend: (text: string) => Promise<boolean>
}) {
  const [text, setText] = useState('')
  const reason = disabledReason(replyState, conversation)
  const tooLong = text.length > WHATSAPP_TEXT_MAX_LENGTH
  const canSend = !reason && !sending && text.trim().length > 0 && !tooLong
  const takeover = botTakeoverNotice(conversation)

  const submit = async () => {
    if (!canSend) return
    const value = text
    setText('')
    const accepted = await onSend(value)
    if (!accepted) setText(value)
  }

  if (reason) {
    return (
      <div
        className={cn(
          'border-t px-4 py-3 text-sm',
          replyState === 'opted_out'
            ? 'border-status-red/30 bg-status-red-bg text-status-red'
            : 'border-border bg-surface-2 text-muted-foreground',
        )}
      >
        {reason}
      </div>
    )
  }

  return (
    <form
      className="shrink-0 border-t border-border bg-surface px-4 py-3"
      onSubmit={(e) => {
        e.preventDefault()
        void submit()
      }}
    >
      {takeover ? (
        // Aviso, no traba: se puede escribir y mandar igual.
        <p className="mb-2 rounded-md border border-status-yellow/40 bg-status-yellow-bg px-3 py-1.5 text-xs text-status-yellow">
          {takeover}
        </p>
      ) : null}
      <label htmlFor="whatsapp-composer" className="sr-only">
        Mensaje
      </label>
      <Textarea
        id="whatsapp-composer"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault()
            void submit()
          }
        }}
        rows={2}
        placeholder="Escribí un mensaje (Enter envía, Shift+Enter agrega un renglón)"
        // La caja crece con el texto: con tope, para que «Enviar» no se vaya de la pantalla.
        className="max-h-32 resize-none overflow-y-auto wrap-anywhere"
      />
      <div className="mt-2 flex items-center justify-between gap-3 text-xs text-muted-foreground">
        <span className={cn(tooLong && 'text-status-red')}>
          {text.length > WHATSAPP_TEXT_MAX_LENGTH - 500 ? `${text.length} / ${WHATSAPP_TEXT_MAX_LENGTH}` : ''}
        </span>
        <Button type="submit" size="sm" disabled={!canSend}>
          {sending ? 'Enviando…' : 'Enviar'}
        </Button>
      </div>
    </form>
  )
}
