// node --test tests/   (Node 24 corre TypeScript sin compilar)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'

const hooks = `
export async function resolve(specifier, context, next) {
  if (specifier.startsWith('~/')) {
    return next(new URL('../src/' + specifier.slice(2) + '.ts', ${JSON.stringify(import.meta.url)}).href, context)
  }
  return next(specifier, context)
}`
register(`data:text/javascript,${encodeURIComponent(hooks)}`)

const B = await import('../src/lib/notification-batch.ts')

const U1 = '11111111-1111-4111-8111-111111111111'
const U2 = '22222222-2222-4222-8222-222222222222'
const NO_EXTRAS = { link: null, sendDate: null, sendTime: null }

test('parseBatchCsv: encabezados en castellano, con ; y con email', () => {
  const { rows, missing } = B.parseBatchCsv(`user_id;Título;Cuerpo;Objetivo\n${U1};Tus multas;Tenés $10.000;fines_claim\n`)
  assert.deepEqual(missing, [])
  assert.equal(rows.length, 1)
  assert.equal(rows[0]!.title, 'Tus multas')
  assert.equal(rows[0]!.target, 'fines_claim')
  const byEmail = B.parseBatchCsv('email,titulo,cuerpo\nAna@Mail.com,Hola,Chau\n')
  assert.equal(byEmail.rows[0]!.email, 'ana@mail.com')
  assert.deepEqual(B.parseBatchCsv('nombre,texto\nx,y\n').missing, ['user_id o email', 'titulo'])
})

test('previewBatchRows: largos, usuario, repetidos y dispositivo', () => {
  const users = {
    byId: new Map([
      [U1, { id: U1, email: 'a@x.com', name: 'Ana', pushTokens: 1 }],
      [U2, { id: U2, email: 'b@x.com', name: null, pushTokens: 0 }],
    ]),
    byEmail: new Map([['b@x.com', { id: U2, email: 'b@x.com', name: null, pushTokens: 0 }]]),
  }
  const rows = B.previewBatchRows(
    [
      { line: 2, userId: U1, email: null, title: 'Hola', body: 'Cuerpo', target: null, ...NO_EXTRAS },
      { line: 3, userId: null, email: 'b@x.com', title: 'x'.repeat(26), body: 'Cuerpo', target: null, ...NO_EXTRAS },
      { line: 4, userId: U1, email: null, title: 'Otra', body: 'y'.repeat(91), target: null, ...NO_EXTRAS },
      { line: 5, userId: 'no-es-uuid', email: null, title: 'A', body: 'B', target: null, ...NO_EXTRAS },
      { line: 6, userId: null, email: 'nadie@x.com', title: 'A', body: 'B', target: 'cualquiera', ...NO_EXTRAS },
      { line: 7, userId: U2, email: null, title: 'A', body: 'B', target: null, ...NO_EXTRAS },
    ],
    users,
  )
  assert.equal(rows[0]!.ok, true)
  assert.equal(rows[0]!.hasToken, true)
  assert.deepEqual(rows[1]!.issues, ['title_too_long'])
  assert.deepEqual(rows[2]!.issues, ['body_too_long', 'duplicate'])
  assert.deepEqual(rows[3]!.issues, ['invalid_user_id'])
  assert.deepEqual(rows[4]!.issues, ['user_not_found', 'invalid_target'])
  assert.equal(rows[5]!.ok, false) // U2 ya vino en la línea 3
  assert.equal(B.groupBatches(rows, () => U1)[0]!.items.length, 1)
})

test('batchTargetFromRows: un solo objetivo por lote', () => {
  assert.deepEqual(B.batchTargetFromRows([{ ok: true, target: 'fines_claim' }, { ok: true, target: null }]), { target: 'fines_claim', conflict: false })
  assert.equal(B.batchTargetFromRows([{ ok: true, target: 'fines_claim' }, { ok: true, target: 'vehicle' }]).conflict, true)
})

test('brevoRows: sólo los que tienen mail', () => {
  const r = B.brevoRows([{ name: 'Ana', email: 'a@x.com', title: 'T', body: 'C', ref: 'AB123CD' }, { name: null, email: null, title: 'T', body: 'C' }])
  assert.equal(r.rows.length, 1)
  assert.deepEqual(r.header, ['nombre', 'email', 'titulo', 'cuerpo', 'referencia'])
})

// ── Fecha, hora y link por fila (AUT-202) ───────────────────────────────────

const LINK = 'https://wa.me/5491100000000?text=Hola%2C%20quiero%20cotizar%20%C3%A1&x=A+b'

test('parseBatchCsv: el encabezado del piloto trae fecha, hora y link; lo de más se ignora', () => {
  const { rows, missing } = B.parseBatchCsv(
    `fecha_envio,hora,user_id,titulo,cuerpo,objetivo,patente,segmento,aviso\n29/12/2026,10:00,${U1},Hola,Chau,"${LINK}",AA000AA,demo,1\n`,
  )
  assert.deepEqual(missing, [])
  assert.deepEqual(rows, [
    { line: 2, userId: U1, email: null, title: 'Hola', body: 'Chau', target: null, link: LINK, sendDate: '29/12/2026', sendTime: '10:00' },
  ])
})

test('parseBatchCsv: objetivo es link sólo si empieza con http:// o https://; también vale la columna link', () => {
  const objetivo = (value: string) => B.parseBatchCsv(`user_id,titulo,cuerpo,objetivo\n${U1},a,b,${value}\n`).rows[0]!
  assert.deepEqual([objetivo('fines_claim').target, objetivo('fines_claim').link], ['fines_claim', null])
  assert.deepEqual([objetivo('http://wa.me/1').target, objetivo('http://wa.me/1').link], [null, 'http://wa.me/1'])
  assert.deepEqual([objetivo('cualquiera').target, objetivo('cualquiera').link], ['cualquiera', null])

  const both = B.parseBatchCsv(`user_id,titulo,cuerpo,objetivo,link\n${U1},a,b,fines_claim,${LINK}\n`).rows[0]!
  assert.deepEqual([both.target, both.link], ['fines_claim', LINK])
  const plain = B.parseBatchCsv(`user_id,titulo,cuerpo\n${U1},a,b\n`).rows[0]!
  assert.deepEqual([plain.link, plain.sendDate, plain.sendTime], [null, null, null])
})

test('parseSendAt: DD/MM/AAAA y HH:MM a hora de pared, las dos o ninguna', () => {
  assert.deepEqual(B.parseSendAt('29/12/2026', '10:00'), { ok: true, sendAt: '2026-12-29 10:00' })
  assert.deepEqual(B.parseSendAt('29/02/2028', '23:59'), { ok: true, sendAt: '2028-02-29 23:59' })
  assert.deepEqual(B.parseSendAt(null, null), { ok: true, sendAt: null })
  for (const [date, time] of [
    ['31/02/2027', '10:00'], ['29/02/2027', '10:00'], ['00/01/2027', '10:00'], ['01/13/2027', '10:00'], ['2026-12-29', '10:00'], ['1/1/2027', '10:00'],
    ['29/12/2026', '25:00'], ['29/12/2026', '10:60'], ['29/12/2026', '9:00'], ['29/12/2026', null], [null, '10:00'],
  ] as const)
    assert.deepEqual(B.parseSendAt(date, time), { ok: false }, `${date} ${time}`)
})

test('isBatchLink: sólo https://wa.me/ con algo, hasta 500 y sin espacios', () => {
  assert.equal(B.isBatchLink(LINK), true)
  assert.equal(B.isBatchLink('https://wa.me/' + '1'.repeat(486)), true)
  for (const bad of [
    '', 'http://wa.me/1', 'https://wa.me', 'https://wa.me/', 'https://wa.me.evil.com/1', 'https://wa.me@evil.com/1',
    'https://evil.com/wa.me/1', 'whatsapp://send', 'https://wa.me/1?text=a b', 'https://wa.me/1\n', 'https://wa.me/' + '1'.repeat(487),
  ])
    assert.equal(B.isBatchLink(bad), false, bad)
})

const USERS = {
  byId: new Map([
    [U1, { id: U1, email: 'a@x.com', name: 'Ana', pushTokens: 1 }],
    [U2, { id: U2, email: 'b@x.com', name: null, pushTokens: 0 }],
  ]),
  byEmail: new Map(),
}
// 09:59:30 en Buenos Aires.
const NOW = new Date('2026-12-29T12:59:30Z')
const row = (line: number, over: Record<string, unknown> = {}) => ({
  line, userId: U1, email: null, title: 'Hola', body: 'Chau', target: null, ...NO_EXTRAS, ...over,
})
const at = (sendDate: string | null, sendTime: string | null) => ({ sendDate, sendTime })

test('previewBatchRows: link, fecha inválida y fecha pasada', () => {
  const rows = B.previewBatchRows(
    [
      row(2, { link: LINK, ...at('29/12/2026', '10:00') }),
      row(3, { link: 'https://evil.com/wa.me/1' }),
      row(4, at('31/02/2027', '10:00')),
      row(5, at('30/12/2026', null)),
      row(6, at('29/12/2026', '09:59')),
      row(7, at('28/12/2026', '23:00')),
    ],
    USERS,
    NOW,
  )
  assert.deepEqual(rows.map((r) => r.issues), [
    [], ['invalid_link'], ['invalid_send_at'], ['invalid_send_at'], ['send_at_in_past'], ['send_at_in_past'],
  ])
  assert.deepEqual([rows[0]!.ok, rows[0]!.sendAt, rows[0]!.link], [true, '2026-12-29 10:00', LINK])
})

test('previewBatchRows: repetido es la misma persona en el mismo instante', () => {
  const rows = B.previewBatchRows(
    [row(2, at('30/12/2026', '10:00')), row(3, at('06/01/2027', '10:00')), row(4, at('30/12/2026', '10:00')), row(5), row(6)],
    USERS,
    NOW,
  )
  assert.deepEqual(rows.map((r) => r.issues), [[], [], ['duplicate'], [], ['duplicate']])
})

test('groupBatches: un lote por instante, en orden, con ids propios y sólo filas sin problemas', () => {
  const rows = B.previewBatchRows(
    [
      row(2, at('06/01/2027', '10:00')),
      row(3, { link: LINK, ...at('30/12/2026', '10:00') }),
      row(4, { userId: U2, ...at('30/12/2026', '10:00') }),
      row(5, at('31/02/2027', '10:00')),
      row(6, { userId: U2 }),
    ],
    USERS,
    NOW,
  )
  let n = 0
  assert.deepEqual(B.groupBatches(rows, () => `id-${++n}`), [
    { batchId: 'id-1', sendAt: null, items: [{ userId: U2, title: 'Hola', body: 'Chau', refs: [], link: null }] },
    {
      batchId: 'id-2',
      sendAt: '2026-12-30 10:00',
      items: [
        { userId: U1, title: 'Hola', body: 'Chau', refs: [], link: LINK },
        { userId: U2, title: 'Hola', body: 'Chau', refs: [], link: null },
      ],
    },
    { batchId: 'id-3', sendAt: '2027-01-06 10:00', items: [{ userId: U1, title: 'Hola', body: 'Chau', refs: [], link: null }] },
  ])
})

test('enqueueCsvBatchesSchema: una persona por lote, un lote por instante, link y fecha válidos', () => {
  const item = { userId: U1, title: 'a', body: 'b', link: LINK }
  const b1 = { batchId: U1, sendAt: '2026-12-30 10:00', items: [item] }
  const b2 = { batchId: U2, sendAt: null, items: [item] }
  const ok = (batches: Array<unknown>) => B.enqueueCsvBatchesSchema.safeParse({ label: 'Piloto', targetAction: null, batches }).success

  const parsed = B.enqueueCsvBatchesSchema.parse({ label: 'Piloto', targetAction: null, batches: [b1, b2] })
  assert.equal(parsed.batches[0]!.items[0]!.link, LINK)
  assert.equal(ok([]), false)
  assert.equal(ok([{ ...b1, items: [item, item] }]), false)
  assert.equal(ok([b1, { ...b2, batchId: U1 }]), false)
  assert.equal(ok([b1, { ...b2, sendAt: b1.sendAt }]), false)
  assert.equal(ok([{ ...b1, sendAt: '2027-02-31 10:00' }]), false)
  assert.equal(ok([{ ...b1, sendAt: '2026-12-30T10:00:00Z' }]), false)
  assert.equal(ok([{ ...b1, items: [{ ...item, link: 'https://evil.com' }] }]), false)
  assert.equal(ok([{ ...b1, items: [{ ...item, title: 'x'.repeat(26) }] }]), false)

  const many = (from: number) =>
    Array.from({ length: 5_001 }, (_, i) => ({ ...item, userId: `00000000-0000-4000-8000-${String(from + i).padStart(12, '0')}` }))
  assert.equal(ok([{ ...b1, items: many(0) }, { ...b2, items: many(6_000) }]), false)
})

test('scheduleSummary: cuántos push, en cuántas fechas, desde y hasta; null si nada va programado', () => {
  const item = { userId: U1, title: 'a', body: 'b', refs: [], link: null }
  const batch = (sendAt: string | null, n: number) => ({ batchId: U1, sendAt, items: Array.from({ length: n }, () => item) })
  assert.equal(B.scheduleSummary([batch(null, 3)]), null)
  assert.deepEqual(
    B.scheduleSummary([batch(null, 3), batch('2026-12-29 10:00', 2), batch('2026-12-29 18:30', 1), batch('2027-02-26 10:00', 4)]),
    { pushes: 7, dates: 2, from: '29/12/2026 10:00', to: '26/02/2027 10:00' },
  )
})

test('textos: cada problema de fila tiene el suyo, y los errores nuevos del SP', () => {
  assert.ok(Object.values(B.BATCH_ROW_ISSUE_LABELS).every((l) => typeof l === 'string' && l !== ''))
  assert.equal(B.readableBatchError(new Error(`ALREADY_SCHEDULED: ${U1}`)), 'Este archivo tiene envíos que ya están programados: no se cargó nada.')
  assert.equal(B.readableBatchError(new Error('SEND_AT_IN_PAST: 2020-01-01 10:00:00')), 'Hay una fecha que ya pasó: no se cargó nada.')
  assert.equal(B.readableBatchError(new Error(`INVALID_BATCH_LINK: ${U1}`)), 'Link inválido: tiene que ser https://wa.me/…')
})

test('un CSV como el del piloto (inventado): 110 filas, 24 fechas, varias por persona', () => {
  const people = Array.from({ length: 40 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`)
  const lines = Array.from({ length: 110 }, (_, i) => {
    const day = new Date(Date.UTC(2026, 11, 30 + (i % 24))).toISOString().slice(0, 10).split('-').reverse().join('/')
    return `${day},10:00,${people[i % 40]},Título ${i},"Cuerpo, con coma ${i}",${LINK},AA000AA,demo,${i % 3}`
  })
  const csv = ['fecha_envio,hora,user_id,titulo,cuerpo,objetivo,patente,segmento,aviso', ...lines].join('\r\n')
  const byId = new Map(people.map((id, i) => [id, { id, email: null, name: null, pushTokens: i % 4 === 0 ? 0 : 1 }]))
  const rows = B.previewBatchRows(B.parseBatchCsv(csv).rows, { byId, byEmail: new Map() }, NOW)
  assert.deepEqual([rows.length, rows.filter((r) => r.ok).length], [110, 110])
  assert.deepEqual(B.batchTargetFromRows(rows), { target: null, conflict: false })

  const batches = B.groupBatches(rows, () => crypto.randomUUID())
  assert.equal(batches.length, 24)
  assert.deepEqual(B.scheduleSummary(batches), { pushes: 110, dates: 24, from: '30/12/2026 10:00', to: '22/01/2027 10:00' })
  assert.ok(B.enqueueCsvBatchesSchema.safeParse({ label: 'Demo', targetAction: null, batches }).success)
})
