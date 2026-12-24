// node --test tests/   (Node 24 corre TypeScript sin compilar)
//
// El repo con `./db` reemplazado: lo que importa acá es que una carga entera vaya
// en UNA transacción. El SP lo prueba migrations/058_….test.sql contra Postgres.
import { beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'

const fakeDb = `
const db = globalThis.__fakeDb
export const sql = (text, params) => db.query('pool', text, params)
export const sqlOne = async (text, params) => (await db.query('pool', text, params))[0] ?? null
export const withTransaction = async (fn) => {
  db.log.push('BEGIN')
  try {
    const out = await fn({ query: async (text, params) => ({ rows: await db.query('tx', text, params) }) })
    db.log.push('COMMIT')
    return out
  } catch (cause) {
    db.log.push('ROLLBACK')
    throw cause
  }
}`
const hooks = `
export async function resolve(specifier, context, next) {
  if (specifier === '@tanstack/react-start/server-only') return { url: 'data:text/javascript,', shortCircuit: true }
  if (specifier === './db') return { url: ${JSON.stringify(`data:text/javascript,${encodeURIComponent(fakeDb)}`)}, shortCircuit: true }
  if (specifier.startsWith('~/')) {
    return next(new URL('../src/' + specifier.slice(2) + '.ts', ${JSON.stringify(import.meta.url)}).href, context)
  }
  return next(specifier, context)
}`
register(`data:text/javascript,${encodeURIComponent(hooks)}`)

interface Call { via: string; params: Array<unknown> }
const db = {
  log: [] as Array<string>,
  calls: [] as Array<Call>,
  results: [] as Array<Record<string, unknown> | Error>,
  list: [] as Array<Record<string, unknown>>,
  async query(via: string, text: string, params: Array<unknown> = []) {
    if (text.includes('to_regclass')) return [{ ok: true }]
    if (text.includes('from ops.notification_batch b')) return db.list
    db.calls.push({ via, params })
    const next = db.results.shift()
    if (next instanceof Error) throw next
    return [{ v: next }]
  },
}
;(globalThis as Record<string, unknown>).__fakeDb = db

const R = await import('../src/server/notification-batch.repo.ts')

const ACTOR = '99999999-9999-4999-8999-999999999999'
const LINK = 'https://wa.me/5491100000000?text=Hola%2C%20%C3%A1&x=A+b'
const item = (link: string | null) => ({ userId: 'u1', title: 'Hola', body: 'Chau', refs: [], link })
const INPUT = {
  label: 'Piloto',
  targetAction: null,
  batches: [
    { batchId: 'b1', sendAt: null, items: [item(null)] },
    { batchId: 'b2', sendAt: '2026-12-30 10:00', items: [item(LINK)] },
  ],
}

beforeEach(() => {
  db.log.length = 0
  db.calls.length = 0
  db.results.length = 0
})

test('enqueueCsvBatches: todos los lotes en una transacción, con la hora y el link sin tocar', async () => {
  db.results.push({ created: true, queued: 1, no_token: 1 }, { created: true, queued: 3, no_token: 0 })
  const result = await R.enqueueCsvBatches(INPUT, ACTOR)

  assert.deepEqual(db.log, ['BEGIN', 'COMMIT'])
  assert.deepEqual(db.calls.map((c) => c.via), ['tx', 'tx'])
  assert.deepEqual(db.calls.map((c) => [c.params[0], c.params[1], c.params[2], c.params[5], c.params[6]]), [
    ['b1', 'csv', 'Piloto', ACTOR, null],
    ['b2', 'csv', 'Piloto', ACTOR, '2026-12-30 10:00'],
  ])
  assert.deepEqual(JSON.parse(db.calls[0]!.params[4] as string), [{ user_id: 'u1', title: 'Hola', body: 'Chau', refs: [], link_url: null }])
  assert.equal(JSON.parse(db.calls[1]!.params[4] as string)[0].link_url, LINK)
  assert.deepEqual(result, { batches: 2, created: true, queued: 4, noToken: 1 })
})

test('enqueueCsvBatches: si un lote falla no entra ninguno y sale el código del SP', async () => {
  db.results.push({ created: true, queued: 1, no_token: 0 }, new Error('ALREADY_SCHEDULED: u1'))
  await assert.rejects(R.enqueueCsvBatches(INPUT, ACTOR), /ALREADY_SCHEDULED/)
  assert.deepEqual(db.log, ['BEGIN', 'ROLLBACK'])
})

test('enqueueCsvBatches: reintento de la misma vista previa, nada nuevo', async () => {
  db.results.push({ created: false, queued: 1, no_token: 0 }, { created: false, queued: 1, no_token: 0 })
  assert.equal((await R.enqueueCsvBatches(INPUT, ACTOR)).created, false)
})

test('enqueueNotificationBatch (Sin Fotomultas): un lote que sale ahora, sin link', async () => {
  db.results.push({ created: true, queued: 1, no_token: 0 })
  const result = await R.enqueueNotificationBatch(
    { batchId: 'b1', source: 'sinfotomultas', label: 'SFM', targetAction: 'fines_claim', items: [{ userId: 'u1', title: 'a', body: 'b', refs: ['AA000AA'] }] },
    ACTOR,
  )
  assert.equal(db.calls[0]!.params[6], null)
  assert.deepEqual(JSON.parse(db.calls[0]!.params[4] as string), [{ user_id: 'u1', title: 'a', body: 'b', refs: ['AA000AA'], link_url: null }])
  assert.deepEqual(result, { batchId: 'b1', created: true, queued: 1, noToken: 0 })
})

test('listNotificationBatches: cada lote dice para cuándo está programado', async () => {
  const lote = { id: 'b1', source: 'csv', label: 'Piloto', target_action: null, created_at: new Date('2026-12-28T15:00:00Z'), created_by: null }
  db.list = [{ ...lote, scheduled_at: new Date('2026-12-30T13:00:00Z') }, { ...lote, id: 'b2', scheduled_at: null }]
  const { batches } = await R.listNotificationBatches()
  assert.deepEqual(batches.map((b) => b.scheduledAt), ['2026-12-30T13:00:00.000Z', null])
})
