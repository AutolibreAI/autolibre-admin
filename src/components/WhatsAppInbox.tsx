import { Link } from '@tanstack/react-router'
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { listWhatsAppConversationsFn, whatsappConversationChangesFn } from '~/fn/whatsapp-inbox'
import { createPoller } from '~/lib/poller'
import { cn } from '~/lib/utils'
import {
  compareConversations,
  conversationTitle,
  effectiveReplyState,
  FEED_SETTLE_RETRY_MS,
  formatListTime,
  formatPhone,
  handlingLabel,
  lastMessagePreview,
  mergeConversations,
  parseWhatsAppInboxError,
  readableWhatsAppInboxError,
  REPLY_STATE_LABELS,
  unreadAheadOfFeed,
  unansweredForLabel,
  unreadCounts,
  waitingFilterUnsupported,
  waitingSinceLabel,
  type ConversationPage,
  type WhatsAppConversation,
  type WhatsAppLine,
} from '~/lib/whatsapp-inbox'
import { Button } from '~/components/ui/button'
import { noteWhatsAppConversations, reportWhatsAppUnread } from '~/components/WhatsAppNotifier'

/**
 * La lista de la bandeja de WhatsApp y el estado que comparte con el hilo.
 * → `.claude/plans/whatsapp-inbox.md`
 *
 * ── Un solo sondeo ──────────────────────────────────────────────────────────
 *
 * Se sondea SÓLO `conversations/changes` (acordado con el backend: ese feed
 * también se mueve cuando cambia el estado de un saliente viejo). Cada vez que
 * una conversación aparece en un lote, su contador de `changeSignal` sube, y el
 * hilo abierto —si es ésa— pide sus `messages/changes`. Una invocación por tick
 * en vez de dos (cada una es una función de Vercel).
 *
 * No es `router.invalidate()`: eso rehace el loader y tira el merge por id.
 *
 * ── «Esperando a una persona» ───────────────────────────────────────────────
 *
 * No se deduce de la conversación: `handoffRequestedAt` NO se limpia cuando un
 * admin contesta, y la lista no dice quién mandó el último saliente. Lo decide
 * el backend (`?line=customers&waitingForHuman=true`) y el provider guarda ESE
 * conjunto de ids. Se pide al montar y cada vez que el feed de cambios trae una
 * conversación de clientes (una derivación o una respuesta la mueven), no en
 * cada tick: cada pedido es una función de Vercel y el rate limit es global.
 * Contra un backend sin el filtro (400) queda `supported: false` y la UI no
 * ofrece el filtro ni dice «esperando».
 */

/**
 * Conservador a propósito: el backend tiene un rate limit GLOBAL de 60 req/min
 * por IP y todos los admins salen por las IPs de Vercel. Un 429 cuenta como
 * falla y dispara el backoff. Nunca menos de 10 s.
 */
const POLL_THREAD_OPEN_MS = 10_000
const POLL_IDLE_MS = 15_000
const POLL_MAX_BACKOFF_MS = 60_000

// ── Sondeo ──────────────────────────────────────────────────────────────────

/**
 * `createPoller` (`~/lib/poller`) atado a la pestaña: se pausa oculta y pide
 * apenas vuelve a verse o a tener el foco, o vuelve la conexión. Devuelve
 * `poke` para pedir ya. Fase 2: el «timbre» SSE va a llamar al mismo `poke`.
 */
export function usePolling(
  run: (signal: AbortSignal) => Promise<void>,
  intervalMs: number,
  enabled = true,
  { whileHidden = false }: { whileHidden?: boolean } = {},
) {
  const runRef = useRef(run)
  runRef.current = run
  const intervalRef = useRef(intervalMs)
  intervalRef.current = intervalMs
  const pokeRef = useRef<(delayMs?: number) => void>(() => {})

  useEffect(() => {
    if (!enabled) return
    const poller = createPoller({
      run: (signal) => runRef.current(signal),
      intervalMs: () => intervalRef.current,
      isPaused: () => !whileHidden && document.hidden,
      maxBackoffMs: POLL_MAX_BACKOFF_MS,
    })
    // Volver a la pestaña dispara `visibilitychange` Y `focus`: un solo pedido.
    let lastWake = 0
    const wake = () => {
      if (document.hidden || Date.now() - lastWake < 1_000) return
      lastWake = Date.now()
      poller.poke()
    }
    pokeRef.current = poller.poke
    document.addEventListener('visibilitychange', wake)
    window.addEventListener('focus', wake)
    window.addEventListener('online', wake)
    poller.start()
    return () => {
      poller.stop()
      document.removeEventListener('visibilitychange', wake)
      window.removeEventListener('focus', wake)
      window.removeEventListener('online', wake)
      pokeRef.current = () => {}
    }
  }, [enabled, whileHidden])

  return useCallback((delayMs?: number) => pokeRef.current(delayMs), [])
}

/** `Date.now()` corregido contra el `serverNow` del backend, refrescado cada 30 s. */
export function useServerClock(offsetMs: number) {
  const [now, setNow] = useState(() => Date.now() + offsetMs)
  useEffect(() => {
    setNow(Date.now() + offsetMs)
    const t = window.setInterval(() => setNow(Date.now() + offsetMs), 30_000)
    return () => window.clearInterval(t)
  }, [offsetMs])
  return now
}

// ── Estado compartido ───────────────────────────────────────────────────────

/** `supported: null` = todavía no se sabe (el primer pedido está en vuelo). */
export interface WaitingForHuman {
  supported: boolean | null
  ids: ReadonlySet<string>
}

interface InboxContextValue {
  get: (id: string) => WhatsAppConversation | undefined
  upsert: (c: WhatsAppConversation) => void
  waiting: WaitingForHuman
  /** Sacarla del conjunto ya, sin esperar al próximo pedido (la devolvieron al bot). */
  dropWaiting: (id: string) => void
  /** Sube cada vez que el feed de cambios trae esa conversación. */
  changeSignal: Record<string, number>
  setServerNow: (iso: string) => void
  clockOffsetMs: number
  /** Pedir los cambios YA (después de marcar leído: los contadores son del backend). */
  refresh: () => void
}

const InboxContext = createContext<InboxContextValue | null>(null)

export function useInbox(): InboxContextValue {
  const v = useContext(InboxContext)
  if (!v) throw new Error('useInbox fuera de <WhatsAppInboxProvider>')
  return v
}

export function WhatsAppInboxProvider({
  initial,
  openConversationId,
  children,
}: {
  initial: ConversationPage
  openConversationId: string | undefined
  children: (state: {
    conversations: Array<WhatsAppConversation>
    unreadConversations: number
    /** El contador de cada pestaña, también de lo que no se cargó. */
    counts: Record<WhatsAppLine, number>
    error: string | null
    nextCursor: string | null
    loadMore: () => Promise<void>
    loadingMore: boolean
    nowMs: number
    waiting: WaitingForHuman
  }) => ReactNode
}) {
  const [byId, setById] = useState(() => new Map(initial.items.map((c) => [c.id, c])))
  const [unread, setUnread] = useState(() => ({
    total: initial.unreadConversations,
    byLine: initial.unreadConversationsByLine,
    at: initial.serverNow,
  }))
  const unreadConversations = unread.total
  const unreadRef = useRef(unread)
  const [nextCursor, setNextCursor] = useState(initial.nextCursor)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [changeSignal, setChangeSignal] = useState<Record<string, number>>({})
  const [clockOffsetMs, setClockOffset] = useState(0)
  const [waiting, setWaiting] = useState<WaitingForHuman>({ supported: null, ids: new Set() })
  const waitingSupportedRef = useRef<boolean | null>(null)
  const cursorRef = useRef(initial.changesAfter)
  const byIdRef = useRef(byId)
  byIdRef.current = byId

  const setServerNow = useCallback((iso: string) => {
    const offset = Date.parse(iso) - Date.now()
    // Sólo si se movió más de 5 s: si no, cada respuesta re-renderizaría todo.
    setClockOffset((prev) => (Math.abs(prev - offset) > 5_000 ? offset : prev))
  }, [])
  useEffect(() => setServerNow(initial.serverNow), [initial.serverNow, setServerNow])

  // El puntito del menú y el sonido: la primera página sólo siembra lo visto.
  useEffect(() => {
    noteWhatsAppConversations(initial.items, { silent: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  useEffect(() => reportWhatsAppUnread(unreadConversations), [unreadConversations])
  const openIdRef = useRef(openConversationId)
  openIdRef.current = openConversationId
  const pokeRef = useRef<(delayMs?: number) => void>(() => {})

  const upsertMany = useCallback((rows: Array<WhatsAppConversation>) => {
    if (rows.length > 0) setById((prev) => mergeConversations(prev, rows))
  }, [])

  /** Los contadores, salvo que la respuesta sea más vieja que la última aplicada. */
  const applyUnread = useCallback(
    (res: Pick<ConversationPage, 'unreadConversations' | 'unreadConversationsByLine' | 'serverNow'>) => {
      if (res.serverNow < unreadRef.current.at) return
      unreadRef.current = { total: res.unreadConversations, byLine: res.unreadConversationsByLine, at: res.serverNow }
      setUnread(unreadRef.current)
    },
    [],
  )

  /** Le avisa al hilo abierto (si es una de éstas) que pida sus mensajes. */
  const signalChanges = useCallback((ids: Array<string>) => {
    if (ids.length === 0) return
    setChangeSignal((prev) => {
      const next = { ...prev }
      for (const id of ids) next[id] = (next[id] ?? 0) + 1
      return next
    })
  }, [])

  // El estado se siembra UNA vez: si el loader trae otra página (recarga de
  // fondo, `router.invalidate`), se mergea. Sin esto se descartaba.
  const seededFrom = useRef(initial)
  useEffect(() => {
    if (seededFrom.current === initial) return
    seededFrom.current = initial
    upsertMany(initial.items)
    applyUnread(initial)
    pokeRef.current()
  }, [initial, upsertMany, applyUnread])

  const upsert = useCallback((c: WhatsAppConversation) => upsertMany([c]), [upsertMany])

  /** Nunca tira: si falla, el conjunto anterior sigue hasta el próximo cambio. */
  const refreshWaiting = useCallback(
    async (signal?: AbortSignal) => {
      if (waitingSupportedRef.current === false) return
      try {
        // El backend topea la espera en 200; 100 es el máximo de una página y sobra.
        const page = await listWhatsAppConversationsFn({
          data: { line: 'customers', waitingForHuman: true, limit: 100 },
          signal,
        })
        upsertMany(page.items)
        waitingSupportedRef.current = true
        setWaiting({ supported: true, ids: new Set(page.items.map((c) => c.id)) })
      } catch (cause) {
        if (signal?.aborted) return
        if (waitingFilterUnsupported(cause instanceof Error ? cause.message : String(cause))) {
          waitingSupportedRef.current = false
          setWaiting({ supported: false, ids: new Set() })
        }
      }
    },
    [upsertMany],
  )

  useEffect(() => {
    const controller = new AbortController()
    void refreshWaiting(controller.signal)
    return () => controller.abort()
  }, [refreshWaiting])

  const dropWaiting = useCallback((id: string) => {
    setWaiting((prev) => {
      if (!prev.ids.has(id)) return prev
      const ids = new Set(prev.ids)
      ids.delete(id)
      return { ...prev, ids }
    })
  }, [])

  /**
   * Cursor vencido (24 h): se rehace desde la primera página. Se MERGEA (lo ya
   * cargado no desaparece) y se le avisa al hilo abierto, que no se enteraría:
   * el feed de cambios de ese hueco ya no se puede pedir.
   */
  const reloadFirstPage = useCallback(
    async (signal?: AbortSignal) => {
      const page = await listWhatsAppConversationsFn({ data: {}, signal })
      if (signal?.aborted) return
      upsertMany(page.items)
      setNextCursor(page.nextCursor)
      applyUnread(page)
      cursorRef.current = page.changesAfter
      setServerNow(page.serverNow)
      signalChanges([...new Set([...page.items.map((c) => c.id), ...(openIdRef.current ? [openIdRef.current] : [])])])
    },
    [setServerNow, upsertMany, applyUnread, signalChanges],
  )

  const pollChanges = useCallback(
    async (signal: AbortSignal) => {
      try {
        let more = true
        let customersChanged = false
        while (more) {
          const res = await whatsappConversationChangesFn({ data: { after: cursorRef.current }, signal })
          if (signal.aborted) return // venció o se desmontó: no mover el cursor con algo viejo.
          upsertMany(res.items)
          if (res.items.some((c) => c.line === 'customers')) customersChanged = true
          // El contador va 2 s adelante del feed: si subió sin traer la conversación, se vuelve a pedir ya.
          if (!res.hasMore && unreadAheadOfFeed(unreadRef.current.total, res.unreadConversations, res.items)) {
            pokeRef.current(FEED_SETTLE_RETRY_MS)
          }
          applyUnread(res)
          noteWhatsAppConversations(res.items, { openConversationId: openIdRef.current })
          setServerNow(res.serverNow)
          signalChanges(res.items.map((c) => c.id))
          cursorRef.current = res.nextAfter
          more = res.hasMore
        }
        if (customersChanged) await refreshWaiting(signal)
        setError(null)
      } catch (cause) {
        if (signal.aborted) return
        const raw = cause instanceof Error ? cause.message : String(cause)
        if (parseWhatsAppInboxError(raw)?.code === 'INVALID_CURSOR') {
          await reloadFirstPage(signal)
          return
        }
        setError(readableWhatsAppInboxError(raw))
        throw cause
      }
    },
    [upsertMany, applyUnread, signalChanges, setServerNow, reloadFirstPage, refreshWaiting],
  )

  const poke = usePolling(pollChanges, openConversationId ? POLL_THREAD_OPEN_MS : POLL_IDLE_MS)
  pokeRef.current = poke
  const refresh = useCallback(() => poke(), [poke])

  const loadMore = useCallback(async () => {
    if (!nextCursor || loadingMore) return
    setLoadingMore(true)
    try {
      const page = await listWhatsAppConversationsFn({ data: { cursor: nextCursor } })
      upsertMany(page.items)
      setNextCursor(page.nextCursor)
    } catch (cause) {
      const raw = cause instanceof Error ? cause.message : String(cause)
      // El cursor de página también vence: se rehace desde la primera y se vuelve a ofrecer «Cargar más».
      if (parseWhatsAppInboxError(raw)?.code === 'INVALID_CURSOR') await reloadFirstPage().catch(() => {})
      else setError(readableWhatsAppInboxError(raw))
    } finally {
      setLoadingMore(false)
    }
  }, [nextCursor, loadingMore, upsertMany, reloadFirstPage])

  const nowMs = useServerClock(clockOffsetMs)
  const conversations = useMemo(() => [...byId.values()].sort(compareConversations), [byId])
  const counts = useMemo(() => unreadCounts(conversations, unread.byLine), [conversations, unread.byLine])

  const ctx = useMemo<InboxContextValue>(
    () => ({
      get: (id) => byIdRef.current.get(id),
      upsert,
      waiting,
      dropWaiting,
      changeSignal,
      setServerNow,
      clockOffsetMs,
      refresh,
    }),
    // `byId` en las deps: `get` lee el ref, pero los consumidores tienen que re-renderizar.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [byId, upsert, waiting, dropWaiting, changeSignal, setServerNow, clockOffsetMs, refresh],
  )

  return (
    <InboxContext.Provider value={ctx}>
      {children({ conversations, unreadConversations, counts, error, nextCursor, loadMore, loadingMore, nowMs, waiting })}
    </InboxContext.Provider>
  )
}

// ── La lista ────────────────────────────────────────────────────────────────

/**
 * «Bot» / «Persona» de una conversación de clientes y, si el backend dice que
 * espera a una persona, desde cuándo. Nada en la línea de talleres (`handling`
 * llega `null`). Lo usan la lista y la cabecera del hilo.
 */
export function HandlingBadge({
  conversation: c,
  waiting,
  nowMs,
}: {
  conversation: Pick<WhatsAppConversation, 'handling' | 'handoffRequestedAt'>
  waiting: boolean
  nowMs: number
}) {
  if (!c.handling) return null
  return (
    <span className="inline-flex flex-wrap items-center gap-x-1.5 text-xs">
      <span
        className={cn(
          'rounded-full border px-1.5 py-px text-[11px] font-medium leading-4',
          c.handling === 'bot'
            ? 'border-border bg-surface-2 text-muted-foreground'
            : 'border-brand-muted bg-brand-soft text-foreground',
        )}
      >
        {handlingLabel(c.handling)}
      </span>
      {waiting && c.handoffRequestedAt ? (
        <span className="font-medium text-status-yellow">{waitingSinceLabel(c.handoffRequestedAt, nowMs)}</span>
      ) : null}
    </span>
  )
}

/**
 * El contador del backend va adelante de la lista 2 s (feed) y mientras viaja
 * la marca de leído: el aviso de «sin cargar» sólo sale si la diferencia dura.
 */
const HIDDEN_UNREAD_AFTER_MS = 5_000

function useLasting(active: boolean, ms: number) {
  const [lasting, setLasting] = useState(false)
  useEffect(() => {
    if (!active) return setLasting(false)
    const t = window.setTimeout(() => setLasting(true), ms)
    return () => window.clearTimeout(t)
  }, [active, ms])
  return active && lasting
}

const REPLY_DOT: Record<string, string> = {
  open: 'bg-status-green',
  window_closed: 'bg-muted-foreground/40',
  no_inbound_yet: 'bg-muted-foreground/40',
  opted_out: 'bg-status-red',
}

export function ConversationList({
  conversations,
  activeId,
  nowMs,
  nextCursor,
  loadingMore,
  onLoadMore,
  onSelect,
  emptyText = 'Todavía no hay conversaciones de WhatsApp.',
  hiddenUnread = 0,
  showWait = false,
}: {
  conversations: Array<WhatsAppConversation>
  activeId: string | undefined
  nowMs: number
  nextCursor: string | null
  loadingMore: boolean
  onLoadMore: () => void
  /**
   * Con `onSelect` la fila es un botón (el panel flotante abre el hilo ADENTRO,
   * sin navegar); sin él, un `<Link>` a `/whatsapp/:id` como siempre.
   */
  onSelect?: (conversationId: string) => void
  emptyText?: string
  /** No leídas de esta pestaña que están en páginas sin cargar: se avisa arriba. */
  hiddenUnread?: number
  /** Con el filtro «Sin responder»: hace cuánto espera cada una. */
  showWait?: boolean
}) {
  const { waiting } = useInbox()
  const showHidden = useLasting(hiddenUnread > 0, HIDDEN_UNREAD_AFTER_MS)
  const rowClass = (id: string) =>
    cn(
      'flex w-full gap-3 px-4 py-3 text-left hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-ring',
      id === activeId && 'bg-muted',
    )
  return (
    <div>
      {showHidden ? (
        <p className="border-b border-border bg-status-yellow-bg px-4 py-2 text-xs text-status-yellow">
          {hiddenUnread === 1 ? 'Hay 1 conversación sin leer' : `Hay ${hiddenUnread} conversaciones sin leer`} más abajo, todavía sin
          cargar.{' '}
          <button type="button" onClick={onLoadMore} disabled={loadingMore} className="font-medium underline">
            {loadingMore ? 'Cargando…' : 'Cargar más'}
          </button>
        </p>
      ) : null}
      {conversations.length === 0 ? (
        <p className="p-4 text-sm text-muted-foreground">
          {nextCursor ? 'Ninguna entre las conversaciones cargadas. Puede haber más abajo.' : emptyText}
        </p>
      ) : null}
      <ul className="divide-y divide-border">
        {conversations.map((c) => {
          const state = effectiveReplyState(c, nowMs)
          return (
            <li key={c.id} className={cn(c.unread && 'bg-brand-soft/40')}>
              <RowShell id={c.id} onSelect={onSelect} className={rowClass(c.id)}>
                <span
                  className={cn('mt-1.5 size-2 shrink-0 rounded-full', REPLY_DOT[state] ?? 'bg-muted-foreground/40')}
                  title={REPLY_STATE_LABELS[state] ?? state}
                  aria-label={REPLY_STATE_LABELS[state] ?? state}
                />
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className={cn('truncate text-sm', c.unread ? 'font-semibold' : 'font-medium')}>
                      {conversationTitle(c)}
                    </span>
                    {c.lastMessage ? (
                      <span
                        className={cn('shrink-0 text-xs tabular-nums', c.unread ? 'text-foreground' : 'text-muted-foreground')}
                      >
                        {formatListTime(c.lastMessage.createdAt, nowMs)}
                      </span>
                    ) : null}
                  </div>
                  {c.partners.length > 0 ? (
                    <div className="truncate text-xs text-muted-foreground tabular-nums">{formatPhone(c.phone)}</div>
                  ) : null}
                  {c.handling ? (
                    <div className="mt-0.5">
                      <HandlingBadge conversation={c} waiting={waiting.ids.has(c.id)} nowMs={nowMs} />
                    </div>
                  ) : null}
                  {showWait && c.lastMessage ? (
                    <div className="mt-0.5 text-xs font-medium text-status-yellow">
                      {unansweredForLabel(c.lastMessage.createdAt, nowMs)}
                    </div>
                  ) : null}
                  <div className="mt-0.5 flex items-center justify-between gap-2">
                    <span
                      className={cn(
                        'truncate text-sm',
                        c.unread ? 'text-foreground' : 'text-muted-foreground',
                        c.lastMessage && c.lastMessage.preview.kind !== 'text' && 'italic',
                      )}
                    >
                      {c.lastMessage?.direction === 'outbound' ? 'Vos: ' : ''}
                      {lastMessagePreview(c.lastMessage)}
                    </span>
                    {c.unread ? (
                      <span className="flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-action px-1.5 text-[11px] font-semibold text-white tabular-nums">
                        {c.unreadCount >= 100 ? '99+' : c.unreadCount}
                        <span className="sr-only">sin leer</span>
                      </span>
                    ) : null}
                  </div>
                </div>
              </RowShell>
            </li>
          )
        })}
      </ul>
      {nextCursor ? (
        <div className="p-3 text-center">
          <Button variant="outline" size="sm" onClick={onLoadMore} disabled={loadingMore}>
            {loadingMore ? 'Cargando…' : 'Cargar más'}
          </Button>
        </div>
      ) : null}
    </div>
  )
}

function RowShell({
  id,
  onSelect,
  className,
  children,
}: {
  id: string
  onSelect?: (conversationId: string) => void
  className: string
  children: ReactNode
}) {
  if (onSelect) {
    return (
      <button type="button" onClick={() => onSelect(id)} className={className}>
        {children}
      </button>
    )
  }
  return (
    // `search` se conserva: la pestaña (`whatsappLine`) sigue al abrir un hilo.
    <Link to="/whatsapp/$conversationId" params={{ conversationId: id }} search={true} className={className}>
      {children}
    </Link>
  )
}
