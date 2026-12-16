import { z } from 'zod'

/**
 * Revisión mensual de los rubros "Otro" que declaran los proveedores al
 * anotarse (`partner_applications.service_other`, texto libre) — tarjeta
 * "Revisar rubros "Otro" declarados por proveedores y crear/asignar servicios
 * faltantes".
 *
 * Todo es real desde AUT-135 (0187 del backend): la marca de "revisado" se
 * guarda con `POST /admin/partner-applications/:id/service-other-review` y se
 * lee de `partner_applications.service_other_reviewed_at/_by` y
 * `service_other_review_note`. Vale para CUALQUIER solicitud de la pantalla,
 * tenga o no texto en «Otro». No hay "desmarcar": una revisión equivocada se
 * corrige volviendo a marcar, y queda la última.
 */

export const SERVICE_OTHER_REVIEW_FILTERS = ['pending', 'all'] as const
export type ServiceOtherReviewFilter = (typeof SERVICE_OTHER_REVIEW_FILTERS)[number]

/**
 * Las tres señales por las que una solicitud entra a la revisión. Una solicitud
 * puede tener varias a la vez; el filtro muestra las que tienen ESA.
 *
 * - `other`: escribió algo en «Otro» (`service_other`).
 * - `freeText`: `declared_services` trae algo que no es ni un servicio ni una
 *   familia activa del catálogo (`resolved.unknownSlugs`: etiquetas del
 *   formulario viejo, como "Chapa y pintura", o rubros dados de baja). La carga
 *   automática no le pone NADA por esas entradas.
 * - `anomalous`: declaró más servicios que la mitad del catálogo activo
 *   (`isAnomalousDeclaredCount`). Casi seguro tildó "todo".
 */
export const SERVICE_OTHER_SIGNALS = ['all', 'other', 'freeText', 'anomalous'] as const
export type ServiceOtherSignalFilter = (typeof SERVICE_OTHER_SIGNALS)[number]

export const SERVICE_OTHER_SIGNAL_LABELS: Record<Exclude<ServiceOtherSignalFilter, 'all'>, string> = {
  other: 'Escribió en «Otro»',
  freeText: 'Servicios en texto libre',
  anomalous: 'Cantidad anómala',
}

export const serviceOtherReviewSearchSchema = z.object({
  /** Calificado por dominio: `review`/`status` pelados chocan con otras rutas. */
  serviceOtherReview: z.enum(SERVICE_OTHER_REVIEW_FILTERS).catch('pending').default('pending'),
  serviceOtherSignal: z.enum(SERVICE_OTHER_SIGNALS).catch('all').default('all'),
})

/**
 * "Número anómalo de servicios declarados": MÁS de la mitad de los servicios
 * activos del catálogo. Cuenta las entradas crudas de `declared_services`
 * (lo que el proveedor tildó), no los servicios resueltos.
 *
 * Por qué la mitad y no un número fijo: relevado el 2026-11-03 contra
 * producción (79 servicios activos), la distribución tiene una masa hasta 39
 * (88 de 97 solicitudes) y una cola de 40 a 74 (9 solicitudes). La mitad del
 * catálogo cae justo en ese corte, y sigue al catálogo si se agregan servicios.
 */
export function isAnomalousDeclaredCount(declaredCount: number, activeServiceCount: number): boolean {
  return activeServiceCount > 0 && declaredCount > activeServiceCount / 2
}

export interface ServiceOtherReview {
  reviewedAt: string
  /** Nombre (o email) del admin que revisó. `null` = su cuenta se borró: queda la fecha sin autor. */
  reviewedBy: string | null
  /** `null` = revisó sin dejar nota. */
  note: string | null
}

/** El mismo tope que el backend (`MAX_SERVICE_OTHER_REVIEW_NOTE_LENGTH`), medido después de recortar. */
export const MAX_SERVICE_OTHER_REVIEW_NOTE_LENGTH = 500

export const markServiceOtherReviewedSchema = z.object({
  applicationId: z.uuid(),
  /** En blanco o ausente = sin nota: al backend viaja `null`. */
  note: z
    .string()
    .trim()
    .max(MAX_SERVICE_OTHER_REVIEW_NOTE_LENGTH)
    .nullish()
    .transform((n) => (n ? n : null)),
})

/** Lo que contesta el backend. `reviewedBy` acá es el `users.id`, no el nombre: el nombre lo trae el loader. */
export const serviceOtherReviewResultSchema = z.object({
  applicationId: z.string(),
  reviewedAt: z.string(),
  reviewedBy: z.string().nullable(),
  note: z.string().nullable(),
})

export const SERVICE_OTHER_REVIEW_BAD_RESPONSE = 'SERVICE_OTHER_REVIEW_BAD_RESPONSE'

/** Errores de marcar revisado, en castellano. Las sentinelas son las de `~/server/backend` (modo `detailed`). */
export function readableServiceOtherReviewError(cause: unknown): string {
  const raw = cause instanceof Error ? cause.message : String(cause)
  if (raw === 'BACKEND_UNAUTHENTICATED' || raw === 'UNAUTHENTICATED')
    return 'Tu sesión expiró o el backend no la aceptó. Cerrá sesión y volvé a entrar.'
  if (raw === 'BACKEND_FORBIDDEN') return 'Tu usuario no es admin en el backend.'
  if (raw.startsWith('BACKEND_UNREACHABLE:'))
    return `El backend no responde en ${raw.slice('BACKEND_UNREACHABLE:'.length)}. No se guardó la revisión.`
  if (raw.startsWith('BACKEND_NOT_FOUND:')) {
    // Nest contesta "Cannot POST …" cuando la RUTA no existe: backend sin la 0187.
    if (raw.includes('Cannot POST'))
      return 'El backend al que le habla el panel todavía no tiene el endpoint de revisión (migración 0187): falta desplegarlo. No se guardó nada.'
    return 'Esa solicitud ya no existe. Recargá la pantalla.'
  }
  if (raw.startsWith('BACKEND_BAD_REQUEST:'))
    return `El backend rechazó la revisión: «${raw.split(':').slice(2).join(':')}». La nota admite hasta ${MAX_SERVICE_OTHER_REVIEW_NOTE_LENGTH} caracteres.`
  if (raw === SERVICE_OTHER_REVIEW_BAD_RESPONSE)
    return 'El backend contestó algo que el panel no sabe leer. La revisión pudo haberse guardado: recargá la pantalla antes de reintentar.'
  if (raw.includes('timed out') || raw.includes('TimeoutError'))
    return 'El backend tardó demasiado. La revisión pudo haberse guardado: recargá la pantalla.'
  return 'No pudimos guardar la revisión. Probá de nuevo.'
}

export interface ServiceOtherRow {
  applicationId: string
  businessName: string
  status: string
  createdAt: string
  /** El texto tal cual lo escribió el proveedor. `''` = no escribió nada en «Otro». */
  serviceOther: string
  /** Entradas de `declared_services` que no son servicio ni familia activa. */
  freeTextServices: Array<string>
  /** Cuántas entradas tiene `declared_services`, crudas. */
  declaredCount: number
  anomalous: boolean
  /** `null` = la solicitud todavía no se aprobó: no hay partner al que asignarle nada. */
  partner: {
    id: string
    name: string
    /** Ids de `services` que tiene hoy. */
    assignedServiceIds: Array<string>
  } | null
}
