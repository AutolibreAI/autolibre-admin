/**
 * Un sondeo: corre `run` cada `intervalMs`, de a uno. Sin React ni `window`,
 * para poder probarlo (`tests/poller.test.ts`). Lo usa `usePolling`.
 *
 * Tres cosas que la versión anterior hacía mal y por eso están acá:
 *   - Un `poke` con un pedido en vuelo se PERDÍA (recién corría al intervalo
 *     siguiente). Ahora queda anotado y corre apenas termina.
 *   - Un pedido que nunca resolvía dejaba el sondeo muerto hasta recargar la
 *     página. Ahora vence a los `timeoutMs` y cuenta como falla.
 *   - Cambiar el intervalo cortaba el pedido en vuelo y reiniciaba la espera.
 *     Ahora el intervalo se lee al programar la próxima vuelta.
 */
export interface Poller {
  start: () => void
  stop: () => void
  /** Correr ya (o en `delayMs`, sólo si eso es antes de lo que tocaba). */
  poke: (delayMs?: number) => void
}

export function createPoller({
  run,
  intervalMs,
  isPaused = () => false,
  maxBackoffMs = 60_000,
  timeoutMs = 45_000,
}: {
  run: (signal: AbortSignal) => Promise<void>
  intervalMs: () => number
  /** En pausa no corre ni se reprograma: lo despierta el próximo `poke`. */
  isPaused?: () => boolean
  maxBackoffMs?: number
  timeoutMs?: number
}): Poller {
  let stopped = true
  let timer: ReturnType<typeof setTimeout> | undefined
  let dueAt = Infinity
  let controller: AbortController | null = null
  let failures = 0
  /** Pedido durante una vuelta en curso: en cuánto hay que volver a correr. */
  let again: number | null = null

  const schedule = (ms: number) => {
    clearTimeout(timer)
    dueAt = Date.now() + ms
    timer = setTimeout(() => void loop(), ms)
  }

  const loop = async () => {
    dueAt = Infinity
    if (stopped || isPaused() || controller) return
    const current = new AbortController()
    controller = current
    again = null
    let expiry: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([
        run(current.signal),
        new Promise<never>((_, reject) => {
          expiry = setTimeout(() => {
            current.abort()
            reject(new Error('POLL_TIMEOUT'))
          }, timeoutMs)
        }),
      ])
      failures = 0
    } catch {
      failures++
    } finally {
      clearTimeout(expiry)
      controller = null
    }
    if (stopped) return
    // Con fallas manda el backoff: un `poke` no puede volverse un bucle contra un backend caído.
    const interval = intervalMs()
    schedule(failures ? Math.min(interval * 2 ** failures, maxBackoffMs) : Math.min(interval, again ?? Infinity))
  }

  return {
    start: () => {
      if (!stopped) return
      stopped = false
      failures = 0
      schedule(intervalMs())
    },
    stop: () => {
      stopped = true
      clearTimeout(timer)
      controller?.abort()
    },
    poke: (delayMs = 0) => {
      if (stopped) return
      if (controller) again = Math.min(again ?? Infinity, delayMs)
      else if (Date.now() + delayMs < dueAt) schedule(delayMs)
    },
  }
}
