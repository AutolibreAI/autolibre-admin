import { z } from 'zod'

/**
 * «Aviso por WhatsApp» de las propuestas (AUT-211) — el backend le avisa al
 * cliente SIN cuenta (canal `web`/`whatsapp`) que tiene propuestas, por la
 * línea de clientes, y le manda el detalle cuando las pide. El panel sólo LEE
 * el estado: `GET /admin/quote-requests/:id/customer-proposals-whatsapp`
 * (`AdminGuard`). Client-safe: tipos, schema de la respuesta, etiquetas y la
 * traducción de errores. → `.claude/rules/quote-proposals.md`
 *
 * Los enums del contrato (`status`, `skipReason`, `acceptedVia`, `failure.*`)
 * se aceptan como `string`, igual que en `~/lib/partner-dispatch`: un valor que
 * el espejo no conoce se muestra como «Estado desconocido» / crudo, no rompe la
 * tarjeta. Lo que SÍ es estricto es la forma: sin `.passthrough()`, así que una
 * clave que el contrato no tiene (p. ej. un número de teléfono) no llega nunca
 * a la UI.
 *
 * Este archivo lo prueba `node --test`: no puede importar de `~/`.
 */

/** El backend no tiene la ruta (404 «Cannot GET»): falta desplegar AUT-211. */
export const CUSTOMER_PROPOSALS_WHATSAPP_UNAVAILABLE = 'CUSTOMER_PROPOSALS_WHATSAPP_UNAVAILABLE'
/** 404 `NOT_FOUND`: el backend no conoce el pedido. */
export const CUSTOMER_PROPOSALS_WHATSAPP_NOT_FOUND = 'CUSTOMER_PROPOSALS_WHATSAPP_NOT_FOUND'
/** 2xx con un cuerpo que no tiene la forma del contrato. */
export const CUSTOMER_PROPOSALS_WHATSAPP_BAD_RESPONSE = 'CUSTOMER_PROPOSALS_WHATSAPP_BAD_RESPONSE'

const isoDate = z.string().min(1)

const failureSchema = z.object({
  stage: z.string(),
  reason: z.string(),
  code: z.string().nullable(),
  at: isoDate,
})

const noticeSchema = z.object({
  status: z.string(),
  skipReason: z.string().nullable(),
  lastSendId: z.string(),
  lastSendAt: isoDate,
  templateSentAt: isoDate.nullable(),
  acceptedAt: isoDate.nullable(),
  acceptedVia: z.string().nullable(),
  detailSentAt: isoDate.nullable(),
  detailProposalCount: z.number().int().min(0).nullable(),
  failure: failureSchema.nullable(),
  optedOutAt: isoDate.nullable(),
  updatedAt: isoDate,
})

export const customerProposalsWhatsappStateSchema = z.object({
  channelApplies: z.boolean(),
  switchEnabled: z.boolean(),
  expired: z.boolean(),
  notice: noticeSchema.nullable(),
})

export type CustomerProposalsWhatsappState = z.infer<typeof customerProposalsWhatsappStateSchema>
export type CustomerProposalsNotice = NonNullable<CustomerProposalsWhatsappState['notice']>
