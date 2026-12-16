import { useRef, useState } from 'react'
import { useRouter } from '@tanstack/react-router'
import { Copy, Download, Ticket } from 'lucide-react'
import { generateSealCodesFn } from '~/fn/partner-seals'
import { Button } from '~/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '~/components/ui/card'
import { Input } from '~/components/ui/input'
import { downloadCsvFile } from '~/lib/csv'
import { formatInt } from '~/lib/format'
import {
  GENERATED_CSV_HEADER,
  MAX_SEAL_CODES_PER_BATCH,
  generatedCsvRows,
  parseSealQuantity,
  readableSealCodesError,
  type GeneratedSealCodes,
  type Seal,
} from '~/lib/partner-seals'

/**
 * «Generar códigos» de un sello (`POST /admin/seal-codes` por HTTP).
 *
 * El POST no es idempotente y un código no se puede anular, así que:
 * - pide confirmación en línea con la cantidad congelada, y `inFlight` (ref)
 *   corta el doble click en el mismo tick;
 * - si el resultado es incierto (5xx, timeout), el formulario se reemplaza por un
 *   aviso con el total de antes y el de ahora. Para volver a generar hay que
 *   decir que ya se revisó la lista: no hay botón «Reintentar».
 *
 * Los códigos nuevos viven en el estado de este componente: nunca en la URL ni en
 * un log. Se pueden volver a ver en la lista de abajo.
 */
export function SealCodeGenerator({ seal, total }: { seal: Seal; total: number }) {
  const router = useRouter()
  const inFlight = useRef(false)
  const [raw, setRaw] = useState('')
  const [confirming, setConfirming] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [uncertain, setUncertain] = useState<{ message: string; requested: number; totalBefore: number } | null>(null)
  const [result, setResult] = useState<GeneratedSealCodes | null>(null)

  function askConfirmation() {
    const parsed = parseSealQuantity(raw)
    if (!parsed.ok) {
      setError(parsed.error)
      return
    }
    setError(null)
    setConfirming(parsed.quantity)
  }

  async function generate(quantity: number) {
    if (inFlight.current) return
    inFlight.current = true
    setBusy(true)
    setError(null)
    setResult(null)
    try {
      setResult(await generateSealCodesFn({ data: { sealSlug: seal.slug, quantity } }))
      setRaw('')
      void router.invalidate()
    } catch (cause) {
      const readable = readableSealCodesError(cause)
      if (readable.uncertain) {
        setUncertain({ message: readable.message, requested: quantity, totalBefore: total })
        // Se relee antes de soltar el formulario: el «ahora hay N» sale de ahí.
        await router.invalidate().catch(() => undefined)
      } else {
        setError(readable.message)
      }
    } finally {
      setConfirming(null)
      setBusy(false)
      inFlight.current = false
    }
  }

  return (
    <Card className="mb-4 shadow-none">
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base">
          <Ticket className="size-4 text-muted-foreground" aria-hidden />
          Generar códigos
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {uncertain ? (
          <div
            role="alert"
            className="space-y-2 rounded-md border border-status-yellow/40 bg-status-yellow-bg px-3 py-3 text-status-yellow"
          >
            <p className="font-medium">{uncertain.message}</p>
            {busy ? (
              <p>Releyendo la lista…</p>
            ) : (
              <p>
                Pediste {formatInt(uncertain.requested)}. Antes había {formatInt(uncertain.totalBefore)} códigos de este
                sello y ahora hay {formatInt(total)}. Revisá la lista de abajo antes de pedir más: si la tanda se creó,
                pedirla de nuevo genera códigos de más, y no se pueden anular.
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" disabled={busy} onClick={() => void router.invalidate()}>
                Releer la lista
              </Button>
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => setUncertain(null)}>
                Ya revisé la lista
              </Button>
            </div>
          </div>
        ) : confirming !== null ? (
          <div className="space-y-2 rounded-md border border-border bg-surface-2 px-3 py-3">
            <p>
              ¿Generar <strong>{formatInt(confirming)}</strong> {confirming === 1 ? 'código' : 'códigos'} de «{seal.name}
              »? Después no se pueden borrar ni anular.
            </p>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" disabled={busy} onClick={() => void generate(confirming)}>
                {busy ? 'Generando…' : `Sí, generar ${formatInt(confirming)}`}
              </Button>
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirming(null)}>
                No
              </Button>
            </div>
          </div>
        ) : (
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault()
              askConfirmation()
            }}
          >
            <label className="space-y-1.5">
              <span className="block text-xs font-medium uppercase tracking-wider text-muted-foreground">Cantidad</span>
              <Input
                value={raw}
                inputMode="numeric"
                autoComplete="off"
                placeholder={`1 a ${MAX_SEAL_CODES_PER_BATCH}`}
                className="h-8 w-32 tabular-nums"
                aria-invalid={error !== null}
                onChange={(e) => {
                  setRaw(e.target.value)
                  setError(null)
                }}
              />
            </label>
            <Button type="submit" size="sm" variant="outline">
              Generar
            </Button>
          </form>
        )}

        {error ? (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        ) : null}

        <p className="text-xs text-muted-foreground">
          Cada código sirve una sola vez: quien lo tenga puede quedarse con el sello. El taller lo carga al registrarse
          o desde su perfil.
        </p>

        {result ? <GeneratedCodes key={result.codes[0]} result={result} onClose={() => setResult(null)} /> : null}
      </CardContent>
    </Card>
  )
}

function GeneratedCodes({ result, onClose }: { result: GeneratedSealCodes; onClose: () => void }) {
  const [copy, setCopy] = useState<'idle' | 'copied' | 'failed'>('idle')

  async function copyAll() {
    try {
      if (!navigator.clipboard) throw new Error('sin portapapeles')
      await navigator.clipboard.writeText(result.codes.join('\n'))
      setCopy('copied')
    } catch {
      setCopy('failed')
    }
  }

  return (
    <div className="space-y-2 rounded-md border border-border p-3">
      <p role="status" className="font-medium">
        {result.codes.length === 1 ? 'Se generó 1 código' : `Se generaron ${formatInt(result.codes.length)} códigos`} de «
        {result.seal.name}».
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" onClick={() => void copyAll()}>
          <Copy className="size-3.5" aria-hidden />
          Copiar todos
        </Button>
        <Button
          size="sm"
          variant="outline"
          onClick={() =>
            downloadCsvFile(`codigos-nuevos-${result.seal.slug}.csv`, GENERATED_CSV_HEADER, generatedCsvRows(result))
          }
        >
          <Download className="size-3.5" aria-hidden />
          Descargar CSV
        </Button>
        <Button size="sm" variant="ghost" onClick={onClose}>
          Cerrar
        </Button>
        <span aria-live="polite" className="text-xs">
          {copy === 'copied' ? (
            <span className="text-status-green">Copiados.</span>
          ) : copy === 'failed' ? (
            <span className="text-status-yellow">No se pudo copiar: descargá el CSV.</span>
          ) : null}
        </span>
      </div>
      <ul className="grid max-h-60 grid-cols-[repeat(auto-fill,minmax(9rem,1fr))] gap-x-4 gap-y-1 overflow-y-auto font-mono text-xs">
        {result.codes.map((code) => (
          <li key={code} className="select-all">
            {code}
          </li>
        ))}
      </ul>
      <p className="text-xs text-muted-foreground">Quedan en la lista de abajo: los podés volver a ver cuando quieras.</p>
    </div>
  )
}
