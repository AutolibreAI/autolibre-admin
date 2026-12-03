/**
 * El chat con el taller al cargar su propuesta (tarjeta de Trello «Admin ›
 * Pedido: ver el chat con el taller al cargar su propuesta», versión 1, sin
 * back nuevo).
 *
 * De dónde sale cada cosa, sin endpoints nuevos:
 *   - el despacho de ESE taller en ESE pedido: `GET /admin/quote-requests/:id/outreach`
 *     (ya lo usa la tarjeta «Despacho por WhatsApp»), con `templateSentAt` y
 *     `whatsappConversationId`;
 *   - la conversación: el hilo de la bandeja de WhatsApp (`/admin/whatsapp/…`),
 *     el mismo que `/whatsapp/:id`. Responder usa el MISMO envío de la bandeja;
 *   - «tiene otro pedido abierto»: un SELECT de lectura sobre `partner_outreach`
 *     (la única lectura SQL de esa tabla; ver `partner-dispatch.md`).
 *
 * El hilo es UNO por número de WhatsApp, no por pedido: el backend todavía no
 * etiqueta los mensajes con el pedido. Por eso se muestra desde el
 * `templateSentAt` del despacho, lo anterior se pliega, y si el taller tiene
 * otro pedido despachado en el mismo período, se avisa. El arreglo de verdad es
 * `docs/pedido-backend-chat-pedido-taller.md`.
 *
 * Client-safe y sin imports: lo corren los tests con `node --test`.
 */

export interface OutreachChatMessage {
  id: string
  direction: 'inbound' | 'outbound'
  kind: string
  text: string | null
  /** Etiqueta del template o título del botón, cuando no hay texto. */
  label: string | null
  createdAt: string
  status: string | null
  sentByName: string | null
}

export interface OtherOpenOutreach {
  quoteRequestId: string
  publicNumber: number
  status: string
  templateSentAt: string | null
}

export type OutreachChatResult =
  | { kind: 'unavailable' }
  /** El taller no tiene despacho del sistema en este pedido: se le escribió a mano. */
  | { kind: 'no_outreach' }
  | { kind: 'error'; message: string }
  | {
      kind: 'ok'
      outreach: { id: string; status: string; templateSentAt: string | null; approvedAt: string }
      /** `null` = el despacho no tiene conversación en la bandeja todavía. */
      conversationId: string | null
      replyState: string | null
      sessionWindowExpiresAt: string | null
      messages: Array<OutreachChatMessage>
      olderCursor: string | null
      others: Array<OtherOpenOutreach>
    }

/** El corte: desde el envío del template; sin template, desde la aprobación. */
export function outreachChatSince(o: { templateSentAt: string | null; approvedAt: string }): string {
  return o.templateSentAt ?? o.approvedAt
}

/** Parte el hilo en lo anterior al despacho (plegado) y lo de ahora. */
export function splitBySince<T extends { createdAt: string }>(
  messages: ReadonlyArray<T>,
  since: string,
): { before: Array<T>; after: Array<T> } {
  const t = Date.parse(since)
  const before: Array<T> = []
  const after: Array<T> = []
  for (const m of messages) (Date.parse(m.createdAt) < t ? before : after).push(m)
  return { before, after }
}

/** Respondió = hubo un mensaje ENTRANTE de ese número después del despacho. */
export function repliedSince(lastInboundAt: string | null | undefined, since: string | null): boolean | null {
  if (!since) return null
  if (!lastInboundAt) return false
  return Date.parse(lastInboundAt) >= Date.parse(since)
}

/**
 * Un monto con formato CLARO en el texto de un taller, para sugerirlo en
 * «Precio desde». Sólo si hay exactamente UN monto distinto: con dos («el
 * service $80.000 y las pastillas $35.000») no se adivina cuál es el total.
 *
 * Formatos: `$ 45.000`, `$45000`, `$ 45.000,50`, `45.000 pesos`, `45000 ars`.
 * Un número suelto sin `$` ni moneda no cuenta (puede ser un año, un km).
 */
export function extractAmountSuggestion(text: string | null | undefined): number | null {
  if (!text) return null
  const found = new Set<number>()
  const num = String.raw`(\d{1,3}(?:\.\d{3})+|\d+)(?:,(\d{1,2}))?`
  const patterns = [new RegExp(String.raw`\$\s?` + num, 'g'), new RegExp(num + String.raw`\s?(?:pesos|ars)\b`, 'gi')]
  for (const re of patterns) {
    for (const m of text.matchAll(re)) {
      const int = Number((m[1] ?? '').replace(/\./g, ''))
      const dec = m[2] ? Number(`0.${m[2]}`) : 0
      const v = int + dec
      if (Number.isFinite(v) && v > 0) found.add(v)
    }
  }
  return found.size === 1 ? [...found][0]! : null
}

/** Lo que se copia al campo de detalle: el texto, sin espacios de más. */
export function textForDetail(m: Pick<OutreachChatMessage, 'text' | 'label'>): string {
  return (m.text ?? m.label ?? '').replace(/\s+\n/g, '\n').trim()
}
