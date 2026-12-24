import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { useRouter } from '@tanstack/react-router'
import { Check, Copy, PhoneCall, UserRound, Users } from 'lucide-react'
import { setQuoteFinalAmountFn } from '~/fn/quote-final-amount'
import { parseAmount, amountToInput } from '~/lib/amounts'
import {
  WORK_DONE_TEXT_MAX,
  compareBudgetToPaid,
  formatPct,
  readableFinalAmountError,
  type QuoteFinalAmountResult,
  type SetQuoteFinalAmountInput,
} from '~/lib/quote-final-amount'
import {
  QUOTE_NOT_HIRED_NOTE_MAX,
  QUOTE_NOT_HIRED_REASONS,
  QUOTE_NOT_HIRED_REASON_LABELS,
  QUOTE_RESOLUTION_CHOICE_LABELS,
  actorLabel,
  availableResolutionChoices,
  hiredWorkshopWrite,
  initialResolutionChoice,
  needsHiredWorkshop,
  outsideWorkshopNote,
  parseResolvePartial,
  quoteResolutionPlan,
  canDeclareOutcomeOnBehalf,
  canSelectProposalOnBehalf,
  declareQuoteUserOutcomeOnBehalfSchema,
  performedOnBounds,
  provenanceSource,
  quoteNotHiredReasonLabel,
  readableDeclareOutcomeError,
  readableSelectProposalError,
  remainingResolveSteps,
  resolvePartialText,
  type DeclareQuoteUserOutcomeOnBehalfInput,
  type HiredWorkshopAnswer,
  type QuoteHiredWorkshopContext,
  type QuoteNotHiredReason,
  type QuoteResolveStep,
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
  getQuoteHiredWorkshopContextFn,
  resolveQuoteRequestFn,
  selectQuoteProposalOnBehalfFn,
  type ResolveQuoteRequestInput,
} from '~/fn/quote-user-flow'
import { Chip } from '~/components/Filters'
import { DuplicateCloseForm } from '~/components/QuoteRequestActions'
import { normalizeForMatch } from '~/lib/catalog'
import { Button } from '~/components/ui/button'
import { Card, CardContent } from '~/components/ui/card'
import { Input } from '~/components/ui/input'
import { Textarea } from '~/components/ui/textarea'
import { formatArs, formatDateTime } from '~/lib/format'
import { cn } from '~/lib/utils'
import type { QuoteProposal } from '~/lib/quote-proposals'
import { directContactPartnerNames, type QuoteDirectContact } from '~/lib/quote-direct-contact'

/** Los motivos de «Resultado y cierre»: todos los del operador menos «Duplicado», que tiene su propio paso. */
const RESOLUTION_CLOSE_REASONS = OPERATOR_CLOSE_REASONS.filter((r) => r !== 'duplicate')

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
/** Lo mínimo del pedido que necesita «Resultado y cierre»: lo tienen la ficha y la fila del tablero. */
export type QuoteResolveFacts = Pick<
  QuoteRequestDetail,
  'id' | 'createdAt' | 'userOutcome' | 'outcome' | 'userId' | 'status' | 'answeredAt' | 'closeReasonCode'
>

export function QuoteUserOutcomeCard({
  detail: d,
  provenance,
  selectedProposal,
  finalAmount,
  spendNoCharge = null,
  directContact = null,
}: {
  detail: QuoteRequestDetail
  provenance: QuoteUserFlowProvenance
  /** La propuesta elegida, como contexto («taller: X») y como «Presupuestado». */
  selectedProposal: QuoteProposal | null
  /** Cuánto pagó y qué le hicieron (053). `null` si no se pudo leer. */
  finalAmount: QuoteFinalAmountResult | null
  /** «¿Gastó?» de la 051, para lo cargado antes de la 053 (sin monto). */
  spendNoCharge?: boolean | null
  /** Contacto directo (054): al cerrar «Fue», con cuál de esos talleres. */
  directContact?: QuoteDirectContact | null
}) {
  const hasAccount = d.userId !== null
  const went = d.outcome === 'hired' || d.userOutcome === 'hired'
  // «Cerrar como duplicado» abre SU formulario acá mismo. El aviso vive en la
  // tarjeta: al cerrarse el pedido, el formulario se desmonta y el «hecho» queda.
  const [duplicate, setDuplicate] = useState(false)
  const [duplicateDone, setDuplicateDone] = useState<string | null>(null)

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
            reseña del taller la deja ella sola, nunca el equipo. Un duplicado o una prueba se cierra con su propio botón,
            sin cargar resultado.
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

        {went || (finalAmount?.available && (finalAmount.finalAmount !== null || finalAmount.workDoneText)) ? (
          <QuoteFinalAmountBlock
            quoteRequestId={d.id}
            finalAmount={finalAmount}
            budget={selectedProposal ? { min: selectedProposal.amountMin, max: selectedProposal.amountMax } : null}
            spendNoCharge={spendNoCharge}
          />
        ) : null}

        {duplicate ? (
          <div className="rounded-md border border-border p-3">
            <DuplicateCloseForm
              quoteRequestId={d.id}
              publicNumber={d.publicNumber}
              onDone={(text) => {
                setDuplicate(false)
                setDuplicateDone(text)
              }}
              onCancel={() => setDuplicate(false)}
            />
          </div>
        ) : (
          <QuoteResolvePanel
            facts={d}
            provenance={provenance}
            selectedProposalName={selectedProposal ? selectedProposal.providerName : null}
            finalAmount={finalAmount}
            directContact={directContact}
            otherAction={
              isOpenQuoteStatus(d.status) ? (
                <Button type="button" size="sm" variant="outline" className="gap-1.5" onClick={() => setDuplicate(true)}>
                  <Copy className="size-3.5" aria-hidden />
                  Cerrar como duplicado…
                </Button>
              ) : null
            }
          />
        )}
        {duplicateDone ? (
          <p role="status" className="text-xs text-status-green">
            {duplicateDone}
          </p>
        ) : null}
      </CardContent>
    </Card>
  )
}

/**
 * El paso de «Resultado y cierre», sin la tarjeta: lo montan la ficha y el
 * recuadro de cierre del tablero (2026-12-14), así los dos caminos cargan lo
 * mismo (resultado, fecha, motivo, monto final).
 */
export function QuoteResolvePanel({
  facts: d,
  provenance,
  selectedProposalName,
  finalAmount,
  directContact = null,
  startExpanded = false,
  otherAction = null,
  onDone,
  onCancel,
}: {
  facts: QuoteResolveFacts
  provenance: QuoteUserFlowProvenance
  /** `null` = no hay elegida; `undefined` = no se sabe (el tablero no la lee). */
  selectedProposalName: string | null | undefined
  finalAmount: QuoteFinalAmountResult | null
  directContact?: QuoteDirectContact | null
  startExpanded?: boolean
  /** Al lado del botón que abre el formulario, sólo mientras está cerrado (la ficha: «Cerrar como duplicado…»). */
  otherAction?: ReactNode
  onDone?: (text: string) => void
  onCancel?: () => void
}) {
  const open = isOpenQuoteStatus(d.status)
  const declarable = canDeclareOutcomeOnBehalf(d)
  const choices = availableResolutionChoices({ open, declarable })
  if (choices.length === 0)
    return (
      <p className="text-xs leading-relaxed text-muted-foreground">
        {d.closeReasonCode === 'cancelled_by_user'
          ? 'La persona canceló el pedido desde la app: no hay resultado que declarar.'
          : d.closeReasonCode === 'duplicate'
            ? 'Cerrado como duplicado: no hay resultado que declarar.'
            : 'El pedido está cerrado y nunca se le respondió: no hay resultado que declarar.'}
      </p>
    )
  return (
    <ResolveForm
      key={d.id}
      detail={d}
      provenance={provenance}
      selectedProposalName={selectedProposalName}
      finalAmount={finalAmount}
      directContact={directContact}
      open={open}
      declarable={declarable}
      choices={choices}
      startExpanded={startExpanded}
      otherAction={otherAction}
      onDone={onDone}
      onCancel={onCancel}
    />
  )
}

/**
 * «Presupuestado» vs «Pagó» (053) y qué le hicieron, con «Editar» para
 * corregirlo sin pasar por el cierre. Monto 0 = «Fue · no gastó» (reemplaza a la
 * tarjeta «¿Gastó en el taller?» de la 051, que el SP sigue llenando).
 */
function QuoteFinalAmountBlock({
  quoteRequestId,
  finalAmount,
  budget,
  spendNoCharge,
}: {
  quoteRequestId: string
  finalAmount: QuoteFinalAmountResult | null
  budget: { min: number | null; max: number | null } | null
  spendNoCharge: boolean | null
}) {
  const router = useRouter()
  const formId = useId()
  const [editing, setEditing] = useState(false)
  const [amount, setAmount] = useState('')
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  if (!finalAmount) return null
  if (!finalAmount.available)
    return <p className="text-xs text-status-yellow">Falta aplicar la migración 053: no se puede cargar cuánto pagó.</p>

  const paid = finalAmount.finalAmount
  const cmp = compareBudgetToPaid(budget, paid)
  const budgetText =
    budget && (budget.min !== null || budget.max !== null)
      ? budget.min !== null && budget.max !== null && budget.min !== budget.max
        ? `${formatArs(budget.min)} a ${formatArs(budget.max)}`
        : formatArs((budget.min ?? budget.max) as number)
      : null

  async function save() {
    const parsed = amount.trim() === '' ? null : parseAmount(amount)
    if (amount.trim() !== '' && parsed === null) {
      setError('El monto no se entiende. Escribilo como 185.000 o 185000.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      await setQuoteFinalAmountFn({ data: { quoteRequestId, finalAmount: parsed, workDoneText: text.trim() || null } })
      setEditing(false)
      await router.invalidate()
    } catch (cause) {
      setError(readableFinalAmountError(cause))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="rounded-md border border-border p-3">
      <dl className="grid gap-3 text-sm sm:grid-cols-3">
        <div>
          <dt className="mb-0.5 text-xs font-medium uppercase tracking-wider text-muted-foreground">Presupuestado</dt>
          <dd className="tabular-nums">{budgetText ?? <span className="text-muted-foreground">sin propuesta elegida</span>}</dd>
        </div>
        <div>
          <dt className="mb-0.5 text-xs font-medium uppercase tracking-wider text-muted-foreground">Pagó</dt>
          <dd className="tabular-nums">
            {paid === null ? (
              <span className="text-muted-foreground">
                {spendNoCharge === true ? 'no gastó (sin monto)' : spendNoCharge === false ? 'gastó (sin monto)' : 'no se sabe'}
              </span>
            ) : paid === 0 ? (
              'No gastó ($ 0)'
            ) : (
              formatArs(paid)
            )}
          </dd>
        </div>
        <div>
          <dt className="mb-0.5 text-xs font-medium uppercase tracking-wider text-muted-foreground">Diferencia</dt>
          <dd className="tabular-nums">
            {cmp.kind === 'within' ? (
              'dentro de lo presupuestado'
            ) : (cmp.kind === 'above' || cmp.kind === 'below') && cmp.pct !== null ? (
              <span className={cn(cmp.kind === 'above' ? 'text-status-red' : 'text-status-green')}>
                {formatPct(cmp.pct)} {cmp.kind === 'above' ? 'más' : 'menos'}
              </span>
            ) : (
              <span className="text-muted-foreground">—</span>
            )}
          </dd>
        </div>
      </dl>
      {finalAmount.workDoneText ? (
        <p className="mt-2 whitespace-pre-wrap text-sm">
          <span className="text-xs font-medium uppercase tracking-wider text-muted-foreground">Qué le hicieron: </span>
          {finalAmount.workDoneText}
        </p>
      ) : null}
      {finalAmount.setAt ? (
        <p className="mt-1 text-xs text-muted-foreground">
          Cargado por {finalAmount.setByEmail ?? 'el equipo'}, {formatDateTime(finalAmount.setAt)} UTC.
        </p>
      ) : null}

      {editing ? (
        <div className="mt-3 space-y-2">
          <FinalAmountFields formId={formId} amount={amount} onAmount={setAmount} text={text} onText={setText} />
          {error ? <ErrorText>{error}</ErrorText> : null}
          <div className="flex gap-2">
            <Button type="button" size="sm" disabled={busy} onClick={() => void save()}>
              {busy ? 'Guardando…' : 'Guardar'}
            </Button>
            <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setEditing(false)}>
              Cancelar
            </Button>
          </div>
        </div>
      ) : (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="mt-2 h-7 px-2 text-xs"
          onClick={() => {
            setAmount(paid !== null ? amountToInput(paid) : '')
            setText(finalAmount.workDoneText ?? '')
            setError(null)
            setEditing(true)
          }}
        >
          {paid === null && !finalAmount.workDoneText ? 'Cargar cuánto pagó' : 'Editar'}
        </Button>
      )}
    </div>
  )
}

/** Los dos campos de «Fue»: monto (con «No gastó» = $0) y qué le hicieron. */
function FinalAmountFields({
  formId,
  amount,
  onAmount,
  text,
  onText,
}: {
  formId: string
  amount: string
  onAmount: (v: string) => void
  text: string
  onText: (v: string) => void
}) {
  return (
    <div className="grid gap-3 rounded-md border border-brand/30 bg-brand-soft p-3 sm:grid-cols-2">
      <div>
        <label htmlFor={`${formId}-final-amount`} className="mb-1 block text-sm font-medium">
          ¿Cuánto terminó pagando?
        </label>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            id={`${formId}-final-amount`}
            inputMode="decimal"
            value={amount}
            onChange={(e) => onAmount(e.target.value)}
            placeholder="$ 185.000"
            className="w-40 bg-card tabular-nums"
          />
          <Button
            type="button"
            size="sm"
            variant={amount.trim() === '0' ? 'default' : 'outline'}
            onClick={() => onAmount('0')}
            className="h-8 text-xs"
          >
            No gastó ($ 0)
          </Button>
        </div>
        <p className="mt-1 text-xs text-muted-foreground">
          En pesos. No pisa el monto de la propuesta: se guardan los dos. Vacío = no se sabe.
        </p>
      </div>
      <div>
        <label htmlFor={`${formId}-work-done`} className="mb-1 block text-sm font-medium">
          ¿Qué le terminaron haciendo?
        </label>
        <Textarea
          id={`${formId}-work-done`}
          value={text}
          maxLength={WORK_DONE_TEXT_MAX}
          rows={2}
          onChange={(e) => onText(e.target.value)}
          placeholder="Cambio de pastillas y rectificado de discos"
          className="bg-card text-sm"
        />
      </div>
    </div>
  )
}

function workshopAnswerLabel(a: HiredWorkshopAnswer, ctx: QuoteHiredWorkshopContext): string {
  if (a.kind === 'proposal') return ctx.proposals.find((p) => p.id === a.proposalId)?.name ?? '—'
  if (a.kind === 'partner') return ctx.partners.find((p) => p.id === a.partnerId)?.name ?? '—'
  if (a.kind === 'outside') return a.name.trim() ? `${a.name.trim()} (de afuera)` : 'uno de afuera'
  return 'no se sabe (va a quedar en «Sin taller asignado»)'
}

/**
 * «¿A qué taller fue?» (2026-12-24), sólo cuando «Fue» no tiene taller: sin él
 * el trabajo no se puede liquidar. Primero las propuestas del pedido, después
 * la red, y «de afuera» o «no sé». Obliga a contestar, no a saber.
 */
function HiredWorkshopField({
  context,
  open,
  value,
  onChange,
}: {
  context: QuoteHiredWorkshopContext
  open: boolean
  value: HiredWorkshopAnswer | null
  onChange: (v: HiredWorkshopAnswer) => void
}) {
  const id = useId()
  const [query, setQuery] = useState('')
  // Cerrado no se puede elegir una propuesta de afuera (el backend no deja, y
  // tampoco hay nota donde escribirlo): sólo las de la red, por atribución.
  const proposals = context.proposals.filter((p) => open || (p.partnerId !== null && context.attributionAvailable))
  const inProposals = new Set(context.proposals.map((p) => p.partnerId))
  const q = normalizeForMatch(query)
  const matches = q ? context.partners.filter((p) => !inProposals.has(p.id) && normalizeForMatch(p.name).includes(q)) : []
  const chosen = value?.kind === 'partner' ? context.partners.find((p) => p.id === value.partnerId) : undefined

  return (
    <fieldset className="space-y-2 rounded-md border border-status-yellow/30 p-3">
      <legend className="px-1 text-sm font-medium">¿A qué taller fue?</legend>
      {proposals.length > 0 ? (
        <div>
          <p className="mb-1 text-xs text-muted-foreground">Las propuestas de este pedido</p>
          <div className="flex flex-wrap gap-2">
            {proposals.map((p) => (
              <Chip
                key={p.id}
                active={value?.kind === 'proposal' && value.proposalId === p.id}
                onClick={() => onChange({ kind: 'proposal', proposalId: p.id })}
              >
                {p.name}
                {p.partnerId === null ? ' (de afuera)' : ''}
              </Chip>
            ))}
          </div>
        </div>
      ) : null}
      {context.attributionAvailable ? (
        <div>
          <label htmlFor={`${id}-q`} className="mb-1 block text-xs text-muted-foreground">
            Otro proveedor de la red
          </label>
          {chosen ? (
            <Chip active onClick={() => setQuery(chosen.name)}>
              {chosen.name}
              {chosen.zone ? ` · ${chosen.zone}` : ''}
            </Chip>
          ) : null}
          <Input
            id={`${id}-q`}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            // Enter acá elige el primero; no manda el formulario.
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return
              e.preventDefault()
              if (matches[0]) {
                onChange({ kind: 'partner', partnerId: matches[0].id })
                setQuery('')
              }
            }}
            placeholder="Buscar por nombre"
            autoComplete="off"
            className={cn('max-w-xs', chosen && 'mt-2')}
          />
          {q ? (
            <ul className="mt-1 max-h-44 max-w-md overflow-y-auto rounded-md border border-border bg-card">
              {matches.length === 0 ? (
                <li className="px-3 py-2 text-xs text-muted-foreground">Ningún proveedor activo con ese nombre.</li>
              ) : (
                matches.slice(0, 30).map((p) => (
                  <li key={p.id}>
                    <button
                      type="button"
                      onClick={() => {
                        onChange({ kind: 'partner', partnerId: p.id })
                        setQuery('')
                      }}
                      className="block w-full px-3 py-1.5 text-left text-sm hover:bg-secondary focus-visible:bg-secondary focus-visible:outline-none"
                    >
                      {p.name}
                      {p.zone ? <span className="text-xs text-muted-foreground"> · {p.zone}</span> : null}
                    </button>
                  </li>
                ))
              )}
            </ul>
          ) : null}
        </div>
      ) : (
        <p className="text-xs text-status-yellow">
          Falta la migración 038 en esta base: no se puede asignar un proveedor sin propuesta.
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {open ? (
          <Chip active={value?.kind === 'outside'} onClick={() => onChange({ kind: 'outside', name: '' })}>
            Fue a un taller de afuera
          </Chip>
        ) : null}
        <Chip tone="warn" active={value?.kind === 'unknown'} onClick={() => onChange({ kind: 'unknown' })}>
          No sé
        </Chip>
      </div>
      {value?.kind === 'outside' ? (
        <div>
          <Input
            aria-label="Nombre del taller de afuera"
            value={value.name}
            maxLength={120}
            onChange={(e) => onChange({ kind: 'outside', name: e.target.value })}
            placeholder="¿Cuál? (opcional)"
            className="max-w-xs"
          />
          <p className="mt-1 text-xs text-muted-foreground">Queda escrito en la nota del cierre.</p>
        </div>
      ) : null}
      {value?.kind === 'unknown' || value?.kind === 'outside' ? (
        <p className="text-xs text-status-yellow">Va a quedar en «Sin taller asignado» (Pedidos › Contratados).</p>
      ) : null}
    </fieldset>
  )
}

type ResolveError = { text: string; action: QuoteUserFlowErrorAction }

/** Los pasos que lleva un pedido, en el orden en que se guardan. */
function stepsOf(p: ResolveQuoteRequestInput): Array<QuoteResolveStep> {
  const steps: Array<QuoteResolveStep> = []
  if (p.workshop || p.directPartnerId) steps.push('workshop')
  if (p.finalAmount) steps.push('finalAmount')
  if (p.declaration) steps.push('declaration')
  if (p.close) steps.push('close')
  return steps
}

/** El error del paso unificado. `sent` = los pasos que iban: con un guardado a medias dice cuáles entraron. */
function readableResolveError(cause: unknown, sent: ReadonlyArray<QuoteResolveStep>): ResolveError {
  const raw = cause instanceof Error ? cause.message : String(cause)
  const partial = parseResolvePartial(cause)
  if (partial) {
    const inner = readableResolveError(new Error(partial.error), sent.filter((s) => !partial.saved.includes(s)))
    const why = inner.text.replace(/ ?No se guardó nada(?=[.:])[.:]?/g, '').trim()
    return {
      text: `${resolvePartialText(sent, partial.saved)} ${why}${inner.action === 'reload' ? '' : ' «Reintentar» manda sólo lo que falta.'}`,
      action: inner.action === 'reload' ? 'reload' : 'retry',
    }
  }
  if (raw.includes('PARTNER_FEES_UNAVAILABLE'))
    return { text: 'Falta aplicar la migración 038 en esta base: no se puede asignar el taller.', action: 'fix' }
  if (raw.includes('FEE_ALREADY_CHARGED'))
    return { text: 'Ese trabajo ya se avisó o se cobró a otro proveedor: no se puede cambiar el taller desde acá.', action: 'fix' }
  // El primero que faltaba es el que falló: los pasos van en orden.
  const readable = sent[0] === 'workshop' ? readableSelectProposalError(cause) : readableDeclareOutcomeError(cause)
  if (readable) return readable
  return {
    text: readableQuoteRequestError(cause),
    action: raw.includes('INVALID_QUOTE_REQUEST_TRANSITION') || raw.includes('QUOTE_REQUEST_NOT_FOUND') ? 'reload' : 'fix',
  }
}

function ResolveForm({
  detail: d,
  provenance,
  selectedProposalName,
  finalAmount,
  directContact,
  open,
  declarable,
  choices,
  startExpanded,
  otherAction,
  onDone,
  onCancel,
}: {
  detail: QuoteResolveFacts
  provenance: QuoteUserFlowProvenance
  selectedProposalName: string | null | undefined
  finalAmount: QuoteFinalAmountResult | null
  directContact: QuoteDirectContact | null
  open: boolean
  declarable: boolean
  choices: ReadonlyArray<QuoteResolutionChoice>
  startExpanded: boolean
  otherAction: ReactNode
  onDone?: (text: string) => void
  onCancel?: () => void
}) {
  // Monto final y qué le hicieron (053), sólo con «Fue» y con la migración aplicada.
  const finalAmountAvailable = finalAmount?.available === true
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
  const [paidInput, setPaidInput] = useState('')
  // Contacto directo: con cuál taller fue. Con uno solo, ése.
  const [directPartnerId, setDirectPartnerId] = useState<string>(
    directContact && directContact.partners.length === 1 ? (directContact.partners[0]?.id ?? '') : '',
  )
  const [workDone, setWorkDone] = useState('')
  // «¿A qué taller fue?»: se lee al abrir. `null` = cargando; `error` = no se pudo leer.
  const [workshops, setWorkshops] = useState<QuoteHiredWorkshopContext | { error: string } | null>(null)
  const [workshop, setWorkshop] = useState<HiredWorkshopAnswer | null>(null)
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
  const workshopCtx = workshops && !('error' in workshops) ? workshops : null
  const asksWorkshop = workshopCtx !== null && needsHiredWorkshop(choice, workshopCtx, directContact !== null)

  function loadWorkshops() {
    // El contacto directo ya pregunta con cuál de sus talleres fue.
    if (directContact) return
    setWorkshops(null)
    getQuoteHiredWorkshopContextFn({ data: { quoteRequestId: d.id } })
      .then(setWorkshops)
      .catch((cause: unknown) => setWorkshops({ error: readableQuoteRequestError(cause) }))
  }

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
    setPaidInput(finalAmount?.available && finalAmount.finalAmount !== null ? amountToInput(finalAmount.finalAmount) : '')
    setWorkDone(finalAmount?.available ? (finalAmount.workDoneText ?? '') : '')
    setInvalid(null)
    setError(null)
    setDone(null)
    setSent(null)
    setConfirming(false)
    setChoice(null)
    setWorkshop(null)
    loadWorkshops()
    const initial = initialResolutionChoice(d, choices)
    if (initial) choose(initial)
    setExpanded(true)
  }

  // En el tablero el recuadro ya es el paso: arranca abierto (en el navegador,
  // por el «hoy» de los límites de fecha).
  useEffect(() => {
    if (startExpanded) start()
  }, [])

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
      const text =
        result.declared && result.closed
          ? 'Se guardó lo que dijo la persona y se cerró el pedido.'
          : result.closed
            ? 'Pedido cerrado.'
            : result.declared
              ? open
                ? 'Se guardó lo que dijo la persona. El pedido sigue abierto.'
                : 'Se guardó lo que dijo la persona.'
              : 'Se guardó.'
      setDone(text)
      await router.invalidate()
      onDone?.(text)
    } catch (cause) {
      const readable = readableResolveError(cause, stepsOf(payload))
      setError(readable)
      // Lo que ya entró no se repite: el reintento manda sólo lo que falta.
      const partial = parseResolvePartial(cause)
      if (partial) {
        const rest = remainingResolveSteps(payload, partial.saved)
        if (partial.saved.includes('workshop')) delete rest.directPartnerId
        setSent(rest)
      }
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
    let final: SetQuoteFinalAmountInput | undefined
    if (choice === 'hired' && finalAmountAvailable) {
      const parsedPaid = paidInput.trim() === '' ? null : parseAmount(paidInput)
      if (paidInput.trim() !== '' && parsedPaid === null) {
        setInvalid('El monto que pagó no se entiende. Escribilo como 185.000 o 185000.')
        return null
      }
      const before = finalAmount?.available ? finalAmount : null
      const changed =
        parsedPaid !== (before?.finalAmount ?? null) || (workDone.trim() || null) !== (before?.workDoneText ?? null)
      if (changed) final = { quoteRequestId: d.id, finalAmount: parsedPaid, workDoneText: workDone.trim() || null }
    }
    if (choice === 'hired' && !directContact && !workshopCtx) {
      setInvalid(
        workshops === null
          ? 'Esperá un segundo: se está leyendo si ya tiene taller.'
          : 'No se pudo leer si ya tiene taller. Tocá «Volver a leer».',
      )
      return null
    }
    if (asksWorkshop && !workshop) {
      setInvalid('Elegí a qué taller fue. Si no sabés, elegí «No sé».')
      return null
    }
    const workshopWrite =
      asksWorkshop && workshop && workshopCtx ? hiredWorkshopWrite(workshop, workshopCtx.proposals, open) : null
    const outsideNote = asksWorkshop && workshop?.kind === 'outside' ? outsideWorkshopNote(workshop.name) : null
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
        internalNote:
          [outsideNote, threadNote.trim().replace(/\s+/g, ' ')].filter(Boolean).join('. ').slice(0, 2000) || undefined,
      }
    }
    setInvalid(null)
    const direct = choice === 'hired' && directContact && directPartnerId ? directPartnerId : undefined
    if (!declaration && !close && !final && !direct && !workshopWrite) {
      setInvalid('No hay nada para guardar.')
      return null
    }
    return {
      quoteRequestId: d.id,
      declaration,
      close,
      finalAmount: final,
      directPartnerId: direct,
      workshop: workshopWrite ?? undefined,
    }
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
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" variant={open ? 'default' : 'outline'} onClick={start} className="gap-1.5">
            <PhoneCall className="size-3.5" aria-hidden />
            {open ? 'Cargar resultado y cerrar…' : d.userOutcome ? 'Corregir lo que declaró' : 'Declarar si fue'}
          </Button>
          {otherAction}
        </div>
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
        {directContact ? (
          <>
            Contacto directo: se le pasó el contacto de{' '}
            <span className="font-medium text-foreground">{directContactPartnerNames(directContact)}</span>.{' '}
          </>
        ) : selectedProposalName ? (
          <>
            Taller: <span className="font-medium text-foreground">{selectedProposalName}</span> (la propuesta elegida).{' '}
          </>
        ) : workshopCtx?.selectedName || workshopCtx?.attributedName ? (
          <>
            Taller:{' '}
            <span className="font-medium text-foreground">{workshopCtx.selectedName ?? workshopCtx.attributedName}</span>{' '}
            ({workshopCtx.selectedName ? 'la propuesta elegida' : 'asignado en Liquidaciones'}).{' '}
          </>
        ) : null}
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

        {choice === 'hired' && directContact && directContact.partners.length > 0 ? (
          <div>
            <label htmlFor={`${formId}-direct-partner`} className="mb-1 block text-sm font-medium">
              ¿Con cuál taller lo hizo?
            </label>
            <select
              id={`${formId}-direct-partner`}
              value={directPartnerId}
              onChange={(e) => setDirectPartnerId(e.target.value)}
              className="h-8 w-full max-w-xs rounded-md border border-input bg-background px-2 text-sm"
            >
              <option value="">No se sabe / con otro</option>
              {directContact.partners.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <p className="mt-1 text-xs text-muted-foreground">
              Contacto directo: el taller elegido queda atribuido en Liquidaciones (se cobra igual que cualquier trabajo
              confirmado, salvo que sea su taller de cabecera).
            </p>
          </div>
        ) : null}

        {choice === 'hired' && !directContact ? (
          workshops === null ? (
            <p className="text-xs text-muted-foreground">Leyendo si ya tiene taller…</p>
          ) : 'error' in workshops ? (
            <p className="text-xs text-status-red">
              No se pudo leer si ya tiene taller: {workshops.error}{' '}
              <button type="button" onClick={loadWorkshops} className="font-medium underline">
                Volver a leer
              </button>
            </p>
          ) : asksWorkshop ? (
            <HiredWorkshopField
              context={workshops}
              open={open}
              value={workshop}
              onChange={(v) => {
                setWorkshop(v)
                setInvalid(null)
              }}
            />
          ) : null
        ) : null}

        {choice === 'hired' && finalAmountAvailable ? (
          <FinalAmountFields
            formId={formId}
            amount={paidInput}
            onAmount={(v) => {
              setPaidInput(v)
              setInvalid(null)
            }}
            text={workDone}
            onText={setWorkDone}
          />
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
                {/* «Duplicado» va aparte: «Cerrar como duplicado» (2026-12-14). */}
                {RESOLUTION_CLOSE_REASONS.map((r) => (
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
            <strong>{plan.operatorOutcome ? quoteOutcomeLabel(plan.operatorOutcome) : 'Sin preguntar'}</strong>
            {choice === 'hired' && paidInput.trim() !== '' && parseAmount(paidInput) !== null ? (
              <>
                {' '}
                · Pagó: <strong>{parseAmount(paidInput) === 0 ? 'no gastó' : formatArs(parseAmount(paidInput) as number)}</strong>
              </>
            ) : null}
            {asksWorkshop && workshop && workshopCtx ? (
              <>
                {' '}
                · Taller: <strong>{workshopAnswerLabel(workshop, workshopCtx)}</strong>
              </>
            ) : null}
            .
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
          onClick={() => (confirming ? setConfirming(false) : onCancel ? onCancel() : setExpanded(false))}
        >
          {confirming ? 'Volver' : 'Cancelar'}
        </Button>
      </div>
    </div>
  )
}
