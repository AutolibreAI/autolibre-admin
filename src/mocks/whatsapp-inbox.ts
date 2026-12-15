/**
 * ⚠ MOCK — la bandeja de WhatsApp del backend (`/api/v1/admin/whatsapp/…`)
 * todavía no está desplegada. Es el ÚNICO lugar con datos de ejemplo de
 * `/whatsapp`; la UI pasa igual por los server functions reales
 * (`~/fn/whatsapp-inbox`), que eligen este módulo sólo en desarrollo
 * (`WHATSAPP_INBOX_MOCK`, ver ahí).
 *
 * Reemplaza a: los 7 endpoints del contrato congelado el 2026-11-06, con las
 * formas de `~/lib/whatsapp-inbox`. Cuando el backend esté desplegado, se
 * borra este archivo y el `if` del server function.
 *
 * Regla dura 8: todo es inventado y se nota — los talleres se llaman «… de
 * ejemplo», los números son `+54 9 11 0000-000x`. Nada sale de la base.
 *
 * Es STATEFUL, en memoria del proceso de `pnpm dev` (en `globalThis`, para
 * sobrevivir al HMR): mandar, marcar leído y los estados de entrega cambian de
 * verdad entre sondeos. Para probar los caminos raros, el texto manda:
 *   - `/503`     → 503 SERVICE_UNAVAILABLE (no se guarda: reintentar con el mismo id)
 *   - `/fail`    → 201 con outcome `failed`
 *   - `/unknown` → 201 con outcome `unknown`
 * Y cada ~60 s entra un mensaje nuevo en la primera conversación.
 *
 * Las dos líneas: la mayoría son de `partners`; cuatro son de `customers` (la
 * del bot), una de ellas de un número que también es de un taller, y otra
 * esperando a una persona. Contestar en `customers` la pasa a `human`, como
 * el backend, y «Devolver al bot» (8) la vuelve a `bot`.
 *
 * Adjuntos (AUT-170): la conversación «Cliente de ejemplo con fotos» trae uno
 * de cada kind y de cada status. Los `fileId` son UUIDs inventados.
 */
import {
  attachmentsSummary,
  PROBLEM_PHOTOS_LIMIT,
  type AttachmentAssignmentResult,
  type AttachmentSignedUrl,
  whatsappInboxErrorMessage,
  type ConversationChanges,
  type ConversationPage,
  type MessageChanges,
  type PartnerConversations,
  type QuoteRequestCandidate,
  type QuoteRequestCandidates,
  type ReadResult,
  type ReleaseToBotResult,
  type SendResult,
  type ThreadPage,
  type WhatsAppAttachment,
  type WhatsAppConversation,
  type WhatsAppMessage,
} from '~/lib/whatsapp-inbox'

interface Actor {
  id: string
  name: string
}

interface ConvRecord {
  id: string
  line: 'partners' | 'customers'
  /** Sólo en `customers`: `null` = el bot nunca la atendió. */
  handling: 'bot' | 'human' | null
  handoffRequestedAt: string | null
  /** La última respuesta de una persona del equipo (el backend la guarda; no viaja). */
  lastHumanOutboundAt: string | null
  phone: string
  partners: Array<{ id: string; name: string }>
  lastReadMessageId: string | null
  lastReadAt: string | null
  lastReadBy: { userId: string; name: string | null } | null
  optedOutAt: string | null
  version: number
  touchedAt: string
}

type MsgRecord = WhatsAppMessage & { version: number }

/** Un pedido de ejemplo del mismo teléfono que una conversación (AUT-170). */
type QuoteRecord = Omit<QuoteRequestCandidate, 'problemPhotoCount'> & { photoFileIds: Set<string> }

interface Store {
  version: number
  conversations: Map<string, ConvRecord>
  messages: Map<string, MsgRecord>
  nextInboundAt: number
  /** Por conversación. Sólo la del cliente con fotos tiene pedidos. */
  quoteRequests: Map<string, Array<QuoteRecord>>
}

const DAY = 86_400_000
const MIN = 60_000
const INBOUND_EVERY_MS = 60_000
const MOCK_ADMIN = { userId: '00000000-0000-4000-8000-000000000001', name: 'Admin de ejemplo' }

const iso = (ms: number) => new Date(ms).toISOString()

function seed(): Store {
  const now = Date.now()
  const store: Store = {
    version: 0,
    conversations: new Map(),
    messages: new Map(),
    nextInboundAt: now + 40_000,
    quoteRequests: new Map(),
  }
  const bump = () => ++store.version

  const conv = (
    c: Pick<ConvRecord, 'phone' | 'partners' | 'optedOutAt'> & Partial<Pick<ConvRecord, 'line' | 'handling' | 'handoffRequestedAt'>>,
  ): ConvRecord => {
    const r: ConvRecord = {
      id: crypto.randomUUID(),
      line: 'partners',
      handling: null,
      handoffRequestedAt: null,
      lastHumanOutboundAt: null,
      ...c,
      lastReadMessageId: null,
      lastReadAt: null,
      lastReadBy: null,
      version: bump(),
      touchedAt: iso(now),
    }
    store.conversations.set(r.id, r)
    return r
  }
  const msg = (
    c: ConvRecord,
    agoMs: number,
    m: Partial<WhatsAppMessage> & Pick<WhatsAppMessage, 'direction' | 'kind'>,
  ): MsgRecord => {
    const r: MsgRecord = {
      id: crypto.randomUUID(),
      conversationId: c.id,
      clientMessageId: null,
      text: null,
      template: null,
      buttonTitle: null,
      status: m.direction === 'outbound' ? 'read' : null,
      error: null,
      sentBy: null,
      createdAt: iso(now - agoMs),
      statusUpdatedAt: m.direction === 'outbound' ? iso(now - agoMs + MIN) : null,
      attachments: [],
      ...m,
      version: bump(),
    }
    store.messages.set(r.id, r)
    return r
  }
  const markRead = (c: ConvRecord, m: MsgRecord) => {
    c.lastReadMessageId = m.id
    c.lastReadAt = m.createdAt
    c.lastReadBy = MOCK_ADMIN
  }
  const pid = () => crypto.randomUUID()

  // 1 · Partner, ventana abierta, no leída. Un despacho entero.
  const a = conv({ phone: '+5491100000001', partners: [{ id: pid(), name: 'Taller de ejemplo Norte' }], optedOutAt: null })
  msg(a, 3 * DAY, {
    direction: 'outbound',
    kind: 'template',
    template: { name: 'partner_dispatch_v1', label: 'Pedido de cotización', variables: { rubro: 'Frenos', zona: 'Vicente López' } },
  })
  msg(a, 3 * DAY - 20 * MIN, { direction: 'inbound', kind: 'button_reply', buttonTitle: 'Sí, me interesa' })
  const aDetails = msg(a, 3 * DAY - 19 * MIN, {
    direction: 'outbound',
    kind: 'template',
    template: { name: 'partner_dispatch_details_v1', label: 'Detalles del pedido', variables: { codigo: 'AL-1001' } },
  })
  markRead(a, aDetails)
  msg(a, 120 * MIN, { direction: 'inbound', kind: 'text', text: 'Buenas, ¿el auto lo traen ellos o lo buscamos?' })
  msg(a, 90 * MIN, { direction: 'inbound', kind: 'unsupported_media' })
  msg(a, 85 * MIN, { direction: 'inbound', kind: 'text', text: 'Les mandé una foto del presupuesto, ¿les llegó?' })

  // 2 · Cliente (línea del bot), ventana cerrada, leída, ya la atiende una persona. Un cuerpo purgado.
  const b = conv({ phone: '+5491100000002', partners: [], optedOutAt: null, line: 'customers', handling: 'human' })
  b.lastHumanOutboundAt = iso(now - 2 * DAY + 10 * MIN)
  msg(b, 5 * DAY, { direction: 'inbound', kind: 'unavailable' })
  msg(b, 2 * DAY, { direction: 'inbound', kind: 'text', text: 'Hola, ¿esto es AutoLibre? Quería consultar por un service.' })
  markRead(
    b,
    msg(b, 2 * DAY - 10 * MIN, {
      direction: 'outbound',
      kind: 'text',
      text: 'Hola! Sí, contame qué auto tenés y te paso opciones.',
      sentBy: MOCK_ADMIN,
    }),
  )

  // 3 · Partner que pidió la baja.
  const c = conv({
    phone: '+5491100000003',
    partners: [{ id: pid(), name: 'Taller de ejemplo Sur' }],
    optedOutAt: iso(now - 6 * 60 * MIN),
  })
  msg(c, 7 * 60 * MIN, {
    direction: 'outbound',
    kind: 'template',
    template: { name: 'partner_dispatch_v1', label: 'Pedido de cotización', variables: { rubro: 'Motor', zona: 'Lanús' } },
  })
  msg(c, 6 * 60 * MIN, { direction: 'inbound', kind: 'text', text: 'BAJA' })
  markRead(
    c,
    msg(c, 6 * 60 * MIN - MIN, {
      direction: 'outbound',
      kind: 'template',
      template: { name: 'unregistered', label: 'Plantilla sin registrar', variables: {} },
    }),
  )

  // 4 · Dos sucursales con el mismo número, ventana abierta, un saliente fallido y uno "unknown".
  const d = conv({
    phone: '+5491100000004',
    partners: [
      { id: pid(), name: 'Gomería de ejemplo (Centro)' },
      { id: pid(), name: 'Gomería de ejemplo (Oeste)' },
    ],
    optedOutAt: null,
  })
  msg(d, 4 * 60 * MIN, { direction: 'inbound', kind: 'text', text: '¿Tienen algún pedido de cubiertas para esta semana?' })
  msg(d, 3 * 60 * MIN, {
    direction: 'outbound',
    kind: 'text',
    text: 'Por ahora no, te avisamos apenas entre uno.',
    status: 'failed',
    error: { code: 'PROVIDER_REJECTED', message: 'WhatsApp rechazó el mensaje.' },
    sentBy: MOCK_ADMIN,
  })
  markRead(
    d,
    msg(d, 2 * 60 * MIN, {
      direction: 'outbound',
      kind: 'text',
      text: 'Por ahora no, te avisamos apenas entre uno.',
      status: 'unknown',
      sentBy: { userId: '00000000-0000-4000-8000-000000000002', name: null },
    }),
  )

  // 5 · Nunca escribió: sólo un template automático.
  const e = conv({ phone: '+5491100000005', partners: [{ id: pid(), name: 'Taller de ejemplo Oeste' }], optedOutAt: null })
  markRead(
    e,
    msg(e, 26 * 60 * MIN, {
      direction: 'outbound',
      kind: 'template',
      template: { name: 'partner_dispatch_v1', label: 'Pedido de cotización', variables: { rubro: 'Electricidad', zona: 'Morón' } },
      status: 'delivered',
    }),
  )

  // 6 · Cliente (línea Usuarios) con fotos y otros adjuntos — AUT-170.
  const f = conv({ phone: '+5491100000006', partners: [], optedOutAt: null, line: 'customers', handling: 'bot' })
  const att = (a: Partial<WhatsAppAttachment> & Pick<WhatsAppAttachment, 'kind' | 'status'>): WhatsAppAttachment => {
    const stored = a.status === 'stored'
    const image = a.kind === 'image' && ['image/jpeg', 'image/png', 'image/webp'].includes(a.mimeType ?? 'image/jpeg')
    return {
      id: crypto.randomUUID(),
      mimeType: null,
      sizeBytes: null,
      fileId: stored ? crypto.randomUUID() : null,
      assignable: stored && image,
      assignments: [],
      ...a,
    }
  }
  msg(f, 50 * MIN, { direction: 'inbound', kind: 'text', text: 'Hola, me chocaron el paragolpes trasero. ¿Me pasan presupuesto?' })
  msg(f, 48 * MIN, {
    direction: 'inbound',
    kind: 'media',
    attachments: [att({ kind: 'image', status: 'stored', mimeType: 'image/jpeg', sizeBytes: 840_000 })],
  })
  msg(f, 47 * MIN, {
    direction: 'inbound',
    kind: 'text',
    text: 'Te mando dos más de cerca',
    attachments: [
      att({ kind: 'image', status: 'stored', mimeType: 'image/png', sizeBytes: 1_200_000 }),
      att({ kind: 'image', status: 'pending', mimeType: 'image/jpeg' }),
    ],
  })
  msg(f, 46 * MIN, { direction: 'inbound', kind: 'media', attachments: [att({ kind: 'sticker', status: 'stored', mimeType: 'image/webp', sizeBytes: 20_000 })] })
  msg(f, 45 * MIN, { direction: 'inbound', kind: 'media', attachments: [att({ kind: 'audio', status: 'failed', mimeType: 'audio/ogg' })] })
  msg(f, 44 * MIN, { direction: 'inbound', kind: 'media', attachments: [att({ kind: 'document', status: 'too_large', mimeType: 'application/pdf' })] })
  msg(f, 43 * MIN, { direction: 'inbound', kind: 'media', attachments: [att({ kind: 'video', status: 'stored', mimeType: 'video/mp4', sizeBytes: 3_400_000 })] })
  const quote = (q: Omit<QuoteRecord, 'id' | 'photoFileIds'> & { photos: number }): QuoteRecord => {
    const { photos, ...rest } = q
    return { id: crypto.randomUUID(), ...rest, photoFileIds: new Set(Array.from({ length: photos }, () => crypto.randomUUID())) }
  }
  store.quoteRequests.set(f.id, [
    quote({
      publicCode: 'AL-9003',
      status: 'new',
      closed: false,
      serviceName: 'Chapa y pintura (ejemplo)',
      vehicleDescription: 'Auto de ejemplo 2020',
      plate: null,
      createdAt: iso(now - 40 * MIN),
      photos: 0,
    }),
    quote({
      publicCode: 'AL-9002',
      status: 'closed',
      closed: true,
      serviceName: 'Service (ejemplo)',
      vehicleDescription: 'Auto de ejemplo 2020',
      plate: 'AA000AA',
      createdAt: iso(now - 20 * DAY),
      photos: 1,
    }),
    quote({
      publicCode: 'AL-9001',
      status: 'contacted',
      closed: false,
      serviceName: 'Frenos (ejemplo)',
      vehicleDescription: null,
      plate: null,
      createdAt: iso(now - 40 * DAY),
      photos: PROBLEM_PHOTOS_LIMIT,
    }),
  ])

  // 7 · Cliente que espera a una persona: el bot derivó hace 25 min y nadie contestó.
  const w = conv({
    phone: '+5491100000007',
    partners: [],
    optedOutAt: null,
    line: 'customers',
    handling: 'human',
    handoffRequestedAt: iso(now - 25 * MIN),
  })
  msg(w, 30 * MIN, { direction: 'inbound', kind: 'text', text: 'Hola, el auto hace un ruido raro al frenar.' })
  msg(w, 29 * MIN, { direction: 'outbound', kind: 'text', text: '¡Hola! Contame qué auto es y en qué zona estás.' })
  msg(w, 26 * MIN, { direction: 'inbound', kind: 'text', text: 'Prefiero hablar con una persona.' })
  msg(w, 25 * MIN, {
    direction: 'outbound',
    kind: 'text',
    text: 'Le paso tu consulta a una persona del equipo, que te va a responder por este mismo chat.',
  })

  // 8 · Un taller que le escribe a la línea de clientes: va a Usuarios igual. Lo atiende el bot.
  const h = conv({
    phone: '+5491100000001',
    partners: [{ id: pid(), name: 'Taller de ejemplo Norte' }],
    optedOutAt: null,
    line: 'customers',
    handling: 'bot',
  })
  msg(h, 50 * MIN, { direction: 'inbound', kind: 'text', text: 'Necesito presupuesto para el auto de mi señora.' })
  markRead(h, msg(h, 49 * MIN, { direction: 'outbound', kind: 'text', text: '¡Hola! ¿Qué auto es y en qué zona están?' }))

  return store
}

const g = globalThis as typeof globalThis & { __whatsappInboxMock?: Store }
function store(): Store {
  // Un store sembrado antes (HMR) sin pedidos (AUT-170) o sin `line` (las dos líneas) se vuelve a sembrar.
  const old = g.__whatsappInboxMock
  if (old && (!old.quoteRequests || [...old.conversations.values()].some((c) => !c.line))) g.__whatsappInboxMock = undefined
  g.__whatsappInboxMock ??= seed()
  return g.__whatsappInboxMock
}

// ── Derivados ───────────────────────────────────────────────────────────────

const byOrder = (x: MsgRecord, y: MsgRecord) =>
  x.createdAt === y.createdAt ? (x.id < y.id ? -1 : 1) : x.createdAt < y.createdAt ? -1 : 1

function messagesOf(s: Store, conversationId: string): Array<MsgRecord> {
  return [...s.messages.values()].filter((m) => m.conversationId === conversationId).sort(byOrder)
}

function strip(m: MsgRecord): WhatsAppMessage {
  const { version: _v, ...rest } = m
  return rest
}

function previewOf(m: MsgRecord): { kind: string; text: string | null; truncated: boolean } {
  if (m.kind === 'media') return { kind: 'media', text: attachmentsSummary(m.attachments), truncated: false }
  const raw = m.kind === 'template' ? (m.template?.label ?? null) : m.kind === 'button_reply' ? m.buttonTitle : m.text
  if (!raw || m.kind === 'unsupported_media' || m.kind === 'unavailable') return { kind: m.kind, text: null, truncated: false }
  const collapsed = raw.replace(/\s+/g, ' ').trim()
  return { kind: m.kind, text: collapsed.slice(0, 80), truncated: collapsed.length > 80 }
}

function derive(s: Store, c: ConvRecord, now: number): WhatsAppConversation {
  const msgs = messagesOf(s, c.id)
  const last = msgs.at(-1) ?? null
  const inbound = msgs.filter((m) => m.direction === 'inbound')
  const lastInbound = inbound.at(-1) ?? null
  const windowExpires = lastInbound ? Date.parse(lastInbound.createdAt) + DAY : null

  const readIdx = c.lastReadMessageId ? msgs.findIndex((m) => m.id === c.lastReadMessageId) : -1
  const unreadInbound = msgs.slice(readIdx + 1).filter((m) => m.direction === 'inbound')

  // Opted out = pidió BAJA y no volvió a escribir desde entonces.
  const optedOut = c.optedOutAt !== null && !inbound.some((m) => m.createdAt > c.optedOutAt!)
  const replyState = optedOut
    ? 'opted_out'
    : !lastInbound
      ? 'no_inbound_yet'
      : windowExpires! > now
        ? 'open'
        : 'window_closed'

  const lastStatusAt = msgs.reduce((acc, m) => (m.statusUpdatedAt && m.statusUpdatedAt > acc ? m.statusUpdatedAt : acc), c.touchedAt)
  return {
    id: c.id,
    line: c.line,
    phone: c.phone,
    partners: c.partners,
    optedOutAt: c.optedOutAt,
    replyState,
    sessionWindowExpiresAt: windowExpires ? iso(windowExpires) : null,
    lastMessageAt: last?.createdAt ?? c.touchedAt,
    lastInboundAt: lastInbound?.createdAt ?? null,
    unread: unreadInbound.length > 0,
    unreadCount: Math.min(unreadInbound.length, 100),
    lastReadAt: c.lastReadAt,
    lastReadMessageId: c.lastReadMessageId,
    lastReadBy: c.lastReadBy,
    lastMessage: last ? { id: last.id, direction: last.direction, createdAt: last.createdAt, preview: previewOf(last) } : null,
    updatedAt: [last?.createdAt ?? '', lastStatusAt].sort().at(-1)!,
    handling: c.line === 'customers' ? c.handling : null,
    handoffRequestedAt: c.line === 'customers' ? c.handoffRequestedAt : null,
  }
}

/** Igual que el backend: derivada por el bot y sin respuesta humana posterior. */
function waitingForHuman(c: ConvRecord): boolean {
  return (
    c.line === 'customers' &&
    c.handling === 'human' &&
    c.handoffRequestedAt !== null &&
    !(c.lastHumanOutboundAt !== null && c.lastHumanOutboundAt > c.handoffRequestedAt)
  )
}

function convVersion(s: Store, c: ConvRecord): number {
  return Math.max(c.version, ...messagesOf(s, c.id).map((m) => m.version))
}

/** Lo que pasa "solo" entre sondeos: entregas, lecturas y algún entrante. */
function tick(s: Store) {
  const now = Date.now()
  for (const m of s.messages.values()) {
    if (m.direction !== 'outbound' || !m.statusUpdatedAt) continue
    const age = now - Date.parse(m.statusUpdatedAt)
    const next = m.status === 'sent' && age > 4_000 ? 'delivered' : m.status === 'delivered' && age > 10_000 ? 'read' : null
    if (next) {
      m.status = next
      m.statusUpdatedAt = iso(now)
      m.version = ++s.version
    }
  }
  if (now >= s.nextInboundAt) {
    s.nextInboundAt = now + INBOUND_EVERY_MS
    const first = [...s.conversations.values()][0]
    if (first) {
      const r: MsgRecord = {
        id: crypto.randomUUID(),
        conversationId: first.id,
        clientMessageId: null,
        direction: 'inbound',
        kind: 'text',
        text: `Mensaje de ejemplo entrante (${new Date(now).toISOString().slice(11, 16)} UTC)`,
        template: null,
        buttonTitle: null,
        status: null,
        error: null,
        sentBy: null,
        createdAt: iso(now),
        statusUpdatedAt: null,
        attachments: [],
        version: ++s.version,
      }
      s.messages.set(r.id, r)
    }
  }
}

function fail(
  status: number,
  code: string,
  message: string,
  extra: { sessionWindowExpiresAt?: string | null; replyState?: string | null; reason?: string; limit?: number } = {},
): never {
  throw new Error(
    whatsappInboxErrorMessage({
      status,
      code,
      message,
      sessionWindowExpiresAt: extra.sessionWindowExpiresAt ?? null,
      replyState: extra.replyState ?? null,
      reason: extra.reason ?? null,
      limit: extra.limit ?? null,
    }),
  )
}

function parseCursor(raw: string): number {
  if (!/^\d+$/.test(raw)) fail(400, 'INVALID_CURSOR', 'Invalid cursor')
  return Number(raw)
}

function getConv(s: Store, id: string): ConvRecord {
  const c = s.conversations.get(id)
  if (!c) fail(404, 'NOT_FOUND', 'Conversation not found')
  return c
}

const delay = () => new Promise((r) => setTimeout(r, 150 + Math.random() * 250))

function sortedConversations(s: Store, now: number) {
  return [...s.conversations.values()]
    .map((c) => derive(s, c, now))
    .sort((x, y) => (x.lastMessageAt === y.lastMessageAt ? (x.id < y.id ? -1 : 1) : x.lastMessageAt < y.lastMessageAt ? 1 : -1))
}

// ── Los "endpoints" ─────────────────────────────────────────────────────────

function unreadOf(all: Array<WhatsAppConversation>) {
  const unread = all.filter((c) => c.unread)
  const customers = unread.filter((c) => c.line === 'customers').length
  return { unreadConversations: unread.length, unreadConversationsByLine: { partners: unread.length - customers, customers } }
}

/** 1 */
export async function mockListConversations(input: {
  cursor?: string
  limit?: number
  line?: 'partners' | 'customers'
  waitingForHuman?: boolean
}): Promise<ConversationPage> {
  await delay()
  const s = store()
  tick(s)
  const now = Date.now()
  // Sin `line`, `waitingForHuman` fija `customers` (la espera sólo existe ahí).
  const line = input.line ?? (input.waitingForHuman ? 'customers' : undefined)
  const all = sortedConversations(s, now).filter((c) => {
    const r = s.conversations.get(c.id)!
    return (!line || r.line === line) && (!input.waitingForHuman || waitingForHuman(r))
  })
  const offset = input.cursor ? parseCursor(input.cursor) : 0
  const limit = input.limit ?? 50
  return {
    items: all.slice(offset, offset + limit),
    nextCursor: offset + limit < all.length ? String(offset + limit) : null,
    changesAfter: String(s.version),
    ...unreadOf(sortedConversations(s, now)),
    serverNow: iso(now),
  }
}

/** 2 */
export async function mockConversationChanges(input: { after: string }): Promise<ConversationChanges> {
  await delay()
  const s = store()
  const after = parseCursor(input.after)
  tick(s)
  const now = Date.now()
  const all = [...s.conversations.values()]
  return {
    items: all.filter((c) => convVersion(s, c) > after).map((c) => derive(s, c, now)),
    nextAfter: String(s.version),
    hasMore: false,
    ...unreadOf(all.map((c) => derive(s, c, now))),
    serverNow: iso(now),
  }
}

/** 3 */
export async function mockConversationsByPartner(input: { partnerId: string }): Promise<PartnerConversations> {
  await delay()
  const s = store()
  const now = Date.now()
  return {
    items: [...s.conversations.values()].filter((c) => c.line === 'partners' && c.partners.some((p) => p.id === input.partnerId)).map((c) => derive(s, c, now)),
    serverNow: iso(now),
  }
}

const THREAD_PAGE = 50

/** 4 */
export async function mockThread(input: { conversationId: string; cursor?: string }): Promise<ThreadPage> {
  await delay()
  const s = store()
  tick(s)
  const c = getConv(s, input.conversationId)
  const msgs = messagesOf(s, c.id)
  const end = input.cursor ? parseCursor(input.cursor) : msgs.length
  const start = Math.max(0, end - THREAD_PAGE)
  const now = Date.now()
  return {
    conversation: derive(s, c, now),
    items: msgs.slice(start, end).map(strip),
    nextCursor: start > 0 ? String(start) : null,
    changesAfter: String(s.version),
    serverNow: iso(now),
  }
}

/** 5 */
export async function mockMessageChanges(input: { conversationId: string; after: string }): Promise<MessageChanges> {
  await delay()
  const s = store()
  const after = parseCursor(input.after)
  tick(s)
  const c = getConv(s, input.conversationId)
  return {
    items: messagesOf(s, c.id)
      .filter((m) => m.version > after)
      .map(strip),
    nextAfter: String(s.version),
    hasMore: false,
    serverNow: iso(Date.now()),
  }
}

/** 6 */
export async function mockMarkRead(input: { conversationId: string; readUpToMessageId: string }, actor: Actor): Promise<ReadResult> {
  await delay()
  const s = store()
  const c = getConv(s, input.conversationId)
  const msgs = messagesOf(s, c.id)
  const target = msgs.findIndex((m) => m.id === input.readUpToMessageId)
  if (target < 0) fail(404, 'NOT_FOUND', 'Message not found in this conversation')
  const current = c.lastReadMessageId ? msgs.findIndex((m) => m.id === c.lastReadMessageId) : -1
  // Sólo avanza: un id más viejo no hace nada.
  if (target > current) {
    c.lastReadMessageId = msgs[target]!.id
    c.lastReadAt = iso(Date.now())
    c.lastReadBy = { userId: actor.id, name: actor.name }
    c.touchedAt = c.lastReadAt
    c.version = ++s.version
  }
  const now = Date.now()
  return { conversation: derive(s, c, now), serverNow: iso(now) }
}

/** 8 · Como el backend: 404 si no existe o es de talleres; idempotente. */
export async function mockReleaseToBot(input: { conversationId: string }): Promise<ReleaseToBotResult> {
  await delay()
  const s = store()
  const c = s.conversations.get(input.conversationId)
  if (!c || c.line !== 'customers') fail(404, 'NOT_FOUND', `WhatsApp conversation ${input.conversationId} not found`)
  const now = Date.now()
  if (c.handling === 'human') {
    c.handling = 'bot'
    c.handoffRequestedAt = null
    c.touchedAt = iso(now)
    c.version = ++s.version
  }
  return { handling: 'bot', handoffRequestedAt: null, serverNow: iso(now) }
}

/** 7 */
export async function mockSendMessage(
  input: { conversationId: string; clientMessageId: string; text: string },
  actor: Actor,
): Promise<SendResult> {
  await delay()
  const s = store()
  tick(s)
  const c = getConv(s, input.conversationId)
  const now = Date.now()

  const existing = [...s.messages.values()].find((m) => m.clientMessageId === input.clientMessageId)
  if (existing) {
    if (existing.text !== input.text) fail(400, 'CLIENT_MESSAGE_ID_CONFLICT', 'clientMessageId reused with a different body')
    return {
      ...strip(existing),
      outcome: existing.status === 'failed' ? 'failed' : existing.status === 'unknown' ? 'unknown' : 'sent',
      failureReason: existing.error?.message ?? null,
      serverNow: iso(now),
      replayed: true,
    }
  }

  const before = derive(s, c, now)
  if (before.replyState === 'opted_out') {
    fail(422, 'RECIPIENT_OPTED_OUT', 'Recipient opted out', {
      replyState: 'opted_out',
      sessionWindowExpiresAt: before.sessionWindowExpiresAt,
    })
  }
  if (before.replyState !== 'open') {
    fail(422, 'OUTSIDE_SESSION_WINDOW', 'Outside the 24h session window', {
      replyState: before.replyState,
      sessionWindowExpiresAt: before.sessionWindowExpiresAt,
    })
  }
  if (input.text.includes('/503')) fail(503, 'SERVICE_UNAVAILABLE', 'WhatsApp provider unavailable')

  const outcome = input.text.includes('/fail') ? 'failed' : input.text.includes('/unknown') ? 'unknown' : 'sent'
  const r: MsgRecord = {
    id: crypto.randomUUID(),
    conversationId: c.id,
    clientMessageId: input.clientMessageId,
    direction: 'outbound',
    kind: 'text',
    text: input.text,
    template: null,
    buttonTitle: null,
    status: outcome,
    error: outcome === 'failed' ? { code: 'PROVIDER_REJECTED', message: 'WhatsApp rechazó el mensaje.' } : null,
    sentBy: { userId: actor.id, name: actor.name },
    createdAt: iso(now),
    statusUpdatedAt: iso(now),
    attachments: [],
    version: ++s.version,
  }
  s.messages.set(r.id, r)
  if (c.line === 'customers') {
    // Toma humana: la respuesta de una persona calla al bot (y deja de esperar).
    c.handling = 'human'
    c.lastHumanOutboundAt = iso(now)
    c.version = ++s.version
  }
  return { ...strip(r), outcome, failureReason: r.error?.message ?? null, serverNow: iso(now), replayed: false }
}

/**
 * URL firmada de un adjunto: una imagen SVG que dice «de ejemplo» (regla dura
 * 8). Para audio, video o documento el reproductor queda vacío: alcanza para
 * ver el layout.
 */
export async function mockAttachmentUrl(_input: { fileId: string }): Promise<AttachmentSignedUrl> {
  await delay()
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="240"><rect width="100%" height="100%" fill="#F3F4F6"/>' +
    '<text x="50%" y="50%" text-anchor="middle" font-family="sans-serif" font-size="18" fill="#6B7280">Adjunto de ejemplo</text></svg>'
  return { url: `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`, expiresAt: iso(Date.now() + 15 * MIN) }
}

// ── Adjuntos → pedidos (AUT-170, contrato §4–§6) ──

/** 404 uniforme: conversación desconocida o de la línea de proveedores. */
function getCustomerConv(s: Store, id: string): ConvRecord {
  const c = getConv(s, id)
  // Manda la línea, no el número: un taller puede escribirle a la línea de clientes.
  if (c.line !== 'customers') fail(404, 'NOT_FOUND', 'Not found')
  return c
}

function candidateOf(q: QuoteRecord): QuoteRequestCandidate {
  const { photoFileIds, ...rest } = q
  return { ...rest, problemPhotoCount: photoFileIds.size }
}

/** §4 */
export async function mockConversationQuoteRequests(input: { conversationId: string }): Promise<QuoteRequestCandidates> {
  await delay()
  const s = store()
  const c = getCustomerConv(s, input.conversationId)
  const items = (s.quoteRequests.get(c.id) ?? []).map(candidateOf).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
  return { items, serverNow: iso(Date.now()) }
}

function findAttachment(s: Store, conversationId: string, attachmentId: string) {
  for (const m of s.messages.values()) {
    if (m.conversationId !== conversationId) continue
    const a = m.attachments.find((x) => x.id === attachmentId)
    if (a) return { message: m, attachment: a }
  }
  return fail(404, 'NOT_FOUND', 'Not found')
}

function locate(s: Store, input: { conversationId: string; attachmentId: string; quoteRequestId: string }) {
  const c = getCustomerConv(s, input.conversationId)
  const found = findAttachment(s, c.id, input.attachmentId)
  const q = (s.quoteRequests.get(c.id) ?? []).find((x) => x.id === input.quoteRequestId)
  if (!q) fail(404, 'NOT_FOUND', 'Not found')
  return { ...found, quote: q }
}

/** §5 */
export async function mockAssignAttachment(input: {
  conversationId: string
  attachmentId: string
  quoteRequestId: string
}): Promise<AttachmentAssignmentResult> {
  await delay()
  const s = store()
  const { message, attachment, quote } = locate(s, input)
  if (!attachment.assignable) {
    fail(422, 'ATTACHMENT_NOT_ASSIGNABLE', 'Attachment is not assignable', {
      reason: attachment.status !== 'stored' ? 'not_stored' : 'not_an_image',
    })
  }
  const fileId = attachment.fileId!
  if (!quote.photoFileIds.has(fileId)) {
    if (quote.photoFileIds.size >= PROBLEM_PHOTOS_LIMIT) {
      fail(422, 'PROBLEM_PHOTOS_LIMIT_REACHED', 'Problem photos limit reached', { limit: PROBLEM_PHOTOS_LIMIT })
    }
    quote.photoFileIds.add(fileId)
    attachment.assignments = [...attachment.assignments, { quoteRequestId: quote.id, publicCode: quote.publicCode, closed: quote.closed }]
    message.version = ++s.version
  }
  return { attachment: { ...attachment }, serverNow: iso(Date.now()) }
}

/** §6 */
export async function mockUnassignAttachment(input: {
  conversationId: string
  attachmentId: string
  quoteRequestId: string
}): Promise<AttachmentAssignmentResult> {
  await delay()
  const s = store()
  const { message, attachment, quote } = locate(s, input)
  if (attachment.fileId && quote.photoFileIds.delete(attachment.fileId)) {
    attachment.assignments = attachment.assignments.filter((x) => x.quoteRequestId !== quote.id)
    message.version = ++s.version
  }
  return { attachment: { ...attachment }, serverNow: iso(Date.now()) }
}
