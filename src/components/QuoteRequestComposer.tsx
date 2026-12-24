import { useRef, useState } from 'react'
import { useRouter } from '@tanstack/react-router'
import { Phone, Plus } from 'lucide-react'
import {
  QUOTE_REQUEST_CHANNELS,
  quoteChannelLabel,
  readableCreateQuoteRequestError,
  type QuoteRequestOrigin,
} from '~/lib/quote-requests'
import { createQuoteRequestFn } from '~/fn/quote-requests'
import { listPartnerOptionsFn } from '~/fn/partners'
import { parseAmount } from '~/lib/amounts'
import { MultiSelect } from '~/components/MultiSelect'
import { readableDirectContactError } from '~/lib/quote-direct-contact'
import type { PartnerOption } from '~/lib/partners'
import { AppUserSearch } from '~/components/QuoteUserLinker'
import {
  EMPTY_TIMING,
  QuoteCampaignField,
  QuoteOriginField,
  campaignTooLong,
  QuoteTimingFields,
  timingIncomplete,
  timingPayload,
  type QuoteTimingState,
} from '~/components/QuoteTimingFields'
import { Button } from '~/components/ui/button'
import { Input } from '~/components/ui/input'
import { Textarea } from '~/components/ui/textarea'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
  SheetTrigger,
} from '~/components/ui/sheet'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '~/components/ui/select'
import { linkQuoteUserMock } from '~/mocks/quote-user-link'
import type { NotificationRecipient } from '~/lib/notifications'

/**
 * Cargar un pedido de presupuesto a mano — para el que llega de forma
 * INFORMAL (llamada, en persona, un referido) y nunca pasó por el POST
 * público de app/web/whatsapp.
 *
 * ── Por qué existe, en vez de "que lo cargue como si fuera de WhatsApp" ────
 *
 * `ops.create_quote_request` (migración 012) deja auditoría de QUIÉN del
 * equipo lo tipeó (`ops.action_log`), y la fila queda marcada
 * (`enteredManually`) para que la ficha y el listado lo digan en voz alta —
 * no se disfraza de una submission real. → `.claude/rules/leads.md`.
 *
 * ── El canal es una aproximación, no una mentira ────────────────────────────
 *
 * `quote_request_channel` sólo tiene `app | web | whatsapp` (es un enum del
 * backend, este repo no lo puede ampliar). No hay un valor "informal", así
 * que el formulario pide elegir el que más se parezca — default `whatsapp`,
 * el más cercano a un contacto directo — y lo dice en el texto de ayuda.
 *
 * ── Casi nada es obligatorio, a propósito ───────────────────────────────────
 *
 * Sólo teléfono y qué necesita: son las dos columnas NOT NULL que la persona
 * siempre da. La patente y el vehículo muchas veces no llegan en el primer
 * mensaje —sobre todo por WhatsApp— y se completan después desde la ficha
 * (`QuoteRequestEditor`, migración 018). Pedirlos acá obligaba a inventar una
 * patente para poder cargar el pedido.
 *
 * ── Sin idempotencia, a propósito ───────────────────────────────────────────
 *
 * A diferencia de `BroadcastComposer` (que manda push a decenas de personas y
 * necesita un `broadcastId` para no duplicar un envío masivo), acá un
 * double-submit crea como mucho UN pedido de más — el mismo costo que
 * escribirlo dos veces en DBeaver. `inFlight` alcanza para evitar el click
 * doble; no hace falta una clave de idempotencia contra el servidor.
 */
export function QuoteRequestComposer() {
  const router = useRouter()

  const [open, setOpen] = useState(false)
  const [channel, setChannel] = useState<(typeof QUOTE_REQUEST_CHANNELS)[number]>('whatsapp')
  const [contactName, setContactName] = useState('')
  const [contactPhone, setContactPhone] = useState('')
  const [contactEmail, setContactEmail] = useState('')
  const [plate, setPlate] = useState('')
  const [vehicleText, setVehicleText] = useState('')
  const [description, setDescription] = useState('')
  const [declaredAmount, setDeclaredAmount] = useState('')
  const [locationAddress, setLocationAddress] = useState('')
  const [locationLocality, setLocationLocality] = useState('')
  const [locationProvince, setLocationProvince] = useState('')
  const [timing, setTiming] = useState<QuoteTimingState>(EMPTY_TIMING)
  const [origin, setOrigin] = useState<QuoteRequestOrigin | ''>('')
  const [campaign, setCampaign] = useState('')
  // «Contacto directo» (054): a quiénes se le pasó el contacto y cuándo.
  const [kind, setKind] = useState<'pedido' | 'directo'>('pedido')
  const [directPartners, setDirectPartners] = useState<Array<string>>([])
  const [directOn, setDirectOn] = useState('')
  const [partnerOptions, setPartnerOptions] = useState<Array<PartnerOption> | null>(null)
  const [partnersError, setPartnersError] = useState<string | null>(null)
  // Avisos que viven afuera del panel (el pedido ya se creó).
  const [vehicleNote, setVehicleNote] = useState<string | null>(null)

  // Vincular a una cuenta (de ejemplo, ~/mocks/quote-user-link): se aplica
  // recién después de crear el pedido, con el id que devuelve el alta.
  const [linkUser, setLinkUser] = useState<NotificationRecipient | null>(null)
  const [pickingUser, setPickingUser] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Vive afuera del panel: el pedido ya se creó y el panel se cerró.
  const [geocodeWarning, setGeocodeWarning] = useState<string | null>(null)

  const inFlight = useRef(false)

  // Localidad o provincia sin dirección las rechaza el SP: se avisa antes.
  const zoneIncomplete =
    locationAddress.trim() === '' && (locationLocality.trim() !== '' || locationProvince.trim() !== '')

  const directIncomplete = kind === 'directo' && (directPartners.length === 0 || directOn === '')

  const canSubmit =
    contactPhone.trim() !== '' &&
    description.trim() !== '' &&
    !zoneIncomplete &&
    origin !== '' &&
    !timingIncomplete(timing) &&
    !campaignTooLong(campaign) &&
    !directIncomplete

  /** «Hoy» en Buenos Aires, calculado en el click (no en el render SSR). */
  function todayBA(): string {
    return new Date(Date.now() - 3 * 3_600_000).toISOString().slice(0, 10)
  }

  function chooseKind(next: 'pedido' | 'directo') {
    setKind(next)
    if (next === 'directo') {
      if (directOn === '') setDirectOn(todayBA())
      if (partnerOptions === null) {
        setPartnersError(null)
        listPartnerOptionsFn()
          .then(setPartnerOptions)
          .catch((cause: unknown) => setPartnersError(cause instanceof Error ? cause.message : String(cause)))
      }
    }
  }

  function reset() {
    setChannel('whatsapp')
    setContactName('')
    setContactPhone('')
    setContactEmail('')
    setPlate('')
    setVehicleText('')
    setDescription('')
    setDeclaredAmount('')
    setLocationAddress('')
    setLocationLocality('')
    setLocationProvince('')
    setTiming(EMPTY_TIMING)
    setOrigin('')
    setCampaign('')
    setKind('pedido')
    setDirectPartners([])
    setDirectOn('')
    setLinkUser(null)
    setPickingUser(false)
    setError(null)
  }

  function handleOpenChange(next: boolean) {
    setOpen(next)
    if (!next) reset()
  }

  async function submit() {
    if (!canSubmit || inFlight.current) return

    inFlight.current = true
    setBusy(true)
    setError(null)
    setGeocodeWarning(null)
    setVehicleNote(null)

    try {
      // «180.000» son ciento ochenta mil, como en el resto del panel.
      const amount = declaredAmount.trim() === '' ? undefined : (parseAmount(declaredAmount) ?? NaN)
      if (amount !== undefined && Number.isNaN(amount)) {
        setError('El monto no se entiende. Escribilo como 180.000 o 180000.')
        return
      }

      const created = await createQuoteRequestFn({
        data: {
          channel,
          contactPhone: contactPhone.trim(),
          description: description.trim(),
          plate: plate.trim() === '' ? undefined : plate.trim(),
          vehicleText: vehicleText.trim() === '' ? undefined : vehicleText.trim(),
          contactName: contactName.trim() === '' ? undefined : contactName.trim(),
          contactEmail: contactEmail.trim() === '' ? undefined : contactEmail.trim(),
          declaredAmount: amount,
          locationAddress: locationAddress.trim() === '' ? undefined : locationAddress.trim(),
          locationLocality: locationLocality.trim() === '' ? undefined : locationLocality.trim(),
          locationProvince: locationProvince.trim() === '' ? undefined : locationProvince.trim(),
          ...timingPayload(timing),
          origin: origin as QuoteRequestOrigin,
          campaign: campaign.trim() === '' ? undefined : campaign,
          directContact: kind === 'directo' ? { partnerIds: directPartners, contactedOn: directOn } : undefined,
        },
      })

      if (linkUser) {
        await linkQuoteUserMock(created.id, { userId: linkUser.id, email: linkUser.email, name: linkUser.name })
      }

      // El pedido ya existe: se cierra el panel y se limpia el formulario. Con
      // el panel abierto y el botón activo, un segundo click creaba OTRO pedido
      // igual. `inFlight` sigue trabado hasta el `finally`, y para entonces el
      // panel ya no está.
      handleOpenChange(false)
      // Con zona tipeada, el backend la geocodifica sólo si el panel se lo pide
      // (POST …/geocode). Si ese pedido falló, el alta igual quedó: se avisa.
      if (created.geocodeRequested === false) {
        setGeocodeWarning(
          `AL-${created.publicNumber} creado, pero no se pudo pedir la geocodificación; usá «Geocodificar» en la ficha.`,
        )
      }
      if (!created.extrasSaved)
        setVehicleNote(
          `AL-${created.publicNumber} creado, pero «para cuándo», «repuestos», «origen» o «campaña» no se guardaron: falta la migración 036 o la 046 en esta base.`,
        )
      else if (created.vehicleIdentified === 'resolved')
        setVehicleNote(`AL-${created.publicNumber}: el vehículo se identificó solo por la patente (ya estaba consultada).`)
      void router.invalidate()
    } catch (cause) {
      const raw = cause instanceof Error ? cause.message : String(cause)
      setError(readableDirectContactError(cause) ?? readableCreateQuoteRequestError(raw))
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-col items-end gap-1">
    {vehicleNote ? (
      <p role="status" className="max-w-xs text-right text-xs leading-relaxed text-muted-foreground">
        {vehicleNote}
      </p>
    ) : null}
    {geocodeWarning ? (
      <p role="status" className="max-w-xs text-right text-xs leading-relaxed text-status-yellow">
        {geocodeWarning}
      </p>
    ) : null}
    <Sheet open={open} onOpenChange={handleOpenChange}>
      <SheetTrigger asChild>
        <Button size="sm" className="gap-1.5">
          <Plus className="size-3.5" aria-hidden />
          Cargar pedido
        </Button>
      </SheetTrigger>

      <SheetContent side="right" className="w-full max-w-full bg-card sm:w-[28rem]">
        <form
          className="flex h-full min-h-0 flex-col"
          onSubmit={(e) => {
            e.preventDefault()
            void submit()
          }}
        >
          <div className="border-b border-border px-5 py-4 pr-10">
            <SheetTitle>Cargar pedido a mano</SheetTitle>
            <SheetDescription className="mt-0.5 leading-relaxed">
              Para el que llega de forma informal — llamada, en persona, un referido — y nunca pasó
              por la app, la web o WhatsApp.
            </SheetDescription>
          </div>

          <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-5">
            <section className="space-y-2">
              <span className="block text-xs font-medium uppercase tracking-wider text-muted-foreground">Tipo</span>
              <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Tipo de pedido">
                <Button
                  type="button"
                  size="sm"
                  role="radio"
                  aria-checked={kind === 'pedido'}
                  variant={kind === 'pedido' ? 'default' : 'outline'}
                  onClick={() => chooseKind('pedido')}
                >
                  Pedido de presupuesto
                </Button>
                <Button
                  type="button"
                  size="sm"
                  role="radio"
                  aria-checked={kind === 'directo'}
                  variant={kind === 'directo' ? 'default' : 'outline'}
                  onClick={() => chooseKind('directo')}
                  className="gap-1.5"
                >
                  <Phone className="size-3.5" aria-hidden />
                  Contacto directo
                </Button>
              </div>
              {kind === 'directo' ? (
                <div className="space-y-3 rounded-md border border-border p-3">
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    Pidió el contacto de un taller y se lo pasaste. Queda como pedido respondido, entra al seguimiento
                    «¿contrataste?» a los 3, 7 y 14 días del contacto y, si fue, al cobro por trabajo confirmado. No se
                    despacha nada.
                  </p>
                  <div className="space-y-1">
                    <span className="block text-xs text-muted-foreground">Talleres a los que se le pasó el contacto</span>
                    {partnersError ? (
                      <p className="text-xs text-destructive">No se pudo traer la lista de talleres: {partnersError}</p>
                    ) : partnerOptions === null ? (
                      <p className="text-xs text-muted-foreground">Cargando talleres…</p>
                    ) : (
                      <MultiSelect
                        label="Talleres a los que se le pasó el contacto"
                        options={partnerOptions.map((p) => ({
                          value: p.id,
                          label: p.coverageZone ? `${p.name} · ${p.coverageZone}` : p.name,
                        }))}
                        selected={directPartners}
                        onChange={setDirectPartners}
                        placeholder="Elegí uno o más talleres…"
                        searchPlaceholder="Buscar taller…"
                        className="w-full"
                        contentClassName="w-[min(26rem,calc(100vw-2rem))]"
                        wrapLabels
                      />
                    )}
                  </div>
                  <div className="space-y-1">
                    <label htmlFor="qrc-direct-on" className="block text-xs text-muted-foreground">
                      Fecha del contacto
                    </label>
                    <Input
                      id="qrc-direct-on"
                      type="date"
                      value={directOn}
                      max={directOn === '' ? undefined : todayBA()}
                      onChange={(e) => setDirectOn(e.target.value)}
                      className="w-44"
                    />
                  </div>
                </div>
              ) : null}
            </section>

            <section className="space-y-1.5">
              <label
                htmlFor="qrc-channel"
                className="block text-xs font-medium uppercase tracking-wider text-muted-foreground"
              >
                Canal
              </label>
              <Select
                value={channel}
                onValueChange={(v) => setChannel(v as (typeof QUOTE_REQUEST_CHANNELS)[number])}
              >
                <SelectTrigger id="qrc-channel" className="w-full shadow-none">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {QUOTE_REQUEST_CHANNELS.map((c) => (
                    <SelectItem key={c} value={c}>
                      {quoteChannelLabel(c)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs leading-relaxed text-muted-foreground">
                No hay un canal "informal" del lado del backend — elegí el que más se parezca.
              </p>
            </section>

            <section className="space-y-1.5">
              <span className="block text-xs font-medium uppercase tracking-wider text-muted-foreground">
                Cuenta de la app{' '}
                <span className="normal-case tracking-normal text-muted-foreground/70">(opcional)</span>
              </span>
              {linkUser ? (
                <div className="rounded-md border border-status-yellow/40 bg-status-yellow-bg px-3 py-2 text-sm text-status-yellow">
                  Se va a vincular a <span className="font-medium">{linkUser.email}</span> — de ejemplo: no se guarda
                  en la base.{' '}
                  <button type="button" className="underline underline-offset-2" onClick={() => setLinkUser(null)}>
                    Quitar
                  </button>
                  {plate.trim() === '' ? (
                    <span className="mt-1 block text-xs">
                      Con cuenta, la base exige patente: cuando el vínculo sea real, va a hacer falta cargarla.
                    </span>
                  ) : null}
                </div>
              ) : pickingUser ? (
                <AppUserSearch
                  onCancel={() => setPickingUser(false)}
                  onPick={(u) => {
                    setLinkUser(u)
                    setPickingUser(false)
                  }}
                />
              ) : (
                <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setPickingUser(true)}>
                  Vincular a un usuario de la app
                </Button>
              )}
            </section>

            <section className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label
                  htmlFor="qrc-name"
                  className="block text-xs font-medium uppercase tracking-wider text-muted-foreground"
                >
                  Nombre <span className="normal-case tracking-normal text-muted-foreground/70">(opcional)</span>
                </label>
                <Input
                  id="qrc-name"
                  value={contactName}
                  disabled={busy}
                  autoComplete="off"
                  onChange={(e) => setContactName(e.currentTarget.value)}
                  className="shadow-none"
                />
              </div>
              <div className="space-y-1.5">
                <label
                  htmlFor="qrc-phone"
                  className="block text-xs font-medium uppercase tracking-wider text-muted-foreground"
                >
                  Teléfono
                </label>
                <Input
                  id="qrc-phone"
                  value={contactPhone}
                  disabled={busy}
                  autoComplete="off"
                  placeholder="+54 11…"
                  aria-required
                  onChange={(e) => setContactPhone(e.currentTarget.value)}
                  className="shadow-none"
                />
              </div>
            </section>

            <section className="space-y-1.5">
              <label
                htmlFor="qrc-email"
                className="block text-xs font-medium uppercase tracking-wider text-muted-foreground"
              >
                Email <span className="normal-case tracking-normal text-muted-foreground/70">(opcional)</span>
              </label>
              <Input
                id="qrc-email"
                type="email"
                value={contactEmail}
                disabled={busy}
                autoComplete="off"
                onChange={(e) => setContactEmail(e.currentTarget.value)}
                className="shadow-none"
              />
            </section>

            <section className="space-y-1.5">
              <label
                htmlFor="qrc-vehicle"
                className="block text-xs font-medium uppercase tracking-wider text-muted-foreground"
              >
                Vehículo <span className="normal-case tracking-normal text-muted-foreground/70">(opcional)</span>
              </label>
              <Input
                id="qrc-vehicle"
                value={vehicleText}
                disabled={busy}
                autoComplete="off"
                maxLength={200}
                placeholder="Peugeot 208 1.6 2019"
                onChange={(e) => setVehicleText(e.currentTarget.value)}
                className="shadow-none"
              />
              <p className="text-xs leading-relaxed text-muted-foreground">
                Como lo cuente la persona: marca, modelo, versión y año, lo que haya.
              </p>
            </section>

            <section className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label
                  htmlFor="qrc-plate"
                  className="block text-xs font-medium uppercase tracking-wider text-muted-foreground"
                >
                  Patente <span className="normal-case tracking-normal text-muted-foreground/70">(opcional)</span>
                </label>
                <Input
                  id="qrc-plate"
                  value={plate}
                  disabled={busy}
                  autoComplete="off"
                  placeholder="AB123CD"
                  onChange={(e) => setPlate(e.currentTarget.value)}
                  className="font-mono uppercase shadow-none"
                />
              </div>
              <div className="space-y-1.5">
                <label
                  htmlFor="qrc-amount"
                  className="block text-xs font-medium uppercase tracking-wider text-muted-foreground"
                >
                  Monto declarado{' '}
                  <span className="normal-case tracking-normal text-muted-foreground/70">(opcional)</span>
                </label>
                <Input
                  id="qrc-amount"
                  inputMode="decimal"
                  autoComplete="off"
                  placeholder="180.000"
                  value={declaredAmount}
                  disabled={busy}
                  onChange={(e) => setDeclaredAmount(e.currentTarget.value)}
                  className="shadow-none"
                />
              </div>
            </section>

            <section className="space-y-3">
              <div className="space-y-1.5">
                <label
                  htmlFor="qrc-address"
                  className="block text-xs font-medium uppercase tracking-wider text-muted-foreground"
                >
                  Zona o dirección{' '}
                  <span className="normal-case tracking-normal text-muted-foreground/70">(opcional)</span>
                </label>
                <Input
                  id="qrc-address"
                  value={locationAddress}
                  disabled={busy}
                  autoComplete="off"
                  maxLength={300}
                  placeholder="Av. Cabildo 2000, Belgrano"
                  aria-invalid={zoneIncomplete}
                  onChange={(e) => setLocationAddress(e.currentTarget.value)}
                  className="shadow-none"
                />
                <p className="text-xs leading-relaxed text-muted-foreground">
                  Dónde está el auto. Ordena a los talleres por cercanía y completa las plantillas.
                </p>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <label
                    htmlFor="qrc-locality"
                    className="block text-xs font-medium uppercase tracking-wider text-muted-foreground"
                  >
                    Localidad{' '}
                    <span className="normal-case tracking-normal text-muted-foreground/70">(opcional)</span>
                  </label>
                  <Input
                    id="qrc-locality"
                    value={locationLocality}
                    disabled={busy}
                    autoComplete="off"
                    placeholder="Tigre"
                    onChange={(e) => setLocationLocality(e.currentTarget.value)}
                    className="shadow-none"
                  />
                </div>
                <div className="space-y-1.5">
                  <label
                    htmlFor="qrc-province"
                    className="block text-xs font-medium uppercase tracking-wider text-muted-foreground"
                  >
                    Provincia{' '}
                    <span className="normal-case tracking-normal text-muted-foreground/70">(opcional)</span>
                  </label>
                  <Input
                    id="qrc-province"
                    value={locationProvince}
                    disabled={busy}
                    autoComplete="off"
                    onChange={(e) => setLocationProvince(e.currentTarget.value)}
                    className="shadow-none"
                  />
                </div>
              </div>
              {zoneIncomplete ? (
                <p role="alert" className="text-xs text-destructive">
                  Si cargás localidad o provincia, falta la zona o dirección.
                </p>
              ) : null}
            </section>

            <QuoteTimingFields idPrefix="qrc" value={timing} onChange={setTiming} disabled={busy} />

            <QuoteOriginField id="qrc-origin" value={origin} onChange={setOrigin} disabled={busy} required refText={description} />

            <QuoteCampaignField id="qrc-campaign" value={campaign} onChange={setCampaign} disabled={busy} />

            <section className="space-y-1.5">
              <label
                htmlFor="qrc-description"
                className="block text-xs font-medium uppercase tracking-wider text-muted-foreground"
              >
                Qué necesita
              </label>
              <Textarea
                id="qrc-description"
                value={description}
                disabled={busy}
                rows={4}
                placeholder="Ruido en la suspensión delantera, service de los 10.000…"
                onChange={(e) => setDescription(e.currentTarget.value)}
                className="min-h-24 shadow-none"
              />
            </section>

            {error ? (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            ) : null}
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-border px-5 py-4">
            <Button
              type="submit"
              disabled={!canSubmit || busy}
              className="gap-1.5"
            >
              <Phone className="size-3.5" aria-hidden />
              {busy ? 'Cargando…' : 'Cargar pedido'}
            </Button>
          </div>
        </form>
      </SheetContent>
    </Sheet>
    </div>
  )
}
