#!/usr/bin/env node
/**
 * Importación de UNA sola vez: los envíos que se marcaron en el prototipo de
 * seguimiento (24/11, ~63 personas, en localStorage) pasan a
 * `ops.quote_followup_send` (041), la misma tabla que usa «Marcar enviado» de
 * `/leads/pedidos/seguimiento`.
 *
 * El JSON lo tiene Nicolás FUERA del repo (trae teléfonos). Nunca se copia acá:
 * `envios-prototipo*.json` está en `.gitignore`.
 *
 * Qué hace, por persona del archivo (teléfono + `at` en ms):
 *   - normaliza el teléfono igual que la pantalla (`toWhatsAppAR`);
 *   - busca sus pedidos desde el 1/9/26 creados ANTES de `at` (los que estaban
 *     en el mensaje; uno posterior queda pendiente y la pantalla lo marca
 *     «Pedido nuevo»);
 *   - inserta una fila por pedido con `sent_at = at` y `sent_by` = el usuario
 *     de `--actor-email`. Si el pedido ya tenía envío, NO se toca (conserva el
 *     suyo). Cada alta deja su entrada en `ops.action_log`, como el SP.
 *
 * No pasa por `ops.set_quote_followup_sent` porque ese SP pone `now()` como
 * fecha, y lo que se importa es la fecha real del prototipo.
 *
 * Uso (por default es un ensayo: no escribe nada):
 *   node --env-file-if-exists=.env scripts/import-followup-prototype.mjs <ruta.json> --actor-email <mail>
 *   ... --apply                     escribe (en una base local)
 *   ... --apply --allow-production  escribe en una base remota (producción)
 *
 * Formatos de JSON aceptados (el prototipo guardaba un mapa por teléfono):
 *   { "<tel>": { "at": 1732460000000 }, ... }   ·   { "<tel>": 1732460000000 }
 *   [ { "key"|"tel"|"phone": "<tel>", "at": 1732460000000 }, ... ]
 *
 * La salida NO imprime teléfonos: sólo conteos.
 */
import fs from 'node:fs'
import pg from 'pg'
import { toWhatsAppAR } from '../src/lib/whatsapp-ar.ts'

const SINCE = '2026-09-01'

const args = process.argv.slice(2)
const file = args.find((a) => !a.startsWith('--') && args[args.indexOf(a) - 1] !== '--actor-email')
const actorEmail = args[args.indexOf('--actor-email') + 1]
const apply = args.includes('--apply')
const allowProd = args.includes('--allow-production')

if (!file || !args.includes('--actor-email') || !actorEmail) {
  console.error('Uso: import-followup-prototype.mjs <ruta.json> --actor-email <mail> [--apply] [--allow-production]')
  process.exit(1)
}

const url = process.env.POSTGRES_DATABASE_URL
if (!url) {
  console.error('Falta POSTGRES_DATABASE_URL')
  process.exit(1)
}
const host = new URL(url).hostname
const local = host === 'localhost' || host === '127.0.0.1' || host === '::1'
if (apply && !local && !allowProd) {
  console.error(`La base es remota (${host}). Para escribir ahí hace falta --allow-production, a sabiendas.`)
  process.exit(1)
}
if (apply && new URL(url).port === '25061') {
  console.error('Estás por el pooler (:25061). Usá el puerto directo :25060 para escribir.')
  process.exit(1)
}

// ── El archivo ──────────────────────────────────────────────────────────────
const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
const entries = Array.isArray(raw)
  ? raw.map((e) => ({ tel: e.key ?? e.tel ?? e.phone, at: e.at }))
  : Object.entries(raw).map(([tel, v]) => ({ tel, at: typeof v === 'number' ? v : v?.at }))

const sends = new Map() // clave normalizada → at (ms), el más viejo si se repite
let badPhone = 0
let badAt = 0
for (const e of entries) {
  const wa = toWhatsAppAR(String(e.tel ?? ''))
  if (!wa.ok) {
    badPhone++
    continue
  }
  const at = Number(e.at)
  if (!Number.isFinite(at) || at <= 0) {
    badAt++
    continue
  }
  const prev = sends.get(wa.digits)
  sends.set(wa.digits, prev === undefined ? at : Math.min(prev, at))
}

// ── La base ─────────────────────────────────────────────────────────────────
const clean = new URL(url)
for (const k of ['sslmode', 'sslrootcert', 'sslcert', 'sslkey']) clean.searchParams.delete(k)
const caRaw = process.env.POSTGRES_CA_CERT?.trim()
const ssl = local
  ? undefined
  : caRaw
    ? { ca: caRaw.includes('BEGIN CERTIFICATE') ? caRaw.replace(/\\n/g, '\n') : Buffer.from(caRaw, 'base64').toString('utf8'), rejectUnauthorized: true }
    : { rejectUnauthorized: true }
const client = new pg.Client({ connectionString: clean.toString(), ssl })
await client.connect()

try {
  const t = await client.query(`select to_regclass('ops.quote_followup_send') is not null as ok`)
  if (!t.rows[0].ok) throw new Error('Falta la migración 041 en esta base.')

  const actor = await client.query(`select id from users where lower(email) = lower($1) and role = 'admin' limit 1`, [actorEmail])
  if (!actor.rows[0]) throw new Error('No hay un admin con ese email en esta base.')
  const actorId = actor.rows[0].id

  const orders = await client.query(
    `select qr.id, extract(epoch from qr.created_at) * 1000 as created_ms,
            coalesce(nullif(btrim(qr.contact_phone), ''), u.phone) as tel,
            exists (select 1 from ops.quote_followup_send fs where fs.quote_request_id = qr.id) as already
       from quote_requests qr left join users u on u.id = qr.user_id
      where qr.created_at >= $1::date`,
    [SINCE],
  )

  const toInsert = [] // { id, at }
  let already = 0
  let personsMatched = 0
  const byKey = new Map()
  for (const o of orders.rows) {
    if (!o.tel) continue
    const wa = toWhatsAppAR(o.tel)
    if (!wa.ok) continue
    const list = byKey.get(wa.digits) ?? []
    list.push(o)
    byKey.set(wa.digits, list)
  }
  for (const [key, at] of sends) {
    const list = (byKey.get(key) ?? []).filter((o) => Number(o.created_ms) <= at)
    if (list.length) personsMatched++
    for (const o of list) {
      if (o.already) already++
      else toInsert.push({ id: o.id, at })
    }
  }

  console.log(`Personas en el archivo: ${entries.length}`)
  console.log(`  teléfono no normalizable: ${badPhone} · sin fecha válida: ${badAt}`)
  console.log(`Personas con pedidos en la base: ${personsMatched} de ${sends.size}`)
  console.log(`Pedidos a marcar: ${toInsert.length} · ya tenían envío (no se tocan): ${already}`)

  if (!apply) {
    console.log('\nEnsayo: no se escribió nada. Agregá --apply para escribir.')
  } else {
    await client.query('begin')
    let n = 0
    for (const r of toInsert) {
      const ins = await client.query(
        `insert into ops.quote_followup_send (quote_request_id, sent_at, sent_by)
         values ($1, to_timestamp($2::double precision / 1000), $3)
         on conflict (quote_request_id) do nothing`,
        [r.id, r.at, actorId],
      )
      if (ins.rowCount) {
        n++
        await client.query(
          `select ops.log_action($1, 'quote_followup.sent', 'public.quote_requests', $2, NULL,
                                 jsonb_build_object('sent', true, 'source', 'prototype_import'), NULL)`,
          [actorId, r.id],
        )
      }
    }
    await client.query('commit')
    console.log(`\nListo: ${n} pedidos marcados como enviados.`)
  }
} catch (e) {
  await client.query('rollback').catch(() => {})
  console.error(e instanceof Error ? e.message : e)
  process.exitCode = 1
} finally {
  await client.end()
}
