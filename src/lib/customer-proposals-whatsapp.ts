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

// ── Etiqueta del estado ─────────────────────────────────────────────────────

/**
 * Textos PARA EL OPERADOR, descriptivos del estado. Ninguno es copy que vea el
 * cliente: lo que le llega por WhatsApp lo arma el backend (y sus copys están
 * todavía a aprobar, Q3 del diseño).
 */
export type CustomerProposalsWhatsappTone = 'muted' | 'progress' | 'ok' | 'warn' | 'error'

export interface CustomerProposalsWhatsappView {
  tone: CustomerProposalsWhatsappTone
  title: string
  /** Renglones de detalle; `at` (ISO) lo formatea la UI. */
  facts: Array<{ text: string; at: string | null }>
  /** Etiquetas secundarias: «Vencido» (pedido cerrado) y «Aviso apagado». */
  tags: Array<string>
}

const STAGE_LABELS: Record<string, string> = {
  template: 'la plantilla',
  detail: 'el detalle',
}

const FAILURE_REASON_LABELS: Record<string, string> = {
  provider_rejected: 'Twilio lo rechazó',
  outside_session_window: 'fuera de la ventana de 24 h',
  send_outcome_unknown: 'no se sabe si salió',
  delivery_failed: 'no se entregó',
}

const SKIP_REASON_LABELS: Record<string, string> = {
  invalid_phone: 'teléfono inválido',
  request_closed: 'el pedido ya estaba cerrado',
  no_active_proposals: 'sin propuestas activas',
}

const ACCEPTED_VIA_LABELS: Record<string, string> = {
  button: 'Las pidió con el botón',
  message: 'Las pidió por mensaje',
  session: 'Se las mandamos directo, con la ventana de 24 h abierta',
}

const label = (map: Record<string, string>, value: string): string => map[value] ?? value
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

function acceptedFact(n: CustomerProposalsNotice): Array<{ text: string; at: string | null }> {
  if (n.acceptedAt === null) return []
  return [{ text: n.acceptedVia ? label(ACCEPTED_VIA_LABELS, n.acceptedVia) : 'Las pidió', at: n.acceptedAt }]
}

function noticeView(n: CustomerProposalsNotice): Omit<CustomerProposalsWhatsappView, 'tags'> {
  switch (n.status) {
    case 'sending':
      return { tone: 'progress', title: 'Enviando', facts: [{ text: 'Enviando el aviso de propuestas', at: n.lastSendAt }] }
    case 'delivering':
      return { tone: 'progress', title: 'Enviando', facts: [...acceptedFact(n), { text: 'Enviando el detalle', at: null }] }
    case 'awaiting_acceptance':
      return {
        tone: 'progress',
        title: 'Esperando que los pida',
        facts: [{ text: 'Aviso enviado', at: n.templateSentAt }],
      }
    case 'delivered':
      return {
        tone: 'ok',
        title: 'Entregado',
        facts: [
          ...acceptedFact(n),
          {
            text: plural(n.detailProposalCount ?? 0, 'propuesta enviada', 'propuestas enviadas'),
            at: n.detailSentAt,
          },
        ],
      }
    case 'failed': {
      const f = n.failure
      if (f === null) return { tone: 'error', title: 'Falló', facts: [] }
      const code = f.code ? ` (código ${f.code})` : ''
      return {
        tone: 'error',
        title: 'Falló',
        facts: [{ text: `Falló ${label(STAGE_LABELS, f.stage)}: ${label(FAILURE_REASON_LABELS, f.reason)}${code}`, at: f.at }],
      }
    }
    case 'skipped':
      return {
        tone: 'muted',
        title: 'Omitido',
        facts: [{ text: `No se mandó: ${n.skipReason ? label(SKIP_REASON_LABELS, n.skipReason) : 'sin motivo'}`, at: n.updatedAt }],
      }
    case 'opted_out':
      return {
        tone: 'muted',
        title: 'Dado de baja',
        facts: [{ text: 'Pidió no recibir más mensajes de este pedido', at: n.optedOutAt }],
      }
    default:
      return { tone: 'warn', title: 'Estado desconocido', facts: [{ text: `El backend devolvió «${n.status}»`, at: n.updatedAt }] }
  }
}

/**
 * Qué mostrar. Precedencia: canal que no aplica → sin aviso (apagado / sin
 * aviso) → el estado del aviso. «Vencido» y «Aviso apagado» NO pisan el estado:
 * van como etiquetas, para que un aviso que falló siga diciendo por qué aunque
 * después se cierre el pedido o se apague el switch.
 */
export function customerProposalsWhatsappView(state: CustomerProposalsWhatsappState): CustomerProposalsWhatsappView {
  if (!state.channelApplies) {
    return {
      tone: 'muted',
      title: 'No aplica',
      facts: [{ text: 'Pedido de la app sin WhatsApp: no marcó recibir los presupuestos por WhatsApp; le llegan por la app', at: null }],
      tags: [],
    }
  }
  const expired = state.expired ? ['Vencido'] : []
  if (state.notice === null) {
    // Sin aviso y con el switch apagado, «Apagado» ya es el título: no se repite como etiqueta.
    return state.switchEnabled
      ? { tone: 'muted', title: 'Sin aviso', facts: [{ text: 'Todavía no salió ningún aviso para este pedido', at: null }], tags: expired }
      : { tone: 'muted', title: 'Apagado', facts: [{ text: 'El aviso automático está apagado en el backend', at: null }], tags: expired }
  }
  return { ...noticeView(state.notice), tags: state.switchEnabled ? expired : [...expired, 'Aviso apagado'] }
}

/** El `error` de `getCustomerProposalsWhatsappFn`, en castellano. */
export function customerProposalsWhatsappErrorLabel(error: string): string {
  if (error === CUSTOMER_PROPOSALS_WHATSAPP_UNAVAILABLE)
    return 'No disponible: el backend todavía no tiene este estado (falta desplegar AUT-211).'
  if (error === CUSTOMER_PROPOSALS_WHATSAPP_NOT_FOUND) return 'El backend no encuentra este pedido.'
  if (error === CUSTOMER_PROPOSALS_WHATSAPP_BAD_RESPONSE) return 'El backend respondió algo que el panel no entiende.'
  if (error.startsWith('BACKEND_UNREACHABLE')) return 'No se pudo llegar al backend.'
  if (error === 'BACKEND_FORBIDDEN') return 'El backend no te reconoce como admin.'
  if (error === 'BACKEND_UNAUTHENTICATED' || error === 'UNAUTHENTICATED') return 'La sesión venció: recargá la página.'
  return `No se pudo leer el estado del aviso (${error}).`
}
