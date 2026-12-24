import { Link, createFileRoute, notFound } from '@tanstack/react-router'
import { ArrowLeft, Globe, MessageCircle, Smartphone } from 'lucide-react'
import {
  formatMinutes,
  formatPlainDay,
  isDirectedQuote,
  parseInternalNotes,
  quoteCancellationReasonLabel,
  quotePartsSupplyLabel,
  quoteTimingLabel,
  quoteChannelLabel,
  quoteChannelSourceLabel,
  quoteOriginLabel,
  quoteCloseReasonLabel,
  quoteMapLocation,
  quoteOutcomeLabel,
  quotePublicCode,
  quoteRequestDetailSearchSchema,
  quoteRequestIdSchema,
  quoteUserOutcomeLabel,
  type QuoteAttribution,
  type QuoteRequestDetail,
  whatsappOptInLabel,
} from '~/lib/quote-requests'
import { getQuoteDirectContactFn, getQuoteRequestFn } from '~/fn/quote-requests'
import { directContactPartnerNames } from '~/lib/quote-direct-contact'
import { listQuoteResponsesFn } from '~/fn/quote-responses'
import { listQuoteMessageTemplatesFn } from '~/fn/quote-message-templates'
import { proposalToMessageEntry } from '~/lib/quote-templates'
import { getQuoteVehicleProfileFn } from '~/fn/quote-vehicle-profile'
import {
  getServiceCatalog,
  listPartnerCandidatesFn,
  listPartnerOptionsFn,
  listPartnerZonesFn,
} from '~/fn/partners'
import { PageHeader, SsrTag } from '~/components/PageHeader'
import { PartnerCandidates } from '~/components/PartnerCandidates'
import { QuoteRequestPhotos } from '~/components/QuoteRequestPhotos'
import { listQuoteRequestPhotosFn } from '~/fn/quote-photos'
import { QuoteClosureCard } from '~/components/QuoteClosureCard'
import { QuoteUserLinker } from '~/components/QuoteUserLinker'
import { QuoteProposals } from '~/components/QuoteProposals'
import { listQuoteProposalsFn } from '~/fn/quote-proposals'
import {
  MarkProposalSelectedButton,
  QuoteNotHiredDetailLine,
  QuoteUserFlowProvenanceLine,
  QuoteUserOutcomeCard,
} from '~/components/QuoteUserFlow'
import { getQuoteUserFlowProvenanceFn } from '~/fn/quote-user-flow'
import { quoteNotHiredReasonLabel, type QuoteUserFlowProvenance } from '~/lib/quote-user-flow'
import { PartnerDispatch } from '~/components/PartnerDispatch'
import { getDispatchPartnerFactsFn, getPartnerDispatchFn } from '~/fn/partner-dispatch'
import { prioritizeDispatched } from '~/lib/partner-dispatch'
import { FichaSection } from '~/components/FichaSection'
import { getQuoteSpendFn } from '~/fn/quote-spend'
import { getQuoteFinalAmountFn } from '~/fn/quote-final-amount'
import { familiesOfServices } from '~/lib/quote-services'
import { QuoteRequestActions, QuoteRequestNoteComposer } from '~/components/QuoteRequestActions'
import { QuoteRequestEditor } from '~/components/QuoteRequestEditor'
import { QuoteLocationSection } from '~/components/QuoteLocationSection'
import { QuotePlateIdentifier } from '~/components/QuotePlateIdentifier'
import { QuoteRequestsUnavailable } from '~/components/QuoteRequestsUnavailable'
import { QuoteStatusBadge, QuoteVehicleWarnings, QuoteWhatsAppLink } from '~/components/QuoteRequestCells'
import { QuoteTemplates } from '~/components/QuoteTemplates'
import { QuoteVehicleProfileCard } from '~/components/QuoteVehicleProfileCard'
import { Badge } from '~/components/ui/badge'
import { Card, CardContent } from '~/components/ui/card'
import { PARTNER_STATUS_LABELS, type PartnerStatus } from '~/lib/catalog'
import { formatArs, formatDateTime, formatInt } from '~/lib/format'
import { cn } from '~/lib/utils'
import { useRef, type ReactNode } from 'react'

/**
 * Un pedido de presupuesto, entero.
 *
 * Reemplaza el `select * from quote_requests where id = '…'` que el operador
 * corre en DBeaver para ver un pedido antes de llamar — con lo que ese select no
 * contesta solo: en qué orden pasaron las cosas, las notas como hilo, y si el
 * vehículo que se vinculó es de verdad de esa persona.
 *
 * Y escribe: las transiciones del operador y la nota interna, vía los SPs de
 * `ops` de la 011 (`QuoteRequestActions`). Sólo en la rama con la tabla
 * disponible — sin ella la pantalla corta antes y no hay botones.
 *
 * `<QuoteTemplates detail={d}/>` es texto para copiar y pegar al contactar,
 * completado con los datos DE ESTE pedido — no vive en el listado porque no
 * tiene sentido sin un pedido puntual al que referirse. → `~/lib/quote-templates`.
 *
 * `<QuoteRequestEditor/>` (migración 018) edita contacto, patente, vehículo
 * escrito, descripción y monto: el pedido casi nunca llega completo, y la
 * persona suelta los datos de a poco. La ubicación NO (desde la 028): la
 * corrige `<QuoteRequestLocationEditor/>` por HTTP al backend.
 *
 * Desde `.claude/plans/partners-derivacion.md` (Fase 2) también monta
 * `<PartnerCandidates/>`: dado el rubro del pedido (clasificado vía
 * `ops.set_quote_request_rubro`, migración 013), qué partners activos lo
 * cubren, ordenados por cercanía a la coordenada del pedido.
 */
export const Route = createFileRoute('/_authed/leads/pedidos/$quoteRequestId')({
  /**
   * `quoteRubros` es el ÚNICO search param de esta ruta: qué rubros se están
   * MIRANDO en el panel de candidatos. Cambiarlo no clasifica el pedido —
   * eso es la escritura explícita de `<PartnerCandidates/>` — pero sí hace
   * que el `loader` vuelva a pedir los candidatos de esos rubros.
   */
  validateSearch: quoteRequestDetailSearchSchema,
  loaderDeps: ({ search }) => ({ quoteRubros: search.quoteRubros }),

  /**
   * SSR completo (heredado). Es una ficha de CONTENIDO que se abre desde un
   * link pegado en un chat de equipo ("mirá AL-1042") y tiene que llegar
   * pintada. Mismo criterio que `/chats/:id` y `/usuarios/:id`.
   *
   * Un cambio de `quoteRubros` re-corre este loader desde el CLIENTE (la
   * navegación de TanStack Router pega los server functions por RPC), no
   * dispara un nuevo SSR completo — es lo que hace viable tener los rubros en
   * la URL sin pagar un round trip de servidor por cada cambio.
   */
  loader: async ({ params, deps, abortController }) => {
    // `parse` acá además del validator del server function: un id que no es
    // uuid es un 404 de la PANTALLA, no un 500 de validación.
    if (!quoteRequestIdSchema.safeParse(params).success) throw notFound()

    const signal = abortController.signal
    const result = await getQuoteRequestFn({ data: params, signal }).catch((cause: unknown) => {
      if (cause instanceof Error && cause.message.startsWith('NOT_FOUND:')) return null
      throw cause
    })
    if (!result) throw notFound()
    if (!('detail' in result))
      return {
        result,
        catalog: [],
        zones: [],
        candidates: [],
        effectiveCategorySlugs: [],
        responses: { available: false as const },
        partnerOptions: [],
        templates: [],
        vehicleProfile: null,
        photos: { available: false as const },
        proposals: { available: false as const },
        dispatch: { available: false as const },
        dispatchFacts: null,
        userFlow: { available: false } as QuoteUserFlowProvenance,
        spend: null,
        finalAmount: null,
        directContact: null,
      }

    // Los presupuestos viejos de `ops` ya no tienen tarjeta (2026-10-27): se
    // siguen leyendo sólo para PRECARGAR propuestas en los pedidos que los
    // tenían. Sin la 015 vuelven `{ available: false }` y la precarga no aparece.
    // Los presupuestos, el directorio y las plantillas van en el MISMO
    // `Promise.all` que el catálogo: son independientes entre sí y esperar
    // uno detrás de otro sólo sumaría round trips a una ficha que ya hace
    // varios. El perfil del vehículo sólo se pide si el pedido tiene uno
    // vinculado — el caso más común (`web`/`whatsapp` sin cuenta) no tiene
    // nada que pedir acá.
    // Las propuestas en la app tienen su PROPIO guard (0120–0122 del backend):
    // en una base sin ellas vuelven `{ available: false }`, nunca un 500.
    // El despacho por WhatsApp (0142) va por HTTP y devuelve borrador y
    // seguimiento como resultados propios: nunca tira, así que no frena la ficha.
    // La procedencia de la elección y del resultado (quién los cargó): sin las
    // columnas del backend vuelve `{ available: false }`, nunca un 500.
    const [catalog, zones, responses, partnerOptions, templates, vehicleProfile, photos, proposals, dispatch, dispatchFacts, userFlow, spend, finalAmount, directContact] = await Promise.all([
      getServiceCatalog({ signal }),
      listPartnerZonesFn({ signal }),
      listQuoteResponsesFn({ data: params, signal }),
      listPartnerOptionsFn({ signal }),
      listQuoteMessageTemplatesFn({ signal }),
      result.detail.vehicleId
        ? getQuoteVehicleProfileFn({ data: { vehicleId: result.detail.vehicleId }, signal })
        : Promise.resolve(null),
      listQuoteRequestPhotosFn({ data: { quoteRequestId: params.quoteRequestId }, signal }),
      listQuoteProposalsFn({ data: params, signal }),
      getPartnerDispatchFn({ data: params, signal }),
      // Plan y propuestas del mes de cada taller, para la lista del despacho.
      // Si falla, la tarjeta se muestra igual sin esos datos.
      getDispatchPartnerFactsFn({ data: { quoteRequestId: params.quoteRequestId }, signal }).catch(() => null),
      getQuoteUserFlowProvenanceFn({ data: params, signal }),
      // «¿Gastó en el taller?» (051). Sin la 051: `{ available: false }`.
      getQuoteSpendFn({ data: params, signal }).catch(() => null),
      // Cuánto pagó y qué le hicieron (053). Sin la 053: `{ available: false }`.
      getQuoteFinalAmountFn({ data: params, signal }).catch(() => null),
      // Contacto directo (054): talleres y fecha. `null` si no lo es o sin la 054.
      getQuoteDirectContactFn({ data: params, signal }).catch(() => null),
    ])

    // Precedencia (`.claude/rules/leads.md` / el plan §5, trampa 6): el search
    // param gana; si no está, los rubros guardados por el operador; y si el
    // operador nunca clasificó, los rubros de los servicios que sugirió la IA
    // (0124 del backend). La sugerencia nunca pisa lo que eligió una persona.
    // Entre los guardados y la IA, las familias de la corrección de servicios
    // del backend (0155): normalmente coinciden con los guardados en `ops`
    // (`~/fn/quote-services` escribe los dos), salvo que el espejo haya fallado.
    const ai = result.detail.aiClassification
    const aiCategorySlugs = ai.available ? [...new Set(ai.services.map((s) => s.categorySlug))] : []
    const operatorCategorySlugs = familiesOfServices(catalog, result.detail.operatorServiceSlugs ?? [])
    // Último recurso, los rubros que sugirió el bot de WhatsApp: el repo ya los
    // deja vacíos si hay corrección o IA (`quoteServicesInEffect`).
    const suggestedCategorySlugs = [...new Set(result.detail.suggestedServices.map((s) => s.categorySlug))]
    const effectiveCategorySlugs =
      deps.quoteRubros.length > 0
        ? deps.quoteRubros
        : result.detail.rubroCategorySlugs.length > 0
          ? result.detail.rubroCategorySlugs
          : operatorCategorySlugs.length > 0
            ? operatorCategorySlugs
            : aiCategorySlugs.length > 0
              ? aiCategorySlugs
              : suggestedCategorySlugs

    const candidates =
      effectiveCategorySlugs.length > 0
        ? await listPartnerCandidatesFn({
            data: {
              categorySlugs: effectiveCategorySlugs,
              // GPS, geocode del backend o el punto viejo del panel (021, sólo
              // lectura): `quoteMapLocation`, el mismo punto que el mapa.
              lat: quoteMapLocation(result.detail)?.lat ?? null,
              lng: quoteMapLocation(result.detail)?.lng ?? null,
            },
            signal,
          })
        : []

    return {
      result,
      catalog,
      zones,
      candidates,
      effectiveCategorySlugs,
      responses,
      partnerOptions,
      templates,
      vehicleProfile,
      photos,
      proposals,
      dispatch,
      dispatchFacts,
      userFlow,
      spend,
      finalAmount,
      directContact,
    }
  },

  head: ({ loaderData }) => ({
    meta: [
      {
        title:
          loaderData && 'detail' in loaderData.result
            ? `${quotePublicCode(loaderData.result.detail.publicNumber)} — Pedidos`
            : 'Pedido — Pedidos',
      },
    ],
  }),

  component: QuoteRequestScreen,
})

/**
 * El orden de la ficha se decide UNA vez por pedido, con el estado con el que se
 * abrió: si cerrarlo desde acá moviera «Estado y resultado» en el momento, la
 * sección se volvería a montar y se perdería el «Pedido cerrado» que se acaba de
 * mostrar. El orden nuevo aparece la próxima vez que se abre.
 */
function useClosedLayout(detail: Pick<QuoteRequestDetail, 'id' | 'status'> | null): boolean {
  const opened = useRef<{ id: string; closed: boolean } | null>(null)
  if (detail && opened.current?.id !== detail.id) {
    opened.current = { id: detail.id, closed: detail.status === 'closed' }
  }
  return opened.current?.closed ?? false
}

function QuoteRequestScreen() {
  const {
    result,
    catalog,
    zones,
    candidates,
    effectiveCategorySlugs,
    responses,
    partnerOptions,
    templates,
    vehicleProfile,
    photos,
    proposals,
    dispatch,
    dispatchFacts,
    userFlow,
    spend,
    finalAmount,
    directContact,
  } = Route.useLoaderData()
  const search = Route.useSearch()
  const navigate = Route.useNavigate()
  const closedLayout = useClosedLayout('detail' in result ? result.detail : null)

  const setQuoteRubros = (slugs: Array<string>) =>
    navigate({ search: { ...search, quoteRubros: slugs }, replace: true, resetScroll: false })

  const back = (
    <Link
      to="/leads/pedidos"
      className="mb-3 inline-flex items-center gap-1.5 rounded text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
    >
      <ArrowLeft className="size-3.5" aria-hidden />
      Pedidos de presupuesto
    </Link>
  )

  if (!('detail' in result)) {
    return (
      <>
        {back}
        <PageHeader title="Pedido de presupuesto" actions={<SsrTag>ssr: full</SsrTag>} />
        <QuoteRequestsUnavailable availability={result.availability} />
      </>
    )
  }

  const d = result.detail
  // Sólo para precargar propuestas desde lo que se cargó antes del 2026-10-27.
  const responseRows = responses.available ? responses.rows : []
  // Hubo al menos un envío por la app: desde ahí `proposals_count` lo lleva el
  // backend y la plantilla «Presupuestos» puede repetir lo que ya le llegó.
  const hasAppSends = proposals.available && proposals.hasAppSends
  const activeProposals = proposals.available ? proposals.active : []
  // Al cargar una propuesta, los talleres despachados en ESTE pedido van primero (2026-12-09).
  const dispatchedPartnerIds = dispatch.available && dispatch.outreach.ok ? dispatch.outreach.data.map((r) => r.partnerId) : []
  const proposalPartnerOptions = prioritizeDispatched(partnerOptions, dispatchedPartnerIds)
  // El mensaje «Presupuestos» sale de las propuestas activas, las MISMAS que
  // se ven en «Cargar propuestas» (y en la app, si la persona tiene cuenta).
  const messageEntries = activeProposals.map(proposalToMessageEntry)
  // La elegida (activa o retirada), para la procedencia y para «¿Fue al taller?».
  const selectedProposal =
    proposals.available && proposals.selectedProposalId
      ? [...proposals.active, ...proposals.withdrawn].find((p) => p.id === proposals.selectedProposalId) ?? null
      : null

  // Va en uno de dos lugares según el estado con el que se ABRIÓ la ficha.
  const resultSection = (
    <FichaSection title="Estado y resultado" defaultOpen>
    <Card className="mb-4">
      <CardContent className="pt-6">
        <div className="grid gap-x-8 gap-y-4 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Estado">
            <QuoteStatusBadge status={d.status} />
          </Field>
          <Field label="Propuestas devueltas">
            <span className="text-sm tabular-nums">
              {d.proposalsCount === null ? '—' : formatInt(d.proposalsCount)}
            </span>
          </Field>
          {/*
            Dos resultados y no uno: el del operador (le preguntó) y el que
            declaró la persona desde la app. `null` del operador es "todavía no
            se preguntó", que NO es "No respondió".
          */}
          <Field label="Resultado (operador)">
            <span className="text-sm">
              {d.outcome ? (
                quoteOutcomeLabel(d.outcome)
              ) : (
                <span className="text-muted-foreground">Todavía no se preguntó</span>
              )}
            </span>
          </Field>
          <Field label="Resultado (usuario)">
            <span className="text-sm">
              {d.userOutcome ? (
                quoteUserOutcomeLabel(d.userOutcome)
              ) : (
                <span className="text-muted-foreground">No declaró</span>
              )}
            </span>
            <QuoteUserFlowProvenanceLine
              provenance={userFlow}
              step="outcome"
              hasValue={d.userOutcome !== null}
              at={d.userOutcomeAt}
              hasAccount={d.userId !== null}
            />
            <QuoteNotHiredDetailLine provenance={userFlow} userOutcome={d.userOutcome} className="mt-1" />
          </Field>
        </div>
      </CardContent>
    </Card>
    {/*
      «Resultado y cierre»: declarar si fue (en nombre de la persona) y cerrar
      el pedido son UN paso desde el 2026-12-09. → `~/components/QuoteUserFlow`
    */}
    <QuoteUserOutcomeCard
      key={`user-outcome-${d.id}`}
      detail={d}
      provenance={userFlow}
      selectedProposal={selectedProposal}
      finalAmount={finalAmount}
      spendNoCharge={spend?.available ? spend.noCharge : null}
      directContact={directContact}
    />

    <QuoteClosureCard key={`closure-${d.id}`} detail={d} proposals={proposals} />
    {/* «¿Gastó?» (051) se unificó con el monto final (053) en «Resultado y cierre»: monto 0 = no gastó. */}
    {/*
      `key` por pedido: navegar de uno a otro no arrastra un formulario a medio llenar.
      Con prefijo, igual que los hermanos de arriba: dos hermanos con el MISMO key
      dejan nodos huérfanos en el DOM que sobreviven a la navegación.
    */}
    <QuoteRequestActions
      key={`actions-${d.id}`}
      quoteRequestId={d.id}
      status={d.status}
      loadedProposals={activeProposals.length}
    />
    </FichaSection>
  )

  return (
    <>
      {back}

      <PageHeader
        title={`${quotePublicCode(d.publicNumber)} · Pedido de presupuesto`}
        subtitle={`Por ${quoteChannelSourceLabel(d)}${d.enteredManually ? ` · cargado a mano${d.origin.available && d.origin.origin ? ` (origen: ${quoteOriginLabel(d.origin.origin)})` : ''}` : ''} · recibido ${formatDateTime(d.createdAt)} UTC · actualizado ${formatDateTime(d.updatedAt)} UTC`}
        actions={
          <div className="flex items-center gap-2">
            {d.editAvailable ? (
              <QuoteRequestEditor key={d.id} detail={d} />
            ) : (
              <span className="text-xs text-muted-foreground">Editar: falta aplicar la migración 018</span>
            )}
            <SsrTag>ssr: full</SsrTag>
          </div>
        }
      />

      <ChannelBanner detail={d} directContact={directContact !== null} />

      {/*
        Contacto, vehículo y pedido van ARRIBA de todo (pedido del 2026-10-27):
        es lo que se mira antes de llamar, y abajo están los presupuestos y los
        candidatos, que con varios talleres son una pantalla entera de scroll.
      */}
      <div className="mb-4 grid gap-4 lg:grid-cols-3">
        <Card>
          <CardContent className="space-y-4 pt-6">
            <SectionTitle>Contacto</SectionTitle>
            <Field label="Nombre">
              <span className="text-sm">{d.contactName ?? <span className="text-muted-foreground">sin nombre</span>}</span>
            </Field>
            <Field label="Teléfono">
              <span className="font-mono text-sm tabular-nums">{d.contactPhone}</span>
              <QuoteWhatsAppLink
                phone={d.contactPhone}
                publicNumber={d.publicNumber}
                contactName={d.contactName}
                explainMissing
              />
            </Field>
            <Field label="Email">
              <span className="text-sm">{d.contactEmail ?? <span className="text-muted-foreground">—</span>}</span>
            </Field>
            <Field label="Cuenta de AutoLibre">
              {d.userId ? (
                <Link to="/usuarios/$userId" params={{ userId: d.userId }} className="text-sm text-brand hover:underline">
                  {d.userEmail ?? d.userId}
                </Link>
              ) : (
                <span className="text-sm text-muted-foreground">
                  Anónimo — {d.channel === 'app' ? 'entró por el endpoint público' : `los pedidos por ${quoteChannelLabel(d.channel)} no tienen cuenta`}
                </span>
              )}
            </Field>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="space-y-4 pt-6">
            <SectionTitle>Vehículo</SectionTitle>
            <Field label="Patente">
              {d.plate ? (
                <span className="font-mono font-semibold tracking-wider">{d.plate}</span>
              ) : (
                <span className="text-sm text-muted-foreground">No la dio todavía</span>
              )}
            </Field>
            {/*
              El modelo DEL PEDIDO (quote_requests.vehicle_catalog_id), que
              exige el despacho. «Identificar vehículo» lo resuelve por la
              patente en el backend; con modelo queda fijo.
            */}
            <Field label="Modelo del pedido">
              <QuotePlateIdentifier key={d.id} detail={d} />
            </Field>
            {/*
              El vehículo ESCRITO (migración 018): lo que contó la persona
              cuando no hay un vehicle_id que vincular. Vive en ops, no en
              quote_requests.
            */}
            <Field label="Vehículo (según la persona)">
              {d.vehicleText ? (
                <span className="text-sm">{d.vehicleText}</span>
              ) : (
                <span className="text-sm text-muted-foreground">Sin cargar</span>
              )}
            </Field>
            <Field label="Vehículo vinculado por el operador">
              {d.vehicleId ? (
                <div className="text-sm">
                  <Link
                    to="/vehiculos/$vehicleId"
                    params={{ vehicleId: d.vehicleId }}
                    className="rounded outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background font-mono font-semibold tracking-wider text-brand"
                  >
                    {d.vehiclePlate ?? 'ver el vehículo'}
                  </Link>
                  {d.vehicleArchived ? (
                    <span className="ml-1.5 text-[10px] uppercase tracking-wider text-muted-foreground">archivado</span>
                  ) : null}
                  <div className="text-xs text-muted-foreground">{d.catalogLabel ?? 'sin modelo de catálogo'}</div>
                  <QuoteVehicleWarnings row={d} />
                </div>
              ) : (
                <span className="text-sm text-muted-foreground">Ninguno todavía</span>
              )}
            </Field>
            {d.vehicleId ? (
              <Field label="Dueño del vehículo">
                {d.vehicleOwnerId ? (
                  <Link
                    to="/usuarios/$userId"
                    params={{ userId: d.vehicleOwnerId }}
                    className={cn('text-sm hover:underline', d.vehicleOwnerMismatch ? 'text-status-yellow' : 'text-brand')}
                  >
                    {d.vehicleOwnerEmail ?? d.vehicleOwnerId}
                  </Link>
                ) : (
                  <span className="text-sm text-muted-foreground">—</span>
                )}
              </Field>
            ) : null}
          </CardContent>
        </Card>

        <Card>
          <CardContent className="space-y-4 pt-6">
            <SectionTitle>Pedido</SectionTitle>
            {/* Pedido dirigido: la persona eligió el taller desde su ficha en la
                app (`quote_request_partners`). Va primero porque cambia cómo se
                lee el resto: no trae ubicación a propósito. */}
            {isDirectedQuote(d) ? (
              <Field label={d.requestedPartners!.length === 1 ? 'Taller elegido por la persona' : 'Talleres elegidos por la persona'}>
                <div className="rounded-md border border-brand/30 bg-brand-soft px-3 py-2">
                  <ul className="space-y-1">
                    {d.requestedPartners!.map((p) => (
                      <li key={p.id} className="flex flex-wrap items-center gap-1.5 text-sm">
                        <Link
                          to="/partners/$partnerId"
                          params={{ partnerId: p.id }}
                          className="font-medium text-brand hover:underline"
                        >
                          {p.name}
                        </Link>
                        {p.coverageZone ? <span className="text-xs text-muted-foreground">· {p.coverageZone}</span> : null}
                        {p.status !== 'active' ? (
                          <Badge variant="outline" className="border-status-yellow/30 bg-status-yellow-bg text-status-yellow">
                            {PARTNER_STATUS_LABELS[p.status as PartnerStatus] ?? p.status}
                          </Badge>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                  <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
                    Lo pidió desde la ficha del taller en la app. En ese caso la app no pide la ubicación, así que es
                    normal que no tenga zona: mandáselo a este taller. Si no responde o no puede, cargá la ubicación
                    con «Corregir ubicación» para buscar otros.
                  </p>
                </div>
              </Field>
            ) : null}
            {directContact ? (
              <Field label="Contacto directo">
                <div className="rounded-md border border-brand/30 bg-brand-soft px-3 py-2 text-sm">
                  Se le pasó el contacto de <span className="font-medium">{directContactPartnerNames(directContact)}</span>{' '}
                  el {formatPlainDay(directContact.contactedOn)}.
                  <ul className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-xs">
                    {directContact.partners.map((p) => (
                      <li key={p.id}>
                        <Link to="/partners/$partnerId" params={{ partnerId: p.id }} className="text-brand hover:underline">
                          {p.name}
                        </Link>
                      </li>
                    ))}
                  </ul>
                  <p className="mt-1 text-xs text-muted-foreground">
                    No hubo despacho: entra al seguimiento «¿contrataste?» a los 3, 7 y 14 días del contacto.
                  </p>
                </div>
              </Field>
            ) : null}
            <Field label="Descripción">
              <p className="whitespace-pre-wrap text-sm leading-relaxed">{d.description}</p>
            </Field>
            {/* "¿Para cuándo?" y repuestos (backend 0143). Sin la 0143 en la
                base no se muestran; con ella, "No lo dijo" es un dato. */}
            {d.timingAndParts.available ? (
              <>
                <Field label="Para cuándo">
                  {d.timingAndParts.timing === null ? (
                    <span className="text-sm text-muted-foreground">No lo dijo</span>
                  ) : (
                    <span className="text-sm">
                      {d.timingAndParts.timing === 'date' && d.timingAndParts.preferredDate
                        ? `El ${formatPlainDay(d.timingAndParts.preferredDate)}`
                        : quoteTimingLabel(d.timingAndParts.timing)}
                    </span>
                  )}
                </Field>
                <Field label="Repuestos">
                  {d.timingAndParts.partsSupply === null ? (
                    <span className="text-sm text-muted-foreground">No lo dijo</span>
                  ) : (
                    <span className="text-sm">{quotePartsSupplyLabel(d.timingAndParts.partsSupply)}</span>
                  )}
                </Field>
              </>
            ) : null}
            <Field label="Zona">
              {d.locationAddress ? (
                <>
                  <span className="text-sm">{d.locationAddress}</span>
                  <div className="text-xs text-muted-foreground">
                    {[d.locationLocality, d.locationProvince].filter(Boolean).join(', ') || 'sin localidad'}
                    {' · '}
                    {d.locationSource === 'device' ? 'GPS del teléfono' : 'tipeada'}
                  </div>
                </>
              ) : (
                <span className="text-sm text-muted-foreground">
                  {isDirectedQuote(d) ? 'Sin cargar — pedido a un taller elegido, la app no la pide' : 'Sin cargar'}
                </span>
              )}
              {/*
                Estado del geocode del backend + «Geocodificar» + «Corregir
                ubicación» (PUT al backend, el ÚNICO camino de escritura de la
                ubicación). Montado siempre, también cerrado: el error de "se
                cerró mientras tanto" vive adentro y no se tiene que desmontar.
              */}
              <QuoteLocationSection key={d.id} detail={d} />
            </Field>
            <Field label="Monto declarado">
              {d.declaredAmount === null ? (
                <span className="text-sm text-muted-foreground">No declaró</span>
              ) : (
                <>
                  <span className="text-sm tabular-nums">{formatArs(d.declaredAmount)}</span>
                  <div className="text-xs text-muted-foreground">
                    Lo que dice que le cotizaron en otro lado. No hay columna de moneda: se asume ARS.
                  </div>
                </>
              )}
            </Field>
          </CardContent>
        </Card>
      </div>

      {/* Cerrado: lo primero es cómo terminó. → `useClosedLayout` */}
      {closedLayout ? resultSection : null}

      {/*
        Visible siempre que el pedido tenga `vehicleId` — aunque el canal no
        sea `app` (el operador puede haber vinculado el auto a mano). Sólo
        lectura: no hay ningún botón acá.
      */}
      {d.vehicleId && vehicleProfile ? <QuoteVehicleProfileCard profile={vehicleProfile} /> : null}

      {/*
        Orden pedido el 2026-12-09, de arriba hacia abajo: datos del pedido →
        clasificación → candidatos y despacho → talleres despachados →
        propuestas → notas internas → el resto; «Mensajes para copiar» va al
        final y plegado (2026-12-24: los presupuestos y el despacho ya salen
        solos por WhatsApp). Con el pedido CERRADO, «Estado y resultado» sube y
        clasificación, despacho y propuestas arrancan plegadas. Cada bloque es un
        desplegable (`FichaSection`, `<details>` nativo): los montados adentro no
        se desmontan al plegar, así que ningún aviso se pierde.
      */}
      <FichaSection title="Clasificación: rubros y servicios" hint="lo que usa el despacho para sugerir talleres" defaultOpen={!closedLayout}>
      <PartnerCandidates
        key={`classification-${d.id}`}
        quoteRequestId={d.id}
        publicNumber={d.publicNumber}
        detail={d}
        templates={templates}
        pedidoHasLocation={quoteMapLocation(d) !== null}
        catalog={catalog}
        zones={zones}
        savedCategorySlugs={d.rubroCategorySlugs}
        savedServiceSlugs={d.operatorServiceSlugs}
        selectedCategorySlugs={effectiveCategorySlugs}
        candidates={candidates}
        onChangeCategories={setQuoteRubros}
        requestVehicle={dispatchFacts?.requestVehicle ?? null}
        mode="classification"
      />
      </FichaSection>

      <FichaSection title="Despacho por WhatsApp" hint="candidatos y talleres despachados" defaultOpen={!closedLayout}>
      {/*
        El ÚNICO lugar donde se carga lo que consiguió el operador, llegue el
        pedido por la app o por WhatsApp (2026-10-27: la tarjeta de
        Presupuestos de `ops` se sacó). Con cuenta, la persona lo ve en la app;
        siempre, arma el mensaje «Presupuestos» del final.
        → `.claude/rules/quote-proposals.md`
      */}
      {/*
        Despacho por WhatsApp (0142): el backend le manda el pedido a hasta 3
        talleres. Va antes de las propuestas: es de donde salen.
        → `.claude/rules/partner-dispatch.md`
      */}
      <PartnerDispatch
        key={`dispatch-${d.id}`}
        quoteRequestId={d.id}
        publicNumber={d.publicNumber}
        data={dispatch}
        facts={dispatchFacts}
        detail={d}
        proposalPartnerIds={activeProposals.flatMap((p) => (p.partnerId ? [p.partnerId] : []))}
      />
      </FichaSection>

      <FichaSection title="Cargar propuestas" defaultOpen={!closedLayout}>
      <QuoteProposals
        key={`proposals-${d.id}`}
        quoteRequestId={d.id}
        data={proposals}
        responses={responseRows}
        partners={proposalPartnerOptions}
        hasUser={d.userId !== null}
        channel={d.channel}
        status={d.status}
        renderSelectAction={(p) => (
          <MarkProposalSelectedButton
            quoteRequestId={d.id}
            proposal={p}
            facts={d}
            currentSelection={selectedProposal}
          />
        )}
        selectionProvenance={
          <QuoteUserFlowProvenanceLine
            provenance={userFlow}
            step="selection"
            hasValue={selectedProposal !== null}
            at={proposals.available ? proposals.selectedAt : null}
            hasAccount={d.userId !== null}
          />
        }
      />
      </FichaSection>

      <FichaSection title="Notas internas" defaultOpen>
        <Card>
          <CardContent className="pt-6">
            <SectionTitle>Notas internas</SectionTitle>
            <p className="mb-3 mt-1 text-xs text-muted-foreground">
              Las escribe el operador; la persona nunca las ve. El sello es hora de Buenos Aires, tal cual lo
              pone <code className="font-mono">ops.add_quote_request_internal_note</code>.
            </p>
            <NotesThread raw={d.internalNotes} />
            <QuoteRequestNoteComposer key={d.id} quoteRequestId={d.id} status={d.status} />
          </CardContent>
        </Card>
      </FichaSection>

      {closedLayout ? null : resultSection}

      <FichaSection title="Fotos" defaultOpen>
      {/* Las fotos del problema: las de la app y las que llegan por WhatsApp. */}
      <QuoteRequestPhotos key={`photos-${d.id}`} quoteRequestId={d.id} data={photos} />
      </FichaSection>

      <FichaSection title="Derivar a un taller (clasificación y candidatos, vista anterior)">
      <PartnerCandidates
        key={`candidates-${d.id}`}
        quoteRequestId={d.id}
        publicNumber={d.publicNumber}
        detail={d}
        templates={templates}
        pedidoHasLocation={quoteMapLocation(d) !== null}
        catalog={catalog}
        zones={zones}
        savedCategorySlugs={d.rubroCategorySlugs}
        savedServiceSlugs={d.operatorServiceSlugs}
        selectedCategorySlugs={effectiveCategorySlugs}
        candidates={candidates}
        onChangeCategories={setQuoteRubros}
        requestVehicle={dispatchFacts?.requestVehicle ?? null}
      />
      </FichaSection>

      <FichaSection title="Recorrido">
        <Card>
          <CardContent className="pt-6">
            <SectionTitle>Recorrido</SectionTitle>
            <p className="mb-3 mt-1 text-xs text-muted-foreground">Horas en UTC.</p>
            <Timeline detail={d} userFlow={userFlow} />
          </CardContent>
        </Card>

      </FichaSection>

      {/*
        `<details>` nativo: el payload crudo es para depurar, no para leer todos
        los días. Cerrado por default y sin JS.
      */}
      <details className="rounded-lg border border-border bg-card">
        <summary className="cursor-pointer select-none px-4 py-3 text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <code className="font-mono">raw_submission</code>
          <span className="ml-2 text-xs font-normal text-muted-foreground">lo que llegó, sin normalizar</span>
        </summary>
        <div className="overflow-x-auto border-t border-border">
          <pre className="p-4 font-mono text-xs leading-relaxed">{d.rawSubmissionJson}</pre>
        </div>
      </details>

      {/* Última y plegada: casi no se usa desde que los mensajes salen solos (2026-12-24). */}
      <div className="mt-4">
        <FichaSection title="Mensajes para copiar" hint="apertura, presupuestos y pedido de cotización">
        <QuoteTemplates detail={d} entries={messageEntries} templates={templates} hasAppSends={hasAppSends} />
        </FichaSection>
      </div>
    </>
  )
}

interface TimelineEvent {
  at: string
  label: string
  body?: ReactNode
}

/**
 * Ordenado por el TIMESTAMP, no por el orden de las columnas: `user_outcome_at`
 * puede caer antes que `answered_at`, y una cancelación del usuario cierra sin
 * haber pasado por `answered`. Un paso sin fecha no aparece — no se inventa
 * cuándo pasó.
 */
/** « · motivo: Falta de plata» en el recorrido, sólo con «No fue» y motivo cargado. */
function notHiredReasonSuffix(userOutcome: string, userFlow: QuoteUserFlowProvenance): string {
  if (userOutcome !== 'not_hired' || !userFlow.available || !userFlow.notHired.available) return ''
  return userFlow.notHired.reason ? ` · motivo: ${quoteNotHiredReasonLabel(userFlow.notHired.reason)}` : ''
}

function Timeline({ detail: d, userFlow }: { detail: QuoteRequestDetail; userFlow: QuoteUserFlowProvenance }) {
  const events: Array<TimelineEvent> = [
    { at: d.createdAt, label: 'Pedido recibido', body: `por ${quoteChannelLabel(d.channel)}` },
  ]

  if (d.contactedAt) {
    events.push({ at: d.contactedAt, label: 'Contactado', body: `a ${formatMinutes(d.minutesToContact)} de recibido` })
  }
  if (d.answeredAt) {
    events.push({
      at: d.answeredAt,
      label: 'Respondido',
      body: `${d.proposalsCount === null ? 'sin cantidad de propuestas cargada' : `${formatInt(d.proposalsCount)} ${d.proposalsCount === 1 ? 'propuesta' : 'propuestas'}`} · a ${formatMinutes(d.minutesToAnswer)} de recibido`,
    })
  }
  if (d.userOutcomeAt) {
    events.push({
      at: d.userOutcomeAt,
      // Sin cuenta no hay app: siempre fue el equipo (`provenanceSource`).
      label:
        d.userId === null || (userFlow.available && userFlow.outcome.source === 'operator')
          ? 'El equipo cargó el resultado en nombre de la persona'
          : 'La persona declaró el resultado',
      body: d.userOutcome
        ? `${quoteUserOutcomeLabel(d.userOutcome)}${notHiredReasonSuffix(d.userOutcome, userFlow)}`
        : undefined,
    })
  }
  if (d.closedAt) {
    const byUser = d.closeReasonCode === 'cancelled_by_user'
    events.push({
      at: d.closedAt,
      label: byUser ? 'Cancelado por la persona' : 'Cerrado',
      body: (
        <div className="space-y-1">
          {d.closeReasonCode && !byUser ? <div>Motivo: {quoteCloseReasonLabel(d.closeReasonCode)}</div> : null}
          {byUser && d.cancellationReason ? (
            <div>Motivo: {quoteCancellationReasonLabel(d.cancellationReason)}</div>
          ) : null}
          {byUser && d.cancellationComment ? (
            <blockquote className="border-l-2 border-border pl-2 italic">
              “{d.cancellationComment}” <span className="not-italic text-muted-foreground/70">— la persona</span>
            </blockquote>
          ) : null}
          {d.closedReason ? <div>Nota del operador: {d.closedReason}</div> : null}
          {d.outcome ? <div>Resultado (operador): {quoteOutcomeLabel(d.outcome)}</div> : null}
          {d.outcomeNote ? <div>Nota del resultado: {d.outcomeNote}</div> : null}
        </div>
      ),
    })
  }

  events.sort((a, b) => a.at.localeCompare(b.at))

  return (
    <ol className="space-y-3 border-l border-border pl-4">
      {events.map((e) => (
        <li key={`${e.label}-${e.at}`} className="relative">
          <span
            className="absolute -left-[1.3rem] top-1.5 size-2 rounded-full border border-border bg-card"
            aria-hidden
          />
          <div className="text-sm font-medium">{e.label}</div>
          <div className="text-xs tabular-nums text-muted-foreground">{formatDateTime(e.at)}</div>
          {e.body ? <div className="mt-0.5 text-sm text-muted-foreground">{e.body}</div> : null}
        </li>
      ))}
    </ol>
  )
}

function NotesThread({ raw }: { raw: string | null }) {
  const notes = parseInternalNotes(raw)
  if (notes.length === 0) {
    return <p className="text-sm text-muted-foreground">Sin notas.</p>
  }
  return (
    <ol className="space-y-2">
      {notes.map((n, i) => (
        <li key={i} className="rounded-md border border-border bg-secondary px-3 py-2">
          {n.stamp ? (
            <div className="text-[11px] tabular-nums text-muted-foreground">{n.stamp} (Buenos Aires)</div>
          ) : (
            <div className="text-[11px] text-muted-foreground/70">sin fecha — escrita a mano</div>
          )}
          <p className="whitespace-pre-wrap text-sm leading-relaxed">{n.text}</p>
        </li>
      ))}
    </ol>
  )
}

/**
 * Por dónde entró el pedido, bien grande y arriba de todo (pedido del
 * 2026-10-27): es lo que decide cómo le llegan las propuestas a la persona.
 *
 * Lo que decide NO es el canal solo sino si hay CUENTA: un pedido `app` por el
 * endpoint público no tiene `user_id`, y entonces las propuestas no le llegan
 * a ninguna app. Por eso la segunda línea mira `userId`, y el canal es el
 * título.
 */
function ChannelBanner({ detail: d, directContact }: { detail: QuoteRequestDetail; directContact: boolean }) {
  const Icon = d.channel === 'whatsapp' ? MessageCircle : d.channel === 'web' ? Globe : Smartphone
  const hasAccount = d.userId !== null
  return (
    <div className="mb-4 flex items-start gap-3 rounded-lg border border-border bg-card px-4 py-3">
      <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-md bg-secondary" aria-hidden>
        <Icon className="size-5" />
      </span>
      <div className="min-w-0">
        <div className="font-heading text-lg font-semibold leading-tight">
          Entró por {quoteChannelLabel(d.channel)}
          {d.enteredManually ? (
            <span className="ml-2 align-middle text-xs font-normal text-muted-foreground">cargado a mano</span>
          ) : null}
          {directContact ? (
            <Badge variant="outline" className="ml-2 border-brand/30 bg-brand-soft align-middle text-brand">
              Contacto directo
            </Badge>
          ) : null}
        </div>
        <p className="mt-0.5 text-sm leading-relaxed text-muted-foreground">
          {hasAccount ? (
            <>
              <span className="font-medium text-foreground">Tiene cuenta de AutoLibre:</span> las propuestas que
              cargues le llegan a la app con un aviso. El WhatsApp es opcional.
            </>
          ) : (
            <>
              <span className="font-medium text-foreground">Sin cuenta de AutoLibre:</span> las propuestas no le
              llegan a ninguna app. Mandáselas por WhatsApp con el mensaje «Presupuestos».
            </>
          )}
        </p>
        {/*
          Canal y "tiene la app" son dos datos distintos y se dicen por separado:
          un pedido de WhatsApp puede ser de alguien con la app, y uno `app` por
          el endpoint público puede no tener cuenta.
        */}
        <dl className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-sm">
          <div className="flex gap-1.5">
            <dt className="text-muted-foreground">Canal de entrada:</dt>
            <dd className="font-medium">{quoteChannelLabel(d.channel)}</dd>
          </div>
          <div className="flex gap-1.5">
            <dt className="text-muted-foreground">Tiene la app:</dt>
            <dd className="font-medium">{hasAccount ? `Sí${d.userEmail ? ` (${d.userEmail})` : ''}` : 'No'}</dd>
          </div>
          <div className="flex gap-1.5">
            <dt className="text-muted-foreground">Avisos por WhatsApp:</dt>
            <dd className="font-medium">{whatsappOptInLabel(d.channel, d.whatsappOptIn)}</dd>
          </div>
        </dl>
        {d.attribution ? <AttributionBlock attribution={d.attribution} enteredManually={d.enteredManually} /> : null}
        {!hasAccount ? <QuoteUserLinker quoteRequestId={d.id} /> : null}
      </div>
    </div>
  )
}

/**
 * `raw_submission.attribution`, de sólo lectura: lo que guarda la landing (UTM,
 * click ids, landing y referrer) o la campaña cargada a mano (046). Va al lado
 * del canal y del «Origen» de la 036 (subtítulo), pero NO los mezcla: origen es
 * por dónde se enteró, esto es qué link/campaña lo trajo. Los click ids no se
 * imprimen: sólo si están.
 */
function AttributionBlock({
  attribution: a,
  enteredManually,
}: {
  attribution: QuoteAttribution
  enteredManually: boolean
}) {
  const utm: Array<[string, string | null]> = [
    ['Fuente', a.source],
    ['Medio', a.medium],
    ['Campaña', a.campaign],
    ['Contenido', a.content],
    ['Término', a.term],
  ]
  return (
    <div className="mt-3 border-t border-border pt-3">
      <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
        {enteredManually ? 'Atribución (cargada a mano)' : 'Origen web · atribución'}
      </p>
      <dl className="mt-1.5 flex flex-wrap gap-x-5 gap-y-1 text-sm">
        {utm
          .filter(([, v]) => v !== null)
          .map(([label, v]) => (
            <div key={label} className="flex min-w-0 gap-1.5">
              <dt className="text-muted-foreground">{label}:</dt>
              <dd className="break-all font-mono font-medium">{v}</dd>
            </div>
          ))}
        {a.hasGclid ? (
          <div className="flex gap-1.5" title="Vino con un click id de Google Ads (no se muestra).">
            <dt className="text-muted-foreground">gclid</dt>
            <dd className="font-medium">✓</dd>
          </div>
        ) : null}
        {a.hasFbclid ? (
          <div className="flex gap-1.5" title="Vino con un click id de Meta (no se muestra).">
            <dt className="text-muted-foreground">fbclid</dt>
            <dd className="font-medium">✓</dd>
          </div>
        ) : null}
      </dl>
      {a.landingUrl || a.referrer ? (
        <dl className="mt-1.5 space-y-0.5 text-xs text-muted-foreground">
          {a.landingUrl ? (
            <div className="flex min-w-0 gap-1.5">
              <dt className="shrink-0">Entró por:</dt>
              <dd className="break-all font-mono">{a.landingUrl}</dd>
            </div>
          ) : null}
          {a.referrer ? (
            <div className="flex min-w-0 gap-1.5">
              <dt className="shrink-0">Referrer:</dt>
              <dd className="break-all font-mono">{a.referrer}</dd>
            </div>
          ) : null}
        </dl>
      ) : null}
    </div>
  )
}

function SectionTitle({ children }: { children: ReactNode }) {
  return <h2 className="font-heading text-base font-semibold">{children}</h2>
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="mb-1 text-xs font-medium uppercase tracking-wider text-muted-foreground">{label}</div>
      <div>{children}</div>
    </div>
  )
}
