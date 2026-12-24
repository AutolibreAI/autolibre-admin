import { z } from 'zod'

/**
 * Consultas que llegan de la web (`public.inquiries`): Financiación (`FN-n`) y
 * Seguros (`SG-n`), con una sola numeración para las dos. Las escribe el
 * backend; el panel sólo las lee. → `.claude/rules/leads.md`
 *
 * No tienen estado de seguimiento: no se inventa uno acá.
 *
 * ⚠ CUIT y sexo NO están en los tipos del listado, a propósito: son sensibles y
 * viajan sólo por `getFinancingInquirySensitiveFn`, cuando alguien los pide.
 */

export const INQUIRY_CODE_PREFIX = { financing: 'FN-', insurance: 'SG-' } as const
export type InquiryKind = keyof typeof INQUIRY_CODE_PREFIX

export const inquiryCode = (kind: InquiryKind, n: number): string => `${INQUIRY_CODE_PREFIX[kind]}${n}`

interface InquiryBase {
  id: string
  publicNumber: number
  createdAt: string
  contactName: string
  contactPhone: string
  contactEmail: string | null
}

export interface FinancingInquiry extends InquiryBase {
  /** En pesos. `null` = no lo dijo. */
  amount: number | null
  reason: string | null
}

export interface InsuranceInquiry extends InquiryBase {
  age: number | null
  postalCode: string | null
  plate: string | null
  coverage: string | null
}

export type InquiriesResult<T> = { available: false } | { available: true; rows: Array<T> }

export interface FinancingInquirySensitive {
  cuit: string | null
  sex: string | null
}

export const inquiryIdSchema = z.object({ id: z.uuid() })

// Espejos de los enums del backend. Un valor nuevo sale crudo, nunca en blanco.
export const FINANCING_REASON_LABELS: Record<string, string> = {
  mechanical_repair: 'Reparación mecánica',
  body_paint: 'Chapa y pintura',
  service: 'Service',
  tires: 'Neumáticos',
  battery_parts: 'Batería o repuestos',
  registration_tax: 'Patente',
  fines: 'Multas',
  vtv: 'VTV',
  transfer: 'Transferencia',
  insurance: 'Seguro',
  cng: 'GNC',
  other: 'Otro',
}

export const INSURANCE_COVERAGE_LABELS: Record<string, string> = {
  rc: 'Responsabilidad civil',
  terceros_completo: 'Terceros completo',
  todo_riesgo: 'Todo riesgo',
  advice: 'Quiere que lo asesoren',
}

export const SEX_LABELS: Record<string, string> = { female: 'Femenino', male: 'Masculino', x: 'X' }

export const inquiryLabel = (labels: Record<string, string>, v: string | null): string =>
  v === null ? '—' : (labels[v] ?? v)
