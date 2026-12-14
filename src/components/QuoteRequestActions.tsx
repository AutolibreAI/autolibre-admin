import { useId, useState, type ReactNode } from 'react'
import { useRouter } from '@tanstack/react-router'
import { CheckCheck, Copy, MessageSquarePlus } from 'lucide-react'
import {
  addQuoteRequestInternalNoteFn,
  closeQuoteRequestFn,
  findQuoteRequestByCodeFn,
  markQuoteRequestAnsweredFn,
} from '~/fn/quote-requests'
import {
  OPEN_QUOTE_REQUEST_STATUSES,
  quoteCloseReasonLabel,
  quotePublicCode,
  readableQuoteRequestError,
} from '~/lib/quote-requests'
import { Button } from '~/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '~/components/ui/card'
import { Input } from '~/components/ui/input'
import { Textarea } from '~/components/ui/textarea'

/**
 * Las transiciones del operador sobre un `QuoteRequest` — los SPs de `ops` de
 * la migración 011.
 *
 * ── Sólo se renderiza con la tabla disponible ──────────────────────────────
 *
 * Recibe campos de `QuoteRequestDetail`, que la ruta sólo tiene en la rama
 * `available: true`: sin tabla, la ficha corta antes en
 * `QuoteRequestsUnavailable` y esto no tiene con qué montarse. Igual el handler
 * de cada escritura re-chequea la disponibilidad — la UI no es el guard.
 *
 * ── El error vive ARRIBA, no en cada formulario ────────────────────────────
 *
 * Una transición inválida (la persona canceló desde la app mientras el
 * operador miraba) recarga la ficha para mostrar el estado real — y ese estado
 * nuevo desmonta el formulario que falló. Si el mensaje viviera adentro, se
 * iría con él. Por eso el componente queda montado en TODOS los estados
 * (cerrado incluido) y es dueño del error y del "hecho".
 */

const isOpen = (status: string) => (OPEN_QUOTE_REQUEST_STATUSES as ReadonlyArray<string>).includes(status)

type Flash = { kind: 'error' | 'done'; text: string } | null

function useQuoteAction() {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [flash, setFlash] = useState<Flash>(null)

  async function run(action: () => Promise<unknown>, doneText: string): Promise<boolean> {
    setBusy(true)
    setFlash(null)
    try {
      await action()
      // El estado nuevo lo escribió Postgres (fechas, hilo de notas). Se relee;
      // una copia optimista inventaría lo que la base ya sabe.
      await router.invalidate()
      setFlash({ kind: 'done', text: doneText })
      return true
    } catch (cause) {
      setFlash({ kind: 'error', text: readableQuoteRequestError(cause) })
      // El pedido cambió por debajo: recargar deja la pantalla diciendo la verdad.
      if (cause instanceof Error && cause.message.includes('INVALID_QUOTE_REQUEST_TRANSITION')) {
        void router.invalidate()
      }
      return false
    } finally {
      setBusy(false)
    }
  }

  return { busy, flash, run }
}

function FlashLine({ flash }: { flash: Flash }) {
  if (!flash) return null
  return flash.kind === 'error' ? (
    <p role="alert" className="mt-3 text-xs leading-relaxed text-destructive">
      {flash.text}
    </p>
  ) : (
    <p role="status" className="mt-3 text-xs text-status-green">
      {flash.text}
    </p>
  )
}

type RunFn = ReturnType<typeof useQuoteAction>['run']

/**
 * «Acciones» de la ficha. Desde el 2026-12-14 sólo queda «Marcar respondido»,
 * y sólo para un pedido en `contacted` (llegó ahí desde el tablero): «Marcar
 * contactado» salió de la ficha (casi siempre quedaba sin apretar). El estado
 * `contacted` NO cambió: lo siguen usando el tablero, el listado («Sin
 * contactar») y las métricas de tiempo hasta contactado.
 *
 * Cerrar vive en «Resultado y cierre» (`QuoteUserOutcomeCard`) y, aparte, en
 * «Cerrar como duplicado» (`QuoteDuplicateCloseCard`).
 */
export function QuoteRequestActions({
  quoteRequestId,
  status,
  loadedProposals,
}: {
  quoteRequestId: string
  status: string
  /**
   * Cuántas propuestas activas hay cargadas. Sólo SIEMBRA el campo de «Marcar
   * respondido»: la cantidad que termina en `proposals_count` es la que el
   * operador confirme.
   */
  loadedProposals: number
}) {
  const { busy, flash, run } = useQuoteAction()
  if (status !== 'contacted') return null
  return (
    <Card className="mb-4">
      <CardHeader className="pb-3">
        <CardTitle className="text-sm">Acciones</CardTitle>
      </CardHeader>
      <CardContent>
        <AnsweredForm quoteRequestId={quoteRequestId} busy={busy} run={run} loadedProposals={loadedProposals} />
        <FlashLine flash={flash} />
      </CardContent>
    </Card>
  )
}

// ── Cerrar como duplicado ─────────────────────────────────────────────────────

/**
 * «Cerrar como duplicado» (2026-12-14), separado de «Resultado y cierre»: un
 * duplicado (o un pedido de prueba del equipo) no tiene resultado que declarar,
 * y no tiene sentido preguntar «¿Fue al taller?».
 *
 * Cierra con `close_reason_code = 'duplicate'` por el MISMO SP que todo cierre
 * (`ops.close_quote_request`, 011/016), sin resultado del operador. El AL del
 * pedido original es opcional; si viene, se valida contra la base y queda en el
 * hilo («Duplicado de AL-1234») en la misma operación que el cierre.
 *
 * Criterio: el mismo cliente con el mismo trabajo y el mismo auto, pero en OTRA
 * ubicación, no es un duplicado. La tarjeta lo recuerda; el panel no sugiere
 * duplicados en ningún lado (si algún día lo hace, tiene que comparar también la
 * ubicación).
 *
 * Lo usan la ficha (`QuoteDuplicateCloseCard`) y el tablero (`DuplicateCloseForm`
 * dentro del recuadro de cierre): un solo camino.
 */
export function QuoteDuplicateCloseCard({
  quoteRequestId,
  publicNumber,
  status,
}: {
  quoteRequestId: string
  publicNumber: number
  status: string
}) {
  const [doneText, setDoneText] = useState<string | null>(null)
  if (!isOpen(status) && !doneText) return null
  return (
    <Card className="mb-4">
      <CardContent className="pt-6">
        {doneText ? (
          <p role="status" className="text-xs text-status-green">
            {doneText}
          </p>
        ) : (
          <DuplicateCloseForm
            quoteRequestId={quoteRequestId}
            publicNumber={publicNumber}
            onDone={setDoneText}
          />
        )}
      </CardContent>
    </Card>
  )
}

export function DuplicateCloseForm({
  quoteRequestId,
  publicNumber,
  onDone,
  onCancel,
}: {
  quoteRequestId: string
  publicNumber: number
  onDone: (text: string) => void
  /** En el tablero: volver a las otras opciones del recuadro. */
  onCancel?: () => void
}) {
  const router = useRouter()
  const codeId = useId()
  const [expanded, setExpanded] = useState(onCancel !== undefined)
  const [original, setOriginal] = useState('')
  const [resolved, setResolved] = useState<string | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const own = quotePublicCode(publicNumber)

  async function prepare() {
    setError(null)
    const raw = original.trim()
    if (raw === '') {
      setResolved(null)
      setConfirming(true)
      return
    }
    setBusy(true)
    try {
      const found = await findQuoteRequestByCodeFn({ data: { code: raw } })
      if (!found) {
        setError(`No encontré «${raw}». Escribilo como AL-1234, o dejalo vacío.`)
        return
      }
      if (found.id === quoteRequestId) {
        setError(`${own} es este mismo pedido: poné el AL del ORIGINAL.`)
        return
      }
      setResolved(found.code)
      setConfirming(true)
    } catch (cause) {
      setError(readableQuoteRequestError(cause))
    } finally {
      setBusy(false)
    }
  }

  async function close() {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      await closeQuoteRequestFn({
        data: {
          quoteRequestId,
          closeReasonCode: 'duplicate',
          internalNote: resolved ? `Duplicado de ${resolved}` : 'Cerrado como duplicado',
        },
      })
      await router.invalidate()
      onDone(`${own} cerrado como duplicado${resolved ? ` de ${resolved}` : ''}.`)
    } catch (cause) {
      setError(readableQuoteRequestError(cause))
      setConfirming(false)
      if (cause instanceof Error && cause.message.includes('INVALID_QUOTE_REQUEST_TRANSITION')) void router.invalidate()
    } finally {
      setBusy(false)
    }
  }

  if (!expanded)
    return (
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <FormTitle>¿Es un duplicado o una prueba?</FormTitle>
          <p className="text-xs leading-relaxed text-muted-foreground">
            Se cierra sin resultado y deja de contar en métricas, en el seguimiento y en el Plan del día.
          </p>
        </div>
        <Button type="button" size="sm" variant="outline" className="gap-1.5" onClick={() => setExpanded(true)}>
          <Copy className="size-3.5" aria-hidden />
          Cerrar como duplicado…
        </Button>
      </div>
    )

  return (
    <div className="space-y-3">
      <div>
        <FormTitle>Cerrar como duplicado</FormTitle>
        <p className="text-xs leading-relaxed text-muted-foreground">
          Mismo cliente, mismo trabajo y mismo auto que otro pedido. Si es en otra ubicación, NO es un duplicado. También
          sirve para los pedidos de prueba del equipo. No pide «¿Fue al taller?» ni declara resultado.
        </p>
      </div>
      <div className="space-y-1">
        <label htmlFor={codeId} className="block text-xs text-muted-foreground">
          AL del pedido original (opcional)
        </label>
        <Input
          id={codeId}
          value={original}
          disabled={busy || confirming}
          onChange={(e) => {
            setOriginal(e.currentTarget.value)
            setError(null)
          }}
          placeholder="AL-1234"
          maxLength={20}
          className="w-40 font-mono text-xs"
        />
      </div>
      {confirming ? (
        <div className="rounded-md border border-status-yellow/30 bg-status-yellow-bg p-3">
          <p className="text-xs leading-relaxed text-status-yellow">
            Se cierra <strong>{own}</strong> como <strong>{quoteCloseReasonLabel('duplicate')}</strong>, sin resultado. Es
            definitivo. Nota en el hilo: «{resolved ? `Duplicado de ${resolved}` : 'Cerrado como duplicado'}».
          </p>
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="text-xs leading-relaxed text-destructive">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" disabled={busy} onClick={() => void (confirming ? close() : prepare())}>
          {busy ? 'Guardando…' : confirming ? 'Sí, cerrar como duplicado' : 'Cerrar como duplicado…'}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={busy}
          onClick={() => {
            if (confirming) setConfirming(false)
            else if (onCancel) onCancel()
            else setExpanded(false)
          }}
        >
          {confirming ? 'Volver' : 'Cancelar'}
        </Button>
      </div>
    </div>
  )
}

// ── contacted → answered ─────────────────────────────────────────────────────

function AnsweredForm({
  quoteRequestId,
  busy,
  run,
  loadedProposals,
}: {
  quoteRequestId: string
  busy: boolean
  run: RunFn
  loadedProposals: number
}) {
  // Siembra con lo que haya cargado en la tarjeta de Presupuestos, pero SÓLO
  // como valor inicial: el operador lo puede corregir, y lo que viaja es lo
  // que quede escrito. Con cero cargados arranca vacío en vez de en "0" —
  // mandar un cero que nadie escribió diría "llamamos y no conseguimos nada".
  const [count, setCount] = useState(loadedProposals > 0 ? String(loadedProposals) : '')

  const valid = isValidProposalsCount(count)

  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault()
        if (!valid) return
        void run(
          () =>
            markQuoteRequestAnsweredFn({
              data: { quoteRequestId, proposalsCount: Number(count.trim()) },
            }),
          'Marcado como respondido.',
        )
      }}
    >
      <div>
        <FormTitle>Marcar respondido</FormTitle>
        <p className="text-xs leading-relaxed text-muted-foreground">
          Se le pasaron las propuestas que se consiguieron. La app muestra la cantidad y le habilita a la persona
          declarar si contrató.
        </p>
      </div>
      <ProposalsCountField value={count} onChange={setCount} loadedProposals={loadedProposals} />
      <Button type="submit" size="sm" disabled={busy || !valid} className="gap-1.5">
        <CheckCheck className="size-3.5" aria-hidden />
        {busy ? 'Guardando…' : 'Marcar respondido'}
      </Button>
    </form>
  )
}

// ── Campos compartidos con el tablero ────────────────────────────────────────
//
// El tablero de `/leads/pedidos` (`QuoteBoard`) mueve estados con los MISMOS
// SPs, y pide los mismos datos en su recuadro de confirmación. Los campos
// viven acá, una sola vez: si «Sin preguntar» se explicara distinto en la
// ficha y en el tablero, uno de los dos estaría mal.

/**
 * Sólo dígitos: `Number('')` es 0, y un campo vacío mandado como cero diría
 * "no conseguimos nada" sin que nadie lo haya escrito.
 */
export const isValidProposalsCount = (count: string) => /^\d+$/.test(count.trim())

export function ProposalsCountField({
  value,
  onChange,
  loadedProposals,
}: {
  value: string
  onChange: (value: string) => void
  /** Cuántas propuestas hay cargadas; `undefined` donde no se sabe (el tablero). */
  loadedProposals?: number
}) {
  const countId = useId()
  return (
    <div className="space-y-1">
      <label htmlFor={countId} className="block text-xs text-muted-foreground">
        Propuestas que se le pasaron
      </label>
      <Input
        id={countId}
        type="number"
        inputMode="numeric"
        min={0}
        step={1}
        value={value}
        onChange={(e) => {
          const next = e.currentTarget.value
          onChange(next)
        }}
        placeholder="0"
        className="w-28 text-xs tabular-nums"
      />
      <p className="text-xs leading-relaxed text-muted-foreground">
        Cero es válido: llamamos y no conseguimos nada.
        {loadedProposals !== undefined && loadedProposals > 0
          ? ` Viene sembrado con las ${loadedProposals} propuestas cargadas arriba; corregilo si le pasaste otra cantidad.`
          : ''}
      </p>
    </div>
  )
}

// ── Nota interna ─────────────────────────────────────────────────────────────

/**
 * Agrega una línea al hilo de `internal_notes`. Va en la tarjeta de Notas, al
 * pie del hilo que alimenta. Montado en todos los estados por la misma razón
 * que `QuoteRequestActions`: si el pedido se cerró por debajo, el error y el
 * estado nuevo se tienen que ver acá mismo.
 */
export function QuoteRequestNoteComposer({ quoteRequestId, status }: { quoteRequestId: string; status: string }) {
  const textId = useId()
  const { busy, flash, run } = useQuoteAction()
  const [text, setText] = useState('')

  if (!isOpen(status)) {
    return (
      <div className="mt-4 border-t border-border pt-3">
        <p className="text-xs text-muted-foreground">Un pedido cerrado no admite notas internas nuevas.</p>
        <FlashLine flash={flash} />
      </div>
    )
  }

  return (
    <form
      className="mt-4 space-y-2 border-t border-border pt-3"
      onSubmit={(e) => {
        e.preventDefault()
        if (text.trim() === '') return
        void run(
          () => addQuoteRequestInternalNoteFn({ data: { quoteRequestId, text } }),
          'Nota agregada.',
        ).then((ok) => {
          if (ok) setText('')
        })
      }}
    >
      <label htmlFor={textId} className="block text-xs text-muted-foreground">
        Agregar nota interna
      </label>
      <Textarea
        id={textId}
        value={text}
        onChange={(e) => {
          const value = e.currentTarget.value
          setText(value)
        }}
        maxLength={2000}
        rows={3}
        placeholder="Taller X: $180.000, turno el jueves"
        className="text-xs"
      />
      <p className="text-xs leading-relaxed text-muted-foreground">
        Se agrega al final con la hora de Buenos Aires y no se edita ni se borra. Una nota es un renglón: los saltos de
        línea se unen al guardar.
      </p>
      <Button type="submit" size="sm" disabled={busy || text.trim() === ''} className="gap-1.5">
        <MessageSquarePlus className="size-3.5" aria-hidden />
        {busy ? 'Guardando…' : 'Agregar nota'}
      </Button>
      <FlashLine flash={flash} />
    </form>
  )
}

// ── Piezas ───────────────────────────────────────────────────────────────────

function FormTitle({ children }: { children: ReactNode }) {
  return <h3 className="mb-1 text-sm font-medium">{children}</h3>
}
