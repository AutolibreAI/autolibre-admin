// Sellos de partners (0178 del backend): reglas puras de `~/lib/partner-seals`.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { toCsv } from '../src/lib/csv.ts'
import {
  GENERATED_CSV_HEADER,
  PARTNER_SEALS_UNAVAILABLE,
  SEAL_CODES_CSV_HEADER,
  SEAL_CODES_UNCERTAIN,
  compareSealCodes,
  generateSealCodesSchema,
  generatedCsvRows,
  generatedSealCodesSchema,
  normalizeSealCodeSearch,
  parseSealQuantity,
  readableSealCodesError,
  redeemedByLabel,
  sealCodesCsvRows,
  sealOriginLabel,
  sealSearchSchema,
  type SealCodeRow,
} from '../src/lib/partner-seals.ts'

const SLUG = 'equipped-by-autodiagnostico'

const row = (over: Partial<SealCodeRow>): SealCodeRow => ({
  id: 'x',
  code: 'ADX-7KQ4-M9P2',
  state: 'free',
  createdAt: '2026-12-16T12:00:00.000Z',
  createdByEmail: 'admin@autolibre.ai',
  applicationId: null,
  applicationName: null,
  reservedAt: null,
  partnerId: null,
  partnerName: null,
  redeemedAt: null,
  origin: null,
  redeemedByEmail: null,
  ...over,
})

test('la búsqueda ignora guiones, espacios y mayúsculas', () => {
  for (const raw of ['ADX-7KQ4-M9P2', 'adx7kq4m9p2', ' adx 7kq4 m9p2 ', 'Adx-7kq4 M9P2'])
    assert.equal(normalizeSealCodeSearch(raw), 'ADX7KQ4M9P2')
  assert.equal(normalizeSealCodeSearch(undefined), '')
  assert.equal(normalizeSealCodeSearch(' - '), '')
})

test('cantidad: 1 y 1000 valen; 0, 1001 y decimales no', () => {
  const ok = (quantity: unknown) => generateSealCodesSchema.safeParse({ sealSlug: SLUG, quantity }).success
  assert.equal(ok(1), true)
  assert.equal(ok(1000), true)
  for (const bad of [0, -1, 1001, 1.5, '10', null, Number.NaN]) assert.equal(ok(bad), false, String(bad))
})

test('un campo de más o un slug inválido no viajan', () => {
  assert.equal(generateSealCodesSchema.safeParse({ sealSlug: SLUG, quantity: 1, adminId: 'x' }).success, false)
  assert.equal(generateSealCodesSchema.safeParse({ sealSlug: 'Con Espacios', quantity: 1 }).success, false)
})

test('lo tipeado: sólo dígitos, con el mismo rango', () => {
  assert.deepEqual(parseSealQuantity(' 200 '), { ok: true, quantity: 200 })
  for (const bad of ['', '0', '1001', '1.5', '1,5', '1e3', '-3', 'diez']) assert.equal(parseSealQuantity(bad).ok, false, bad)
})

test('search params: un valor desconocido cae al default en vez de romper', () => {
  const parsed = sealSearchSchema.parse({ sealSlug: 'NO VALE', sealCodeStatus: 'otro', q: 'adx' })
  assert.deepEqual(
    { slug: parsed.sealSlug, status: parsed.sealCodeStatus, q: parsed.q },
    { slug: undefined, status: undefined, q: 'adx' },
  )
})

test('la respuesta del 201 se valida', () => {
  const seal = { slug: SLUG, name: 'Equipado por Autodiagnóstico' }
  assert.equal(generatedSealCodesSchema.safeParse({ seal, codes: ['ADX-7KQ4-M9P2'] }).success, true)
  // 0, 1, I, L, O y U no existen en el alfabeto.
  assert.equal(generatedSealCodesSchema.safeParse({ seal, codes: ['ADX-7KQ0-M9P2'] }).success, false)
  assert.equal(generatedSealCodesSchema.safeParse({ seal, codes: [] }).success, false)
  assert.equal(generatedSealCodesSchema.safeParse(null).success, false)
})

test('CSV de la tanda nueva', () => {
  const result = { seal: { slug: SLUG, name: 'Equipado; por' }, codes: ['ADX-2222-2222', 'ADX-3333-3333'] }
  assert.equal(
    toCsv(GENERATED_CSV_HEADER, generatedCsvRows(result)),
    '﻿Código;Sello\r\nADX-2222-2222;"Equipado; por"\r\nADX-3333-3333;"Equipado; por"\r\n',
  )
})

test('CSV de la lista: una columna por encabezado y el origen dicho', () => {
  const rows = [
    row({}),
    row({
      state: 'redeemed',
      applicationName: '=Taller',
      reservedAt: 'R',
      partnerName: 'Taller',
      redeemedAt: 'C',
      origin: 'registration',
    }),
    row({ state: 'redeemed', createdByEmail: null, partnerName: 'Otro', redeemedAt: 'C', origin: 'profile' }),
  ]
  const cells = sealCodesCsvRows(rows, (iso) => `f(${iso})`)
  for (const c of cells) assert.equal(c.length, SEAL_CODES_CSV_HEADER.length)
  assert.deepEqual(cells[0]?.slice(0, 4), ['ADX-7KQ4-M9P2', 'Libre', 'f(2026-12-16T12:00:00.000Z)', 'admin@autolibre.ai'])
  assert.deepEqual(cells[1]?.slice(4), ['=Taller', 'f(R)', 'Taller', 'f(C)', 'Código cargado al registrarse', null])
  assert.equal(cells[2]?.[3], 'admin borrado')
  assert.equal(cells[2]?.[9], 'usuario borrado')
  // Un nombre que arranca como fórmula sale neutralizado.
  assert.match(toCsv(SEAL_CODES_CSV_HEADER, cells), /;'=Taller;/)
})

test('canje por el registro: sin persona NO es «usuario borrado»', () => {
  assert.equal(redeemedByLabel({ origin: 'registration', redeemedByEmail: null }), null)
  assert.equal(redeemedByLabel({ origin: 'profile', redeemedByEmail: null }), 'usuario borrado')
  assert.equal(redeemedByLabel({ origin: 'profile', redeemedByEmail: 'a@b.c' }), 'a@b.c')
  assert.equal(redeemedByLabel({ origin: null, redeemedByEmail: null }), null)
})

test('un origen desconocido se muestra crudo', () => {
  assert.equal(sealOriginLabel('admin'), 'Otorgado por el equipo')
  assert.equal(sealOriginLabel('importado'), 'importado')
})

test('orden: más nuevos primero, desempate por código', () => {
  const sorted = [
    { createdAt: '2026-12-01T00:00:00.000Z', code: 'ADX-2222-2222' },
    { createdAt: '2026-12-02T00:00:00.000Z', code: 'ADX-9999-9999' },
    { createdAt: '2026-12-02T00:00:00.000Z', code: 'ADX-3333-3333' },
  ].sort(compareSealCodes)
  assert.deepEqual(
    sorted.map((r) => r.code),
    ['ADX-3333-3333', 'ADX-9999-9999', 'ADX-2222-2222'],
  )
})

test('errores que seguro no crearon nada', () => {
  const cases: Array<[string, RegExp]> = [
    [PARTNER_SEALS_UNAVAILABLE, /0178/],
    ['BACKEND_UNAUTHENTICATED', /sesión/],
    ['BACKEND_FORBIDDEN', /no es admin/],
    ['BACKEND_NOT_FOUND:Seal not found', /no encuentra este sello/],
    ['BACKEND_NOT_FOUND:Cannot POST /api/v1/admin/seal-codes', /falta desplegarlo/],
    ['BACKEND_BAD_REQUEST::quantity must not be greater than 1000; otra: cosa', /greater than 1000; otra: cosa/],
    ['BACKEND_ERROR:429:Too many requests', /429/],
    ['BACKEND_UNREACHABLE:http://localhost:3005/api/v1', /http:\/\/localhost:3005\/api\/v1: no se generó nada/],
  ]
  for (const [raw, expected] of cases) {
    const e = readableSealCodesError(new Error(raw))
    assert.equal(e.uncertain, false, raw)
    assert.match(e.message, expected)
  }
})

test('5xx, timeout, red cortada o un error desconocido: la tanda PUEDE haberse creado', () => {
  for (const raw of [
    SEAL_CODES_UNCERTAIN,
    'BACKEND_ERROR:500:Internal server error',
    'BACKEND_ERROR:502:Generar los códigos falló sin explicación',
    'The operation was aborted due to timeout',
    'Failed to fetch',
    'cualquier otra cosa',
  ]) {
    const e = readableSealCodesError(new Error(raw))
    assert.equal(e.uncertain, true, raw)
    assert.match(e.message, /No sabemos si la tanda se creó/)
  }
})
