// node --test tests/
import { mock, test } from 'node:test'
import assert from 'node:assert/strict'
import { createPoller } from '../src/lib/poller.ts'

/** Deja correr las promesas pendientes (los timers están mockeados). */
const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve()
}

function setup(t: { after: (fn: () => void) => void }) {
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 })
  t.after(() => mock.timers.reset())
  return async (ms: number) => {
    mock.timers.tick(ms)
    await flush()
  }
}

test('corre cada intervalo y `poke` adelanta la vuelta', async (t) => {
  const tick = setup(t)
  let runs = 0
  const p = createPoller({ run: async () => void runs++, intervalMs: () => 10_000 })
  p.start()
  await tick(9_999)
  assert.equal(runs, 0)
  await tick(1)
  assert.equal(runs, 1)
  p.poke()
  await tick(0)
  assert.equal(runs, 2)
  p.stop()
  await tick(60_000)
  assert.equal(runs, 2)
})

test('un `poke` con un pedido en vuelo no se pierde: corre apenas termina', async (t) => {
  const tick = setup(t)
  let runs = 0
  let finish = () => {}
  const p = createPoller({
    run: () => {
      runs++
      return new Promise<void>((r) => (finish = r))
    },
    intervalMs: () => 10_000,
  })
  p.start()
  await tick(10_000)
  p.poke()
  await tick(0)
  assert.equal(runs, 1) // nunca dos a la vez
  finish()
  await flush()
  await tick(0)
  assert.equal(runs, 2)
  p.stop()
})

test('un pedido que nunca resuelve vence y el sondeo sigue', async (t) => {
  const tick = setup(t)
  let runs = 0
  let aborted = false
  const p = createPoller({
    run: (signal) => {
      runs++
      if (runs > 1) return Promise.resolve()
      signal.addEventListener('abort', () => (aborted = true))
      return new Promise<void>(() => {})
    },
    intervalMs: () => 10_000,
    timeoutMs: 45_000,
  })
  p.start()
  await tick(10_000)
  await tick(45_000)
  assert.equal(aborted, true)
  await tick(20_000) // backoff 2×
  assert.equal(runs, 2)
  p.stop()
})

test('ante fallas hay backoff con tope, aunque haya un `poke` anotado', async (t) => {
  const tick = setup(t)
  let runs = 0
  const p = createPoller({
    run: async () => {
      runs++
      p.poke()
      throw new Error('503')
    },
    intervalMs: () => 10_000,
    maxBackoffMs: 30_000,
  })
  p.start()
  await tick(10_000)
  await tick(19_999)
  assert.equal(runs, 1)
  await tick(1)
  assert.equal(runs, 2)
  await tick(30_000) // 40 s topeado a 30
  assert.equal(runs, 3)
  p.stop()
})

test('en pausa (pestaña oculta) no corre; al volver, `poke` lo despierta', async (t) => {
  const tick = setup(t)
  let runs = 0
  let hidden = true
  const p = createPoller({ run: async () => void runs++, intervalMs: () => 10_000, isPaused: () => hidden })
  p.start()
  await tick(60_000)
  assert.equal(runs, 0)
  hidden = false
  p.poke()
  await tick(0)
  assert.equal(runs, 1)
  await tick(10_000)
  assert.equal(runs, 2)
  p.stop()
})

test('un `poke` con demora desde adentro de la vuelta acorta la próxima', async (t) => {
  const tick = setup(t)
  let runs = 0
  const p = createPoller({
    run: async () => {
      if (++runs === 1) p.poke(2_500)
    },
    intervalMs: () => 15_000,
  })
  p.start()
  await tick(15_000)
  await tick(2_500)
  assert.equal(runs, 2)
  await tick(2_500)
  assert.equal(runs, 2)
  p.stop()
})
