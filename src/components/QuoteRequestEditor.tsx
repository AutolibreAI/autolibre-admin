import { useRef, useState } from 'react'
import { useRouter } from '@tanstack/react-router'
import { MapPin, Pencil } from 'lucide-react'
import {
  editQuoteRequestProblems,
  normalizeQuoteCampaign,
  quoteChannelLabel,
  readableQuoteRequestDataError,
  type QuoteRequestDetail,
  type QuoteRequestOrigin,
  type QuoteRequestPartsSupply,
  type QuoteRequestTiming,
} from '~/lib/quote-requests'
import { identifyEditedPlateFn, updateQuoteRequestFn } from '~/fn/quote-requests'
import { amountToInput, parseAmount } from '~/lib/amounts'
import {
  EMPTY_TIMING,
  QuoteCampaignField,
  QuoteOriginField,
  QuoteTimingFields,
  timingPayload,
  type QuoteTimingState,
} from '~/components/QuoteTimingFields'
import { Button } from '~/components/ui/button'
import { Input } from '~/components/ui/input'
import { Textarea } from '~/components/ui/textarea'
import { Sheet, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from '~/components/ui/sheet'
import { cn } from '~/lib/utils'
import type { ReactNode } from 'react'

/**
 * Editar los datos de un pedido ya creado — contacto, vehículo y qué necesita —
 * vía `ops.update_quote_request` (migración 018; sin ubicación desde la 028).
 *
 * Existe porque el pedido casi nunca llega completo: por WhatsApp la persona
 * escribe "necesito un service" y el auto, la patente y dónde está los va
 * soltando en la charla. Sin esto no había dónde anotarlos más que en el hilo
 * de notas, y las plantillas y el panel de candidatos no los veían.
 *
 * ── Reemplazo completo ──────────────────────────────────────────────────────
 *
 * El formulario manda TODOS los campos y lo que queda guardado es lo que se ve:
 * vaciar un campo opcional lo borra. Se siembra con la ficha actual cada vez
 * que se abre, así que reabrir después de guardar muestra lo nuevo.
 *
 * ── Lo que NO se edita, y el formulario lo dice ─────────────────────────────
 *
 * - La ubicación, ni la tipeada ni la del GPS (desde el 2026-11-09). Se corrige
 *   con «Corregir ubicación» (`QuoteRequestLocationEditor`, HTTP al backend),
 *   su ÚNICO camino de escritura. Mandarla acá "tal cual estaba" pisaría una
 *   corrección hecha mientras este formulario estaba abierto. Se muestra de
 *   sólo lectura.
 * - `raw_submission`: lo que mandó la persona queda intacto al pie de la
 *   ficha, así que corregir la descripción no pierde el original.
 * - Canal, cuenta, vehículo vinculado y estado: ver `updateQuoteRequestSchema`.
 */
export function QuoteRequestEditor({ detail }: { detail: QuoteRequestDetail }) {
  const router = useRouter()

  const [open, setOpen] = useState(false)
  const [contactName, setContactName] = useState('')
  const [contactPhone, setContactPhone] = useState('')
  const [contactEmail, setContactEmail] = useState('')
  const [plate, setPlate] = useState('')
  const [vehicleText, setVehicleText] = useState('')
  const [description, setDescription] = useState('')
  const [declaredAmount, setDeclaredAmount] = useState('')
  const [timing, setTiming] = useState<QuoteTimingState>(EMPTY_TIMING)
  const [origin, setOrigin] = useState<QuoteRequestOrigin | ''>('')
  const [campaign, setCampaign] = useState('')

  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const inFlight = useRef(false)

  // chk_quote_requests_user_has_plate: con cuenta, la base exige patente.
  const plateRequired = detail.userId !== null

  function seed() {
    setContactName(detail.contactName ?? '')
    setContactPhone(detail.contactPhone)
    setContactEmail(detail.contactEmail ?? '')
    setPlate(detail.plate ?? '')
    setVehicleText(detail.vehicleText ?? '')
    setDescription(detail.description)
    setDeclaredAmount(detail.declaredAmount === null ? '' : amountToInput(detail.declaredAmount))
    const t = detail.timingAndParts
    setTiming(
      t.available
        ? {
            timing: (t.timing ?? '') as QuoteRequestTiming | '',
            preferredDate: t.preferredDate ?? '',
            partsSupply: (t.partsSupply ?? '') as QuoteRequestPartsSupply | '',
          }
        : EMPTY_TIMING,
    )
    setOrigin(detail.origin.available ? ((detail.origin.origin ?? '') as QuoteRequestOrigin | '') : '')
    setCampaign(detail.attribution?.campaign ?? '')
    setError(null)
  }

  function handleOpenChange(next: boolean) {
    if (next) seed()
    setOpen(next)
  }

  // Por qué no se puede guardar, campo por campo: «Guardar» apagado sin decir
  // el motivo se lee como que el formulario se trabó (bug del 2026-12-16).
  const problems = editQuoteRequestProblems({
    contactPhone,
    description,
    plate,
    plateRequired,
    declaredAmount,
    amountValid: declaredAmount.trim() === '' || parseAmount(declaredAmount) !== null,
    timing: detail.timingWritable ? timing : null,
    campaign: detail.campaignWritable ? campaign : null,
  })
  const problemList = Object.values(problems)
  const canSave = problemList.length === 0

  // La campaña viaja SÓLO si cambió: guardar el resto del formulario no
  // reescribe la que mandó la web.
  const campaignChanged =
    detail.campaignWritable &&
    normalizeQuoteCampaign(campaign) !== normalizeQuoteCampaign(detail.attribution?.campaign ?? '')

  async function save() {
    if (!canSave || inFlight.current) return

    // «180.000» son ciento ochenta mil, como en el resto del panel.
    const amount = declaredAmount.trim() === '' ? null : parseAmount(declaredAmount)

    inFlight.current = true
    setBusy(true)
    setError(null)
    try {
      await updateQuoteRequestFn({
        data: {
          quoteRequestId: detail.id,
          contactPhone,
          description,
          contactName,
          contactEmail,
          plate,
          vehicleText,
          declaredAmount: amount,
          // Sin la 036 (o sin la 0143) no viajan: el servidor no los toca.
          ...(detail.timingWritable ? timingPayload(timing) : {}),
          ...(detail.origin.available && detail.enteredManually ? { origin: origin === '' ? null : origin } : {}),
          ...(campaignChanged ? { campaign } : {}),
        },
      })
      // Ya está guardado: se cierra ACÁ. Releer la ficha (que también le pregunta
      // al backend) y reconocer la patente tardan, y con el panel abierto lo
      // dejaban trabado; si se cerraba y se volvía a abrir, seguía deshabilitado.
      setOpen(false)
      void refreshAfterSave()
    } catch (cause) {
      const raw = cause instanceof Error ? cause.message : String(cause)
      setError(readableQuoteRequestDataError(raw))
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  async function refreshAfterSave() {
    await router.invalidate()
    // Sólo si hay una patente que reconocer. Si el operador acaba de VACIAR el
    // vehículo, no se le vuelve a llenar.
    const plateChanged = plate.trim().toUpperCase() !== (detail.plate ?? '')
    const clearedVehicle = vehicleText.trim() === '' && (detail.vehicleText ?? '') !== ''
    if (plate.trim() === '' || (clearedVehicle && !plateChanged)) return
    const { changed } = await identifyEditedPlateFn({ data: { quoteRequestId: detail.id } }).catch(() => ({ changed: false }))
    if (changed) await router.invalidate()
  }

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        // Mientras se guarda no se cierra: el resultado se tiene que ver.
        if (!next && inFlight.current) return
        handleOpenChange(next)
      }}
    >
      <SheetTrigger asChild>
        <Button size="sm" variant="outline" className="gap-1.5 shadow-none">
          <Pencil className="size-3.5" aria-hidden />
          Editar datos
        </Button>
      </SheetTrigger>

      <SheetContent side="right" className="w-full max-w-full bg-card sm:w-[30rem]">
        <form
          className="flex h-full min-h-0 flex-col"
          // Los motivos se dicen al lado del campo, no con el globo del navegador.
          noValidate
          onSubmit={(e) => {
            e.preventDefault()
            void save()
          }}
        >
          <div className="border-b border-border px-5 py-4 pr-10">
            <SheetTitle>Editar datos del pedido</SheetTitle>
            <SheetDescription className="mt-0.5 leading-relaxed">
              Para ir completando lo que la persona cuenta después. Lo que dejes vacío se borra. El estado, las notas y
              los presupuestos se manejan aparte.
            </SheetDescription>
          </div>

          <div className="min-h-0 flex-1 space-y-6 overflow-y-auto px-5 py-5">
            {!detail.enteredManually ? (
              <p className="rounded-md border border-border bg-secondary px-3 py-2 text-xs leading-relaxed text-muted-foreground">
                Llegó por {quoteChannelLabel(detail.channel)}. Lo que mandó la persona queda tal cual en{' '}
                <code className="font-mono">raw_submission</code>, al pie de la ficha, y ese original no se edita. Acá
                corregís la copia de trabajo: es la que usan las plantillas, el despacho y las propuestas.
              </p>
            ) : null}

            <Group title="Contacto">
              <div className="grid grid-cols-2 gap-3">
                <TextField id="qre-name" label="Nombre" optional value={contactName} onChange={setContactName} disabled={busy} />
                <TextField
                  id="qre-phone"
                  label="Teléfono"
                  value={contactPhone}
                  onChange={setContactPhone}
                  disabled={busy}
                  problem={problems.contactPhone}
                  inputClassName="font-mono tabular-nums"
                />
              </div>
              <TextField
                id="qre-email"
                label="Email"
                optional
                type="email"
                value={contactEmail}
                onChange={setContactEmail}
                disabled={busy}
              />
            </Group>

            <Group title="Vehículo">
              <TextField
                id="qre-vehicle"
                label="Vehículo"
                optional
                value={vehicleText}
                onChange={setVehicleText}
                disabled={busy}
                maxLength={200}
                placeholder="Peugeot 208 1.6 2019"
                hint={
                  detail.vehicleId
                    ? 'Este pedido ya tiene un vehículo vinculado; si los dos están, las plantillas usan el vinculado.'
                    : 'Como lo cuente la persona. Lo usan las plantillas mientras no haya un vehículo vinculado.'
                }
              />
              <TextField
                id="qre-plate"
                label="Patente"
                optional={!plateRequired}
                value={plate}
                onChange={setPlate}
                disabled={busy}
                placeholder="AB123CD"
                problem={problems.plate}
                inputClassName="font-mono uppercase"
                hint={plateRequired ? 'Obligatoria: el pedido está asociado a una cuenta de AutoLibre.' : undefined}
              />
            </Group>

            <Group title="Pedido">
              <div className="space-y-1.5">
                <FieldLabel htmlFor="qre-description">Qué necesita</FieldLabel>
                <Textarea
                  id="qre-description"
                  value={description}
                  disabled={busy}
                  rows={5}
                  aria-invalid={problems.description ? true : undefined}
                  onChange={(e) => setDescription(e.currentTarget.value)}
                  className="min-h-28 shadow-none"
                />
                <Problem text={problems.description} />
              </div>
              <TextField
                id="qre-amount"
                label="Monto declarado"
                optional
                inputMode="decimal"
                placeholder="180.000"
                problem={problems.declaredAmount}
                value={declaredAmount}
                onChange={setDeclaredAmount}
                disabled={busy}
                hint="Lo que dice que le cotizaron en otro lado. Se asume ARS."
              />
            </Group>

            {detail.timingWritable ? (
              <Group title="Para cuándo y repuestos">
                <QuoteTimingFields idPrefix="qre" value={timing} onChange={setTiming} disabled={busy} />
                {detail.channel === 'app' ? (
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    En un pedido de la app esto lo contestó la persona: cambialo sólo si te lo corrigió.
                  </p>
                ) : null}
              </Group>
            ) : null}

            {detail.origin.available && detail.enteredManually ? (
              <Group title="Origen">
                <QuoteOriginField id="qre-origin" value={origin} onChange={setOrigin} disabled={busy} refText={description} />
              </Group>
            ) : null}

            {detail.campaignWritable ? (
              <Group title="Campaña">
                <QuoteCampaignField id="qre-campaign" value={campaign} onChange={setCampaign} disabled={busy} />
                {!detail.enteredManually && detail.attribution?.campaign ? (
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    Ésta la trajo el link de la web. Cambiala sólo si sabés que es otra: el valor anterior queda en la
                    auditoría.
                  </p>
                ) : null}
              </Group>
            ) : null}

            <Group title="Zona">
              <div className="flex gap-2 rounded-md border border-border bg-secondary px-3 py-2 text-sm">
                <MapPin className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                <div className="min-w-0">
                  <div>{detail.locationAddress ?? <span className="text-muted-foreground">Sin cargar</span>}</div>
                  {detail.locationAddress ? (
                    <div className="text-xs text-muted-foreground">
                      {[detail.locationLocality, detail.locationProvince].filter(Boolean).join(', ') || 'sin localidad'}
                      {' · '}
                      {detail.locationSource === 'device' ? 'GPS del teléfono' : 'tipeada'}
                    </div>
                  ) : null}
                  <div className="mt-1 text-xs leading-relaxed text-muted-foreground">
                    No se edita acá: se corrige con «Corregir ubicación», en la tarjeta Pedido de la ficha. Así una
                    corrección hecha mientras tanto (desde la ficha o desde la app) no se pisa al guardar estos datos.
                  </div>
                </div>
              </div>
            </Group>

            {error ? (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            ) : null}
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-border px-5 py-4">
            {/* El campo con el problema puede haber quedado arriba, fuera de la vista. */}
            {problemList.length > 0 ? (
              <p role="status" className="mr-auto text-xs text-destructive">
                No se puede guardar: {problemList[0]}
              </p>
            ) : null}
            <Button type="button" variant="ghost" disabled={busy} onClick={() => setOpen(false)}>
              Cancelar
            </Button>
            <Button type="submit" disabled={!canSave || busy}>
              {busy ? 'Guardando…' : 'Guardar'}
            </Button>
          </div>
        </form>
      </SheetContent>
    </Sheet>
  )
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-3">
      <h3 className="font-heading text-sm font-semibold">{title}</h3>
      {children}
    </section>
  )
}

function FieldLabel({ htmlFor, children }: { htmlFor: string; children: ReactNode }) {
  return (
    <label htmlFor={htmlFor} className="block text-xs font-medium uppercase tracking-wider text-muted-foreground">
      {children}
    </label>
  )
}

function TextField({
  id,
  label,
  optional,
  value,
  onChange,
  disabled,
  type = 'text',
  placeholder,
  maxLength,
  hint,
  problem,
  inputMode,
  inputClassName,
}: {
  id: string
  label: string
  optional?: boolean
  value: string
  onChange: (v: string) => void
  disabled?: boolean
  type?: 'text' | 'email'
  placeholder?: string
  maxLength?: number
  hint?: string
  /** Por qué no se puede guardar con lo que hay en este campo. */
  problem?: string
  inputMode?: 'decimal'
  inputClassName?: string
}) {
  return (
    <div className="space-y-1.5">
      <FieldLabel htmlFor={id}>
        {label}
        {optional ? <span className="normal-case tracking-normal text-muted-foreground/70"> (opcional)</span> : null}
      </FieldLabel>
      <Input
        id={id}
        type={type}
        value={value}
        disabled={disabled}
        autoComplete="off"
        placeholder={placeholder}
        maxLength={maxLength}
        inputMode={inputMode}
        aria-invalid={problem ? true : undefined}
        aria-required={optional ? undefined : true}
        onChange={(e) => onChange(e.currentTarget.value)}
        className={cn('shadow-none', inputClassName)}
      />
      <Problem text={problem} />
      {hint ? <p className="text-xs leading-relaxed text-muted-foreground">{hint}</p> : null}
    </div>
  )
}

function Problem({ text }: { text: string | undefined }) {
  return text ? <p className="text-xs text-destructive">{text}</p> : null
}
