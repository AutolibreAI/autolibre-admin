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
      { line: 2, userId: U1, email: null, title: 'Hola', body: 'Cuerpo', target: null },
      { line: 3, userId: null, email: 'b@x.com', title: 'x'.repeat(26), body: 'Cuerpo', target: null },
      { line: 4, userId: U1, email: null, title: 'Otra', body: 'y'.repeat(91), target: null },
      { line: 5, userId: 'no-es-uuid', email: null, title: 'A', body: 'B', target: null },
      { line: 6, userId: null, email: 'nadie@x.com', title: 'A', body: 'B', target: 'cualquiera' },
      { line: 7, userId: U2, email: null, title: 'A', body: 'B', target: null },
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
  assert.equal(B.batchItemsFromPreview(rows).length, 1)
})

test('batchTargetFromRows: un solo objetivo por lote', () => {
  assert.deepEqual(B.batchTargetFromRows([{ ok: true, target: 'fines_claim' }, { ok: true, target: null }]), { target: 'fines_claim', conflict: false })
  assert.equal(B.batchTargetFromRows([{ ok: true, target: 'fines_claim' }, { ok: true, target: 'vehicle' }]).conflict, true)
})

test('enqueueCsvBatchSchema rechaza personas repetidas y textos largos', () => {
  const base = { batchId: U1, label: 'Multas', targetAction: null }
  assert.ok(B.enqueueCsvBatchSchema.safeParse({ ...base, items: [{ userId: U1, title: 'a', body: 'b' }] }).success)
  assert.ok(!B.enqueueCsvBatchSchema.safeParse({ ...base, items: [{ userId: U1, title: 'a', body: 'b' }, { userId: U1, title: 'c', body: 'd' }] }).success)
  assert.ok(!B.enqueueCsvBatchSchema.safeParse({ ...base, items: [{ userId: U1, title: 'x'.repeat(26), body: 'b' }] }).success)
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
