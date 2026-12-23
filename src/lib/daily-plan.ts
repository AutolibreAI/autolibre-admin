import { z } from 'zod'
import { toWhatsAppAR } from '~/lib/whatsapp-ar'
import { directContactPartnerNames, dueMilestone, type QuoteDirectContact } from '~/lib/quote-direct-contact'

/**
 * Pedidos › «Plan del día» (2026-12-09): el plan diario de pedidos armado como
 * TAREAS, que hasta acá llegaba por mail desde una tarea programada.
 *
 * Todo lo que decide qué tarea hay es PURO y vive acá (`buildDailyPlan`), con
 * reglas fijas sobre los hechos que trae el repo (`DailyPlanOrderFacts`). El
 * repo no decide nada: lee. Así las reglas se prueban sin base
 * (`tests/daily-plan.test.ts`).
 *
 * Estado de cada tarea: Pendiente → En curso → Hecho (el toque rota). Se guarda
 * por DÍA en `ops.daily_plan_task` (migración 048, mismo mecanismo que
 * «Marcar enviado» de la 041: quién y cuándo, lo ve todo el equipo). Sin fila =
 * pendiente. Mañana el plan arranca de cero: las reglas vuelven a generar lo que
 * siga faltando.
 */

export const DAILY_PLAN_TASK_STATES = ['pending', 'in_progress', 'done'] as const
export type DailyPlanTaskState = (typeof DAILY_PLAN_TASK_STATES)[number]
export const DAILY_PLAN_TASK_STATE_LABELS: Record<DailyPlanTaskState, string> = {
  pending: 'Pendiente',
  in_progress: 'En curso',
  done: 'Hecho',
}
export function nextTaskState(s: DailyPlanTaskState): DailyPlanTaskState {
  return s === 'pending' ? 'in_progress' : s === 'in_progress' ? 'done' : 'pending'
}

/** Radio de «mandarlo a más talleres de la red»: el mismo del despacho. */
export const DAILY_PLAN_NETWORK_RADIUS_KM = 5
/** «Pedidos de más de N días sin cerrar». */
export const DAILY_PLAN_STALE_DAYS = 14
/** Con esta cantidad de propuestas o más, sin elección, se le pregunta al cliente. */
export const DAILY_PLAN_ASK_CHOICE_AT = 3
/** Score de la IA por debajo del cual el rubro se marca «probablemente mal clasificado». */
export const DAILY_PLAN_DOUBTFUL_SCORE = 0.5

export interface DailyPlanOutreach {
  partnerId: string
  partnerName: string | null
  partnerWhatsapp: string | null
  status: string
  templateSentAt: string | null
  respondedAt: string | null
  failureReason: string | null
}

export interface DailyPlanOrderFacts {
  id: string
  publicNumber: number
  createdAt: string
  ageDays: number
  /** marca, modelo y año (catálogo del pedido → del vehículo → texto de la persona). */
  vehicle: string | null
  locality: string | null
  needs: string
  plate: string | null
  /** `asap | this_week | date`; `null` = no lo dijo (o la base sin la 0143). */
  timing: string | null
  preferredDate: string | null
  partsSupply: string | null
  /** `true` si la base no tiene las columnas de la 0143: no se pide plazo/repuestos. */
  timingKnown: boolean
  contactName: string | null
  contactPhone: string | null
  activeProposals: number
  /** partners con una propuesta ACTIVA en el pedido. */
  proposalPartnerIds: Array<string>
  hasSelection: boolean
  outreach: Array<DailyPlanOutreach>
  /** Activos a ≤ 5 km que cubren algún servicio del pedido y NO fueron despachados. `null` = sin ubicación o sin servicios. */
  nearbyNotDispatched: number | null
  /** El mejor score de la IA, si el operador no corrigió los servicios. `null` = sin IA o corregido. */
  aiTopScore: number | null
  aiServices: string | null
  /** Contacto directo (054): no hubo despacho; se le pregunta si contrató a los 3, 7 y 14 días del contacto. */
  directContact?: QuoteDirectContact | null
}

export type DailyPlanTaskKind =
  | 'client_info'
  | 'nudge_partners'
  | 'load_proposal'
  | 'more_network'
  | 'new_partners'
  | 'misclassified'
  | 'failed_send'
  | 'ask_choice'
  | 'stale'
  | 'duplicate_phone'
  | 'direct_followup'

export const DAILY_PLAN_TASK_LABELS: Record<DailyPlanTaskKind, string> = {
  client_info: 'Escribirle al cliente',
  nudge_partners: 'Insistir a los talleres sin respuesta',
  load_proposal: 'Cargar la propuesta pendiente',
  more_network: 'Mandarlo a más talleres de la red',
  new_partners: 'Buscar talleres nuevos',
  misclassified: 'Revisar el rubro (probablemente mal clasificado)',
  failed_send: 'Envío de WhatsApp fallido a un taller',
  ask_choice: 'Preguntarle al cliente cuál elige',
  stale: 'Más de 14 días sin cerrar',
  duplicate_phone: 'Talleres con el mismo número',
  direct_followup: 'Preguntarle si contrató (contacto directo)',
}

export interface DailyPlanContact {
  label: string
  /** `wa.me` armado; `null` si el número no se pudo normalizar. */
  url: string | null
}

export interface DailyPlanTask {
  /** Clave estable dentro del día: `<pedido>:<tipo>` o `partner-phone:<dígitos>`. */
  key: string
  kind: DailyPlanTaskKind
  text: string
  contacts: Array<DailyPlanContact>
}

export interface DailyPlanOrder {
  facts: DailyPlanOrderFacts
  /** Todos los despachados rechazaron, o no hay a quién mandarlo. */
  noNetwork: boolean
  tasks: Array<DailyPlanTask>
}

export interface DuplicatePartnerPhone {
  digits: string
  partners: Array<{ id: string; name: string }>
}

export interface DailyPlan {
  /** Contactos directos con un hito de seguimiento (3, 7 o 14 días) vencido. */
  directContacts: Array<DailyPlanOrder>
  noProposals: Array<DailyPlanOrder>
  fewProposals: Array<DailyPlanOrder>
  admin: Array<DailyPlanOrder>
  /** Las tareas de admin que no son de un pedido (talleres con el mismo número). */
  adminLoose: Array<DailyPlanTask>
}

const NO_RESPONSE = new Set(['approved', 'template_sent'])
const RESPONDED_YES = new Set(['interested', 'details_sent'])

function waUrl(phone: string | null, text: string): string | null {
  if (!phone) return null
  const r = toWhatsAppAR(phone)
  return r.ok ? `https://wa.me/${r.digits}?text=${encodeURIComponent(text)}` : null
}

const code = (n: number) => `AL-${n}`

/** Qué datos le faltan al pedido para que un taller pueda cotizar. */
export function missingClientInfo(f: DailyPlanOrderFacts): Array<string> {
  const out: Array<string> = []
  if (!f.plate) out.push('patente')
  if (f.timingKnown && f.timing === null) out.push('para cuándo')
  if (f.timingKnown && f.partsSupply === null) out.push('repuestos')
  return out
}

/**
 * «Sin red»: no hay a quién mandárselo. O se despachó y TODOS rechazaron (o
 * vencieron/fallaron sin un sí), o no se despachó y no hay candidatos cerca.
 */
export function isNoNetwork(f: DailyPlanOrderFacts): boolean {
  if (f.activeProposals > 0) return false
  const live = f.outreach.filter((o) => o.status !== 'cancelled')
  if (live.length > 0) {
    const anyAlive = live.some((o) => NO_RESPONSE.has(o.status) || RESPONDED_YES.has(o.status))
    return !anyAlive && (f.nearbyNotDispatched ?? 0) === 0
  }
  return f.nearbyNotDispatched === 0
}

export function orderTasks(f: DailyPlanOrderFacts): Array<DailyPlanTask> {
  const tasks: Array<DailyPlanTask> = []
  const c = code(f.publicNumber)
  const missing = missingClientInfo(f)
  const clientContact: DailyPlanContact = {
    label: f.contactName ?? 'Cliente',
    url: waUrl(
      f.contactPhone,
      `Hola${f.contactName ? ` ${f.contactName}` : ''}, te escribimos de AutoLibre por tu pedido ${c}.`,
    ),
  }

  if (missing.length > 0) {
    tasks.push({
      key: `${f.id}:client_info`,
      kind: 'client_info',
      text: `Falta: ${missing.join(', ')}.`,
      contacts: [clientContact],
    })
  }

  const pending = f.outreach.filter((o) => NO_RESPONSE.has(o.status) && o.templateSentAt !== null)
  if (pending.length > 0 && f.activeProposals < DAILY_PLAN_ASK_CHOICE_AT) {
    tasks.push({
      key: `${f.id}:nudge_partners`,
      kind: 'nudge_partners',
      text: `${pending.length} ${pending.length === 1 ? 'taller' : 'talleres'} sin responder: ${pending
        .map((o) => o.partnerName ?? 'taller borrado')
        .join(', ')}.`,
      contacts: pending.map((o) => ({
        label: o.partnerName ?? 'Taller',
        url: waUrl(o.partnerWhatsapp, `Hola, te escribimos de AutoLibre por el pedido ${c}. ¿Lo pudiste ver?`),
      })),
    })
  }

  const proposalSet = new Set(f.proposalPartnerIds.map((id) => id.toLowerCase()))
  const toLoad = f.outreach.filter((o) => RESPONDED_YES.has(o.status) && !proposalSet.has(o.partnerId.toLowerCase()))
  if (toLoad.length > 0) {
    tasks.push({
      key: `${f.id}:load_proposal`,
      kind: 'load_proposal',
      text: `Dijo que sí y falta su propuesta: ${toLoad.map((o) => o.partnerName ?? 'taller borrado').join(', ')}.`,
      contacts: toLoad.map((o) => ({
        label: o.partnerName ?? 'Taller',
        url: waUrl(o.partnerWhatsapp, `Hola, te escribimos de AutoLibre por el pedido ${c}. ¿Nos pasás el presupuesto?`),
      })),
    })
  }

  if (f.activeProposals < DAILY_PLAN_ASK_CHOICE_AT && (f.nearbyNotDispatched ?? 0) > 0) {
    tasks.push({
      key: `${f.id}:more_network`,
      kind: 'more_network',
      text: `${f.nearbyNotDispatched} ${f.nearbyNotDispatched === 1 ? 'taller' : 'talleres'} de la red a menos de ${DAILY_PLAN_NETWORK_RADIUS_KM} km sin despachar.`,
      contacts: [],
    })
  }

  if (isNoNetwork(f)) {
    tasks.push({
      key: `${f.id}:new_partners`,
      kind: 'new_partners',
      text:
        f.nearbyNotDispatched === null
          ? 'No hay a quién mandarlo (el pedido no tiene ubicación o servicios para buscar candidatos).'
          : 'No hay talleres de la red que lo tomen: salir a buscar talleres nuevos para este rubro y zona.',
      contacts: [],
    })
  }
  return tasks
}

/** Las tareas de «Admin y limpieza» que cuelgan de un pedido. */
export function adminTasks(f: DailyPlanOrderFacts): Array<DailyPlanTask> {
  const tasks: Array<DailyPlanTask> = []
  const c = code(f.publicNumber)
  if (f.aiTopScore !== null && f.aiTopScore < DAILY_PLAN_DOUBTFUL_SCORE) {
    tasks.push({
      key: `${f.id}:misclassified`,
      kind: 'misclassified',
      text: `La IA lo clasificó con poca seguridad (${f.aiServices ?? 'sin servicio'}) y nadie lo corrigió.`,
      contacts: [],
    })
  }
  const failed = f.outreach.filter((o) => o.status === 'failed')
  if (failed.length > 0) {
    tasks.push({
      key: `${f.id}:failed_send`,
      kind: 'failed_send',
      text: `No le llegó el WhatsApp a: ${failed
        .map((o) => `${o.partnerName ?? 'taller borrado'}${o.failureReason ? ` (${o.failureReason})` : ''}`)
        .join(', ')}.`,
      contacts: [],
    })
  }
  if (f.activeProposals >= DAILY_PLAN_ASK_CHOICE_AT && !f.hasSelection) {
    tasks.push({
      key: `${f.id}:ask_choice`,
      kind: 'ask_choice',
      text: `Tiene ${f.activeProposals} propuestas y no eligió ninguna.`,
      contacts: [
        {
          label: f.contactName ?? 'Cliente',
          url: waUrl(f.contactPhone, `Hola, te escribimos de AutoLibre por tu pedido ${c}. ¿Pudiste ver las propuestas?`),
        },
      ],
    })
  }
  if (f.ageDays > DAILY_PLAN_STALE_DAYS) {
    tasks.push({
      key: `${f.id}:stale`,
      kind: 'stale',
      text: `Lleva ${f.ageDays} días abierto: cerrarlo o cargar el resultado.`,
      contacts: [],
    })
  }
  return tasks
}

/**
 * Contacto directo: una sola tarea, la del hito vigente. La clave lleva el hito,
 * así el «hecho» del día 3 no tapa el del día 7. `null` antes del día 3.
 */
export function directFollowupTask(f: DailyPlanOrderFacts, today: string): DailyPlanTask | null {
  const dc = f.directContact
  if (!dc) return null
  const m = dueMilestone(dc.contactedOn, today)
  if (m === null) return null
  const names = directContactPartnerNames(dc)
  return {
    key: `${f.id}:direct_followup:${m}`,
    kind: 'direct_followup',
    text: `Día ${m} del contacto: preguntarle si contrató a ${names || 'el taller'}.`,
    contacts: [
      {
        label: f.contactName ?? 'Cliente',
        url: waUrl(
          f.contactPhone,
          `Hola${f.contactName ? ` ${f.contactName}` : ''}, te escribimos de AutoLibre por tu pedido ${code(f.publicNumber)}. ¿Pudiste hacerlo con ${names || 'el taller'}?`,
        ),
      },
    ],
  }
}

export function buildDailyPlan(
  orders: ReadonlyArray<DailyPlanOrderFacts>,
  duplicatePhones: ReadonlyArray<DuplicatePartnerPhone>,
  /** `YYYY-MM-DD` de Buenos Aires: decide los hitos del contacto directo. */
  today?: string,
): DailyPlan {
  const directContacts: Array<DailyPlanOrder> = []
  const noProposals: Array<DailyPlanOrder> = []
  const fewProposals: Array<DailyPlanOrder> = []
  const admin: Array<DailyPlanOrder> = []
  for (const f of orders) {
    // Contacto directo: no hubo despacho ni propuestas; lo único que hay que
    // hacer es preguntarle si contrató, en su hito. Ni «Sin propuestas» ni admin.
    if (f.directContact) {
      const t = today ? directFollowupTask(f, today) : null
      if (t) directContacts.push({ facts: f, noNetwork: false, tasks: [t] })
      continue
    }
    // Con taller elegido ya no se buscan talleres ni propuestas.
    if (f.activeProposals < DAILY_PLAN_ASK_CHOICE_AT && !f.hasSelection) {
      const tasks = orderTasks(f)
      const entry = { facts: f, noNetwork: isNoNetwork(f), tasks }
      if (f.activeProposals === 0) noProposals.push(entry)
      else fewProposals.push(entry)
    }
    const at = adminTasks(f)
    if (at.length > 0) admin.push({ facts: f, noNetwork: false, tasks: at })
  }
  // «Sin red» en rojo arriba; después el más viejo primero (lo que más esperó).
  noProposals.sort((a, b) => Number(b.noNetwork) - Number(a.noNetwork) || b.facts.ageDays - a.facts.ageDays)
  fewProposals.sort((a, b) => b.facts.ageDays - a.facts.ageDays)
  admin.sort((a, b) => b.facts.ageDays - a.facts.ageDays)
  const adminLoose = duplicatePhones.map((d) => ({
    key: `partner-phone:${d.digits}`,
    kind: 'duplicate_phone' as const,
    text: `${d.partners.map((p) => p.name).join(', ')} comparten el número ${d.digits}.`,
    contacts: [],
  }))
  directContacts.sort((a, b) => b.facts.ageDays - a.facts.ageDays)
  return { directContacts, noProposals, fewProposals, admin, adminLoose }
}

export function allTaskKeys(plan: DailyPlan): Array<string> {
  return [
    ...[...plan.directContacts, ...plan.noProposals, ...plan.fewProposals, ...plan.admin].flatMap((o) =>
      o.tasks.map((t) => t.key),
    ),
    ...plan.adminLoose.map((t) => t.key),
  ]
}

export function progress(keys: ReadonlyArray<string>, states: Readonly<Record<string, DailyPlanTaskState>>) {
  let done = 0
  let inProgress = 0
  for (const k of keys) {
    const s = states[k]
    if (s === 'done') done++
    else if (s === 'in_progress') inProgress++
  }
  return { total: keys.length, done, inProgress }
}

export const setDailyPlanTaskSchema = z.object({
  /** El día del plan (Buenos Aires), `YYYY-MM-DD`. */
  planDay: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  taskKey: z.string().min(1).max(200),
  state: z.enum(DAILY_PLAN_TASK_STATES),
  /** Lo que vio el operador: si cambió mientras tanto, no se pisa. */
  expected: z.enum(DAILY_PLAN_TASK_STATES),
})
export type SetDailyPlanTaskInput = z.infer<typeof setDailyPlanTaskSchema>

export function readableDailyPlanError(cause: unknown): string {
  const msg = cause instanceof Error ? cause.message : String(cause)
  if (msg.includes('DAILY_PLAN_TASK_CHANGED'))
    return 'Otra persona cambió esta tarea mientras tanto. Se recargó con el estado actual.'
  if (msg.includes('DAILY_PLAN_UNAVAILABLE')) return 'Falta aplicar la migración 048 (ops.daily_plan_task).'
  return `No se pudo guardar: ${msg}`
}
