import { z } from 'zod'
import { MAX_CATEGORY_SLUGS } from '~/lib/catalog'
import { applicationSourcerParam, type SourcerRef } from '~/lib/team'

/**
 * Marketplace — contrato de la cola de solicitudes.
 *
 * Vocabulario (regla del backend, no negociable):
 *  - `PartnerApplication` = el taller viniendo HACIA nosotros (se anota desde
 *    la landing).
 *  - `Lead` = el usuario yendo HACIA el taller (pide contacto).
 *  - `Partner` = el taller ya publicado. Nunca "Provider": ese sufijo está
 *    reservado para integraciones externas.
 */

/**
 * Espeja el enum `partner_application_status` de Postgres.
 *
 * El orden es el del embudo, y se usa para renderizarlo — no lo reordenes por
 * gusto alfabético.
 */
export const APPLICATION_STATUSES = [
  'not_contacted',
  'contacted',
  'in_conversation',
  'verbal_agreement',
  'discarded',
] as const

export type ApplicationStatus = (typeof APPLICATION_STATUSES)[number]

/**
 * Los estados que una persona PUEDE poner a mano desde el panel.
 *
 * `verbal_agreement` está deliberadamente afuera y no es un olvido:
 * `approve_partner_application()` lleva `AND status <> 'verbal_agreement'` como
 * lock optimista. Una solicitud marcada a mano con ese valor queda TRABADA —
 * la función la rechaza para siempre con "inexistente o ya aprobada", y encima
 * sin partner. Ya pasó una vez.
 *
 * El único camino legítimo a `verbal_agreement` es aprobar.
 */
export const MANUAL_STATUSES = [
  'not_contacted',
  'contacted',
  'in_conversation',
  'discarded',
] as const satisfies ReadonlyArray<ApplicationStatus>

export type ManualStatus = (typeof MANUAL_STATUSES)[number]

export const STATUS_LABELS: Record<ApplicationStatus, string> = {
  not_contacted: 'Sin contactar',
  contacted: 'Contactado',
  in_conversation: 'En conversación',
  verbal_agreement: 'Acuerdo verbal',
  discarded: 'Descartado',
}

/**
 * Qué pasaría si se aprobara esta solicitud, resuelto ANTES de aprobar.
 *
 * Existe porque el flujo tiene un modo de falla silencioso: si lo declarado no
 * resuelve a ningún rubro activo, la carga automática no inserta NADA — el
 * partner queda activo, listado sin filtro, e invisible bajo todo chip de la
 * app.
 *
 * Lo declarado puede ser un RUBRO (lo que manda el formulario hoy) o una
 * FAMILIA (lo que mandó durante un tramo, y sigue escrito en filas reales). Las
 * dos resuelven; ver `expandDeclaredSlugs` en `partners.repo.ts`.
 *
 * El runbook de DBeaver detecta eso DESPUÉS (consulta 6, con el partner ya
 * creado). Acá se detecta antes, que es la razón de ser de esta pantalla.
 */
export interface ResolvedServices {
  /**
   * Las familias que se van a cargar, con CUÁNTOS de sus rubros.
   *
   * Ojo: `serviceCount` es cuántos rubros de esa familia entran, no cuántos
   * tiene. Declarar la familia `motor` da los 10; declarar dos de sus rubros da
   * 2. Antes las dos cosas coincidían siempre y el nombre no mentía.
   */
  matchedFamilies: Array<{ slug: string; name: string; serviceCount: number }>
  /**
   * Slugs declarados que no resuelven a ningún rubro activo: labels del
   * formulario viejo ("Chapa y pintura"), o rubros y familias dados de baja
   * después de ser declarados.
   */
  unknownSlugs: Array<string>
  /** Total de rubros que la carga automática insertaría. */
  totalServices: number
}

export interface ApplicationListItem {
  id: string
  businessName: string
  email: string
  whatsapp: string
  address: string
  status: ApplicationStatus
  nextStep: string | null
  followUpDate: string | null
  declaredServices: Array<string>
  howFound: string | null
  /**
   * `true` si `service_other` o `how_found_other` tienen texto — para
   * mostrarlo en el listado antes de abrir la ficha. `.claude/rules/partner-approval.md`.
   */
  declaredOther: boolean
  createdAt: string
  /** De la vista `v_partner_application_queue`. */
  alreadyPublished: boolean
  resolved: ResolvedServices
  /**
   * "Alta por": quién del equipo trajo el proveedor (migración 035). `null` =
   * sin asignar, o la 035 no está aplicada. → `~/lib/team`
   */
  sourcer: SourcerRef | null
}

export interface ApplicationDetail extends ApplicationListItem {
  logoUrl: string | null
  brandSpecialized: boolean
  declaredBrands: Array<string>
  declaredFuelTypes: Array<string>
  vehicleTypes: Array<string>
  serviceOther: string | null
  howFoundOther: string | null
  contactChannel: string | null
  whatsappMessage: string | null
  firstContactedAt: string | null
  agreementType: string | null
  agreementDetail: string | null
  internalNotes: string | null
  reviewNote: string | null
  reviewedAt: string | null
  /** Si ya se publicó, el partner resultante. */
  partner: {
    id: string
    name: string
    coverageZone: string
    serviceCount: number
    /** `partners.status`. El link al perfil público sólo vale para `active`. */
    status: string
    /** Slug VIGENTE de `partner_slugs`. Lo crea un trigger al insertarse el partner. */
    publicSlug: string | null
  } | null
  /**
   * Quién la registró logueado: `submitted_by_user_id` (0149 del backend) →
   * `users`. `null` si fue anónima, anterior a la 0149, la cuenta se borró
   * (FK `ON DELETE SET NULL`) o la base no tiene la columna.
   */
  submittedBy: { userId: string; email: string | null } | null
  /**
   * Zona para precargar el campo de aprobación: la «Zona de cobertura» de la
   * planilla vieja, o «localidad, provincia» del formulario. No hay columna de
   * zona en `partner_applications`; esto sale de `raw_submission`.
   */
  suggestedCoverageZone: string | null
}

/**
 * Los tres chequeos de salud del runbook, como indicador permanente.
 *
 * El del medio es el que importa: un panel existe para que ese modo de falla
 * sea imposible de olvidar, no para que alguien se acuerde de correr una query.
 */
export interface PipelineHealth {
  /** Consulta 5: `verbal_agreement` sin partner. La invariante está rota. */
  stuckApplications: number
  /** Consulta 6: partners activos sin un solo rubro. Invisibles en la app. */
  invisiblePartners: number
  /** Solicitudes pendientes que hoy producirían un partner invisible. */
  wouldBeInvisible: number
}

// ── Search params ────────────────────────────────────────────────────────────

export const applicationSearchSchema = z.object({
  /**
   * Filtro por estado del embudo.
   *
   * Sin este param ("Todos") la cola excluye `discarded` — mismo criterio que
   * `published`: es una cola de trabajo pendiente, y una descartada no es
   * trabajo pendiente. La forma de verlas es elegir el chip `Descartado`
   * explícitamente, que sigue funcionando como filtro exacto — no hizo falta
   * agregar un control nuevo, el que ya existía alcanza como "desfiltrar".
   */
  status: z.enum(APPLICATION_STATUSES).optional(),

  /**
   * Ocultar las ya publicadas. Por default se ocultan: la cola es de trabajo
   * pendiente, igual que `WHERE NOT already_published` en la consulta 1.
   */
  published: z.enum(['hide', 'show']).catch('hide').default('hide'),

  q: z.string().trim().max(80).optional(),

  /**
   * "Alta por": `none` = sin asignar, un uuid = esa persona. Calificado (no
   * `sourcer`): un nombre genérico choca en el merge de search params de
   * TanStack (`notifications.md`). Sin la 035 se ignora.
   */
  applicationSourcer: applicationSourcerParam,
})

export type ApplicationSearch = z.infer<typeof applicationSearchSchema>

export const updateStatusSchema = z.object({
  applicationId: z.uuid(),
  status: z.enum(MANUAL_STATUSES),
})

/**
 * Editar la solicitud entera — migración 010, vía `ops.update_partner_application`.
 *
 * El formulario del panel manda SIEMPRE el juego completo (misma filosofía que
 * `setPartnerContactSchema` en `catalog.ts`): lo que el operador ve es lo que
 * queda guardado. Por eso los nullables van con `.default('')` en vez de
 * `.optional()` — un `''` es "borrá este campo", explícito.
 *
 * `business_name`/`email`/`whatsapp`/`address` son NOT NULL en la base: acá se
 * validan `.min(1)` para dar el error al lado del input, y el SP los vuelve a
 * rechazar (`*_REQUIRED`) para cualquier otro llamador.
 *
 * `status` NO está: tiene su propio editor y el lock de `verbal_agreement`.
 * `followUpDate` viaja como string; el SP la parsea y traduce el error de
 * formato a `INVALID_FOLLOW_UP_DATE`.
 */
const freeLabelArray = z.array(z.string().trim().min(1).max(120)).max(80)

export const editApplicationSchema = z.object({
  applicationId: z.uuid(),
  businessName: z.string().trim().min(1, 'El nombre del taller no puede quedar vacío.').max(200),
  email: z.string().trim().min(1, 'El email no puede quedar vacío.').max(200),
  whatsapp: z.string().trim().min(1, 'El WhatsApp no puede quedar vacío.').max(60),
  address: z.string().trim().min(1, 'La dirección no puede quedar vacía.').max(300),
  brandSpecialized: z.boolean(),
  contactChannel: z.string().trim().max(120).default(''),
  whatsappMessage: z.string().trim().max(1000).default(''),
  howFound: z.string().trim().max(200).default(''),
  howFoundOther: z.string().trim().max(200).default(''),
  serviceOther: z.string().trim().max(500).default(''),
  nextStep: z.string().trim().max(500).default(''),
  agreementType: z.string().trim().max(120).default(''),
  agreementDetail: z.string().trim().max(1000).default(''),
  internalNotes: z.string().trim().max(2000).default(''),
  reviewNote: z.string().trim().max(2000).default(''),
  followUpDate: z.string().trim().max(10).default(''),
  declaredServices: freeLabelArray,
  declaredBrands: freeLabelArray,
  declaredFuelTypes: freeLabelArray,
  vehicleTypes: freeLabelArray,
})

export type EditApplicationInput = z.infer<typeof editApplicationSchema>

/** Los campos del editor, sin el id: lo que viaja pegado a una aprobación. */
export const applicationEditsSchema = editApplicationSchema.omit({ applicationId: true })

export type ApplicationEdits = z.infer<typeof applicationEditsSchema>

/**
 * Zona de cobertura: texto libre, y es lo que el usuario ve en la ficha.
 * Escribila como la leería una persona ("CABA y GBA Norte"), no como un código.
 *
 * `edits` es lo que el operador tipeó en el editor y todavía no guardó. Viaja
 * con la aprobación y se guarda ANTES de llamar al backend (paso 0, su propia
 * sentencia — ya no la misma transacción), porque el backend copia la
 * solicitud al partner. Sin esto,
 * aprobar tomaba lo que estaba en la base y lo tipeado se perdía en silencio
 * (relevado el 2026-10-06: ninguna de las últimas 8 solicitudes tenía una
 * edición guardada antes de aprobarse, y todas se corrigieron después en la
 * ficha del partner).
 */
export const approveSchema = z.object({
  applicationId: z.uuid(),
  /** Mismo contrato que el `CoverageZone` del backend: 1..200 tras `trim`. */
  coverageZone: z.string().trim().min(1).max(200),
  edits: applicationEditsSchema.optional(),
})

/**
 * `EditApplicationInput` (camelCase) → las claves snake_case que espera el
 * `p_patch` de `ops.update_partner_application`. Explícito y no un
 * `Object.entries` con regex: una clave mal traducida es un campo que no se
 * guarda, en silencio.
 */
// ── Derivación: candidatos para un pedido de presupuesto ────────────────────
//
// `.claude/plans/partners-derivacion.md`, Fase 2. Dado un pedido y un rubro,
// qué partners activos lo cubren, para que el operador elija a quién
// escribirle en vez de acordarse de memoria.

export const listPartnerCandidatesSchema = z
  .object({
    /**
     * Uno o más rubros — desde la 016 el candidato correcto es el que cubre
     * el MÁXIMO de rubros que el pedido pide, no sólo uno.
     */
    categorySlugs: z.array(z.string().trim().min(1).max(60)).min(1).max(MAX_CATEGORY_SLUGS),
    /** El punto del PEDIDO. Las dos viajan juntas o ninguna, igual que `setPartnerLocationSchema`. */
    lat: z.number().min(-90).max(90).nullable(),
    lng: z.number().min(-180).max(180).nullable(),
  })
  .refine((d) => (d.lat === null) === (d.lng === null), {
    message: 'Las dos coordenadas del pedido, o ninguna.',
    path: ['lng'],
  })
export type ListPartnerCandidatesInput = z.infer<typeof listPartnerCandidatesSchema>

/**
 * Un partner en su forma más chica: nombre + zona, para un selector.
 *
 * Existe aparte de `PartnerCandidate` porque contesta otra pregunta. El
 * candidato es "¿a quién le mando ESTE pedido?" y por eso trae distancia,
 * servicios del rubro, WhatsApp y horarios. Éste es "¿cuál de todos los
 * talleres me pasó este presupuesto?": el operador ya sabe cuál es, sólo
 * necesita encontrarlo en una lista. Cargar el objeto grande para una lista de
 * 48 opciones sería traer distancia y servicios que nadie mira.
 */
export interface PartnerOption {
  id: string
  name: string
  coverageZone: string
  tier: string
  /**
   * Tiene ALGO cargado en `partners.whatsapp`. Es un aviso blando para
   * «Propuestas en la app»: el backend exige un celular que normalice
   * (`QUOTE_PROPOSAL_PARTNER_WITHOUT_WHATSAPP`), y acá sólo se ve si falta.
   */
  hasWhatsapp: boolean
  /** Despachado en el pedido que se está mirando: va primero al cargar una propuesta. */
  dispatched?: boolean
}

export interface PartnerCandidate {
  id: string
  name: string
  coverageZone: string
  tier: string
  /** `partners.modality` es texto libre — ver `.claude/plans/partners-derivacion.md` §1. */
  modality: string | null
  hours: string | null
  whatsapp: string | null
  address: string | null
  /**
   * De los rubros PEDIDOS (`categorySlugs` del pedido), cuáles cubre este
   * partner. La pantalla ordena por distancia por default y ofrece este conteo
   * (`cardinality(matchedCategories)` descendente) como segundo orden.
   */
  matchedCategories: Array<{ slug: string; name: string }>
  /** Los `services` de los rubros pedidos que el partner cubre, no todo su catálogo. */
  matchedServices: Array<{ slug: string; name: string }>
  /** Tipos de vehículo de su solicitud de alta (crudos). `[]` = sin dato. → `~/lib/vehicle-body` */
  vehicleTypes: Array<string>
  /**
   * `null` = no sabemos dónde está el partner (sin coordenadas cargadas) O no
   * sabemos dónde está el pedido — NUNCA "está lejos". Ausencia de evidencia
   * no es evidencia de ausencia, mismo error que documenta
   * `scanner-compatibility.md` para las celdas vacías de esa matriz.
   */
  distanceKm: number | null
  /** Dónde está el taller, para el mapa de candidatos. `null` = sin coordenadas cargadas. */
  location: { lat: number; lng: number } | null
}

/**
 * Móvil argentino canónico (`549` + 10 dígitos) — la forma que guarda el
 * backend para poder pegarle a `wa.me` directo.
 *
 * Compartido entre pedidos (`quoteWhatsAppUrl`) y partners (`partnerWhatsAppUrl`):
 * las dos superficies reciben el mismo tipo de dato mal cargado (un número
 * viejo sin `54`, con guiones, con el `15` de antes de la portabilidad), y las
 * dos toman la misma decisión ante eso — sacar separadores SÍ, adivinar el
 * código de área NO. Adivinar mal le escribe a otra persona.
 */
export const AR_WHATSAPP_PHONE = /^549\d{10}$/

/**
 * El perfil público de un partner en la web (`autolibre.ai/proveedores/<slug>`).
 *
 * El slug NO se deriva del nombre: lo asigna el backend en
 * `public.partner_slugs` (drizzle 0107) y queda fijo aunque el partner se
 * renombre, con sufijo si choca. Relevado el 2026-10-27: derivarlo del nombre
 * acertaba 113 de 116 y fallaba feo en los otros tres — "La Esquina del
 * Neumático (Olivos)" habría linkeado a la sucursal de Nordelta.
 */
export const PUBLIC_SITE_ORIGIN = 'https://autolibre.ai'

export function partnerProfileUrl(slug: string): string {
  return `${PUBLIC_SITE_ORIGIN}/proveedores/${encodeURIComponent(slug)}`
}

/**
 * El perfil público de un proveedor, o por qué no tiene.
 *
 * La URL es `/proveedores/<slug>`, NO `/p/<slug>` como decía la tarjeta de
 * Trello: verificado el 2026-11-03, `autolibre.ai/proveedores/grubi` da 200 y
 * `autolibre.ai/p/grubi` da 404.
 *
 * La web publica sólo los `active` (por eso el mensaje de WhatsApp tampoco
 * linkea a un pausado). Un link a un perfil que da 404 es peor que decir que
 * no hay: la ficha muestra el motivo, nunca un link roto.
 */
export type PublicProfile = { url: string } | { url: null; reason: string }

export function publicProfile(status: string, slug: string | null): PublicProfile {
  if (status !== 'active') {
    return { url: null, reason: status === 'paused' ? 'pausado, la web no lo publica' : 'archivado, la web no lo publica' }
  }
  if (!slug) return { url: null, reason: 'todavía no tiene dirección asignada' }
  return { url: partnerProfileUrl(slug) }
}

/** Sólo los dígitos, si el número YA está en la forma canónica. `null` si no se puede confiar. */
export function canonicalWhatsAppDigits(phone: string): string | null {
  const digits = phone.replace(/\D/g, '')
  return AR_WHATSAPP_PHONE.test(digits) ? digits : null
}

/**
 * El link para escribirle al PARTNER, derivándole un pedido.
 *
 * `partners.whatsapp` es otra columna que `quote_requests.contact_phone`, con
 * otro historial de carga (44 de 46 partners activos lo tienen, formato no
 * verificado) — pero es el mismo criterio: sin la forma canónica, no hay
 * link, y la fila lo dice en vez de arriesgar un mensaje a otra persona.
 */
export function partnerWhatsAppUrl(phone: string, partnerName: string, quoteCode: string): string | null {
  const digits = canonicalWhatsAppDigits(phone)
  if (!digits) return null

  const text = `Hola ${partnerName}, te escribimos de AutoLibre para derivarte un pedido de presupuesto (${quoteCode}). ¿Tenés disponibilidad?`
  return `https://wa.me/${digits}?text=${encodeURIComponent(text)}`
}

/**
 * `partners.modality` es texto libre, no un enum — así que esto es una
 * heurística sobre los valores que hoy existen en la base
 * (`.claude/plans/partners-derivacion.md` §1: "Taller fijo" · "Mixto" ·
 * "A distancia" · "A domicilio" · vacío), no una validación.
 *
 * Un partner "a domicilio" o "a distancia" NO necesita estar cerca del
 * pedido: va él, o resuelve remoto. Ordenarlo por km lo hunde en la lista
 * cuando podría ser la mejor opción — por eso el panel de candidatos los
 * separa en su propio bloque, sin distancia.
 */
export function isRemoteModality(modality: string | null): boolean {
  if (modality == null) return false
  const v = modality.trim().toLowerCase()
  return v === 'a domicilio' || v === 'a distancia'
}

export const APPLICATION_PATCH_KEYS: Record<
  Exclude<keyof EditApplicationInput, 'applicationId'>,
  string
> = {
  businessName: 'business_name',
  email: 'email',
  whatsapp: 'whatsapp',
  address: 'address',
  brandSpecialized: 'brand_specialized',
  contactChannel: 'contact_channel',
  whatsappMessage: 'whatsapp_message',
  howFound: 'how_found',
  howFoundOther: 'how_found_other',
  serviceOther: 'service_other',
  nextStep: 'next_step',
  agreementType: 'agreement_type',
  agreementDetail: 'agreement_detail',
  internalNotes: 'internal_notes',
  reviewNote: 'review_note',
  followUpDate: 'follow_up_date',
  declaredServices: 'declared_services',
  declaredBrands: 'declared_brands',
  declaredFuelTypes: 'declared_fuel_types',
  vehicleTypes: 'vehicle_types',
}
