import '@tanstack/react-start/server-only'

import type { PoolClient } from 'pg'
import { sql, sqlOne } from './db'
import type { DirectContactInput, QuoteDirectContact } from '~/lib/quote-direct-contact'

/**
 * Pedidos de «contacto directo» (migración 054). → `~/lib/quote-direct-contact`
 *
 * Sólo lectura acá, más la escritura que hace el alta (`createQuoteRequest`,
 * en la misma transacción que el pedido).
 */

let seen = false
export async function directContactAvailable(): Promise<boolean> {
  if (seen) return true
  const row = await sqlOne<{ ok: boolean }>(`select to_regclass('ops.quote_request_direct_contact') is not null as ok`)
  seen = row?.ok === true
  return seen
}

interface Row {
  quote_request_id: string
  contacted_on: string
  partners: Array<{ id: string; name: string | null }> | null
}

const SELECT = `
  select d.quote_request_id, to_char(d.contacted_on, 'YYYY-MM-DD') as contacted_on,
         (select json_agg(json_build_object('id', p.partner_id, 'name', pa.name) order by p.position)
            from ops.quote_request_direct_contact_partner p
            left join partners pa on pa.id = p.partner_id
           where p.quote_request_id = d.quote_request_id) as partners
    from ops.quote_request_direct_contact d`

const toDirectContact = (r: Row): QuoteDirectContact => ({
  contactedOn: r.contacted_on,
  partners: (r.partners ?? []).map((p) => ({ id: p.id, name: p.name ?? 'taller borrado' })),
})

export async function readDirectContact(quoteRequestId: string): Promise<QuoteDirectContact | null> {
  if (!(await directContactAvailable())) return null
  const row = await sqlOne<Row>(`${SELECT} where d.quote_request_id = $1`, [quoteRequestId])
  return row ? toDirectContact(row) : null
}

/** De varios pedidos a la vez (listado, seguimiento, plan del día). */
export async function readDirectContacts(ids: ReadonlyArray<string>): Promise<Map<string, QuoteDirectContact>> {
  const out = new Map<string, QuoteDirectContact>()
  if (ids.length === 0 || !(await directContactAvailable())) return out
  const rows = await sql<Row>(`${SELECT} where d.quote_request_id = any($1::uuid[])`, [ids])
  for (const r of rows) out.set(r.quote_request_id, toDirectContact(r))
  return out
}

/**
 * Lo que el alta hace además del pedido, adentro de su transacción: los
 * talleres (054) y, como el equipo YA le pasó el contacto, contactado y
 * respondido con la cantidad de talleres (SP de la 011). Sin `answered_at` no
 * se podría declarar después «Fue» en nombre de la persona.
 */
export async function saveDirectContactInTx(
  client: PoolClient,
  quoteRequestId: string,
  input: DirectContactInput,
  actorId: string,
): Promise<void> {
  await client.query(
    `select ops.set_quote_request_direct_contact(
       p_quote_request_id => $1, p_partner_ids => $2::uuid[], p_contacted_on => $3::date, p_actor_id => $4)`,
    [quoteRequestId, input.partnerIds, input.contactedOn, actorId],
  )
  await client.query(
    `select ops.mark_quote_request_contacted(p_quote_request_id => $1, p_actor_id => $2, p_note => $3)`,
    [quoteRequestId, actorId, 'Contacto directo: se le pasó el contacto del taller'],
  )
  await client.query(
    `select ops.mark_quote_request_answered(
       p_quote_request_id => $1, p_proposals_count => $2, p_actor_id => $3, p_note => $4)`,
    [quoteRequestId, input.partnerIds.length, actorId, 'Contacto directo'],
  )
}
