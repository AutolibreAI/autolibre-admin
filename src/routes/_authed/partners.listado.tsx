import { Link, createFileRoute } from '@tanstack/react-router'
import { EyeOff, List, Map as MapIcon, X } from 'lucide-react'
import {
  PARTNER_STATUS_FILTER_VALUES,
  PARTNER_STATUS_FILTER_LABELS,
  PARTNER_VEHICLE_TYPE_FILTERS,
  PARTNER_VEHICLE_TYPE_FILTER_LABELS,
  partnerSearchSchema,
} from '~/lib/catalog'
import { getServiceCatalog, listMarketplacePartners, listPartnerZonesFn } from '~/fn/partners'
import { PageHeader, SsrTag } from '~/components/PageHeader'
import { Chip, FilterGroup } from '~/components/Filters'
import { SortHeader } from '~/components/SortHeader'
import { PartnerMap, type MapPartnerPin } from '~/components/PartnerMap'
import { Badge } from '~/components/ui/badge'
import { SearchInput } from '~/components/SearchInput'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '~/components/ui/table'
import { formatInt } from '~/lib/format'
import { cn } from '~/lib/utils'
import { RatingValue } from '~/components/PartnerReviews'
import { PublicProfileIcon } from '~/components/PublicProfileLink'
import type { PartnerListItem } from '~/lib/catalog'

const TO = '/partners/listado'

/**
 * Consulta 7 del runbook, ampliada: el directorio con qué RUBROS (las 16
 * `service_categories`) y cuántos SERVICIOS (`services`) cubre cada partner,
 * ordenable y filtrable por esas columnas.
 *
 * El default `sort=services asc` mantiene la regla de `partner-approval.md`: los
 * de cero rubros van primero porque son los rotos. Un listado que arranca
 * alfabético los esconde en el medio.
 */
export const Route = createFileRoute('/_authed/partners/listado')({
  validateSearch: partnerSearchSchema,
  // `partnerView` fuera de las deps: pasar de lista a mapa no vuelve a pedir
  // nada, el mapa pinta las mismas filas.
  loaderDeps: ({ search: { partnerView: _view, ...rest } }) => rest,
  loader: async ({ deps, abortController }) => {
    const signal = abortController.signal
    const [partners, catalog, zones] = await Promise.all([
      listMarketplacePartners({ data: deps, signal }),
      getServiceCatalog({ signal }),
      listPartnerZonesFn({ signal }),
    ])
    return { partners, catalog, zones }
  },
  head: () => ({ meta: [{ title: 'Partners · Listado — AutoLibre' }] }),
  component: PartnersListado,
})

function PartnersListado() {
  const { partners, catalog, zones } = Route.useLoaderData()
  const search = Route.useSearch()
  const navigate = Route.useNavigate()

  // `resetScroll: false`: tocar un chip de rubro adentro de una fila no debe
  // saltar al tope de la tabla.
  const setSearch = (next: Partial<typeof search>) =>
    navigate({ search: { ...search, ...next }, replace: true, resetScroll: false })

  const invisibleCount = partners.filter((p) => p.invisible).length

  const pins: Array<MapPartnerPin> = partners.flatMap((p) =>
    p.location
      ? [
          {
            id: p.id,
            name: p.name,
            coverageZone: p.coverageZone,
            founding: p.tier === 'founding',
            inactive: p.status !== 'active',
            location: p.location,
          },
        ]
      : [],
  )
  const offMap = partners.length - pins.length

  const allServices = catalog.flatMap((f) => f.services)
  const activeServices = search.partnerServices.map(
    (slug) => allServices.find((s) => s.slug === slug) ?? { slug, name: slug },
  )

  const filtered =
    Boolean(search.q) ||
    search.onlyInvisible ||
    search.partnerStatuses.length > 0 ||
    search.partnerCategories.length > 0 ||
    search.partnerServices.length > 0 ||
    search.partnerZones.length > 0 ||
    search.partnerVehicleTypes.length > 0

  const clearAll = () =>
    setSearch({
      q: undefined,
      onlyInvisible: false,
      partnerStatuses: [],
      partnerCategories: [],
      partnerServices: [],
      partnerZones: [],
      partnerVehicleTypes: [],
    })

  return (
    <>
      <PageHeader
        title="Listado"
        subtitle={`${formatInt(partners.length)} ${filtered ? 'con este filtro' : 'partners'}`}
        actions={<SsrTag>ssr: full</SsrTag>}
      />

      {filtered ? (
        <div className="mb-3">
          <button
            type="button"
            onClick={clearAll}
            className="inline-flex h-7 items-center gap-1.5 rounded-md border border-border px-2.5 text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
          >
            <X className="size-3.5" aria-hidden />
            Limpiar todo
          </button>
        </div>
      ) : null}

      <div className="mb-4 flex flex-wrap items-end gap-5">
        <SearchInput
          label="Buscar"
          placeholder="Nombre del taller"
          value={search.q}
          onSearch={(q) => setSearch({ q })}
          className="w-full sm:w-56"
        />

        {/*
          Multiselect: dentro de un grupo la semántica es O ("Motor o Frenos"),
          entre grupos es Y. Sin chip «Todos» — vacío ya significa todos, y un
          «Todos» que conviva con selecciones sería un cuarto estado ambiguo.
        */}
        <FilterGroup
          label="Estado"
          onClear={search.partnerStatuses.length > 0 ? () => setSearch({ partnerStatuses: [] }) : undefined}
        >
          {PARTNER_STATUS_FILTER_VALUES.map((s) => (
            <Chip
              key={s}
              active={search.partnerStatuses.includes(s)}
              onClick={() =>
                setSearch({
                  partnerStatuses: search.partnerStatuses.includes(s)
                    ? search.partnerStatuses.filter((v) => v !== s)
                    : [...search.partnerStatuses, s],
                })
              }
            >
              {PARTNER_STATUS_FILTER_LABELS[s]}
            </Chip>
          ))}
        </FilterGroup>

        <FilterGroup
          label="Rubro"
          onClear={search.partnerCategories.length > 0 ? () => setSearch({ partnerCategories: [] }) : undefined}
        >
          {catalog.map((fam) => (
            <Chip
              key={fam.slug}
              active={search.partnerCategories.includes(fam.slug)}
              onClick={() =>
                setSearch({
                  partnerCategories: search.partnerCategories.includes(fam.slug)
                    ? search.partnerCategories.filter((s) => s !== fam.slug)
                    : [...search.partnerCategories, fam.slug],
                })
              }
            >
              {fam.name}
            </Chip>
          ))}
        </FilterGroup>

        <FilterGroup label="Vista">
          <Chip active={search.partnerView === 'lista'} onClick={() => setSearch({ partnerView: 'lista' })}>
            <List className="size-3.5" aria-hidden /> Lista
          </Chip>
          <Chip active={search.partnerView === 'mapa'} onClick={() => setSearch({ partnerView: 'mapa' })}>
            <MapIcon className="size-3.5" aria-hidden /> Mapa
          </Chip>
        </FilterGroup>
        <FilterGroup label="Sin rubros">
          <Chip
            tone="warn"
            active={search.onlyInvisible}
            onClick={() => setSearch({ onlyInvisible: !search.onlyInvisible })}
          >
            <EyeOff className="size-3.5" aria-hidden />
            Solo invisibles
            {invisibleCount > 0 && !search.onlyInvisible ? ` (${invisibleCount})` : ''}
          </Chip>
        </FilterGroup>

        {/*
          Texto crudo de `coverage_zone`, sin normalizar a zonas canónicas —
          decisión ya tomada en `.claude/rules/partners-coverage.md`. El
          predicado del lado del server es por CONTENCIÓN (`ILIKE`) contra CADA
          zona elegida, no igualdad: varios partners declaran dos zonas en el
          mismo campo de texto.
        */}
        <FilterGroup
          label="Zona"
          onClear={search.partnerZones.length > 0 ? () => setSearch({ partnerZones: [] }) : undefined}
        >
          {zones.map((zone) => (
            <Chip
              key={zone}
              active={search.partnerZones.includes(zone)}
              onClick={() =>
                setSearch({
                  partnerZones: search.partnerZones.includes(zone)
                    ? search.partnerZones.filter((z) => z !== zone)
                    : [...search.partnerZones, zone],
                })
              }
            >
              {zone}
            </Chip>
          ))}
        </FilterGroup>

        {/* Lo que declaró en la solicitud de alta; «Sin dato» = sin solicitud o sin respuesta. */}
        <FilterGroup
          label="Tipo de vehículo"
          onClear={search.partnerVehicleTypes.length > 0 ? () => setSearch({ partnerVehicleTypes: [] }) : undefined}
        >
          {PARTNER_VEHICLE_TYPE_FILTERS.map((k) => (
            <Chip
              key={k}
              active={search.partnerVehicleTypes.includes(k)}
              onClick={() =>
                setSearch({
                  partnerVehicleTypes: search.partnerVehicleTypes.includes(k)
                    ? search.partnerVehicleTypes.filter((x) => x !== k)
                    : [...search.partnerVehicleTypes, k],
                })
              }
            >
              {PARTNER_VEHICLE_TYPE_FILTER_LABELS[k]}
            </Chip>
          ))}
        </FilterGroup>
      </div>

      {activeServices.length > 0 ? (
        <div className="mb-4">
          <FilterGroup label="Servicio" onClear={() => setSearch({ partnerServices: [] })}>
            {activeServices.map((s) => (
              <Chip
                key={s.slug}
                active
                onClick={() =>
                  setSearch({ partnerServices: search.partnerServices.filter((slug) => slug !== s.slug) })
                }
              >
                {s.name}
                <X className="size-3.5" aria-hidden />
              </Chip>
            ))}
          </FilterGroup>
        </div>
      ) : null}

      {partners.length === 0 ? (
        <div className="rounded-lg border border-border bg-card py-16 text-center text-sm text-muted-foreground">
          {search.onlyInvisible
            ? 'Ningún partner quedó sin rubros. Eso es lo esperable.'
            : 'No hay partners con ese filtro.'}
        </div>
      ) : search.partnerView === 'mapa' ? (
        <div className="space-y-2">
          <PartnerMap center={null} pins={pins} />
          <p className="text-xs text-muted-foreground">
            {formatInt(pins.length)} de {formatInt(partners.length)} partners en el mapa
            {offMap > 0 ? ` — ${formatInt(offMap)} no tienen coordenadas cargadas y no aparecen (se cargan desde su ficha)` : ''}.
          </p>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-border bg-card">
          <Table className="min-w-[1000px]">
            <TableHeader>
              <TableRow>
                <SortHeader
                  label="Partner"
                  sortKey="name"
                  active={search.sort === 'name'}
                  dir={search.dir}
                  to={TO}
                />
                <SortHeader
                  label="Zona de cobertura"
                  sortKey="zone"
                  active={search.sort === 'zone'}
                  dir={search.dir}
                  to={TO}
                />
                <SortHeader
                  label="Estado"
                  sortKey="status"
                  active={search.sort === 'status'}
                  dir={search.dir}
                  to={TO}
                />
                <TableHead>Rubros</TableHead>
                <SortHeader
                  label="Nº rubros"
                  sortKey="categories"
                  active={search.sort === 'categories'}
                  dir={search.dir}
                  to={TO}
                  align="right"
                  firstClick="desc"
                />
                <SortHeader
                  label="Servicios"
                  sortKey="services"
                  active={search.sort === 'services'}
                  dir={search.dir}
                  to={TO}
                  align="right"
                  firstClick="desc"
                />
                <SortHeader
                  label="Calificación"
                  sortKey="rating"
                  active={search.sort === 'rating'}
                  dir={search.dir}
                  to={TO}
                  align="right"
                  firstClick="desc"
                />
                <SortHeader
                  label="Reseñas"
                  sortKey="reviews"
                  active={search.sort === 'reviews'}
                  dir={search.dir}
                  to={TO}
                  align="right"
                  firstClick="desc"
                />
              </TableRow>
            </TableHeader>
            <TableBody>
              {partners.map((p) => (
                <Row
                  key={p.id}
                  partner={p}
                  activeCategories={search.partnerCategories}
                  onToggleCategory={(slug) =>
                    setSearch({
                      partnerCategories: search.partnerCategories.includes(slug)
                        ? search.partnerCategories.filter((s) => s !== slug)
                        : [...search.partnerCategories, slug],
                    })
                  }
                />
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </>
  )
}

function Row({
  partner,
  activeCategories,
  onToggleCategory,
}: {
  partner: PartnerListItem
  activeCategories: Array<string>
  onToggleCategory: (slug: string) => void
}) {
  return (
    <TableRow className={cn(partner.invisible && 'bg-status-red-bg/40')}>
      <TableCell>
        <span className="inline-flex items-center gap-1.5">
          <Link
            to="/partners/$partnerId"
            params={{ partnerId: partner.id }}
            className="font-medium hover:text-brand hover:underline"
          >
            {partner.name}
          </Link>
          <PublicProfileIcon status={partner.status} slug={partner.publicSlug} />
        </span>
      </TableCell>
      <TableCell className="text-muted-foreground">{partner.coverageZone}</TableCell>
      <TableCell>
        <Badge
          variant="outline"
          className={
            partner.status === 'active'
              ? 'bg-status-green-bg text-status-green border-status-green/20'
              : 'bg-secondary text-muted-foreground border-border'
          }
        >
          {partner.status}
        </Badge>
      </TableCell>
      <TableCell>
        {partner.invisible ? (
          <span className="inline-flex items-center gap-1.5 text-status-red">
            <EyeOff className="size-3.5" aria-hidden />
            invisible
          </span>
        ) : (
          <div className="flex max-w-[28rem] flex-wrap gap-1">
            {partner.categories.map((c) => (
              <button
                key={c.slug}
                type="button"
                onClick={() => onToggleCategory(c.slug)}
                className={cn(
                  'rounded border px-1.5 py-px text-xs transition-colors',
                  activeCategories.includes(c.slug)
                    ? 'border-brand bg-brand-soft text-brand'
                    : 'border-border text-muted-foreground hover:border-foreground/20 hover:text-foreground',
                )}
              >
                {c.name}
              </button>
            ))}
          </div>
        )}
      </TableCell>
      <TableCell className="text-right tabular-nums">
        <span className={cn(partner.categoryCount === 0 && 'text-status-red')}>
          {partner.categoryCount}
        </span>
      </TableCell>
      <TableCell className="text-right tabular-nums">
        <span className={cn(partner.serviceCount === 0 && 'text-status-red')}>
          {partner.serviceCount}
        </span>
      </TableCell>
      <TableCell className="text-right">
        <RatingValue rating={partner.rating} />
      </TableCell>
      <TableCell className="text-right tabular-nums">
        {partner.rating ? formatInt(partner.rating.count) : <span className="text-muted-foreground">—</span>}
      </TableCell>
    </TableRow>
  )
}
