import { useId, useRef, useState, type ReactNode } from 'react'
import { useRouter } from '@tanstack/react-router'
import { Check, PhoneCall, UserRound, Users } from 'lucide-react'
import {
  QUOTE_NOT_HIRED_NOTE_MAX,
  QUOTE_NOT_HIRED_REASONS,
  QUOTE_NOT_HIRED_REASON_LABELS,
  QUOTE_RESOLUTION_CHOICE_LABELS,
  QUOTE_RESOLVE_PARTIAL,
  actorLabel,
  availableResolutionChoices,
  initialResolutionChoice,
  quoteResolutionPlan,
  canDeclareOutcomeOnBehalf,
  canSelectProposalOnBehalf,
  declareQuoteUserOutcomeOnBehalfSchema,
  performedOnBounds,
  provenanceSource,
  quoteNotHiredReasonLabel,
  readableDeclareOutcomeError,
  readableSelectProposalError,
  type DeclareQuoteUserOutcomeOnBehalfInput,
  type QuoteNotHiredReason,
  type QuoteUserFlowErrorAction,
  type QuoteUserFlowProvenance,
  type QuoteUserFlowStepProvenance,
  type QuoteResolutionChoice,
} from '~/lib/quote-user-flow'
import {
  OPEN_QUOTE_REQUEST_STATUSES,
  OPERATOR_CLOSE_REASONS,
  formatPlainDay,
  quoteCloseReasonLabel,
  quoteOutcomeLabel,
  quoteUserOutcomeLabel,
  readableQuoteRequestError,
  type OperatorCloseReason,
  type QuoteRequestDetail,
} from '~/lib/quote-requests'
import {
  resolveQuoteRequestFn,
  selectQuoteProposalOnBehalfFn,
  type ResolveQuoteRequestInput,
} from '~/fn/quote-user-flow'
import { Chip } from '~/components/Filters'
import { Button } from '~/components/ui/button'
import { Card, CardContent } from '~/components/ui/card'
import { Input } from '~/components/ui/input'
import { Textarea } from '~/components/ui/textarea'
import { formatDateTime } from '~/lib/format'
import { cn } from '~/lib/utils'
import type { QuoteProposal } from '~/lib/quote-proposals'

const isOpenQuoteStatus = (status: string) =>
  (OPEN_QUOTE_REQUEST_STATUSES as ReadonlyArray<string>).includes(status)

/**
 * «Completar en nombre de la persona» — el equipo la llama y carga desde la
 * ficha los dos pasos que dejó sin hacer en la app: elegir la propuesta y
 * declarar si fue al taller. Escribe por HTTP (`~/fn/quote-user-flow`) y
 * después RELEE el loader (`router.invalidate()`): sin movimiento optimista.
 *
 * Reseñar al taller en su nombre: NUNCA. No hay acción para eso, a propósito.
 * Sin cuenta: las dos acciones aparecen igual (mismas reglas,
 * `~/lib/quote-user-flow`); cambian sólo los textos que hablan de la app.
 *
 * Se relaciona con `QuoteClosureCard` / `/leads/pedidos/cierres` (b2c5e45):
 * aquel es el diseño, con mocks, de un cierre declarado MÁS RICO (con quién,
 * monto, estado del trabajo, disputa). Esto no lo conecta ni lo reemplaza:
 * carga los dos datos que ya existen (`selected_proposal_id`, `user_outcome`),
 * que son justamente los que esa tarjeta lee como «lo real».
 */

function ErrorText({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="text-xs leading-relaxed text-destructive">
      {children}
    </p>
  )
}

/** Lo que la UI hace con un error: texto, y si hay que releer la ficha o se puede reintentar igual. */
function useFlowError() {
  const router = useRouter()
  const [error, setError] = useState<{ text: string; action: QuoteUserFlowErrorAction } | null>(null)
  async function fail(readable: { text: string; action: QuoteUserFlowErrorAction } | null, cause: unknown) {
    const e = readable ?? { text: readableQuoteRequestError(cause), action: 'fix' as const }
    setError(e)
    if (e.action === 'reload') await router.invalidate()
  }
  return { error, setError, fail }
}

// ── Procedencia ─────────────────────────────────────────────────────────────

/**
 * «Cargado por el equipo (admin, fecha)» vs «Declarado por la persona en la
 * app». Sólo se pinta si el paso TIENE dato (`hasValue`): sin elección o sin
 * resultado no hay procedencia que decir.
 */
export function QuoteUserFlowProvenanceLine({
  provenance,
  step,
  hasValue,
  at,
  hasAccount,
  className,
}: {
  provenance: QuoteUserFlowProvenance
  step: 'selection' | 'outcome'
  hasValue: boolean
  /** `selected_at` / `user_outcome_at`. */
  at: string | null
  /** Sin cuenta no hay app: la procedencia es siempre el equipo. */
  hasAccount: boolean
  className?: string
}) {
  if (!hasValue) return null
  if (!provenance.available)
    return (
      <span className={cn('block text-xs text-muted-foreground', className)}>
        Quién lo cargó: falta la migración del backend en esta base
      </span>
    )

  const p: QuoteUserFlowStepProvenance = provenance[step]
  const when = at ? `, ${formatDateTime(at)} UTC` : ''
  if (provenanceSource(p.source, hasAccount) === 'operator')
    return (
      <span className={cn('flex items-center gap-1 text-xs text-status-yellow', className)}>
        <Users className="size-3 shrink-0" aria-hidden />
        {/*
          Sin fuente ni autor (sólo pasa sin cuenta, con un dato anterior a la
          migración): se sabe que fue el equipo, no quién.
        */}
        {p.source === null && p.by === null ? (
          <>Cargado por el equipo{when ? ` (${when.slice(2)})` : ''}</>
        ) : (
          <>
            Cargado por el equipo ({actorLabel(p.by)}
            {when})
          </>
        )}
      </span>
    )
  return (
    <span className={cn('flex items-center gap-1 text-xs text-muted-foreground', className)}>
      <UserRound className="size-3 shrink-0" aria-hidden />
      {step === 'selection' ? 'Elegida por la persona en la app' : 'Declarado por la persona en la app'}
      {when}
    </span>
  )
}

/**
 * Motivo y observación de «No fue», debajo del resultado (y de su
 * procedencia). Sólo con `not_hired` y si hay algo: los dos son opcionales, y
 * sin la migración del backend no se dice nada (ya lo dice la procedencia).
 */
export function QuoteNotHiredDetailLine({
  provenance,
  userOutcome,
  className,
}: {
  provenance: QuoteUserFlowProvenance
  userOutcome: string | null
  className?: string
}) {
  if (userOutcome !== 'not_hired' || !provenance.available || !provenance.notHired.available) return null
  const { reason, note } = provenance.notHired
  if (!reason && !note) return null
  return (
    <span className={cn('block space-y-0.5 text-xs', className)}>
      {reason ? (
        <span className="block">
          <span className="text-muted-foreground">Motivo:</span> {quoteNotHiredReasonLabel(reason)}
        </span>
      ) : null}
      {note ? (
        <span className="block whitespace-pre-wrap border-l-2 border-border pl-2 italic text-muted-foreground">
          {note}
        </span>
      ) : null}
    </span>
  )
}

// ── 1. Marcar la propuesta como elegida por la persona ──────────────────────

/**
 * Va en cada propuesta ACTIVA no elegida. La confirmación dice qué se está
 * afirmando (que la persona la eligió, por teléfono) y, si ya había otra
 * elegida, que se reemplaza.
 */
export function MarkProposalSelectedButton({
  quoteRequestId,
  proposal,
  facts,
  currentSelection,
}: {
  quoteRequestId: string
  proposal: QuoteProposal
  facts: QuoteRequestDetail
  /** La propuesta elegida hoy, si hay otra. */
  currentSelection: QuoteProposal | null
}) {
  const router = useRouter()
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const { error, setError, fail } = useFlowError()
  const inFlight = useRef(false)

  if (!canSelectProposalOnBehalf(facts)) return null

  async function confirm() {
    if (inFlight.current) return
    inFlight.current = true
    setBusy(true)
    setError(null)
    try {
      await selectQuoteProposalOnBehalfFn({ data: { quoteRequestId, proposalId: proposal.id } })
      setConfirming(false)
      await router.invalidate()
    } catch (cause) {
      await fail(readableSelectProposalError(cause), cause)
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  if (!confirming)
    return (
      <div className="flex flex-col items-end gap-1">
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={() => {
            setError(null)
            setConfirming(true)
          }}
          className="h-6 gap-1 px-1.5 text-xs"
        >
          <PhoneCall className="size-3.5" aria-hidden />
          Marcar como elegida por el usuario
        </Button>
        {error ? <ErrorText>{error.text}</ErrorText> : null}
      </div>
    )

  return (
    <div className="mt-2 w-full rounded-md border border-status-yellow/30 bg-status-yellow-bg p-2">
      <p className="text-xs leading-relaxed text-status-yellow">
        Vas a registrar que <strong>la persona eligió «{proposal.providerName}»</strong>, porque te lo dijo. Queda
        cargado por el equipo, a tu nombre
        {facts.userId !== null ? ', y en la app se ve como su elección' : ''}.
        {currentSelection ? (
          <>
            {' '}
            <strong>Reemplaza la elección actual</strong> («{currentSelection.providerName}»).
          </>
        ) : null}
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => void confirm()}
          className="h-7 gap-1.5 px-2.5 text-xs"
        >
          <Check className="size-3.5" aria-hidden />
          {busy ? 'Guardando…' : 'Sí, la eligió'}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={busy}
          onClick={() => setConfirming(false)}
          className="h-7 px-2.5 text-xs"
        >
          Volver
        </Button>
      </div>
      {error ? (
        <div className="mt-2">
          <ErrorText>{error.text}</ErrorText>
        </div>
      ) : null}
    </div>
  )
}

// ── 2. Declarar si fue al taller ────────────────────────────────────────────

/**
 * La tarjeta del resultado de la persona: lo que hay hoy (con quién lo cargó)
 * y, si el pedido lo admite, «Declarar si fue». Con cuenta o sin ella: sin
 * cuenta sólo cambia la explicación (no hay app desde la que lo declare).
 */
export function QuoteUserOutcomeCard({
  detail: d,
  provenance,
  selectedProposal,
}: {
  detail: QuoteRequestDetail
  provenance: QuoteUserFlowProvenance
  /** La propuesta elegida, como contexto («taller: X»). */
  selectedProposal: QuoteProposal | null
}) {
  const hasAccount = d.userId !== null
  const open = isOpenQuoteStatus(d.status)
  const declarable = canDeclareOutcomeOnBehalf(d)
  const choices = availableResolutionChoices({ open, declarable })

  return (
    <Card className="mb-4">
      <CardContent className="space-y-3 pt-6">
        <div>
          <h2 className="flex items-center gap-1.5 font-heading text-base font-semibold">
            <PhoneCall className="size-4 text-muted-foreground" aria-hidden />
            Resultado y cierre
          </h2>
          <p className="mt-0.5 max-w-prose text-sm text-muted-foreground">
            ¿Fue al taller? Lo que te dijo la persona se carga en su nombre y, en el mismo paso, cierra el pedido
            {hasAccount ? ' (si ya lo declaró en la app, arranca con eso)' : ''}. «Todavía no fue» no cierra nada. La
            reseña del taller la deja ella sola, nunca el equipo.
          </p>
        </div>

        <dl className="grid gap-3 text-sm sm:grid-cols-3">
          <div className="min-w-0">
            <dt className="mb-0.5 text-xs font-medium uppercase tracking-wider text-muted-foreground">Resultado</dt>
            <dd>
              {d.userOutcome ? quoteUserOutcomeLabel(d.userOutcome) : <span className="text-muted-foreground">No declaró</span>}
              <QuoteUserFlowProvenanceLine
                provenance={provenance}
                step="outcome"
                hasValue={d.userOutcome !== null}
                at={d.userOutcomeAt}
                hasAccount={hasAccount}
                className="mt-0.5"
              />
              <QuoteNotHiredDetailLine provenance={provenance} userOutcome={d.userOutcome} className="mt-1" />
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="mb-0.5 text-xs font-medium uppercase tracking-wider text-muted-foreground">Fecha del trabajo</dt>
            <dd>
              {provenance.available && provenance.outcome.performedOn ? (
                formatPlainDay(provenance.outcome.performedOn)
              ) : (
                <span className="text-muted-foreground">{provenance.available ? '—' : 'falta la migración del backend'}</span>
              )}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="mb-0.5 text-xs font-medium uppercase tracking-wider text-muted-foreground">Taller elegido</dt>
            <dd>{selectedProposal ? selectedProposal.providerName : <span className="text-muted-foreground">ninguno</span>}</dd>
          </div>
        </dl>

        {choices.length > 0 ? (
          <ResolveForm
            key={d.id}
            detail={d}
            provenance={provenance}
            selectedProposal={selectedProposal}
            open={open}
            declarable={declarable}
            choices={choices}
          />
        ) : (
          <p className="text-xs leading-relaxed text-muted-foreground">
            {d.closeReasonCode === 'cancelled_by_user'
              ? 'La persona canceló el pedido desde la app: no hay resultado que declarar.'
              : 'El pedido está cerrado y nunca se le respondió: no hay resultado que declarar.'}
          </p>
        )}
      </CardContent>
    </Card>
  )
}

type ResolveError = { text: string; action: QuoteUserFlowErrorAction }

/** El error del paso unificado: declaración (backend), cierre (SP) o la mitad. */
function readableResolveError(cause: unknown): ResolveError {
  const raw = cause instanceof Error ? cause.message : String(cause)
  const partial = raw.indexOf(QUOTE_RESOLVE_PARTIAL)
  if (partial >= 0) {
    const rest = new Error(raw.slice(partial + QUOTE_RESOLVE_PARTIAL.length))
    return {
      text: `Se guardó lo que dijo la persona, pero el pedido NO se cerró: ${readableQuoteRequestError(rest)} «Reintentar» sólo cierra.`,
      action: 'retry',
    }
  }
  const declare = readableDeclareOutcomeError(cause)
  if (declare) return declare
  return {
    text: readableQuoteRequestError(cause),
    action: raw.includes('INVALID_QUOTE_REQUEST_TRANSITION') || raw.includes('QUOTE_REQUEST_NOT_FOUND') ? 'reload' : 'fix',
  }
}

function ResolveForm({
  detail: d,
  provenance,
  selectedProposal,
  open,
  declarable,
  choices,
}: {
  detail: QuoteRequestDetail
  provenance: QuoteUserFlowProvenance
  selectedProposal: QuoteProposal | null
  open: boolean
  declarable: boolean
  choices: ReadonlyArray<QuoteResolutionChoice>
}) {
  // Sin las columnas del motivo en la base (migración del backend aparte), el
  // formulario no los ofrece ni los manda: un backend viejo los rechazaría.
  const notHiredAvailable = provenance.available && provenance.notHired.available
  const currentNotHired =
    d.userOutcome === 'not_hired' && provenance.available && provenance.notHired.available
      ? provenance.notHired
      : null
  const currentPerformedOn = provenance.available ? provenance.outcome.performedOn : null
  const router = useRouter()
  const formId = useId()
  const [expanded, setExpanded] = useState(false)
  const [choice, setChoice] = useState<QuoteResolutionChoice | null>(null)
  const [performedOn, setPerformedOn] = useState('')
  const [notHiredReason, setNotHiredReason] = useState<QuoteNotHiredReason | ''>('')
  const [notHiredNote, setNotHiredNote] = useState('')
  const [closeReason, setCloseReason] = useState<OperatorCloseReason | null>(null)
  const [threadNote, setThreadNote] = useState('')
  const [confirming, setConfirming] = useState(false)
  const [invalid, setInvalid] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState<string | null>(null)
  // El payload que salió: «Reintentar» reenvía ESTE (o sólo su cierre, si la declaración ya entró).
  const [sent, setSent] = useState<ResolveQuoteRequestInput | null>(null)
  const [error, setError] = useState<ResolveError | null>(null)
  const inFlight = useRef(false)

  // Calculado al abrir (handler), no en el render: el "hoy" del SSR no es el del navegador.
  const [bounds, setBounds] = useState<{ min: string; max: string } | null>(null)

  const plan = choice ? quoteResolutionPlan(choice, { open, declarable }) : null

  function choose(c: QuoteResolutionChoice) {
    setChoice(c)
    setInvalid(null)
    setConfirming(false)
    const next = quoteResolutionPlan(c, { open, declarable })
    if (next.suggestedCloseReason) setCloseReason(next.suggestedCloseReason)
    if (c === 'not_hired') {
      const known = (QUOTE_NOT_HIRED_REASONS as ReadonlyArray<string>).includes(currentNotHired?.reason ?? '')
      setNotHiredReason(known ? (currentNotHired?.reason as QuoteNotHiredReason) : '')
      setNotHiredNote(currentNotHired?.note ?? '')
    } else {
      setNotHiredReason('')
      setNotHiredNote('')
    }
  }

  function start() {
    setBounds(performedOnBounds(d.createdAt))
    setPerformedOn(d.userOutcome === 'hired' && currentPerformedOn ? currentPerformedOn : '')
    setCloseReason(null)
    setThreadNote('')
    setInvalid(null)
    setError(null)
    setDone(null)
    setSent(null)
    setConfirming(false)
    setChoice(null)
    const initial = initialResolutionChoice(d, choices)
    if (initial) choose(initial)
    setExpanded(true)
  }

  async function send(payload: ResolveQuoteRequestInput) {
    if (inFlight.current) return
    inFlight.current = true
    setBusy(true)
    setError(null)
    setSent(payload)
    try {
      const result = await resolveQuoteRequestFn({ data: payload })
      setExpanded(false)
      setSent(null)
      setDone(
        result.declared && result.closed
          ? 'Se guardó lo que dijo la persona y se cerró el pedido.'
          : result.closed
            ? 'Pedido cerrado.'
            : 'Se guardó lo que dijo la persona. El pedido sigue abierto.',
      )
      await router.invalidate()
    } catch (cause) {
      const readable = readableResolveError(cause)
      setError(readable)
      // La declaración ya entró: el reintento manda sólo el cierre.
      if (cause instanceof Error && cause.message.includes(QUOTE_RESOLVE_PARTIAL))
        setSent({ quoteRequestId: payload.quoteRequestId, close: payload.close })
      if (readable.action === 'reload') void router.invalidate()
    } finally {
      inFlight.current = false
      setBusy(false)
      setConfirming(false)
    }
  }

  function build(): ResolveQuoteRequestInput | null {
    if (!choice || !plan) {
      setInvalid('Elegí qué te dijo.')
      return null
    }
    let declaration: DeclareQuoteUserOutcomeOnBehalfInput | undefined
    if (plan.declare) {
      if (choice === 'hired' && bounds && performedOn && (performedOn < bounds.min || performedOn > bounds.max)) {
        setInvalid(`La fecha va del ${formatPlainDay(bounds.min)} (cuando entró el pedido) a hoy.`)
        return null
      }
      const parsed = declareQuoteUserOutcomeOnBehalfSchema.safeParse({
        quoteRequestId: d.id,
        outcome: choice,
        ...(choice === 'hired' && performedOn ? { performedOn } : {}),
        // Con «No fue» viajan SIEMPRE los dos (null = sin motivo / sin observación),
        // así corregir sin motivo borra el anterior. Con los otros, nunca.
        ...(choice === 'not_hired' && notHiredAvailable
          ? { notHiredReason: notHiredReason || null, notHiredNote: notHiredNote.trim() || null }
          : {}),
      })
      if (!parsed.success) {
        setInvalid(parsed.error.issues[0]?.message ?? 'Revisá los datos.')
        return null
      }
      declaration = parsed.data
    }
    let close: ResolveQuoteRequestInput['close']
    if (plan.close) {
      if (!closeReason) {
        setInvalid('Elegí el motivo del cierre.')
        return null
      }
      close = {
        quoteRequestId: d.id,
        closeReasonCode: closeReason,
        outcome: plan.operatorOutcome ?? undefined,
        // Una nota interna es UN renglón (`parseInternalNotes` parte por línea).
        internalNote: threadNote.trim().replace(/\s+/g, ' ') || undefined,
      }
    }
    setInvalid(null)
    return { quoteRequestId: d.id, declaration, close }
  }

  function submit() {
    const payload = build()
    if (!payload) return
    // Cerrar es definitivo: se confirma con el resumen a la vista.
    if (payload.close && !confirming) {
      setConfirming(true)
      return
    }
    void send(payload)
  }

  if (!expanded)
    return (
      <div className="space-y-2">
        <Button type="button" size="sm" variant="outline" onClick={start} className="gap-1.5">
          <PhoneCall className="size-3.5" aria-hidden />
          {open ? 'Cargar resultado y cerrar…' : d.userOutcome ? 'Corregir lo que declaró' : 'Declarar si fue'}
        </Button>
        {!open ? (
          <p className="text-xs text-muted-foreground">El pedido ya está cerrado: esto sólo carga lo que dijo la persona.</p>
        ) : null}
        {done ? (
          <p role="status" className="text-xs text-status-green">
            {done}
          </p>
        ) : null}
        {error ? <ErrorText>{error.text}</ErrorText> : null}
      </div>
    )

  const willDeclare = plan?.declare ?? false
  const willClose = plan?.close ?? false

  return (
    <div className="space-y-3 rounded-md border border-border p-3">
      <p className="text-xs leading-relaxed text-muted-foreground">
        {selectedProposal ? (
          <>
            Taller: <span className="font-medium text-foreground">{selectedProposal.providerName}</span> (la propuesta
            elegida).{' '}
          </>
        ) : (
          'No hay propuesta elegida. Si fue a un taller que no estaba entre las propuestas, contalo en la nota. '
        )}
        Queda cargado a tu nombre.
      </p>

      <fieldset disabled={busy || confirming} className="space-y-3 disabled:opacity-60">
        <div>
          <legend className="mb-1 text-xs font-medium uppercase tracking-wider text-muted-foreground">¿Qué te dijo?</legend>
          <div className="flex flex-wrap gap-2" role="radiogroup">
            {choices.map((c) => (
              <Button
                key={c}
                type="button"
                size="sm"
                role="radio"
                aria-checked={choice === c}
                variant={choice === c ? 'default' : 'outline'}
                onClick={() => choose(c)}
              >
                {QUOTE_RESOLUTION_CHOICE_LABELS[c]}
              </Button>
            ))}
          </div>
          {open && !declarable && (choice === 'hired' || choice === 'not_hired') ? (
            <p className="mt-1 text-xs text-status-yellow">
              El pedido nunca se marcó respondido: se cierra con este resultado, pero no se puede declarar en nombre de
              la persona.
            </p>
          ) : null}
        </div>

        {choice === 'hired' && willDeclare && bounds ? (
          <div>
            <label htmlFor={`${formId}-performed-on`} className="mb-1 block text-xs font-medium text-muted-foreground">
              ¿Qué día se hizo el trabajo? (obligatorio)
            </label>
            <Input
              id={`${formId}-performed-on`}
              type="date"
              required
              min={bounds.min}
              max={bounds.max}
              value={performedOn}
              onChange={(e) => {
                setPerformedOn(e.target.value)
                setInvalid(null)
              }}
              className="w-44"
            />
            <p className="mt-1 text-xs text-muted-foreground">
              La fecha real, no la de hoy: del {formatPlainDay(bounds.min)} a hoy.
            </p>
          </div>
        ) : null}

        {choice === 'not_hired' && willDeclare && notHiredAvailable ? (
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor={`${formId}-not-hired-reason`} className="mb-1 block text-xs font-medium text-muted-foreground">
                ¿Por qué no fue? (opcional)
              </label>
              <select
                id={`${formId}-not-hired-reason`}
                value={notHiredReason}
                onChange={(e) => {
                  setNotHiredReason(e.target.value as QuoteNotHiredReason | '')
                  setInvalid(null)
                }}
                className="h-8 w-full max-w-xs rounded-md border border-input bg-background px-2 text-sm"
              >
                <option value="">Sin motivo</option>
                {QUOTE_NOT_HIRED_REASONS.map((r) => (
                  <option key={r} value={r}>
                    {QUOTE_NOT_HIRED_REASON_LABELS[r]}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor={`${formId}-not-hired-note`} className="mb-1 block text-xs font-medium text-muted-foreground">
                Observación (opcional)
              </label>
              <Textarea
                id={`${formId}-not-hired-note`}
                value={notHiredNote}
                maxLength={QUOTE_NOT_HIRED_NOTE_MAX}
                rows={2}
                onChange={(e) => {
                  setNotHiredNote(e.target.value)
                  setInvalid(null)
                }}
                className="text-sm"
              />
            </div>
          </div>
        ) : null}

        {willClose ? (
          <>
            <div>
              <p className="mb-1 text-xs font-medium uppercase tracking-wider text-muted-foreground">Motivo del cierre</p>
              <div className="flex flex-wrap gap-2">
                {OPERATOR_CLOSE_REASONS.map((r) => (
                  <Chip key={r} active={closeReason === r} onClick={() => setCloseReason(r)}>
                    {quoteCloseReasonLabel(r)}
                  </Chip>
                ))}
              </div>
            </div>
            <div>
              <label htmlFor={`${formId}-thread-note`} className="mb-1 block text-xs font-medium text-muted-foreground">
                Nota para el hilo (opcional) — la persona nunca la ve
              </label>
              <Textarea
                id={`${formId}-thread-note`}
                value={threadNote}
                maxLength={2000}
                rows={2}
                onChange={(e) => setThreadNote(e.target.value)}
                className="text-xs"
              />
            </div>
          </>
        ) : null}
      </fieldset>

      {invalid ? <ErrorText>{invalid}</ErrorText> : null}
      {error ? <ErrorText>{error.text}</ErrorText> : null}

      {confirming && choice && plan ? (
        <div className="rounded-md border border-status-yellow/30 bg-status-yellow-bg p-3">
          <p className="text-xs leading-relaxed text-status-yellow">
            {willDeclare ? (
              <>
                Se carga en nombre de la persona: <strong>{QUOTE_RESOLUTION_CHOICE_LABELS[choice]}</strong>. Después se
                cierra
              </>
            ) : (
              'Se cierra'
            )}{' '}
            el pedido, y es definitivo: no se reabre y no admite más notas. Motivo:{' '}
            <strong>{closeReason ? quoteCloseReasonLabel(closeReason) : '—'}</strong> · Resultado:{' '}
            <strong>{plan.operatorOutcome ? quoteOutcomeLabel(plan.operatorOutcome) : 'Sin preguntar'}</strong>.
          </p>
        </div>
      ) : null}

      <div className="flex flex-wrap gap-2">
        {error?.action === 'retry' && sent ? (
          <Button type="button" size="sm" disabled={busy} onClick={() => void send(sent)}>
            {busy ? 'Reintentando…' : 'Reintentar'}
          </Button>
        ) : (
          <Button type="button" size="sm" disabled={busy || error?.action === 'reload'} onClick={submit}>
            {busy
              ? 'Guardando…'
              : confirming
                ? willDeclare
                  ? 'Sí, guardar y cerrar'
                  : 'Sí, cerrar pedido'
                : willClose
                  ? willDeclare
                    ? 'Guardar y cerrar…'
                    : 'Cerrar pedido…'
                  : 'Guardar'}
          </Button>
        )}
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={busy}
          onClick={() => (confirming ? setConfirming(false) : setExpanded(false))}
        >
          {confirming ? 'Volver' : 'Cancelar'}
        </Button>
      </div>
    </div>
  )
}
