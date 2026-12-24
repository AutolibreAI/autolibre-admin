import { useEffect, useRef, useState } from 'react'
import { Link, createFileRoute } from '@tanstack/react-router'
import { Camera, Columns3, List } from 'lucide-react'
import {
  QUOTE_MAX_PROPOSALS_FILTER,
  QUOTE_REQUEST_CHANNELS,
  QUOTE_REQUEST_OUTCOMES,
  QUOTE_REQUEST_STATUSES,
  QUOTE_UNCONTACTED_AFTER_HOURS,
  formatMinutes,
  quoteCancellationReasonLabel,
  quoteChannelLabel,
  quoteChannelSourceLabel,
  quoteCloseReasonLabel,
  quoteOutcomeLabel,
  quotePublicCode,
  quoteRequestSearchSchema,
  quoteStatusLabel,
  quoteUserOutcomeLabel,
  type QuoteRequestListItem,
  type QuoteRequestSearch,
  type QuoteRequestStatusSummary,
  type QuoteSortKey,
  whatsappOptInLabel,
} from '~/lib/quote-requests'
import { listQuoteRequestsFn } from '~/fn/quote-requests'
import { PageHeader, SsrTag } from '~/components/PageHeader'
import { Chip, FilterGroup } from '~/components/Filters'
import { SortHeader } from '~/components/SortHeader'
import { QUOTE_SOURCE_GROUPS, QUOTE_SOURCE_GROUP_LABELS, quoteSourceGroupLabel } from '~/lib/quote-source'
import { QuoteRequestsUnavailable } from '~/components/QuoteRequestsUnavailable'
import {
  QuoteStateChips,
  QuoteVehicleWarnings,
  quoteAgeLabel,
} from '~/components/QuoteRequestCells'
import { QuoteRequestComposer } from '~/components/QuoteRequestComposer'
import { QuoteBoard } from '~/components/QuoteBoard'
import { QUOTE_ACTIONS, QUOTE_ACTION_LABELS, type QuoteActionFilter, type QuoteNextAction } from '~/lib/quote-next-action'
import { directContactPartnerNames, type QuoteDirectContact } from '~/lib/quote-direct-contact'
import { SearchInput } from '~/components/SearchInput'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '~/components/ui/table'
import { formatArs, formatDateTime, formatInt } from '~/lib/format'
import { cn } from '~/lib/utils'

/**
 * Pedidos de presupuesto — la cola de `QuoteRequest`s.
 *
 * ── Qué reemplaza ───────────────────────────────────────────────────────────
 *
 * `listar-pedidos-de-presupuesto-abiertos.sql` del backend, que el operador
 * corre en DBeaver (`… where status <> 'closed' order by created_at`). El
 * default de esta pantalla es exactamente ese corte y ese orden; los cerrados
 * —que el script no muestra y nadie mira— están a un chip.
 *
 * ── Vocabulario ─────────────────────────────────────────────────────────────
 *
 * `QuoteRequest` es un aggregate de `quotes/`, NO un `Lead`. Vive bajo `/leads`
 * como línea de captación, igual que Seguros y Multas. → `.claude/rules/leads.md`
 *
 * ── Lista o tablero (`quoteView`) ─────────────────────────────────────────
 *
 * La LISTA no mueve estados: es la tabla, y lo único que escribe es un pedido
 * NUEVO cargado a mano (`QuoteRequestComposer`, 012).
 *
 * El TABLERO (`QuoteBoard`) sí: una columna por estado, y arrastrar la tarjeta
 * a otra columna corre la MISMA transición que la ficha (SPs de `ops` de la
 * 011/016), previa confirmación en un recuadro que pide lo que la transición
 * necesita. Ningún SP retrocede, así que todo movimiento se confirma.
 * → `.claude/rules/leads.md`
 *
 * ── Es `leads.pedidos.index.tsx` y no `leads.pedidos.tsx` ──────────────────
 *
 * Con un `leads.pedidos.tsx` con componente, el detalle
 * (`leads.pedidos.$quoteRequestId.tsx`) quedaría ANIDADO adentro y renderizaría
 * en un `<Outlet/>` que esta tabla no tiene: la URL cambiaría y la pantalla no.
 * Mismo patrón que `chats.index.tsx` + `chats.$conversationId.tsx`.
 */
export const Route = createFileRoute('/_authed/leads/pedidos/')({
  /**
   * SSR completo (heredado). Pantalla de CONTENIDO —la cola de trabajo del
   * operador, con contacto y descripción— que puede ser el primer pintado de la
   * sesión en que alguien se sienta a llamar gente. Mismo criterio que
   * `/leads/talleres`, `/leads/seguros` y `/leads/multas`.
   */
  validateSearch: quoteRequestSearchSchema,
  loaderDeps: ({ search }) => search,

  /**
   * Una sola RPC: el handler chequea que la tabla exista y recién ahí corre
   * listado + resumen en paralelo. En una base sin el flujo desplegado vuelve
   * `{ availability }` sin tocar `quote_requests`.
   */
  loader: async ({ deps, abortController }) =>
    listQuoteRequestsFn({
      // En tablero las columnas SON el estado: el filtro de estado no aplica y
      // se piden todos, cerrados incluidos (la columna «Cerrado» los muestra).
      data: deps.quoteView === 'tablero' ? { ...deps, quoteStatus: 'all' } : deps,
      signal: abortController.signal,
    }),

  head: () => ({ meta: [{ title: 'Leads · Pedidos — AutoLibre' }] }),
  component: Pedidos,
})

/** Recuadro oscuro: con el borde gris no se leían como botones. */
const HEADER_LINK =
  'inline-flex h-8 items-center rounded-md border border-action bg-card px-3 text-sm font-medium text-foreground outline-none hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring'

function Pedidos() {
  const result = Route.useLoaderData()
  const search = Route.useSearch()
  const navigate = Route.useNavigate()

  if (!('rows' in result)) {
    return (
      <>
        <PageHeader
          title="Pedidos de presupuesto"
          subtitle="La persona pide un presupuesto y el operador sale a buscar talleres."
          actions={<SsrTag>ssr: full</SsrTag>}
        />
        <QuoteRequestsUnavailable availability={result.availability} />
      </>
    )
  }

  const { rows, summary, proposalsAvailable, directContacts, actions, actionCounts } = result

  // `resetScroll: false`: tocar un chip no tiene por qué mandarte al tope — mismo
  // arreglo que `partners.cobertura.tsx`.
  const setSearch = (next: Partial<QuoteRequestSearch>) =>
    navigate({ search: { ...search, ...next }, replace: true, resetScroll: false })

  const board = search.quoteView === 'tablero'
  const filtered =
    Boolean(search.q) ||
    (!board && search.quoteStatus !== 'all') ||
    search.quoteChannel !== 'all' ||
    search.quoteSources.length > 0 ||
    search.quoteOutcome !== 'all' ||
    search.quoteUncontacted ||
    search.quoteAction !== 'all' ||
    search.quoteIncompleteFlow ||
    search.quoteShowDuplicates ||
    (proposalsAvailable && search.quoteMaxProposals !== undefined)

  return (
    <>
      <PageHeader
        title="Pedidos de presupuesto"
        subtitle={`${formatInt(rows.length)} ${filtered ? 'con este filtro' : 'pedidos'} · de ${formatInt(summary.total)} pedidos reales${
          summary.duplicates > 0
            ? ` (${formatInt(summary.duplicates)} descartados como duplicado o prueba)`
            : ''
        }`}
        actions={
          <>
            {/* El que llega de forma informal (llamada, en persona, referido) y
                nunca pasó por app/web/whatsapp. → `QuoteRequestComposer`,
                `ops.create_quote_request` (migración 012). */}
            {/* Cómo terminó cada pedido, todos los canales, con CSV. → `leads.pedidos.resolucion.tsx` */}
            <Link
              to="/leads/pedidos/plan"
              className={HEADER_LINK}
            >
              Plan del día
            </Link>
            <Link
              to="/leads/pedidos/seguimiento"
              className={HEADER_LINK}
            >
              Seguimiento
            </Link>
            <Link
              to="/leads/pedidos/resolucion"
              className={HEADER_LINK}
            >
              Resolución
            </Link>
            <Link
              to="/leads/pedidos/cierres"
              className={HEADER_LINK}
            >
              Cierres y disputas
            </Link>
            <Link
              to="/leads/pedidos/contratados"
              className={HEADER_LINK}
            >
              Contratados
            </Link>
            <QuoteRequestComposer />
            <SsrTag>ssr: full</SsrTag>
          </>
        }
      />

      <div className="mb-5 flex flex-wrap items-start justify-between gap-4">
        {/*
          Qué escribe cada vista se dice en pantalla: si el operador no lo lee
          acá, busca en la fila de la lista un botón que vive en el tablero o en
          la ficha.
        */}
        <p className="max-w-prose text-sm leading-relaxed text-muted-foreground">
          {board
            ? 'Arrastrá una tarjeta a otra columna para cambiarle el estado. Siempre se pide confirmación: ningún cambio de estado se puede deshacer. Un click en la tarjeta abre la ficha del pedido.'
            : 'Marcar contactado / respondido, cerrar y agregar notas internas se hace desde la ficha de cada pedido o arrastrando la tarjeta en el tablero. Acá sólo se cargan pedidos nuevos a mano.'}
        </p>
        <FilterGroup label="Vista">
          <Chip active={!board} onClick={() => setSearch({ quoteView: 'lista' })}>
            <List className="size-3.5" aria-hidden />
            Lista
          </Chip>
          <Chip active={board} onClick={() => setSearch({ quoteView: 'tablero' })}>
            <Columns3 className="size-3.5" aria-hidden />
            Tablero
          </Chip>
        </FilterGroup>
      </div>

      <SummaryTiles summary={summary} />

      {/*
        Para arrancar el día: qué hay que hacer con cada pedido abierto. Los
        números respetan los demás filtros. Elegir una acción deja el orden por
        acción, y si se estaban mirando cerrados pasa a abiertos (un cerrado no
        tiene acción).
      */}
      <div className="mt-5">
        <FilterGroup label="Qué hay que hacer" onClear={search.quoteAction !== 'all' ? () => setSearch({ quoteAction: 'all' }) : undefined}>
          {([...QUOTE_ACTIONS, 'none'] as const satisfies ReadonlyArray<QuoteActionFilter>).map((a) => (
            <Chip
              key={a}
              active={search.quoteAction === a}
              onClick={() =>
                setSearch(
                  search.quoteAction === a
                    ? { quoteAction: 'all' }
                    : {
                        quoteAction: a,
                        ...(search.quoteStatus === 'closed' || search.quoteStatus === 'cancelled_by_user'
                          ? { quoteStatus: 'open' as const }
                          : {}),
                      },
                )
              }
            >
              {a === 'none' ? 'Sin acción' : QUOTE_ACTION_LABELS[a]} ({formatInt(actionCounts[a])})
            </Chip>
          ))}
          <Chip
            active={search.sort === 'action'}
            onClick={() => setSearch(search.sort === 'action' ? { sort: 'createdAt', dir: 'desc' } : { sort: 'action', dir: 'asc' })}
          >
            Ordenar por acción
          </Chip>
        </FilterGroup>
      </div>

      <div className="mb-4 mt-5 flex flex-wrap items-end gap-5">
        <SearchInput
          label="Buscar"
          placeholder="AL-1001, patente, teléfono, email…"
          value={search.q}
          onSearch={(q) => setSearch({ q })}
        />

        {/* En tablero no hay filtro de estado: las columnas SON el estado. */}
        {board ? null : (
        <FilterGroup label="Estado">
          <Chip active={search.quoteStatus === 'open'} onClick={() => setSearch({ quoteStatus: 'open' })}>
            Abiertos
          </Chip>
          <Chip active={search.quoteStatus === 'all'} onClick={() => setSearch({ quoteStatus: 'all' })}>
            Todos
          </Chip>
          {QUOTE_REQUEST_STATUSES.map((s) => (
            <Chip key={s} active={search.quoteStatus === s} onClick={() => setSearch({ quoteStatus: s })}>
              {quoteStatusLabel(s)}
            </Chip>
          ))}
          <Chip
            active={search.quoteStatus === 'cancelled_by_user'}
            onClick={() => setSearch({ quoteStatus: 'cancelled_by_user' })}
          >
            Cancelados por el usuario
          </Chip>
        </FilterGroup>
        )}

        <FilterGroup label="Canal">
          <Chip active={search.quoteChannel === 'all'} onClick={() => setSearch({ quoteChannel: 'all' })}>
            Todos
          </Chip>
          {QUOTE_REQUEST_CHANNELS.map((c) => (
            <Chip key={c} active={search.quoteChannel === c} onClick={() => setSearch({ quoteChannel: c })}>
              {quoteChannelLabel(c)}
            </Chip>
          ))}
        </FilterGroup>

        {/* Derivado al leer (`~/lib/quote-source`): no reescribe el origen guardado. */}
        <FilterGroup
          label="Origen"
          onClear={search.quoteSources.length > 0 ? () => setSearch({ quoteSources: [] }) : undefined}
        >
          {QUOTE_SOURCE_GROUPS.map((g) => (
            <Chip
              key={g}
              active={search.quoteSources.includes(g)}
              onClick={() =>
                setSearch({
                  quoteSources: search.quoteSources.includes(g)
                    ? search.quoteSources.filter((x) => x !== g)
                    : [...search.quoteSources, g],
                })
              }
            >
              {QUOTE_SOURCE_GROUP_LABELS[g]}
            </Chip>
          ))}
        </FilterGroup>

        <FilterGroup label="Resultado (operador)">
          <Chip active={search.quoteOutcome === 'all'} onClick={() => setSearch({ quoteOutcome: 'all' })}>
            Todos
          </Chip>
          {QUOTE_REQUEST_OUTCOMES.map((o) => (
            <Chip key={o} active={search.quoteOutcome === o} onClick={() => setSearch({ quoteOutcome: o })}>
              {quoteOutcomeLabel(o)}
            </Chip>
          ))}
          <Chip
            active={search.quoteOutcome === 'unasked'}
            onClick={() => setSearch({ quoteOutcome: 'unasked' })}
          >
            Sin preguntar
          </Chip>
        </FilterGroup>

        {/*
          `warn`: acota a filas problemáticas. Y el umbral va en la etiqueta
          porque es una deducción nuestra del reloj, no un estado del dominio.
        */}
        <FilterGroup label="Atención">
          <Chip
            tone="warn"
            active={search.quoteUncontacted}
            onClick={() => setSearch({ quoteUncontacted: !search.quoteUncontacted })}
          >
            Sin contactar &gt; {QUOTE_UNCONTACTED_AFTER_HOURS} h
          </Chip>
          {/*
            A quién llamar para completar el flujo en su nombre. Prenderlo pasa
            el estado a «Todos»: los cerrados por el operador también entran.
          */}
          <Chip
            tone="warn"
            active={search.quoteIncompleteFlow}
            onClick={() =>
              setSearch(
                search.quoteIncompleteFlow
                  ? { quoteIncompleteFlow: false }
                  : { quoteIncompleteFlow: true, quoteStatus: 'all' },
              )
            }
          >
            Flujo incompleto (respondido, sin decir si fue)
          </Chip>
        </FilterGroup>

        {/*
          Sin 0120–0122 del backend no se sabe cuántas propuestas tiene cada
          pedido (la columna sale «—»): el slider no se ofrece, y el servidor
          ignora el parámetro si llega por URL.
        */}
        {proposalsAvailable ? (
          <ProposalsFilter
            value={search.quoteMaxProposals}
            onChange={(quoteMaxProposals) => setSearch({ quoteMaxProposals })}
          />
        ) : null}

        {/*
          Los cerrados como `duplicate` son duplicados de verdad Y pedidos de
          prueba del equipo: no son pedidos reales y no se listan por default.
          Están a un click para poder encontrarlos, nunca en los contadores.
        */}
        {summary.duplicates > 0 ? (
          <FilterGroup label="Descartados">
            <Chip
              active={search.quoteShowDuplicates}
              onClick={() => setSearch({ quoteShowDuplicates: !search.quoteShowDuplicates })}
            >
              Incluir duplicados / prueba ({formatInt(summary.duplicates)})
            </Chip>
          </FilterGroup>
        ) : null}
      </div>

      {board ? (
        <QuoteBoard rows={rows} directContacts={directContacts} actions={actions} />
      ) : rows.length === 0 ? (
        <p className="rounded-lg border border-border bg-card p-6 text-sm text-muted-foreground">
          {summary.total === 0
            ? 'Todavía no entró ningún pedido de presupuesto. Cuando alguien pida uno por la app, la web o WhatsApp, aparece acá.'
            : 'Ningún pedido con estos filtros.'}
        </p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-border bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                <Sort label="Pedido" sortKey="createdAt" search={search} firstClick="desc" />
                <Sort label="Estado" sortKey="status" search={search} />
                <Sort label="Canal" sortKey="channel" search={search} />
                <TableHead>Origen</TableHead>
                <Sort label="Contacto" sortKey="contact" search={search} />
                <Sort label="Vehículo" sortKey="plate" search={search} />
                <TableHead>Descripción</TableHead>
                <Sort label="Zona" sortKey="location" search={search} />
                <Sort label="Monto declarado" sortKey="declaredAmount" search={search} align="right" firstClick="desc" />
                <Sort label="A contacto" sortKey="toContact" search={search} align="right" firstClick="desc" />
                <Sort label="A respuesta" sortKey="toAnswer" search={search} align="right" firstClick="desc" />
                <TableHead>Resultado (operador)</TableHead>
                <TableHead>Resultado (usuario)</TableHead>
                <Sort label="Notas" sortKey="notes" search={search} align="right" firstClick="desc" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => (
                <QuoteRow key={r.id} row={r} directContact={directContacts[r.id] ?? null} action={actions[r.id] ?? null} />
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </>
  )
}

function Sort({
  label,
  sortKey,
  search,
  align,
  firstClick = 'asc',
}: {
  label: string
  sortKey: QuoteSortKey
  search: QuoteRequestSearch
  align?: 'right'
  firstClick?: 'asc' | 'desc'
}) {
  return (
    <SortHeader
      label={label}
      sortKey={sortKey}
      active={search.sort === sortKey}
      dir={search.dir}
      to="/leads/pedidos"
      align={align}
      firstClick={firstClick}
    />
  )
}

/**
 * Los cuatro estados SIEMPRE, incluso en cero, y sin los filtros de abajo — es
 * el panorama, no el resultado del filtro. Mismo criterio que `/leads/seguros`.
 *
 * "Cerrados" lleva adentro cuántos cerró la PERSONA: `closed` mezcla "el
 * operador terminó el caso" con "el usuario se fue solo", y leídas juntas las
 * dos cosas dicen nada. "Sin contactar" es ámbar y no rojo: es nuestra lectura
 * del reloj, algo para mirar, no un fracaso.
 */
function SummaryTiles({ summary }: { summary: QuoteRequestStatusSummary }) {
  const tiles: ReadonlyArray<{ label: string; value: number; sub?: string; warn?: boolean }> = [
    { label: 'Recibidos', value: summary.byStatus.received },
    { label: 'Contactados', value: summary.byStatus.contacted },
    { label: 'Respondidos', value: summary.byStatus.answered },
    {
      label: 'Cerrados',
      value: summary.byStatus.closed,
      sub: `${formatInt(summary.cancelledByUser)} cancelados por el usuario${
        summary.duplicates > 0 ? ` · sin ${formatInt(summary.duplicates)} duplicados/prueba` : ''
      }`,
    },
    {
      label: `Sin contactar > ${QUOTE_UNCONTACTED_AFTER_HOURS} h`,
      value: summary.uncontacted,
      warn: summary.uncontacted > 0,
    },
  ]

  return (
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
      {tiles.map((t) => (
        <div
          key={t.label}
          className={cn(
            'rounded-lg border p-4',
            t.warn ? 'border-status-yellow/30 bg-status-yellow-bg' : 'border-border bg-card',
          )}
        >
          <div className="text-xs font-medium uppercase tracking-wider text-muted-foreground">{t.label}</div>
          <div className="mt-1 font-heading text-2xl font-bold tracking-tight tabular-nums">
            {formatInt(t.value)}
          </div>
          {t.sub ? <div className="mt-0.5 text-xs text-muted-foreground">{t.sub}</div> : null}
        </div>
      ))}
    </div>
  )
}

function Muted({ children = '—' }: { children?: string }) {
  return <span className="text-muted-foreground/50">{children}</span>
}

function QuoteRow({
  row,
  directContact,
  action,
}: {
  row: QuoteRequestListItem
  directContact: QuoteDirectContact | null
  action: QuoteNextAction | null
}) {
  const cancelledByUser = row.closeReasonCode === 'cancelled_by_user'

  return (
    <TableRow className={cn(row.status === 'closed' && 'opacity-70')}>
      {/* Angosta a pedido (2026-12-09): la fecha parte en dos renglones en vez de estirar la columna. */}
      <TableCell className="w-28 min-w-28 max-w-32 whitespace-normal align-top">
        <Link
          to="/leads/pedidos/$quoteRequestId"
          params={{ quoteRequestId: row.id }}
          className="rounded font-mono font-semibold tracking-wide text-brand outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
        >
          {quotePublicCode(row.publicNumber)}
        </Link>
        {row.enteredManually ? (
          <div className="mt-0.5 text-[10px] uppercase tracking-wider text-muted-foreground">A mano</div>
        ) : null}
        {directContact ? (
          <div
            className="mt-0.5 text-[10px] font-medium uppercase tracking-wider text-brand"
            title={`Se le pasó el contacto de ${directContactPartnerNames(directContact)}`}
          >
            Contacto directo
            <span className="block normal-case tracking-normal text-muted-foreground">
              {directContactPartnerNames(directContact)}
            </span>
          </div>
        ) : null}
        {row.photoCount ? (
          <div className="mt-0.5 inline-flex items-center gap-1 text-xs text-foreground" title="Fotos adjuntas al pedido">
            <Camera className="size-3.5" aria-hidden />
            {formatInt(row.photoCount)} {row.photoCount === 1 ? 'foto' : 'fotos'}
          </div>
        ) : null}
        <div className="text-xs leading-snug tabular-nums text-muted-foreground" title={`${formatDateTime(row.createdAt)} UTC`}>
          {formatDateTime(row.createdAt)}
        </div>
        <div className="text-xs text-muted-foreground">{quoteAgeLabel(row.ageHours)}</div>
      </TableCell>

      <TableCell className="min-w-44 align-top">
        <QuoteStateChips row={row} action={action} directContact={directContact !== null} />
        {row.closeReasonCode ? (
          <div className={cn('mt-1 text-xs', cancelledByUser ? 'text-foreground' : 'text-muted-foreground')}>
            {quoteCloseReasonLabel(row.closeReasonCode)}
            {cancelledByUser && row.cancellationReason
              ? ` · ${quoteCancellationReasonLabel(row.cancellationReason)}`
              : ''}
          </div>
        ) : null}
        {row.uncontacted ? (
          <div className="mt-1 text-xs font-medium text-status-yellow">sin contactar</div>
        ) : null}
      </TableCell>

      <TableCell className="whitespace-nowrap">{quoteChannelSourceLabel(row)}</TableCell>

      <TableCell className={cn('whitespace-nowrap', row.sourceGroup === 'sin_dato' && 'text-muted-foreground')}>
        {quoteSourceGroupLabel(row.sourceGroup)}
      </TableCell>

      {/*
        Contacto y cuenta en una celda: la cuenta de AutoLibre, si hay, es un
        renglón más. "anónimo" no es un error: web y WhatsApp no tienen cuenta,
        y un POST público con `channel = app` tampoco. El botón de WhatsApp vive
        en la ficha, no acá.
      */}
      <TableCell className="max-w-[14rem]">
        <div>{row.contactName ?? <Muted>sin nombre</Muted>}</div>
        <div className="font-mono text-xs tabular-nums text-muted-foreground">{row.contactPhone}</div>
        {row.contactEmail ? <div className="truncate text-xs text-muted-foreground">{row.contactEmail}</div> : null}
        <div className="mt-1 truncate text-xs">
          {row.userId ? (
            <Link
              to="/usuarios/$userId"
              params={{ userId: row.userId }}
              title={row.userEmail ?? row.userId}
              className="text-brand hover:underline"
            >
              Cuenta: {row.userEmail ?? row.userId}
            </Link>
          ) : (
            <Muted>sin cuenta</Muted>
          )}
        </div>
        <div className="text-xs text-muted-foreground">
          Avisos WhatsApp: {whatsappOptInLabel(row.channel, row.whatsappOptIn)}
        </div>
      </TableCell>

      <TableCell className="max-w-[10rem]">
        {row.plate ? (
          <span className="font-mono font-semibold tracking-wider">{row.plate}</span>
        ) : (
          <Muted>sin patente</Muted>
        )}
        {row.vehicleId ? (
          <>
            {row.catalogLabel ? (
              <div className="line-clamp-2 text-xs text-muted-foreground" title={row.catalogLabel}>
                {row.catalogLabel}
              </div>
            ) : null}
            <QuoteVehicleWarnings row={row} />
          </>
        ) : row.vehicleText ? (
          // Escrito por el operador (018): no hay auto vinculado, pero sí sabemos cuál es.
          <div className="line-clamp-2 text-xs text-muted-foreground" title={row.vehicleText}>
            {row.vehicleText}
          </div>
        ) : (
          <div className="text-xs text-muted-foreground/70">sin vehículo</div>
        )}
      </TableCell>

      <TableCell className="max-w-[18rem]" title={row.description}>
        <p className="line-clamp-2 text-sm text-muted-foreground">{row.description}</p>
      </TableCell>

      <TableCell className="max-w-[12rem]">
        {row.locationAddress || row.locationLocality ? (
          <div title={row.locationAddress ?? undefined}>
            {row.locationLocality ? <div className="text-sm">{row.locationLocality}</div> : null}
            {row.locationAddress ? (
              <div className="line-clamp-2 text-xs text-muted-foreground">{row.locationAddress}</div>
            ) : null}
          </div>
        ) : (
          <Muted>sin zona</Muted>
        )}
      </TableCell>

      {/*
        `formatArs` corta centavos: la columna es `numeric(12,2)` pero es lo que
        la persona DICE que le cotizaron, no un monto contable. Sin columna de
        moneda en la base: se asume ARS.
      */}
      <TableCell className="text-right tabular-nums">
        {row.declaredAmount === null ? <Muted /> : formatArs(row.declaredAmount)}
      </TableCell>

      <TableCell className="whitespace-nowrap text-right tabular-nums">
        {row.minutesToContact === null ? <Muted /> : formatMinutes(row.minutesToContact)}
      </TableCell>

      <TableCell className="whitespace-nowrap text-right tabular-nums">
        {row.minutesToAnswer === null ? <Muted /> : formatMinutes(row.minutesToAnswer)}
      </TableCell>

      {/*
        Dos columnas y no una: el operador le pregunta a la persona (`outcome`) y
        la persona declara sola desde la app (`user_outcome`). Pueden no
        coincidir, y esa discrepancia es un dato. `null` en el del operador es
        "todavía no se preguntó" — NO es "No respondió".
      */}
      <TableCell className="whitespace-nowrap">
        {row.outcome ? quoteOutcomeLabel(row.outcome) : <Muted>sin preguntar</Muted>}
      </TableCell>

      <TableCell className="whitespace-nowrap">
        {row.userOutcome ? quoteUserOutcomeLabel(row.userOutcome) : <Muted />}
      </TableCell>

      <TableCell className="text-right tabular-nums">
        {row.noteCount === 0 ? <Muted>0</Muted> : formatInt(row.noteCount)}
      </TableCell>
    </TableRow>
  )
}

const proposalsFilterLabel = (n: number) => (n === 0 ? 'Sin propuestas' : n === 1 ? '1 o menos' : `${n} o menos`)

/**
 * Filtro «Propuestas»: pedidos con N propuestas ACTIVAS o menos, N de 0 a 5
 * (`quoteMaxProposals`). Cuenta lo mismo que la columna «Propuestas»: las que
 * ve la persona en la app, sin las retiradas.
 *
 * El slider vive en estado local mientras se arrastra y recién escribe la URL
 * 300 ms después de soltarlo: cada cambio de URL relanza el loader, y arrastrar
 * de 5 a 0 dispararía cinco consultas. «Todas» (o la X del grupo) saca el filtro.
 */
function ProposalsFilter({
  value,
  onChange,
}: {
  value: number | undefined
  onChange: (next: number | undefined) => void
}) {
  const [draft, setDraft] = useState<number>(value ?? QUOTE_MAX_PROPOSALS_FILTER)
  const timer = useRef<number | undefined>(undefined)

  // La URL manda: un link pegado, «Todas» o el botón atrás resincronizan el slider.
  useEffect(() => setDraft(value ?? QUOTE_MAX_PROPOSALS_FILTER), [value])
  useEffect(() => () => window.clearTimeout(timer.current), [])

  const active = value !== undefined
  const touched = active || draft !== QUOTE_MAX_PROPOSALS_FILTER
  const steps = Array.from({ length: QUOTE_MAX_PROPOSALS_FILTER + 1 }, (_, i) => i)

  const move = (n: number) => {
    setDraft(n)
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => onChange(n), 300)
  }
  const clear = () => {
    window.clearTimeout(timer.current)
    setDraft(QUOTE_MAX_PROPOSALS_FILTER)
    onChange(undefined)
  }

  return (
    <FilterGroup label="Propuestas" onClear={active ? clear : undefined}>
      <div className="flex flex-wrap items-center gap-3">
        <Chip active={!active} onClick={clear}>
          Todas
        </Chip>
        <div className="w-44">
          <input
            type="range"
            min={0}
            max={QUOTE_MAX_PROPOSALS_FILTER}
            step={1}
            value={draft}
            onChange={(e) => move(Number(e.currentTarget.value))}
            aria-label="Pedidos con esta cantidad de propuestas o menos"
            aria-valuetext={touched ? proposalsFilterLabel(draft) : 'Todas'}
            className={cn('block w-full cursor-pointer accent-action', !touched && 'opacity-50')}
          />
          <div aria-hidden className="mt-0.5 flex justify-between px-0.5 text-[10px] tabular-nums text-muted-foreground">
            {steps.map((n) => (
              <span key={n}>{n}</span>
            ))}
          </div>
        </div>
        <span className={cn('min-w-28 text-sm tabular-nums', touched ? 'font-medium text-foreground' : 'text-muted-foreground')}>
          {touched ? proposalsFilterLabel(draft) : 'Todas'}
        </span>
      </div>
    </FilterGroup>
  )
}
