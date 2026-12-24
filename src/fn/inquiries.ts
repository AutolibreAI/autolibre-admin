import { createServerFn } from '@tanstack/react-start'
import {
  inquiryIdSchema,
  type FinancingInquiry,
  type FinancingInquirySensitive,
  type InquiriesResult,
  type InsuranceInquiry,
} from '~/lib/inquiries'
import { getFinancingInquirySensitive, listFinancingInquiries, listInsuranceInquiries } from '~/server/inquiries.repo'
import { adminMiddleware } from './middleware'

/**
 * Consultas de la web — el borde RPC, sólo lectura. Traen nombre, teléfono y
 * mail de personas que ni siquiera tienen cuenta: `adminMiddleware` en todas.
 */
export const listFinancingInquiriesFn = createServerFn({ method: 'GET' })
  .middleware([adminMiddleware])
  .handler(async (): Promise<InquiriesResult<FinancingInquiry>> => listFinancingInquiries())

export const listInsuranceInquiriesFn = createServerFn({ method: 'GET' })
  .middleware([adminMiddleware])
  .handler(async (): Promise<InquiriesResult<InsuranceInquiry>> => listInsuranceInquiries())

/** CUIT y sexo de UNA consulta, recién cuando alguien los pide. POST: que no queden en ninguna caché. */
export const getFinancingInquirySensitiveFn = createServerFn({ method: 'POST' })
  .middleware([adminMiddleware])
  .validator(inquiryIdSchema)
  .handler(async ({ data }): Promise<FinancingInquirySensitive | null> => getFinancingInquirySensitive(data.id))
