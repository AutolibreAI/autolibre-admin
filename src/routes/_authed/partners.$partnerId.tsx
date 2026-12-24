import { useMemo, useState } from 'react'
import { Link, createFileRoute, notFound, useRouter } from '@tanstack/react-router'
import { ArrowLeft, EyeOff, Lightbulb } from 'lucide-react'
import { editPartnerServicesFn, getPartnerServicesView } from '~/fn/partners'
import { listPartnerClaimCodesFn, listPartnerMembersFn } from '~/fn/partner-members'
import { listPartnerSealsFn } from '~/fn/partner-seals'
import { getReferralRedemptionsFn } from '~/fn/partner-referrals'
import { ReferralRedemptions } from '~/components/ReferralRedemptions'
import { listSubscriptionHistoryFn } from '~/fn/partner-plans'
import { getPackagesViewFn } from '~/fn/partner-fees'
import { PartnerPackagesCard } from '~/components/PartnerPackages'
import { getPartnerSourcerFn } from '~/fn/team'
import { getPartnerFreePlanNoticeFn } from '~/fn/partner-free-plan-notice'
import { FreePlanNoticeLine } from '~/components/FreePlanNoticeLine'
import { sourcerLabel } from '~/lib/team'
import { PageHeader, SsrTag } from '~/components/PageHeader'
import { PublicProfileLink } from '~/components/PublicProfileLink'
import { PartnerFicha } from '~/components/PartnerFicha'
import { listPartnerReviewsFn } from '~/fn/partner-reviews'
import { PartnerReviewsCard } from '~/components/PartnerReviews'
import { PartnerSealsCard } from '~/components/PartnerSeals'
import { PartnerMembersCard } from '~/components/PartnerMembersCard'
import { Button } from '~/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '~/components/ui/card'
import { Alert, AlertDescription, AlertTitle } from '~/components/ui/alert'
import { formatDate } from '~/lib/format'
import { cn } from '~/lib/utils'
import type { PartnerServicesView, ServiceItem } from '~/lib/catalog'

export const Route = createFileRoute('/_authed/partners/$partnerId')({
  loader: async ({ params, abortController }) => {
    const signal = abortController.signal
    const [view, members, claimCodes, subscriptions, sourcer, freePlanNotice, packages, referrals, seals, reviews] = await Promise.all([
      getPartnerServicesView({ data: params, signal }).catch((cause: unknown) => {
        if (cause instanceof Error && cause.message.startsWith('NOT_FOUND:')) return null
        throw cause
      }),
      // Sin la 0141 del backend vuelve `{ available: false }`, nunca un 500.
      listPartnerMembersFn({ data: params, signal }),
      // Guard propio (0144): puede faltar aunque esté la 0141. Nunca trae el
      // código en claro ni su hash — sólo existe en la respuesta de «Emitir».
      listPartnerClaimCodesFn({ data: params, signal }),
      // Suscripciones (ya no se venden): sólo el histórico, de sólo lectura. Sin billing: `null`.
      listSubscriptionHistoryFn({ data: params, signal }),
      // "Alta por", heredado de la solicitud (`partners.application_id`, 035).
      getPartnerSourcerFn({ data: params, signal }),
      // Aviso del cambio del plan gratis (042), de sólo lectura acá. Sin la 042: no se muestra.
      getPartnerFreePlanNoticeFn({ data: params, signal }).catch(() => ({ available: false, notice: null })),
      // Paquetes de trabajos (044). Sin la 044 (o sin la 038): `{ available: false }`.
      getPackagesViewFn({ data: params, signal }).catch(() => ({ available: false as const })),
      // Taller de cabecera: sus códigos y quién los canjeó. Si falla, la tarjeta no se muestra.
      getReferralRedemptionsFn({ data: { partnerId: params.partnerId }, signal }).catch(() => null),
      // Sellos (0178 del backend). Sin la 0178: `{ available: false }`; si la lectura falla, `null` y la tarjeta lo dice.
      listPartnerSealsFn({ data: { partnerId: params.partnerId }, signal }).catch(() => null),
      // Reseñas de la app. Si la lectura falla, `null` y la tarjeta lo dice.
      listPartnerReviewsFn({ data: { partnerId: params.partnerId }, signal }).catch(() => null),
    ])

    if (!view) throw notFound()
    return { ...view, members, claimCodes, subscriptions, sourcer, freePlanNotice, packages, referrals, seals, reviews }
  },

  head: ({ loaderData }) => ({
    meta: [{ title: loaderData ? `${loaderData.partner.name} — Partners` : 'Partner' }],
  }),

  component: PartnerServicesEditor,
})

/**
 * Consultas 7 y 8 del runbook, como una sola pantalla.
 *
 * En DBeaver son dos operaciones opuestas y sueltas: un DELETE para corregir la
 * sobre-declaración y un INSERT para cargar lo que la automática no resolvió.
 * Una corrección típica es las dos a la vez —sacar tres que no hace, agregar uno
 * que sí— así que acá se editan juntas y se guardan en una transacción.
 */
function PartnerServicesEditor() {
  const view = Route.useLoaderData()
  const router = useRouter()

  const initial = useMemo(
    () => new Set(view.assignedServiceIds),
    [view.assignedServiceIds],
  )
  const [selected, setSelected] = useState<Set<string>>(() => new Set(view.assignedServiceIds))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const { add, remove } = useMemo(() => {
    const add: Array<string> = []
    const remove: Array<string> = []
    for (const id of selected) if (!initial.has(id)) add.push(id)
    for (const id of initial) if (!selected.has(id)) remove.push(id)
    return { add, remove }
  }, [selected, initial])

  const dirty = add.length > 0 || remove.length > 0
  const wouldBeInvisible = selected.size === 0

  function toggle(id: string) {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function toggleFamily(services: Array<ServiceItem>, on: boolean) {
    setSelected((prev) => {
      const next = new Set(prev)
      for (const s of services) {
        if (on) next.add(s.id)
        else next.delete(s.id)
      }
      return next
    })
  }

  async function onSave() {
    setBusy(true)
    setError(null)
    try {
      await editPartnerServicesFn({
        data: { partnerId: view.partner.id, add, remove },
      })
      await router.invalidate()
    } catch {
      setError('No pudimos guardar los cambios. No se aplicó nada — la operación es transaccional.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <Link
        to="/partners"
        className="mb-3 inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-3.5" aria-hidden />
        Partners
      </Link>

      <PageHeader
        title={view.partner.name}
        subtitle={view.partner.coverageZone}
        actions={
          <>
            {!view.sourcer.available ? null : view.sourcer.sourcer ? (
              <span className="text-sm text-muted-foreground" title="Heredado de la solicitud de alta">
                Alta por <strong className="font-medium text-foreground">{sourcerLabel(view.sourcer.sourcer)}</strong>
              </span>
            ) : view.partner.applicationId ? (
              <Link
                to="/solicitudes/$applicationId"
                params={{ applicationId: view.partner.applicationId }}
                className="text-sm text-muted-foreground underline underline-offset-2 hover:text-foreground"
              >
                Alta por: sin asignar
              </Link>
            ) : null}
            <SsrTag>ssr: full</SsrTag>
          </>
        }
      />
      <PublicProfileLink status={view.partner.status} slug={view.partner.publicSlug} className="-mt-3 mb-4" />

      {wouldBeInvisible ? (
        <Alert className="mb-4 border-status-red/25 bg-status-red-bg">
          <EyeOff className="size-4 text-status-red" />
          <AlertTitle className="text-status-red">Quedaría invisible</AlertTitle>
          <AlertDescription className="text-xs leading-relaxed text-muted-foreground">
            Sin un solo rubro, el partner se sigue listando sin filtro pero no aparece bajo
            ningún chip de la app. Es el modo de falla silencioso de todo este flujo.
          </AlertDescription>
        </Alert>
      ) : null}

      {/*
        La ficha va ARRIBA de los rubros y no en una solapa aparte: las dos
        cosas que dejan a un partner roto —quedarse sin rubros y quedarse sin
        contacto/coordenadas— tienen que verse en la misma pantalla. Separarlas
        haría que arreglar una y no la otra sea el resultado normal.
      */}
      <PartnerFicha partner={view.partner} subscriptions={view.subscriptions} />

      {/* Lo que opinaron los clientes, con el mismo promedio que la app. Sólo lectura. */}
      <PartnerReviewsCard result={view.reviews} />

      {/* Paquetes de trabajos (044): cargar, ver saldo y anular. */}
      <PartnerPackagesCard partnerId={view.partner.id} view={view.packages} />

      {/* Aviso del cambio de cobro (042): sólo lectura; se marca en Partners › Aviso de cobro. */}
      <FreePlanNoticeLine result={view.freePlanNotice} />

      {/* Taller de cabecera (2026-12-09): sólo si tiene algún código. */}
      {view.referrals && view.referrals.available && view.referrals.codes.length > 0 ? (
        <Card className="mb-4">
          <CardContent className="space-y-3 pt-6">
            <h2 className="font-heading text-base font-semibold">Taller de cabecera</h2>
            <ReferralRedemptions data={view.referrals} showPartner={false} />
          </CardContent>
        </Card>
      ) : null}

      {/* Sellos (0178) y Aliado (tier). Sólo lectura. */}
      <PartnerSealsCard tier={view.partner.tier} result={view.seals} />

      {/* Quién opera el taller desde la app (partner_members, 0141). Lee por SQL, revoca por HTTP. */}
      <PartnerMembersCard
        partnerId={view.partner.id}
        partnerName={view.partner.name}
        partnerStatus={view.partner.status}
        partnerWhatsapp={view.partner.whatsapp}
        result={view.members}
        claimCodes={view.claimCodes}
      />

      <Suggestions view={view} onApply={(ids) => setSelected((p) => new Set([...p, ...ids]))} />

      <div className="grid gap-4 lg:grid-cols-[1fr_280px]">
        <div className="space-y-3">
          {view.families.map((family) => {
            const total = family.services.length
            const on = family.services.filter((s) => selected.has(s.id)).length
            const allOn = on === total

            return (
              <Card key={family.slug}>
                <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-3">
                  <CardTitle className="text-sm">
                    {family.name}{' '}
                    <span className="font-normal text-muted-foreground">
                      {on}/{total}
                    </span>
                  </CardTitle>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-auto px-2 py-1 text-xs"
                    onClick={() => toggleFamily(family.services, !allOn)}
                  >
                    {allOn ? 'Ninguno' : 'Todos'}
                  </Button>
                </CardHeader>
                <CardContent className="flex flex-wrap gap-1.5">
                  {family.services.map((s) => {
                    const isOn = selected.has(s.id)
                    const changed = isOn !== initial.has(s.id)
                    return (
                      <button
                        key={s.id}
                        type="button"
                        aria-pressed={isOn}
                        onClick={() => toggle(s.id)}
                        className={cn(
                          'rounded-md border px-2.5 py-1 text-xs transition-colors',
                          isOn
                            ? 'border-brand bg-brand-soft text-brand'
                            : 'border-border bg-card text-muted-foreground hover:text-foreground',
                          // Un anillo marca lo tocado en esta edición, para que
                          // se vea qué se está por guardar antes de guardarlo.
                          changed && 'ring-2 ring-ring ring-offset-1',
                        )}
                      >
                        {s.name}
                      </button>
                    )
                  })}
                </CardContent>
              </Card>
            )
          })}
        </div>

        <div className="space-y-4">
          <Card className="lg:sticky lg:top-6">
            <CardHeader>
              <CardTitle className="text-base">Cambios</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="flex items-baseline justify-between text-sm">
                <span className="text-muted-foreground">Rubros ahora</span>
                <span className="font-heading text-lg font-bold">{selected.size}</span>
              </div>

              {dirty ? (
                <ul className="space-y-1 text-sm">
                  {add.length > 0 ? (
                    <li className="text-status-green">+{add.length} para agregar</li>
                  ) : null}
                  {remove.length > 0 ? (
                    <li className="text-status-red">−{remove.length} para sacar</li>
                  ) : null}
                </ul>
              ) : (
                <p className="text-sm text-muted-foreground">Sin cambios pendientes.</p>
              )}

              {error ? (
                <p role="alert" className="text-sm text-destructive">
                  {error}
                </p>
              ) : null}

              <Button className="w-full" disabled={!dirty || busy} onClick={onSave}>
                {busy ? 'Guardando…' : 'Guardar cambios'}
              </Button>

              {dirty ? (
                <Button
                  variant="ghost"
                  size="sm"
                  className="w-full"
                  disabled={busy}
                  onClick={() => setSelected(new Set(initial))}
                >
                  Descartar
                </Button>
              ) : null}
            </CardContent>
          </Card>

          <DeclaredCard partner={view.partner} />
        </div>
      </div>
    </>
  )
}

/**
 * "Lo que declaró al registrarse" — de sólo lectura, al lado del editor de
 * rubros para que el operador vea qué dijo el taller justo donde decide qué
 * rubros cargarle.
 *
 * Siempre visible (no sólo `declaredServices.length > 0`): sin `applicationId`
 * —36 de 52 partners al 2026-09-23, vinieron del `legacy_sheet`— no hay de
 * dónde leer esto, y la tarjeta lo DICE en vez de desaparecer. Que no
 * aparezca nada se lee como "no declaró nada", que es otra cosa.
 */
function ChipsBlock({ label, values, empty }: { label: string; values: ReadonlyArray<string>; empty: string }) {
  return (
    <div>
      <p className="mb-1.5 text-xs uppercase tracking-wider text-muted-foreground">{label}</p>
      {values.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {values.map((v) => (
            <span key={v} className="rounded-md border border-border bg-secondary px-2 py-0.5 text-xs">
              {v}
            </span>
          ))}
        </div>
      ) : (
        <p className="text-sm text-status-yellow">{empty}</p>
      )}
    </div>
  )
}

function DeclaredCard({ partner }: { partner: PartnerServicesView['partner'] }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Respuestas del alta</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {!partner.applicationId ? (
          <p className="text-sm text-muted-foreground">
            Sin datos del alta (cargado a mano o desde la planilla vieja): no hay formulario de donde leer.
          </p>
        ) : (
          <>
            {partner.applicationCreatedAt ? (
              <p className="text-xs text-muted-foreground">Solicitud del {formatDate(partner.applicationCreatedAt)}</p>
            ) : null}
            <ChipsBlock
              label="Tipos de vehículo que atiende"
              values={partner.applicationVehicleTypes}
              empty="No respondió (tipo de vehículo sin confirmar)."
            />
            {partner.declaredServices.length > 0 ? (
              <div>
                <p className="mb-1.5 text-xs uppercase tracking-wider text-muted-foreground">
                  Rubros declarados
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {partner.declaredServices.map((slug) => (
                    <span
                      key={slug}
                      className="rounded-md border border-border bg-secondary px-2 py-0.5 font-mono text-xs"
                    >
                      {slug}
                    </span>
                  ))}
                </div>
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">No declaró rubros.</p>
            )}

            {partner.applicationServiceOther ? (
              <div>
                <p className="mb-1 text-xs uppercase tracking-wider text-muted-foreground">
                  Otros (texto libre del formulario)
                </p>
                <p className="text-sm">{partner.applicationServiceOther}</p>
              </div>
            ) : null}

            <p className="text-sm">
              <span className="text-xs uppercase tracking-wider text-muted-foreground">Especialista de marca: </span>
              {partner.applicationBrandSpecialized === null ? 'no respondió' : partner.applicationBrandSpecialized ? 'sí' : 'no, trabaja todas'}
            </p>

            {partner.applicationDeclaredBrands.length > 0 ? (
              <div>
                <p className="mb-1.5 text-xs uppercase tracking-wider text-muted-foreground">
                  Marcas declaradas
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {partner.applicationDeclaredBrands.map((b) => (
                    <span key={b} className="rounded-md border border-border bg-secondary px-2 py-0.5 text-xs">
                      {b}
                    </span>
                  ))}
                </div>
              </div>
            ) : null}

            {partner.applicationDeclaredFuelTypes.length > 0 ? (
              <div>
                <p className="mb-1.5 text-xs uppercase tracking-wider text-muted-foreground">
                  Combustibles declarados
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {partner.applicationDeclaredFuelTypes.map((f) => (
                    <span key={f} className="rounded-md border border-border bg-secondary px-2 py-0.5 text-xs">
                      {f}
                    </span>
                  ))}
                </div>
              </div>
            ) : null}

            {partner.applicationHowFound || partner.applicationHowFoundOther ? (
              <div>
                <p className="mb-1 text-xs uppercase tracking-wider text-muted-foreground">Cómo nos conoció</p>
                <p className="text-sm">
                  {[partner.applicationHowFound, partner.applicationHowFoundOther].filter(Boolean).join(' · ')}
                </p>
              </div>
            ) : null}

            {partner.applicationExtras.length > 0 ? (
              <details className="text-sm">
                <summary className="cursor-pointer text-xs uppercase tracking-wider text-muted-foreground">
                  Otros datos del formulario ({partner.applicationExtras.length})
                </summary>
                <dl className="mt-1.5 space-y-1">
                  {partner.applicationExtras.map((e) => (
                    <div key={e.key} className="grid grid-cols-[minmax(0,10rem)_1fr] gap-2 text-xs">
                      <dt className="truncate text-muted-foreground" title={e.key}>{e.key}</dt>
                      <dd className="break-words">{e.value}</dd>
                    </div>
                  ))}
                </dl>
              </details>
            ) : null}

            <p className="text-xs leading-relaxed text-muted-foreground">
              Sólo lectura: se editan en la solicitud. La carga automática mete TODOS los rubros de cada familia declarada, así que
              sobre-declara a propósito. Si hay alguno que el taller no hace, sacalo del
              editor de al lado.
            </p>

            <Link
              to="/solicitudes/$applicationId"
              params={{ applicationId: partner.applicationId }}
              className="inline-block text-xs font-medium text-brand hover:underline"
            >
              Ver la solicitud →
            </Link>
          </>
        )}
      </CardContent>
    </Card>
  )
}

/**
 * Lo que la carga automática ignoró, resuelto.
 *
 * Caso real: "Batata Taller" declaró `"Chapa y pintura"`. No es una familia, así
 * que la consulta 3 no le cargó nada — pero `chapa-y-pintura` SÍ existe como
 * rubro. El runbook te manda a buscarlo a mano; acá se ofrece con un botón.
 *
 * Se sugiere, no se aplica solo: una coincidencia de texto no es una decisión.
 */
function Suggestions({
  view,
  onApply,
}: {
  view: PartnerServicesView
  onApply: (ids: Array<string>) => void
}) {
  if (view.suggestions.length === 0) return null

  return (
    <Alert className="mb-4 border-brand/25 bg-brand-soft">
      <Lightbulb className="size-4 text-brand" />
      <AlertTitle className="text-brand">Declaró algo que no es una familia</AlertTitle>
      <AlertDescription className="text-muted-foreground">
        <p className="text-xs leading-relaxed">
          La carga automática lo ignoró en silencio porque solo entiende familias. Estos
          rubros del catálogo coinciden con lo que declaró:
        </p>
        <ul className="mt-3 space-y-2">
          {view.suggestions.map((s) => (
            <li key={s.declaredSlug} className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-xs text-foreground">{s.declaredSlug}</span>
              <span className="text-xs">→</span>
              {s.matches.map((m) => (
                <Button
                  key={m.id}
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-7 px-2 text-xs"
                  onClick={() => onApply([m.id])}
                >
                  + {m.name}
                </Button>
              ))}
            </li>
          ))}
        </ul>
      </AlertDescription>
    </Alert>
  )
}
