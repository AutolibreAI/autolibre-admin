/**
 * ¿Qué tipo de vehículo es el del pedido, y lo atiende este taller?
 *
 * Tarjeta «Partners: ver las respuestas del onboarding en el perfil + filtrar
 * el matcheo por tipo de vehículo» (caso AL-1257: una S10 propuesta a un taller
 * que no recibe camionetas). Es un AVISO para el operador: no excluye a nadie
 * del despacho (el filtro del matcheo es del backend).
 *
 * - Lo que declaró el taller: `partner_applications.vehicle_types` (texto del
 *   formulario: «Autos», «SUVs», «Pickups», «Motos»). Sin solicitud o vacío =
 *   «sin confirmar».
 * - El del pedido: el catálogo sólo distingue auto/moto
 *   (`vehicle_catalogs.vehicle_type`). Pickup y SUV se ADIVINAN por una lista
 *   corta de modelos, editable acá abajo, y el aviso lo dice («Posible…»).
 *
 * Sin imports a propósito: lo corren los tests con `node --test`.
 */

export const VEHICLE_KINDS = ['autos', 'suvs', 'pickups', 'motos'] as const
export type VehicleKind = (typeof VEHICLE_KINDS)[number]

export const VEHICLE_KIND_LABELS: Record<VehicleKind, string> = {
  autos: 'Autos',
  suvs: 'SUVs',
  pickups: 'Pickups',
  motos: 'Motos',
}

/**
 * Modelos que se tratan como pickup. Una sola lista, fácil de editar: se busca
 * como palabra entera en «marca modelo versión».
 */
export const PICKUP_MODELS: ReadonlyArray<string> = [
  'hilux',
  'amarok',
  'ranger',
  's10',
  's-10',
  'frontier',
  'toro',
  'strada',
  'saveiro',
  'montana',
  'oroch',
  'alaskan',
  'l200',
  'triton',
  'maverick',
  'np300',
  'd-max',
  'dmax',
  'tacoma',
  'tundra',
  'f-100',
  'f100',
  'f-150',
  'f150',
  'ram',
  'navara',
  'bt-50',
  'gladiator',
  'poer',
]

/** Modelos que se tratan como SUV. Misma regla que las pickups. */
export const SUV_MODELS: ReadonlyArray<string> = [
  'ecosport',
  'kuga',
  'territory',
  'bronco',
  'tracker',
  'trailblazer',
  'equinox',
  'duster',
  'captur',
  'koleos',
  'kardian',
  'renegade',
  'compass',
  'commander',
  'cherokee',
  // Con la marca: «2008» solo sería un año.
  'peugeot 2008',
  'peugeot 3008',
  'peugeot 5008',
  'c4 cactus',
  'c3 aircross',
  'aircross',
  'taos',
  't-cross',
  'tcross',
  'tiguan',
  'nivus',
  'sw4',
  'rav4',
  'corolla cross',
  'creta',
  'tucson',
  'santa fe',
  'sportage',
  'seltos',
  'sorento',
  'hr-v',
  'hrv',
  'cr-v',
  'crv',
  'kicks',
  'x-trail',
  'pulse',
  'fastback',
  'outlander',
  'pajero',
  'grand vitara',
  'vitara',
]

/** Lo declarado por el taller, a las cuatro clases. Un texto desconocido se ignora. */
export function normalizeDeclaredKinds(declared: ReadonlyArray<string> | null | undefined): Array<VehicleKind> {
  const out = new Set<VehicleKind>()
  for (const raw of declared ?? []) {
    const t = raw.toLowerCase()
    if (t.includes('moto')) out.add('motos')
    else if (t.includes('pick') || t.includes('camioneta')) out.add('pickups')
    else if (t.includes('suv')) out.add('suvs')
    else if (t.includes('auto')) out.add('autos')
  }
  return VEHICLE_KINDS.filter((k) => out.has(k))
}

function matchesAny(text: string, list: ReadonlyArray<string>): boolean {
  const t = ` ${text.toLowerCase().replace(/[^a-z0-9áéíóúñ\- ]+/g, ' ').replace(/\s+/g, ' ')} `
  return list.some((m) => t.includes(` ${m} `))
}

export interface RequestVehicleBody {
  kind: VehicleKind
  /** `true` = deducido por la lista de modelos, no por el catálogo. */
  guessed: boolean
}

/**
 * El tipo del vehículo del pedido. `catalogType` es `vehicle_catalogs.vehicle_type`
 * (`car` | `motorcycle`), `null` si no hay catálogo; `label` es lo que se sabe
 * del auto (catálogo o texto escrito). `null` = no hay con qué saberlo.
 */
export function inferVehicleBody(catalogType: string | null, label: string | null): RequestVehicleBody | null {
  if (catalogType === 'motorcycle') return { kind: 'motos', guessed: false }
  const text = label?.trim() ?? ''
  if (!catalogType && !text) return null
  if (text && matchesAny(text, PICKUP_MODELS)) return { kind: 'pickups', guessed: true }
  if (text && matchesAny(text, SUV_MODELS)) return { kind: 'suvs', guessed: true }
  if (catalogType === 'car') return { kind: 'autos', guessed: false }
  // Sólo texto escrito y no está en ninguna lista: no se adivina «auto».
  return null
}

export interface VehicleTypeCheck {
  /** `strong` = moto vs. no moto; `warn` = posible pickup/SUV o auto no declarado. */
  tone: 'ok' | 'warn' | 'strong' | 'unknown'
  text: string | null
}

export function vehicleTypeCheck(declared: ReadonlyArray<VehicleKind> | null, body: RequestVehicleBody | null): VehicleTypeCheck {
  if (!declared || declared.length === 0) return { tone: 'unknown', text: 'Tipo de vehículo sin confirmar' }
  if (!body) return { tone: 'ok', text: null }
  const has = (k: VehicleKind) => declared.includes(k)
  if (body.kind === 'motos') return has('motos') ? { tone: 'ok', text: null } : { tone: 'strong', text: 'Es una moto: este taller no declaró Motos' }
  if (declared.every((k) => k === 'motos')) return { tone: 'strong', text: 'Este taller sólo declaró Motos' }
  if (has(body.kind)) return { tone: 'ok', text: null }
  const what = VEHICLE_KIND_LABELS[body.kind]
  const name = body.kind === 'pickups' ? 'pickup' : body.kind === 'suvs' ? 'SUV' : 'auto'
  return { tone: 'warn', text: body.guessed ? `Posible ${name}: este taller no declaró ${what}` : `Este taller no declaró ${what}` }
}
