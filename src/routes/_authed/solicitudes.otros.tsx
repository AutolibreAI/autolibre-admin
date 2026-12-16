import { Link, createFileRoute, useRouter } from '@tanstack/react-router'
import { ArrowLeft, Check, RotateCcw } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import {
  editPartnerServicesFn,
  getPartnerApplication,
  getPartnerServicesView,
  getServiceCatalog,
  listPartnerApplications,
  listServiceOtherReviewsFn,
  markServiceOtherReviewedFn,
} from '~/fn/partners'
import { ApplicationStatusBadge } from '~/components/ApplicationStatusBadge'
import { Chip, FilterGroup } from '~/components/Filters'
import { MultiSelect } from '~/components/MultiSelect'
import { PageHeader, SsrTag } from '~/components/PageHeader'
import { Button } from '~/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '~/components/ui/card'
import { Textarea } from '~/components/ui/textarea'
import { formatDate, formatDateTime } from '~/lib/format'
import {
  MAX_SERVICE_OTHER_REVIEW_NOTE_LENGTH,
  SERVICE_OTHER_SIGNAL_LABELS,
  isAnomalousDeclaredCount,
  readableServiceOtherReviewError,
  serviceOtherReviewSearchSchema,
} from '~/lib/service-other-review'
import type { ServiceFamily } from '~/lib/catalog'
import type { ApplicationStatus } from '~/lib/partners'
import type { ServiceOtherReview, ServiceOtherRow, ServiceOtherSignalFilter } from '~/lib/service-other-review'

/**
 * Revisión de los rubros "Otro" que declaran los proveedores al anotarse.
 *
 * Reemplaza el `select business_name, service_other from partner_applications
 * where service_other <> ''` que nadie corría: el "Otro" sólo se veía abriendo
 * cada solicitud. Al lado de cada texto van los servicios que el partner tiene
 * HOY, y se le pueden asignar servicios del catálogo con el mismo
 * `editPartnerServicesFn` (auditado, transaccional) que usa su ficha.
 *
 * La marca de "revisado" es real desde AUT-135 (0187 del backend): se guarda
 * con `markServiceOtherReviewedFn` (el backend anota quién y cuándo) y el
 * loader la lee de la base, así que sobrevive a recargar. Vale para cualquier
 * fila de la pantalla. No hay "desmarcar": se corrige volviendo a marcar.
 *
 * Lo que NO puede todavía, y lo dice: crear un servicio nuevo en el catálogo
 * (no hay endpoint).
 *
 * Desde el 2026-11-03 también entran las que declararon servicios en texto
 * libre (`resolved.unknownSlugs`) o una cantidad anómala de servicios
 * (`isAnomalousDeclaredCount`), con un filtro por señal.
 *
 * SSR completo: son un par de docenas de solicitudes. El loader lee la cola, se
 * queda con las que tienen alguna señal, y pide el detalle de cada una para el
 * texto de «Otro» y el partner.
 */
export const Route = createFileRoute('/_authed/solicitudes/otros')({
  validateSearch: serviceOtherReviewSearchSchema,
  loader: async ({ abortController }) => {
    const signal = abortController.signal
    const [applications, catalog, reviews] = await Promise.all([
      listPartnerApplications({ data: { published: 'show' }, signal }),
      getServiceCatalog({ signal }),
      listServiceOtherReviewsFn({ signal }),
    ])
    const activeServiceCount = catalog.reduce((n, f) => n + f.services.length, 0)
    const signals = new Map(
      applications.map((a) => [
        a.id,
        {
          freeTextServices: a.resolved.unknownSlugs,
          declaredCount: a.declaredServices.length,
          anomalous: isAnomalousDeclaredCount(a.declaredServices.length, activeServiceCount),
        },
      ]),
    )
    const signalsOf = (id: string) =>
      signals.get(id) ?? { freeTextServices: [], declaredCount: 0, anomalous: false }
    // `declaredOther` también se prende por «cómo nos conoció»: el texto real de
    // «Otro» se confirma con el detalle, más abajo.
    const flagged = applications.filter((a) => {
      const sig = signalsOf(a.id)
      return a.declaredOther || sig.freeTextServices.length > 0 || sig.anomalous
    })
    const details = await Promise.all(
      flagged.map((a) => getPartnerApplication({ data: { applicationId: a.id }, signal })),
    )
    const rows: Array<ServiceOtherRow> = await Promise.all(
      details
        .filter((d) => {
          const sig = signalsOf(d.id)
          return (d.serviceOther ?? '').trim() !== '' || sig.freeTextServices.length > 0 || sig.anomalous
        })
        .map(async (d) => {
          const view = d.partner
            ? await getPartnerServicesView({ data: { partnerId: d.partner.id }, signal })
            : null
          return {
            applicationId: d.id,
            businessName: d.businessName,
            status: d.status,
            // El repo tipa `createdAt` como string pero `pg` lo entrega como
            // `Date` (las solicitudes no lo pasan por `toISOString`). Se
            // normaliza acá: el tipo mentía y `localeCompare` reventaba.
            createdAt: new Date(d.createdAt).toISOString(),
            serviceOther: (d.serviceOther ?? '').trim(),
            ...signalsOf(d.id),
            partner:
              d.partner && view
                ? { id: d.partner.id, name: d.partner.name, assignedServiceIds: view.assignedServiceIds }
                : null,
          }
        }),
    )
    rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    return { rows, catalog, activeServiceCount, reviews }
  },
  head: () => ({ meta: [{ title: 'Solicitudes · Rubros «Otro» — AutoLibre' }] }),
  component: ServiceOtherReviewPage,
})

function ServiceOtherReviewPage() {
  const { rows, catalog, activeServiceCount, reviews } = Route.useLoaderData()
  const search = Route.useSearch()
  const navigate = Route.useNavigate()

  const bySignal = rows.filter((r) => hasSignal(r, search.serviceOtherSignal))
  const pending = bySignal.filter((r) => !(r.applicationId in reviews))
  const visible = search.serviceOtherReview === 'pending' ? pending : bySignal
  const signalCount = (f: ServiceOtherSignalFilter) => rows.filter((r) => hasSignal(r, f)).length

  const serviceName = useMemo(() => {
    const m = new Map<string, string>()
    for (const f of catalog) for (const s of f.services) m.set(s.id, `${s.name} (${f.name})`)
    return m
  }, [catalog])

  return (
    <>
      <Link
        to="/solicitudes"
        className="mb-3 inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-3.5" aria-hidden />
        Solicitudes
      </Link>

      <PageHeader
        title="Rubros «Otro» y servicios declarados"
        subtitle={`${rows.length} solicitudes para revisar · ${signalCount('other')} con «Otro» · ${signalCount('freeText')} con texto libre · ${signalCount('anomalous')} con cantidad anómala`}
        actions={<SsrTag>ssr: full</SsrTag>}
      />

      <ul className="mb-4 list-disc space-y-0.5 pl-5 text-xs text-muted-foreground">
        <li>«Marcar revisado» guarda quién y cuándo. Si te equivocaste, corregila: queda la última revisión.</li>
        <li>Crear un servicio nuevo en el catálogo no se puede todavía desde el panel.</li>
        <li>
          «Cantidad anómala» = declaró más de la mitad de los {activeServiceCount} servicios activos del catálogo.
        </li>
      </ul>

      <div className="mb-4 flex flex-wrap gap-x-6 gap-y-3">
        <FilterGroup label="Señal">
          <Chip
            active={search.serviceOtherSignal === 'all'}
            onClick={() => navigate({ search: (prev) => ({ ...prev, serviceOtherSignal: 'all' }), replace: true })}
          >
            Todas ({rows.length})
          </Chip>
          {SIGNAL_KEYS.map((k) => (
            <Chip
              key={k}
              active={search.serviceOtherSignal === k}
              onClick={() => navigate({ search: (prev) => ({ ...prev, serviceOtherSignal: k }), replace: true })}
            >
              {SERVICE_OTHER_SIGNAL_LABELS[k]} ({signalCount(k)})
            </Chip>
          ))}
        </FilterGroup>
        <FilterGroup label="Revisión">
          <Chip
            active={search.serviceOtherReview === 'pending'}
            onClick={() => navigate({ search: (prev) => ({ ...prev, serviceOtherReview: 'pending' }), replace: true })}
          >
            Sin revisar ({pending.length})
          </Chip>
          <Chip
            active={search.serviceOtherReview === 'all'}
            onClick={() => navigate({ search: (prev) => ({ ...prev, serviceOtherReview: 'all' }), replace: true })}
          >
            Todas ({bySignal.length})
          </Chip>
        </FilterGroup>
      </div>

      {visible.length === 0 ? (
        <div className="rounded-lg border border-border bg-card py-16 text-center text-sm text-muted-foreground">
          {bySignal.length === 0 ? 'Ninguna solicitud tiene esta señal.' : 'No queda nada sin revisar.'}
        </div>
      ) : (
        <div className="space-y-3">
          {visible.map((row) => (
            <ReviewCard
              key={row.applicationId}
              row={row}
              catalog={catalog}
              serviceName={serviceName}
              review={reviews[row.applicationId] ?? null}
            />
          ))}
        </div>
      )}
    </>
  )
}

function ReviewCard({
  row,
  catalog,
  serviceName,
  review,
}: {
  row: ServiceOtherRow
  catalog: Array<ServiceFamily>
  serviceName: Map<string, string>
  review: ServiceOtherReview | null
}) {
  const router = useRouter()
  const assigned = row.partner?.assignedServiceIds ?? []
  const [selected, setSelected] = useState<Array<string>>(assigned)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const [note, setNote] = useState('')
  const [correcting, setCorrecting] = useState(false)
  const [marking, setMarking] = useState(false)
  const [markError, setMarkError] = useState<string | null>(null)

  // Si el loader se relee (después de guardar), la selección vuelve a lo guardado.
  const assignedKey = assigned.join(',')
  useEffect(() => {
    setSelected(assigned)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [assignedKey])

  const options = useMemo(
    () =>
      catalog.flatMap((f) => f.services.map((s) => ({ value: s.id, label: `${s.name} (${f.name})` }))),
    [catalog],
  )

  const add = selected.filter((id) => !assigned.includes(id))
  const remove = assigned.filter((id) => !selected.includes(id))
  const dirty = add.length > 0 || remove.length > 0

  async function save() {
    if (!row.partner || !dirty) return
    setBusy(true)
    setError(null)
    setSaved(false)
    try {
      await editPartnerServicesFn({ data: { partnerId: row.partner.id, add, remove } })
      setSaved(true)
      await router.invalidate()
    } catch {
      setError('No pudimos guardar los servicios. No se aplicó nada: la operación es transaccional.')
    } finally {
      setBusy(false)
    }
  }

  async function markReviewed() {
    setMarking(true)
    setMarkError(null)
    try {
      await markServiceOtherReviewedFn({ data: { applicationId: row.applicationId, note } })
      // El loader relee la revisión de la base: lo que se ve es lo guardado, con el nombre de quien revisó.
      await router.invalidate()
      setCorrecting(false)
      setNote('')
    } catch (cause) {
      setMarkError(readableServiceOtherReviewError(cause))
    } finally {
      setMarking(false)
    }
  }

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <CardTitle className="text-base">
            <Link
              to="/solicitudes/$applicationId"
              params={{ applicationId: row.applicationId }}
              className="hover:underline"
            >
              {row.businessName}
            </Link>
          </CardTitle>
          <p className="text-xs text-muted-foreground">Se anotó el {formatDate(row.createdAt)}</p>
        </div>
        <ApplicationStatusBadge status={row.status as ApplicationStatus} />
      </CardHeader>
      <CardContent className="grid gap-4 md:grid-cols-2">
        <div className="space-y-2">
          {row.serviceOther ? (
            <>
              <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">Declaró en «Otro»</p>
              <blockquote className="rounded-md border border-border bg-surface-2 px-3 py-2 text-sm whitespace-pre-wrap">
                {row.serviceOther}
              </blockquote>
            </>
          ) : null}
          {row.freeTextServices.length > 0 ? (
            <div className="space-y-1">
              <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                Servicios en texto libre
              </p>
              <ul className="flex flex-wrap gap-1.5">
                {row.freeTextServices.map((t) => (
                  <li
                    key={t}
                    className="rounded-md border border-status-yellow/30 bg-status-yellow-bg px-2 py-0.5 text-xs text-status-yellow"
                  >
                    {t}
                  </li>
                ))}
              </ul>
              <p className="text-xs text-muted-foreground">
                No es un servicio ni una familia activa del catálogo: al aprobar no se cargó nada por esto.
              </p>
            </div>
          ) : null}
          {row.anomalous ? (
            <p className="rounded-md border border-status-yellow/30 bg-status-yellow-bg px-3 py-2 text-sm text-status-yellow">
              Declaró {row.declaredCount} servicios: más de la mitad del catálogo. Probablemente tildó todo;
              conviene confirmar con el proveedor qué hace de verdad.
            </p>
          ) : null}

          {review ? (
            <div className="rounded-md border border-status-green/30 bg-status-green-bg px-3 py-2 text-sm text-status-green">
              <p className="font-medium">
                Revisado el {formatDateTime(review.reviewedAt)} · {review.reviewedBy ?? 'cuenta eliminada'}
              </p>
              {review.note ? <p className="mt-0.5 whitespace-pre-wrap">{review.note}</p> : null}
              {correcting ? null : (
                <button
                  type="button"
                  onClick={() => {
                    setNote(review.note ?? '')
                    setMarkError(null)
                    setCorrecting(true)
                  }}
                  className="mt-1 inline-flex items-center gap-1 text-xs underline-offset-2 hover:underline"
                >
                  <RotateCcw className="size-3" aria-hidden /> Corregir revisión
                </button>
              )}
            </div>
          ) : null}
          {!review || correcting ? (
            <div className="space-y-2">
              <Textarea
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Nota (opcional): qué se decidió, o qué servicio falta crear"
                aria-label={`Nota de la revisión de ${row.businessName}`}
                rows={2}
                maxLength={MAX_SERVICE_OTHER_REVIEW_NOTE_LENGTH}
              />
              <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" variant="outline" disabled={marking} onClick={() => void markReviewed()}>
                  <Check aria-hidden /> {marking ? 'Guardando…' : correcting ? 'Guardar corrección' : 'Marcar revisado'}
                </Button>
                {correcting ? (
                  <Button size="sm" variant="ghost" disabled={marking} onClick={() => setCorrecting(false)}>
                    Cancelar
                  </Button>
                ) : null}
              </div>
              {markError ? <p className="text-xs text-destructive">{markError}</p> : null}
            </div>
          ) : null}
        </div>

        <div className="space-y-2">
          <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
            Servicios asignados hoy
          </p>
          {row.partner ? (
            <>
              {assigned.length === 0 ? (
                <p className="text-sm text-status-yellow">
                  Ninguno: el partner no aparece bajo ningún rubro en la app.
                </p>
              ) : (
                <ul className="flex flex-wrap gap-1.5">
                  {assigned.map((id) => (
                    <li key={id} className="rounded-md border border-border px-2 py-0.5 text-xs">
                      {serviceName.get(id) ?? id}
                    </li>
                  ))}
                </ul>
              )}
              <MultiSelect
                label={`Servicios de ${row.partner.name}`}
                options={options}
                selected={selected}
                onChange={setSelected}
                placeholder="Elegir servicios del catálogo"
                searchPlaceholder="Buscar servicio"
              />
              <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" disabled={!dirty || busy} onClick={() => void save()}>
                  {busy ? 'Guardando…' : 'Guardar servicios'}
                </Button>
                {dirty ? (
                  <span className="text-xs text-muted-foreground">
                    {add.length > 0 ? `+${add.length}` : ''}
                    {add.length > 0 && remove.length > 0 ? ' · ' : ''}
                    {remove.length > 0 ? `−${remove.length}` : ''}
                  </span>
                ) : null}
                {saved && !dirty ? <span className="text-xs text-status-green">Guardado.</span> : null}
              </div>
              {error ? <p className="text-xs text-destructive">{error}</p> : null}
              <Link
                to="/partners/$partnerId"
                params={{ partnerId: row.partner.id }}
                className="inline-block text-xs text-muted-foreground hover:text-foreground hover:underline"
              >
                Abrir la ficha de {row.partner.name}
              </Link>
            </>
          ) : (
            <p className="text-sm text-muted-foreground">
              La solicitud todavía no se aprobó: no hay partner al que asignarle servicios. Se resuelve al
              aprobarla, desde la solicitud.
            </p>
          )}
        </div>
      </CardContent>
    </Card>
  )
}

const SIGNAL_KEYS = Object.keys(SERVICE_OTHER_SIGNAL_LABELS) as Array<keyof typeof SERVICE_OTHER_SIGNAL_LABELS>

function hasSignal(row: ServiceOtherRow, f: ServiceOtherSignalFilter): boolean {
  if (f === 'other') return row.serviceOther !== ''
  if (f === 'freeText') return row.freeTextServices.length > 0
  if (f === 'anomalous') return row.anomalous
  return true
}
