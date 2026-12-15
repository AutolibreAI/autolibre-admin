import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { outreachChatSince, type OutreachChatMessage, type OutreachChatResult } from '~/lib/partner-outreach-chat'
import type { ThreadPage, WhatsAppMessage } from '~/lib/whatsapp-inbox'
import { getWhatsAppConversationsByPartner, getWhatsAppThread, listQuoteRequestOutreach } from '~/server/backend'
import { partnerDispatchAvailability } from '~/server/partner-dispatch.repo'
import { otherOpenOutreachForPartner } from '~/server/partner-outreach-chat.repo'
import { requestSignal } from '~/server/request'
import { mockConversationsByPartner, mockThread } from '~/mocks/whatsapp-inbox'
import { adminMiddleware } from './middleware'

/**
 * El chat con un taller dentro del formulario de propuesta: su despacho en ESE
 * pedido + el hilo de la bandeja desde el envío del template. Todo de lectura;
 * responder usa `sendWhatsAppMessageFn` de la bandeja. `adminMiddleware`: trae
 * conversaciones con terceros. → `~/lib/partner-outreach-chat`
 */

/** Mismo criterio que `~/fn/whatsapp-inbox`: en desarrollo, el mock de la bandeja. */
const useMock = () => import.meta.env.DEV && process.env.WHATSAPP_INBOX_MOCK !== '0'

/** Hasta cuántas páginas hacia atrás se camina para llegar al envío del template. */
const MAX_PAGES = 4

function toChatMessage(m: WhatsAppMessage): OutreachChatMessage {
  return {
    id: m.id,
    direction: m.direction,
    kind: m.kind,
    text: m.text,
    label: m.template?.label ?? m.buttonTitle ?? null,
    createdAt: m.createdAt,
    status: m.status,
    sentByName: m.sentBy?.name ?? null,
  }
}

export const getPartnerOutreachChatFn = createServerFn({ method: 'GET' })
  .middleware([adminMiddleware])
  .validator(z.object({ quoteRequestId: z.uuid(), partnerId: z.uuid() }))
  .handler(async ({ data }): Promise<OutreachChatResult> => {
    const signal = requestSignal()
    try {
      if (!(await partnerDispatchAvailability({ signal }))) return { kind: 'unavailable' }
      const rows = await listQuoteRequestOutreach(data.quoteRequestId, { signal })
      const mine = rows
        .filter((r) => r.partnerId === data.partnerId)
        .sort((a, b) => b.approvedAt.localeCompare(a.approvedAt))[0]
      if (!mine) return { kind: 'no_outreach' }
      const since = outreachChatSince(mine)

      let conversationId = mine.whatsappConversationId ?? null
      if (!conversationId) {
        const byPartner = useMock()
          ? await mockConversationsByPartner({ partnerId: data.partnerId })
          : await getWhatsAppConversationsByPartner({ partnerId: data.partnerId }, { signal })
        conversationId = byPartner.items[0]?.id ?? null
      }

      const others = await otherOpenOutreachForPartner({ partnerId: data.partnerId, quoteRequestId: data.quoteRequestId, since })
      const outreach = { id: mine.id, status: mine.status, templateSentAt: mine.templateSentAt, approvedAt: mine.approvedAt }
      if (!conversationId)
        return { kind: 'ok', outreach, conversationId: null, replyState: null, sessionWindowExpiresAt: null, messages: [], olderCursor: null, others }

      // Páginas hacia atrás hasta cubrir el envío del template (o el tope).
      const fetchPage = (cursor?: string): Promise<ThreadPage> =>
        useMock() ? mockThread({ conversationId: conversationId!, cursor }) : getWhatsAppThread({ conversationId: conversationId!, cursor }, { signal })
      let page = await fetchPage()
      const conversation = page.conversation
      const all = [...page.items]
      for (let i = 1; i < MAX_PAGES && page.nextCursor && all.every((m) => m.createdAt >= since); i++) {
        page = await fetchPage(page.nextCursor)
        all.unshift(...page.items)
      }
      return {
        kind: 'ok',
        outreach,
        conversationId,
        replyState: conversation.replyState,
        sessionWindowExpiresAt: conversation.sessionWindowExpiresAt,
        messages: all.map(toChatMessage).sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
        olderCursor: page.nextCursor,
        others,
      }
    } catch (cause) {
      return { kind: 'error', message: cause instanceof Error ? cause.message : String(cause) }
    }
  })
