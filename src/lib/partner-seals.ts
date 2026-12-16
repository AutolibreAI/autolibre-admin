import { z } from 'zod'

/**
 * Sellos de partners — `public.seals`, `seal_codes` y `partner_seals`,
 * migración 0178 del backend. Hoy hay uno: «Equipado por Autodiagnóstico»
 * (AUT-149), con códigos de un solo uso (`ADX-XXXX-XXXX`) que el aliado reparte
 * impresos.
 *
 * Lee por SQL (`~/server/partner-seals.repo`), genera SÓLO por HTTP
 * (`POST /admin/seal-codes`, `~/server/backend`). El backend no tiene cómo
 * otorgar o quitar un sello a mano, crear sellos ni anular códigos: la UI no lo
 * ofrece.
 *
 * Un código es al portador: no va a un log ni a un mensaje de error. A
 * diferencia del código para reclamar un taller, la base lo guarda en claro y
 * se puede volver a ver en la lista. → `.claude/rules/partner-seals.md`
 *
 * Client-safe y sin imports de `~/`: lo prueba `node --test` directo.
 */

/** Sin la 0178 en la base: la pantalla y la ficha lo dicen. */
export const PARTNER_SEALS_UNAVAILABLE = 'PARTNER_SEALS_UNAVAILABLE'
/**
 * No se sabe si la tanda se creó (timeout, conexión cortada, 2xx ilegible).
 * El POST no es idempotente: repetirlo a ciegas puede duplicar la tanda.
 */
export const SEAL_CODES_UNCERTAIN = 'SEAL_CODES_UNCERTAIN'

// ── Estado de un código ─────────────────────────────────────────────────────

/** Derivado en SQL (`SEAL_CODE_STATE_SQL` del repo); no hay columna. */
export const SEAL_CODE_STATES = ['free', 'reserved', 'redeemed', 'consumed'] as const
export type SealCodeState = (typeof SEAL_CODE_STATES)[number]

export const SEAL_CODE_STATE_LABELS: Record<SealCodeState, string> = {
  free: 'Libre',
  reserved: 'Reservado, espera aprobación',
  redeemed: 'Canjeado',
  consumed: 'Consumido (solicitud descartada)',
}

export const SEAL_CODE_FILTERS = ['all', ...SEAL_CODE_STATES] as const
export type SealCodeFilter = (typeof SEAL_CODE_FILTERS)[number]

export const SEAL_CODE_FILTER_LABELS: Record<SealCodeFilter, string> = {
  all: 'Todos',
  free: 'Libres',
  reserved: 'Reservados',
  redeemed: 'Canjeados',
  consumed: 'Consumidos',
}

// ── Cómo llegó el sello al taller ───────────────────────────────────────────

/**
 * `registration`: cargó el código al registrarse y se canjeó al aprobar la
 * solicitud. `profile`: lo canjeó desde el perfil. `admin`: sin código
 * (`partner_seals.source = 'admin'`; hoy el backend no tiene cómo hacerlo).
 */
export type SealOrigin = 'registration' | 'profile' | 'admin'

export const SEAL_ORIGIN_LABELS: Record<SealOrigin, string> = {
  registration: 'Código cargado al registrarse',
  profile: 'Código canjeado desde el perfil',
  admin: 'Otorgado por el equipo',
}

/** Un origen que el panel no conoce se muestra crudo. */
export const sealOriginLabel = (origin: string): string =>
  (SEAL_ORIGIN_LABELS as Record<string, string>)[origin] ?? origin

// ── Lo que viaja ────────────────────────────────────────────────────────────

export interface Seal {
  id: string
  slug: string
  name: string
}

/** Todos los códigos del sello, SIN los filtros. `free + reserved + redeemed + consumed = total`. */
export interface SealSummary {
  total: number
  free: number
  reserved: number
  redeemed: number
  consumed: number
  partners: number
}

export interface SealCodeRow {
  id: string
  code: string
  state: SealCodeState
  createdAt: string
  /** `null` = el admin que lo generó se borró (FK `ON DELETE SET NULL`). */
  createdByEmail: string | null
  applicationId: string | null
  applicationName: string | null
  reservedAt: string | null
  partnerId: string | null
  partnerName: string | null
  redeemedAt: string | null
  /** Sólo con `redeemedAt`. */
  origin: 'registration' | 'profile' | null
  /** Con origen `registration` es SIEMPRE null (lo canjea la aprobación): no es "usuario borrado". */
  redeemedByEmail: string | null
}

export interface SealedPartner {
  partnerId: string
  partnerName: string
  grantedAt: string
  origin: string
}

export interface PartnerSeal {
  sealId: string
  name: string
  grantedAt: string
  origin: string
  code: string | null
}

/** Filas en pantalla. El CSV no tiene tope: se pide por tandas. */
export const SEAL_CODES_PAGE_LIMIT = 500
export const SEAL_CODES_EXPORT_CHUNK = 2000

export type SealsOverview =
  | { available: false }
  | { available: true; seal: null }
  | {
      available: true
      seal: Seal
      seals: Array<Seal>
      summary: SealSummary
      codes: Array<SealCodeRow>
      /** Cuántos códigos pasan el filtro, aunque en pantalla entren menos. */
      matched: number
      partners: Array<SealedPartner>
    }

export type PartnerSealsResult = { available: false } | { available: true; seals: Array<PartnerSeal> }

// ── Schemas ─────────────────────────────────────────────────────────────────

const sealSlugSchema = z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/)

/** Calificados por dominio (`notifications.md`); `q` es string en todas las rutas. */
export const sealSearchSchema = z.object({
  sealSlug: sealSlugSchema.optional().catch(undefined),
  sealCodeStatus: z.enum(SEAL_CODE_FILTERS).optional().catch(undefined),
  q: z.string().trim().max(60).optional().catch(undefined),
})
export type SealSearch = z.infer<typeof sealSearchSchema>

export const exportSealCodesSchema = z.object({
  sealSlug: sealSlugSchema,
  sealCodeStatus: z.enum(SEAL_CODE_FILTERS).optional(),
  q: z.string().trim().max(60).optional(),
  /** Último código de la tanda anterior. */
  after: z.string().max(20).optional(),
})

export const partnerSealsSchema = z.object({ partnerId: z.uuid() })

export const MAX_SEAL_CODES_PER_BATCH = 1000

export const sealQuantitySchema = z
  .number()
  .int('Tiene que ser un número entero.')
  .min(1, 'Como mínimo, 1 código.')
  .max(MAX_SEAL_CODES_PER_BATCH, `Como máximo, ${MAX_SEAL_CODES_PER_BATCH} códigos por tanda.`)

/** `strictObject`: el backend rechaza con 400 cualquier campo de más. */
export const generateSealCodesSchema = z.strictObject({ sealSlug: sealSlugSchema, quantity: sealQuantitySchema })
export type GenerateSealCodesInput = z.infer<typeof generateSealCodesSchema>

/** Lo tipeado → cantidad. Sólo dígitos: `1.5`, `1,5` y `1e3` no son una cantidad. */
export function parseSealQuantity(raw: string): { ok: true; quantity: number } | { ok: false; error: string } {
  const text = raw.trim()
  if (text === '') return { ok: false, error: 'Escribí cuántos códigos querés generar.' }
  if (!/^\d+$/.test(text)) return { ok: false, error: 'Tiene que ser un número entero.' }
  const parsed = sealQuantitySchema.safeParse(Number(text))
  return parsed.success
    ? { ok: true, quantity: parsed.data }
    : { ok: false, error: parsed.error.issues[0]?.message ?? 'Cantidad inválida.' }
}

/** Mismo formato que el CHECK de `seal_codes.code`. */
export const SEAL_CODE_PATTERN = /^[A-Z]{3}-[2-9A-HJKMNP-TV-Z]{4}-[2-9A-HJKMNP-TV-Z]{4}$/

/** El 201 del backend: los códigos van a la imprenta, así que se validan. */
export const generatedSealCodesSchema = z.object({
  seal: z.object({ slug: z.string(), name: z.string() }),
  codes: z.array(z.string().regex(SEAL_CODE_PATTERN)).min(1),
})
export type GeneratedSealCodes = z.infer<typeof generatedSealCodesSchema>

// ── Búsqueda ────────────────────────────────────────────────────────────────

/** Igual que `SealCode.normalize` del backend: sin guiones ni espacios, en mayúsculas. */
export const normalizeSealCodeSearch = (raw: string | undefined): string =>
  (raw ?? '').replace(/[\s-]/g, '').toUpperCase()

// ── CSV ─────────────────────────────────────────────────────────────────────

type Cell = string | null

export const GENERATED_CSV_HEADER = ['Código', 'Sello']
export const generatedCsvRows = (result: GeneratedSealCodes): Array<Array<Cell>> =>
  result.codes.map((code) => [code, result.seal.name])

export const SEAL_CODES_CSV_HEADER = [
  'Código',
  'Estado',
  'Generado',
  'Generado por',
  'Solicitud',
  'Reservado',
  'Taller',
  'Canjeado',
  'Cómo se canjeó',
  'Canjeado por',
]

export const sealCodesCsvRows = (
  rows: ReadonlyArray<SealCodeRow>,
  formatDateTime: (iso: string) => string,
): Array<Array<Cell>> =>
  rows.map((r) => [
    r.code,
    SEAL_CODE_STATE_LABELS[r.state],
    formatDateTime(r.createdAt),
    r.createdByEmail ?? 'admin borrado',
    r.applicationName,
    r.reservedAt ? formatDateTime(r.reservedAt) : null,
    r.partnerName,
    r.redeemedAt ? formatDateTime(r.redeemedAt) : null,
    r.origin ? SEAL_ORIGIN_LABELS[r.origin] : null,
    redeemedByLabel(r),
  ])

/** Quién lo canjeó. Por el registro no hay persona: lo canjea la aprobación. */
export function redeemedByLabel(r: Pick<SealCodeRow, 'origin' | 'redeemedByEmail'>): string | null {
  if (r.origin !== 'profile') return null
  return r.redeemedByEmail ?? 'usuario borrado'
}

/** Más nuevos primero, desempate por código: el orden de la lista en pantalla. */
export function compareSealCodes(
  a: Pick<SealCodeRow, 'createdAt' | 'code'>,
  b: Pick<SealCodeRow, 'createdAt' | 'code'>,
): number {
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? 1 : -1
  return a.code < b.code ? -1 : a.code > b.code ? 1 : 0
}

// ── Errores ─────────────────────────────────────────────────────────────────

export interface SealCodesError {
  /** `true` = la tanda PUEDE haberse creado: no se reintenta sin mirar la lista. */
  uncertain: boolean
  message: string
}

/**
 * Sólo es "seguro que no se creó" lo que se reconoce como rechazo previo. TODO
 * lo demás (5xx, timeout, conexión cortada, un error desconocido) es incierto:
 * el 500 del backend puede dejar códigos ya insertados.
 */
export function readableSealCodesError(cause: unknown): SealCodesError {
  const raw = cause instanceof Error ? cause.message : String(cause)
  const rejected = (message: string): SealCodesError => ({ uncertain: false, message })

  if (raw === PARTNER_SEALS_UNAVAILABLE)
    return rejected('Falta desplegar la migración 0178 del backend (sellos) en esta base.')
  if (raw === 'BACKEND_UNAUTHENTICATED' || raw === 'UNAUTHENTICATED')
    return rejected('Tu sesión expiró o el backend no la aceptó. Cerrá sesión y volvé a entrar.')
  if (raw === 'BACKEND_FORBIDDEN') return rejected('Tu usuario no es admin en el backend.')
  if (raw === 'FORBIDDEN') return rejected('Tu rol no tiene permiso para esta acción.')
  if (raw.startsWith('BACKEND_UNREACHABLE:')) {
    const url = raw.slice('BACKEND_UNREACHABLE:'.length)
    return rejected(
      `El panel no llega al backend en ${url}: no se generó nada. En producción es la variable AUTOLIBRE_BACKEND_URL de Vercel; en desarrollo, el backend tiene que estar corriendo ahí.`,
    )
  }
  if (raw.startsWith('BACKEND_NOT_FOUND:')) {
    // Nest contesta "Cannot POST …" cuando la RUTA no existe.
    if (raw.includes('Cannot POST'))
      return rejected('El backend al que le habla el panel no tiene `/admin/seal-codes` todavía: falta desplegarlo.')
    return rejected('El backend no encuentra este sello. Recargá la pantalla.')
  }
  if (raw.startsWith('BACKEND_BAD_REQUEST:'))
    return rejected(`El backend rechazó el pedido: «${raw.split(':').slice(2).join(':')}».`)
  const status = /^BACKEND_ERROR:(4\d\d):([\s\S]*)$/.exec(raw)
  if (status) return rejected(`El backend respondió ${status[1]}: ${status[2]}`)
  if (raw.includes('AUTOLIBRE_BACKEND_URL')) return rejected('Falta configurar AUTOLIBRE_BACKEND_URL.')

  return {
    uncertain: true,
    message:
      'No sabemos si la tanda se creó: el backend falló o no contestó a tiempo. Pueden haberse generado todos los códigos, una parte o ninguno.',
  }
}
