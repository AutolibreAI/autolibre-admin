import '@tanstack/react-start/server-only'

import { sql, sqlOne } from './db'
import type {
  FinancingInquiry,
  FinancingInquirySensitive,
  InquiriesResult,
  InsuranceInquiry,
} from '~/lib/inquiries'

/**
 * `public.inquiries`, sólo lectura. El CUIT y el sexo se nombran en UNA sola
 * consulta (`getFinancingInquirySensitive`): los listados no los traen.
 */

async function inquiriesAvailable(): Promise<boolean> {
  const row = await sqlOne<{ ok: boolean }>(`select to_regclass('public.inquiries') is not null as ok`)
  return row?.ok === true
}

interface BaseRow {
  id: string
  public_number: number | string
  created_at: Date | string
  contact_name: string
  contact_phone: string
  contact_email: string | null
}

const BASE = `id, public_number, created_at, contact_name, contact_phone, nullif(btrim(contact_email), '') as contact_email`

const mapBase = (r: BaseRow) => ({
  id: r.id,
  publicNumber: Number(r.public_number),
  createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
  contactName: r.contact_name,
  contactPhone: r.contact_phone,
  contactEmail: r.contact_email,
})

export async function listFinancingInquiries(): Promise<InquiriesResult<FinancingInquiry>> {
  if (!(await inquiriesAvailable())) return { available: false }
  const rows = await sql<BaseRow & { amount: number | null; reason: string | null }>(
    `select ${BASE}, financing_amount as amount, financing_reason::text as reason
       from inquiries where kind::text = 'financing'
      order by created_at desc, public_number desc limit 500`,
  )
  return {
    available: true,
    rows: rows.map((r) => ({ ...mapBase(r), amount: r.amount === null ? null : Number(r.amount), reason: r.reason })),
  }
}

export async function listInsuranceInquiries(): Promise<InquiriesResult<InsuranceInquiry>> {
  if (!(await inquiriesAvailable())) return { available: false }
  const rows = await sql<
    BaseRow & { age: number | null; postal_code: string | null; plate: string | null; coverage: string | null }
  >(
    `select ${BASE}, insurance_age as age, insurance_postal_code as postal_code, insurance_plate as plate,
            insurance_coverage::text as coverage
       from inquiries where kind::text = 'insurance'
      order by created_at desc, public_number desc limit 500`,
  )
  return {
    available: true,
    rows: rows.map((r) => ({
      ...mapBase(r),
      age: r.age === null ? null : Number(r.age),
      postalCode: r.postal_code,
      plate: r.plate,
      coverage: r.coverage,
    })),
  }
}

export async function getFinancingInquirySensitive(id: string): Promise<FinancingInquirySensitive | null> {
  if (!(await inquiriesAvailable())) return null
  const row = await sqlOne<{ cuit: string | null; sex: string | null }>(
    `select financing_cuit as cuit, financing_sex::text as sex
       from inquiries where id = $1 and kind::text = 'financing'`,
    [id],
  )
  return row ? { cuit: row.cuit, sex: row.sex } : null
}
