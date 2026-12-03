import '@tanstack/react-start/server-only'

import { sql } from './db'
import type { OtherOpenOutreach } from '~/lib/partner-outreach-chat'

/**
 * La ÚNICA lectura SQL de `partner_outreach` del panel (2026-12-03): otros
 * pedidos despachados al MISMO taller que siguen vivos en el período del chat.
 * Sirve sólo para avisar «algunos mensajes pueden ser de ese pedido», porque el
 * hilo de WhatsApp es uno por número y el backend todavía no etiqueta cada
 * mensaje con su pedido (`docs/pedido-backend-chat-pedido-taller.md`).
 *
 * Ninguna escritura, y nada más que estos campos. El guard (`to_regclass`) lo
 * hace quien llama (`partnerDispatchAvailability`). → `partner-dispatch.md`
 */
export async function otherOpenOutreachForPartner(input: {
  partnerId: string
  quoteRequestId: string
  /** El `templateSentAt` (o la aprobación) del despacho de este pedido. */
  since: string
}): Promise<Array<OtherOpenOutreach>> {
  const rows = await sql<{ quote_request_id: string; n: number | string; status: string; template_sent_at: Date | null }>(
    `select po.quote_request_id, qr.public_number as n, po.status::text as status, po.template_sent_at
       from partner_outreach po
       join quote_requests qr on qr.id = po.quote_request_id
      where po.partner_id = $1
        and po.quote_request_id <> $2
        and po.template_sent_at is not null
        and coalesce(po.closed_at, now()) >= $3::timestamptz
      order by po.template_sent_at desc
      limit 10`,
    [input.partnerId, input.quoteRequestId, input.since],
  )
  return rows.map((r) => ({
    quoteRequestId: r.quote_request_id,
    publicNumber: Number(r.n),
    status: r.status,
    templateSentAt: r.template_sent_at ? new Date(r.template_sent_at).toISOString() : null,
  }))
}
