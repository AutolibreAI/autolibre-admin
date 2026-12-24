# Leads: las pestañas de `/leads`

Alcance: `src/routes/_authed/leads.tsx` (layout), `leads.index.tsx`,
`leads.talleres.tsx`, `leads.seguros.tsx`, `leads.multas.tsx`,
`leads.contactos.tsx`, `leads.financiacion.tsx`,
`src/lib/insurance.ts`, `src/lib/fines.ts`, `src/server/insurance.repo.ts`,
`src/server/fines.repo.ts`, `src/fn/insurance.ts`, `src/fn/fines.ts`,
`src/components/ComingSoonPipeline.tsx`. Pedidos: `leads.pedidos.index.tsx`,
`leads.pedidos.$quoteRequestId.tsx`, `src/lib/quote-requests.ts`,
`src/server/quote-requests.repo.ts`, `src/fn/quote-requests.ts`,
`src/components/QuoteRequestCells.tsx`, `src/components/QuoteRequestsUnavailable.tsx`,
`src/components/QuoteRequestActions.tsx`, `src/components/QuoteRequestEditor.tsx`,
`src/lib/quote-templates.ts`,
`src/components/QuoteTemplates.tsx`, `src/components/QuoteRequestComposer.tsx`,
`migrations/012_ops_crear_pedido.sql` (+ su `.test.sql`),
`src/components/PartnerCandidates.tsx`, `migrations/013_ops_rubro_de_pedido.sql`
(+ su `.test.sql`), `scripts/geocode-partners.mjs`. Presupuestos:
`src/lib/quote-responses.ts`, `src/server/quote-responses.repo.ts`,
`src/fn/quote-responses.ts`, `src/components/QuoteResponses.tsx`,
`migrations/015_ops_respuestas_de_talleres.sql` (+ su `.test.sql`),
`listPartnerOptions` de `src/server/partners.repo.ts`. La card de Inicio/Métricas:
`src/components/PulseCards.tsx`, `OpsPulse` en `src/lib/ops.ts`, `getOpsPulse`
en `src/fn/ops.ts`.

Las escrituras del embudo de talleres (`ops.advance_lead`) NO están acá — su
regla es `.claude/rules/ops-write-actions.md`, que también tiene la sección de
las migraciones 011 y 012. Seguros, Multas y las dos pestañas "todavía no" no
escriben nada. Pedidos sí: la ficha y el tablero mueven estados y el listado
carga pedidos a mano (ver Pedidos, abajo).

## `/leads` es un layout, no una pantalla

`leads.tsx` sólo renderiza la barra de pestañas y un `<Outlet/>`. `leads.index.tsx`
redirige a `/leads/pedidos` (default a pedido del 2026-09-15; antes era
`/leads/talleres`, que ahora es la ÚLTIMA pestaña de `TABS`, no la primera —
el embudo del marketplace tiene 0 filas en producción). Cada pestaña es un
archivo con su propio `Route`, su `validateSearch` y su modo de SSR.

Consecuencia práctica: un `Link to="/leads"` cae en el redirect (un salto de
más). Apuntá a la pestaña que de verdad necesitás directo — la tarjeta de
Leads de Inicio sigue apuntando a `/leads/talleres` porque ES la que muestra
`leads.won`, no porque sea la default.

## "Sección de leads" acá NO es el `Lead` del backend

Esta es la trampa de vocabulario y hay que tenerla clara antes de tocar
cualquier archivo:

- **Para el backend, `Lead` es una cosa concreta**: el enum `lead_status`
  (`new | contacted | won | lost`), `lead_source`, el aggregate de `marketplace/`.
  Es el embudo usuario→taller por un presupuesto de service.
- **Acá "sección" es la vista de producto**: una línea por la que un usuario
  llega a pedirnos algo. El `Lead` del backend es UNA (la pestaña "Talleres").
  Las otras cuatro no son `Lead`s.

Por eso el código de Seguros dice `Insurance` (que es como se llama el aggregate
del otro lado — `vehicle-management/`), no `Lead`, y su repo es
`insurance.repo.ts`, no `leads.repo.ts`. Regla dura 7: el vocabulario es el del
backend. Si aparece un tipo `SeguroLead` o una función `advanceInsuranceLead`,
está mal.

## Qué pestaña tiene datos, al 2026-09-06

| Pestaña | Tabla | Estado |
|---|---|---|
| **Talleres** | `leads` | Real. Es `leads.talleres.tsx`, movido tal cual del viejo `leads.tsx`. En producción hoy tiene **0 filas** (el embudo todavía no se usó). |
| **Seguros** | `insurances` | Real. 16 pólizas vivas en producción, 3 vencen en <30 días. |
| **Multas** | `vehicle_fine_syncs` + `fines` | Real. 51 vehículos con multas consultadas, 38 con deuda, ~$69M adeudados. Ver abajo. |
| **Contactos** | — | No hay tabla. Ver abajo. |
| **Financiación** | `inquiries` | Real desde el 2026-12-24: las consultas de la web (`FN-n`). |
| **Pedidos** | `quote_requests` | Real desde el 2026-09-14, **pero la tabla no existe en producción** (el bounded context `quotes/` del backend no está desplegado). En DEV hay 2 filas. La pestaña lo detecta con un guard y lo dice; no muestra datos de ejemplo. Ver abajo. |

## Por qué existen dos pestañas sin datos

> Eran tres. Pedidos salió de esta lista el 2026-09-14, exactamente por el
> camino que esta sección prevé: apareció la tabla, el archivo pasó a tener
> `Route` + loader, y dejó de usar `ComingSoonPipeline`.

Es la **excepción relevada el 2026-09-06** a *"una pantalla que no reemplaza
ninguna consulta no va todavía"*. Se decidió mostrarlas como plan visible en vez
de esconderlas.

Lo que las hace admisibles y no una violación de la regla dura 8:

- **No fabrican dominio.** `ComingSoonPipeline` no tiene un array de ejemplo, ni
  una entidad inventada, ni un número. Es un cartel que dice qué línea es y qué
  falta.
- **No tienen `Route` con loader.** Cero consultas, cero server functions.

Si esto se siente como el germen de las pantallas placeholder que se borraron el
2026-08-30 (`/records`, `/analytics`, `/settings`): la diferencia es que
aquellas RENDERIZABAN datos falsos de un `placeholder-data.ts`. Estas renderizan
tres párrafos de texto y nada más. El día que una de las tres tenga tabla real,
su archivo pasa a tener `Route` + loader y deja de usar `ComingSoonPipeline`.

## Contactos a partners: por qué no se puede arrancar desde este repo

El pedido era "conteo total y por fecha de contactos directos a partners,
medidos como clicks en 'escribir por WhatsApp'".

Relevado contra el schema el 2026-09-06: **ninguna tabla registra ese tap.**

- No hay `partner_contact_clicks` ni tabla de eventos del marketplace.
- `recommendation_impressions` existe (0 filas en producción) pero registra que
  un partner se **mostró** en el ranking de learning-to-rank (`rank`, `score`,
  `features`), no que alguien lo contactó.
- `partners.whatsapp` es el número; nadie cuenta las aperturas.

El click pasa en la app mobile. Es la misma situación que la medición de tokens
de IA en `ai-costs.md`: *"el panel puede leer y agregar sin tocar el backend;
medir no"*. Para que esta pestaña exista, primero:

1. La app emite el evento al tocar "contactar por WhatsApp".
2. El backend lo persiste — una tabla append-only estilo
   `recommendation_impressions`, o un endpoint en `query/` (la capa de
   composición de lectura, que es la puerta natural del panel para reportes).

Recién ahí el panel lo lee, y el "total y por fecha" es un `count(*) … group by
date_trunc('day', …)` trivial. **No se resuelve con un array de ejemplo hasta
que haya dato** — ese array sobrevive meses y termina en producción (regla dura
8, corolario operativo).

## Seguros (`/leads/seguros`)

### Qué consulta reemplaza

El `select … from insurances where expiration_date < now() + interval '30 days'`
que hoy nadie corre sistemáticamente. Es una **lista de trabajo** (a quién
contactar para ofrecerle una alternativa), no una métrica — por eso muestra
nombre, email y patente, y por eso pasa por `adminMiddleware`.

### `days_to_expiry` sale de `expiration_date`, NUNCA de `status`

Verificado contra producción: hay pólizas en `active` a 28 días de vencer y en
`pending_renewal` a 7. A `insurances.status` (`document_status`:
`active | pending_renewal | expired`) lo mueve alguien o algún proceso del
backend, y no es un reloj confiable. Los días son aritmética sobre la fecha;
`status` viaja aparte como una columna más.

Es la misma forma que `noData` vs `failed` en `scanner-compatibility.md` y
`stuck` vs `failed` en `ops-metrics.md`: una señal derivada del reloj no se
mezcla con un estado que el dominio escribe.

### `JOIN`, no `LEFT JOIN`, a `users` y `vehicles`

`insurances.user_id` y `insurances.vehicle_id` son NOT NULL con FK. Un
`LEFT JOIN` escondería una corrupción de datos detrás de celdas vacías. Mismo
criterio que `findUserDetail` contra el catálogo del vehículo, y opuesto al
`LEFT` de `chats.md` (ahí el vehículo entero es opcional; acá no).

### La aseguradora es texto libre y sucio — se muestra crudo

14 valores distintos para 16 filas: `SANCOR SEGUROS` / `Sancor` / `Sancor
Seguros` / `SANCOR COOPERATIVA DE SEGUROS LIMITADA` conviven. No hay forma de
normalizar sin inventar un mapeo, así que se muestra tal cual viene. Mismo
criterio que el `insurer` sin tocar, el `model` de `chats.md` y el
`scanner_firmware` de escáneres: si el proveedor del dato no lo estandariza,
nosotros tampoco lo adivinamos.

### El PDF no se descarga

`insurances.file_id` puede apuntar a un `files` con el PDF de la póliza. La
columna "PDF" sólo **informa** si existe. `GET /files/:id/url` del backend está
acotado al DUEÑO del archivo (el usuario), así que un admin recibiría 404. Mismo
límite exacto que los manuales de catálogo (`vehicle-manuals.md`, trampa 1) — y
no se arregla desde este repo.

### `nullif(btrim(coalesce(x,'')), '')` en cada campo de texto

`insurer`, `coverage_type`, `insured_name`, `plate`, `vin`, `engine_number`
pueden venir vacíos (string, no `NULL`) del import de datos. Se normalizan a
`null` en el SELECT para que la UI muestre "—" y no una celda con un espacio.
Misma razón por la que todo chequeo de campo faltante en este repo se escribe
`coalesce(x,'') = ''`.

### Los cuatro contadores están siempre, incluso en cero

`SummaryTiles` es una superficie de monitoreo (mismo criterio que las tarjetas
de cola de `/operacion`), no la lista de pendientes de Inicio. Y los cortes son
**fijos** (vencidas / ≤30 / 31–90), no siguen la ventana elegida en los chips:
son un panorama, no el resultado del filtro.

### Ni una escritura

Una póliza es un hecho que el backend escribe cuando el usuario la carga en la
app. Mismo criterio que `driving_sessions` y `conversations`. Si aparece un
`UPDATE`/`INSERT` en `insurance.repo.ts`, está mal.

## Multas (`/leads/multas`)

Alcance: `src/lib/fines.ts`, `src/server/fines.repo.ts`, `src/fn/fines.ts`,
`src/routes/_authed/leads.multas.tsx`.

### Qué reemplaza, y por qué no es lo mismo que las columnas de `/usuarios`

Las columnas «Multas consultadas» / «Monto adeudado» de `users.md` contestan
"¿qué debe ESTE auto?" dentro de la ficha de UN usuario. Esta pestaña es la
vista **transversal**: todos los autos con multas consultadas, ordenables por
deuda. La consulta que nadie corre porque cruza `vehicle_fine_syncs` → `fines` →
`vehicles` → `users`.

### El grano es el VEHÍCULO consultado, no la multa

Se parte de `vehicle_fine_syncs` (1:1 por vehículo, PK `vehicle_id`): las filas
son "los autos a los que se les consultó". Un auto consultado sin multas es una
fila con `debtAmount = 0` — se muestra, no se esconde: acá **todas** las filas
fueron consultadas, así que `$0` significa inequívocamente "consultado, sin
deuda" (el `null` de la ficha de usuario no existe en esta pantalla).

### El predicado de "adeudado" es el mismo que en `users.repo.ts`

`sum(fines.amount)` con `status = 'pending'`. Si este corte y el de
`listUserVehicleSummaries` divergen, el panel dice dos montos distintos para el
mismo auto. Al 2026-09-06 las 240 multas de producción están todas `pending`.

### `round(sum(amount))::bigint` — no `::bigint` a secas

`fines.amount` es `numeric`. `::bigint` directo trunca; `round()` primero. Las
multas argentinas son enteras de pesos, así que redondear no pierde nada real y
evita un `$2.315.337,6` fantasma.

### El `ORDER BY` sale de un `Record` cerrado

El pedido fue "ordenar por todas las columnas". `SORT_COLUMNS` en `fines.repo.ts`
mapea cada `FineSortKey` (enum de zod) a una expresión SQL. Es lo único que hace
seguro interpolar la columna y `dir` en el `ORDER BY` — mismo patrón exacto que
`SORT_COLUMNS` de `listUsers`. Un `ORDER BY $1` con parámetro no existe en `pg`.

### El envoltorio `select * from (...) s`

`debt_amount`, `fine_count`, `jurisdictions`, `days_since_consult` y
`oldest_infraction` son subconsultas del SELECT. Todos los filtros —y el orden
por `jurisdictions`, que es un `text[]`— van en el `where`/`order by` de AFUERA,
sobre el alias. Mismo motivo que `users.repo.ts` y `chats.repo.ts`: no repetir
cada subconsulta en el filtro.

### Los chips de jurisdicción salen de la base

`listFineJurisdictions()` hace `select distinct jurisdiction` — hardcodear las 9
del enum `fine_jurisdiction` mostraría chips que nunca filtran nada (en
producción hay 7). Mismo patrón que `listDistinctChatModels` en `chats.md`.

### `daysSinceConsult` y "desactualizada" son lectura NUESTRA del reloj

Una consulta vieja no vio las multas nuevas: la deuda mostrada puede ser de
menos. Pasado `FINE_STALE_AFTER_DAYS` (30) la fila lo dice en voz alta y el chip
"Desactualizada" filtra por eso. Es la misma forma que `stuck` en `/operacion` y
`noData` en `/escaneres`: una señal derivada no se presenta como dato del
dominio.

### Ni una escritura

Una multa la escribe el backend al sincronizar con el proveedor. Es un hecho, no
un estado que el admin mueva. Si aparece un `UPDATE`/`INSERT` en `fines.repo.ts`,
está mal.

## Pedidos (`/leads/pedidos`, `/leads/pedidos/:id`)

### Qué reemplaza

`scripts/sql/listar-pedidos-de-presupuesto-abiertos.sql` de
`autolibre-backend-hex` (borrado el 2026-09-15), que el operador corría en DBeaver (`… where status <>
'closed' order by created_at`). El default de la pestaña es ese corte y ese
orden (`quoteStatus=open`, `createdAt asc`); los cerrados —que el script no
muestra y nadie mira— están a un chip. La ficha reemplaza el `select * … where
id = '…'` de antes de llamar.

### La card "Pedidos totales" de Inicio y `/metricas` — desde el 2026-09-17

`PulseRow` (`.claude/rules/metricas.md`, compartida entre `/dashboard` y
`/metricas`) mostraba "Leads ganados" (`pulse.leads.won`, el embudo de
talleres) como cuarta card. Se reemplazó por "Pedidos totales"
(`pulse.quotes`, `QuoteRequestPulse` en `~/lib/quote-requests`): `leads` tiene
0 filas en producción y `quote_requests` es la línea de captación real.
`pulse.leads` NO se sacó del contrato de `OpsPulse` — `MarketplaceBreakdown` de
`/dashboard` lo sigue usando aparte de esta fila, para el desglose del
marketplace.

**El número mostrado es `total − duplicates`, no `total`.** Verificado el
2026-09-17 contra producción: de 17 pedidos, **15 están cerrados con
`close_reason_code = 'duplicate'`** — el operador los usa para marcar cuando
la misma persona (o un doble submit) generó más de una fila. Mostrar el crudo
diría "17 pedidos" cuando en la práctica hay 2. `quoteRequestPulse()` en
`quote-requests.repo.ts` trae los dos números en una sentencia; la resta la
hace la UI, no el SQL, para que el hint pueda decir cuántos se excluyeron.

`quoteRequestPulse()` llama a `quoteRequestsAvailability()` ANTES de contar —
mismo motivo que `listQuoteRequestsFn`: un `SELECT` contra una tabla
inexistente explota al planificarse, un `to_regclass` en la misma sentencia no
lo evita. Con `available: false` la card muestra "—" y el hint lo dice, en vez
de romper Inicio por una tabla que otra base todavía no migró.

**El corte de duplicados es una constante COMPARTIDA** —
`NOT_DUPLICATE_PREDICATE` en `quote-requests.repo.ts`
(`close_reason_code is distinct from 'duplicate'`)— entre `quoteRequestPulse()`
y `quoteRequestSeries()` (la sección Pedidos de `/metricas`,
`.claude/rules/metricas.md`, desde el 2026-09-23). Si divergiera, "pedidos de
esta semana" contaría distinto en la card de Inicio y en el gráfico de
`/metricas`, del mismo conjunto de filas — misma clase de acoplamiento que
`INTERNAL_PREDICATE` entre `ops.repo.ts` y `ops.v_ai_usage`.

### Duplicado = "no es un pedido real", y ningún número de medición lo cuenta — desde el 2026-09-25

Dato de producto: `close_reason_code = 'duplicate'` es cómo el equipo descarta
los duplicados de verdad **y los pedidos de PRUEBA que manda él mismo**. Por eso
el predicado se exportó como `notDuplicatePredicate(alias)` y lo usan TODOS los
números: la card "Pedidos totales", la serie de `/metricas`, el feed de
`/actividad` y, desde esta fecha, el resumen de `/leads/pedidos`.

- `quoteRequestStatusSummary()` cuenta cada estado SIN duplicados y trae
  `duplicates` aparte. Cuadre: Recibidos + Contactados + Respondidos + Cerrados
  = la card de Inicio (7 al 2026-09-25, con 25 descartados). El subtítulo dice
  "de N pedidos reales (M descartados como duplicado o prueba)".
- El listado los esconde salvo `quoteShowDuplicates` (chip "Incluir duplicados
  / prueba", sólo visible si hay alguno). Son filas que el operador tiene que
  poder encontrar, pero no pedidos.
- `cancelled_by_user` y `duplicate` son disjuntos (una sola columna), así que
  el "N cancelados por el usuario" del tile de Cerrados no cambia.

### `QuoteRequest` ≠ `Lead`

El aggregate es `QuoteRequest` (bounded context `quotes/`, tabla
`quote_requests`). Un `Lead` es el usuario yendo hacia UN taller que ya eligió;
un `QuoteRequest` es la persona pidiendo "¿cuánto sale esto?" y el operador
saliendo a buscar talleres. El código dice `QuoteRequest` / `quote-requests`,
nunca `Lead` (regla dura 7).

### ⚠ "Una sola tabla, sin presupuestos por taller" — CORREGIDO el 2026-09-22

Esta sección decía: *"El MVP del backend **sacó** `quotes` y `quote_messages`.
No hay una fila por oferta ni por partner: lo que el operador consiguió vive en
`proposals_count` y en el texto libre de `internal_notes`."*

**Eso dejó de ser cierto**, y hay que decirlo fuerte porque esa premisa está
citada en tres lugares más del repo (el comentario de cabecera de
`~/lib/quote-requests`, el de `~/lib/quote-templates` y la sección "la
escritura que se decidió NO hacer" de la migración 013). Relevado contra
PRODUCCIÓN (`current_database = autolibre`, `current_user = doadmin`, puerto
25060):

```
public.quote_request_proposals   EXISTE
public.quote_request_files       EXISTE  (purpose: problem_photo | budget)
enum quote_request_proposal_currency = ARS | USD
```

El backend volvió a poner el aggregate entre el 2026-09-15 (fecha del último
`grep`, que dio negativo) y el 2026-09-22, con otro nombre —**`proposal`**, el
mismo sustantivo de `quote_requests.proposals_count`— y con más forma que la
idea vieja: rango de precio en vez de precio, moneda, vigencia, nota interna
por presupuesto.

**La regla de fondo no cambió, cambió de qué lado cae el caso.** Lo que sigue
prohibido es exactamente lo mismo: si alguien arma "ofertas" parseando
`internal_notes`, está inventando dominio. Lo que ahora SÍ se puede es leerlas
de una tabla.

### …pero esa tabla NO es la del backend, y también hay que decirlo fuerte

Una primera versión de esta feature escribió `public.quote_request_proposals`.
**Se descartó el mismo día**, al mirar un mensaje real del operador. La tabla
del backend no puede representar la mitad de los casos:

| Lo que el mensaje real necesita | `quote_request_proposals` |
|---|---|
| Una respuesta **sin precio** (un diagnóstico, "traelo y lo vemos") | `amount_min` es NOT NULL con `CHECK (amount_min > 0)` — **estricto**, así que ni siquiera admite 0 |
| Dirección y teléfono de un taller que **no está en el directorio** | sólo tiene `partner_id` o `provider_name` |

En el mensaje que motivó el cambio, los TRES talleres contestaron sin precio y
uno no estaba en el directorio. No es un caso de borde: es el caso.

Así que lo que el panel escribe es **`ops.quote_request_response`**, nuestra
(migración 015). Que la tabla del backend exista no la vuelve la tabla del
dominio de esto: describe *una oferta con precio*, y lo que el operador maneja
es *la respuesta de un taller*, de la cual el precio es un atributo a veces
ausente.

> **⚠ Corregido el 2026-10-26.** Esta sección decía *"al 2026-09-22 nada lee
> `quote_request_proposals`"* y que el camino de vuelta era backfillear `ops`
> con el `INSERT … SELECT` de la cabecera de la 015. **Las dos cosas quedaron
> viejas** con las migraciones 0120–0122 del backend: `quote_request_proposals`
> es ahora lo que la persona ve y elige EN LA APP (hasta 3 activas, con push), y
> la ficha la lee y la escribe por HTTP → `.claude/rules/quote-proposals.md`.
>
> - **Las dos tablas conviven y no son lo mismo.** `ops.quote_request_response`
>   sigue siendo lo que contestó cada taller (con o sin precio) y alimenta el
>   WhatsApp; `quote_request_proposals` es lo que se le PUBLICA a la persona.
>   Un presupuesto de `ops` siembra una propuesta si el operador lo tilda; nunca
>   al revés, y nunca solo.
> - **El backfill de la cabecera de la 015 NO se corre.** Las filas del backend
>   ahora exigen `send_id` y `position` (NOT NULL), que un `INSERT … SELECT`
>   desde `ops` no tiene de dónde sacar, y una fila insertada así no le
>   avisaría a nadie. La cabecera no se editó (cambiaría el checksum).
> - **Ninguna escritura SQL a `quote_request_proposals`**, nunca: va por el
>   backend.

Lo que sigue sin tabla, y por eso sigue siendo nota interna, es la
**derivación** ("a qué taller le mandé este pedido") — ver `PartnerCandidates`.
Un presupuesto es lo que el taller contestó; una derivación es que se lo
mandamos. No son lo mismo y sólo una tiene dónde vivir.

### El guard de disponibilidad, y por qué no es opcional

**Al 2026-09-14 `to_regclass('public.quote_requests')` era `NULL` en
producción** (`autolibre` / `doadmin`) y la tabla sólo existía en DEV con la
migración 0093 aplicada. **Al 2026-09-15 ya no**: relevado contra la misma
base (`current_user = doadmin`, puerto `25060`), `quote_requests` existe en
producción con 3 filas, `location_address` incluido. El backend mergeó la
rama entre esas dos fechas. La pantalla se escribió contra la tabla real desde
el principio igual (build-now, deploy-later), protegida por
`quoteRequestsAvailability()` — el guard sigue estando ahí por las bases que
todavía no migraron (una preview vieja, un fork), no porque producción lo siga
necesitando:

- `no_table` → la tabla no existe.
- `missing_0093` → existe pero le falta alguna de las columnas que el repo LEE
  (`READ_COLUMNS`; en la práctica las de la 0093: `public_number`,
  `close_reason_code`, `cancellation_*`, `proposals_count`, `user_outcome*`).

El chequeo corre **en el handler del server function**, no sólo en el loader:
un `fetch` directo al endpoint contra producción sería si no un 500 con el texto
de Postgres. Se usa `to_regclass` + `information_schema.columns` y NO un
`select … limit 0` con try/catch — un catch que se traga errores de SQL termina
tragándose los reales. La UI (`QuoteRequestsUnavailable`) dice cuál de las dos
cosas falta, sin datos de ejemplo (regla dura 8).

**`READ_COLUMNS` se toca junto con `SELECT_COLUMNS`.** Si se lee una columna
nueva y no se agrega a la lista, el guard dice "disponible" y la pantalla
explota igual.

### `outcome` y `user_outcome` son dos ejes, y `NULL` ≠ `no_response`

- `outcome` (`hired | not_hired | no_response`) lo carga el OPERADOR después de
  preguntarle a la persona. **`NULL` = todavía no se preguntó**, que no es
  `no_response` ("se preguntó y no contestó"). El chip se llama "Sin preguntar".
- `user_outcome` (`hired | not_hired`) + `user_outcome_at` lo DECLARA la persona
  desde la app.

Van en dos columnas y no se combinan: pueden no coincidir, y esa discrepancia es
un dato.

### `closed` incluye las cancelaciones del usuario

`status = 'closed'` mezcla "el operador cerró el caso" con
`close_reason_code = 'cancelled_by_user'` (la persona se fue sola, desde
`received` o `contacted`, con `cancellation_reason` + `cancellation_comment`
propios). El resumen cuenta `cancelledByUser` aparte y hay un chip
"Cancelados por el usuario". `closed_reason` es la nota INTERNA del operador;
`cancellation_comment` es texto de la persona. No se confunden en la ficha.

### "Sin contactar" es lectura nuestra del reloj

Abierto + `contacted_at IS NULL` + más viejo que
`QUOTE_UNCONTACTED_AFTER_HOURS` (24 h). Ámbar, no rojo — misma forma que
`stuck` y `atrasada`. El predicado vive en UNA función
(`uncontactedPredicate`) que usan la columna del listado y la tarjeta del
resumen; el umbral entra por parámetro (`make_interval`), no interpolado.

### `public_number` es sólo para mostrar

`AL-{public_number}` (identity desde 1001) es lo que la persona le dicta al
operador por teléfono. La identidad es el uuid: los links van por `id`, y `q`
matchea el código con `('AL-' || public_number) ilike …`.

### El link de WhatsApp sólo sale con el teléfono canónico

`QuoteWhatsAppLink` (listado y ficha) abre `wa.me/<teléfono>` con un saludo que
nombra el `AL-n`. `QuoteRequest.create()` del backend normaliza `contact_phone`
a `549` + 10 dígitos "para WhatsApp", pero una fila rehidratada puede volver con
el valor viejo (`15 2512-0472`, está en su spec). `quoteWhatsAppUrl` saca
separadores y exige `^549\d{10}$`: **completar un prefijo sería adivinar la
característica, y adivinarla mal le escribe a otra persona.** Sin forma
canónica no hay link; la ficha lo dice, la tabla no (el número ya se ve).

Abrir el chat no escribe nada: no marca contactado. Eso sigue siendo el botón.

### Las notas internas están en hora de Buenos Aires

`internal_notes` es un log append-only: el script
`agregar-nota-interna-a-pedido-de-presupuesto.sql` agrega
`YYYY-MM-DD HH24:MI — <nota>` con `now() AT TIME ZONE
'America/Argentina/Buenos_Aires'`. `parseInternalNotes()` separa el sello y lo
muestra **crudo**, con "(Buenos Aires)": no trae offset, y reinterpretarlo con la
zona UTC de `~/lib/format` lo correría tres horas. Una línea escrita a mano sin
prefijo se muestra entera, sin sello — no se descarta. Los timestamps de las
columnas (`created_at`, `contacted_at`…) sí son UTC, y la ficha lo dice.

### `user_id` es NULL más seguido de lo que parece

Web y WhatsApp no tienen cuenta, **y un POST público con `channel = app`
tampoco**. Por eso el join a `users` es `LEFT` y la UI dice "anónimo", no
"sin usuario" como si fuera un error.

### El vehículo lo vincula el operador, y puede quedar mal

`vehicle_id` (nullable) lo setea el operador a mano, y puede apuntar a un auto
**archivado** o **de otra cuenta**. La patente que tipeó la persona (`plate`)
queda aparte. Tres flags en ámbar, ninguno corrige nada:

- `vehicle_owner_mismatch` — `v.user_id IS DISTINCT FROM qr.user_id`, **sólo con
  los dos lados presentes**. Un pedido de WhatsApp (sin cuenta) con auto
  vinculado es lo normal, no un mismatch.
- `plate_mismatch` — la patente tipeada vs la del vehículo, normalizadas
  (`upper` + sólo alfanuméricos).
- archivado.

Los tres joins al vehículo son `LEFT` (vehículo → spec → catálogo, dos saltos
porque `vehicles` apunta al SPEC — `vehicle-manuals.md`, trampa 3).

### No hay columna de moneda

`declared_amount` es `numeric(12,2)` — lo que la persona dice que le cotizaron
en otro lado. Se asume ARS y se muestra con `formatArs`, que corta centavos: no
es un monto contable. Llega de `pg` como string; `toNum` preserva el `null`
("no declaró" ≠ `$0`).

### Es dato personal, y hay una deuda legal abierta

Teléfono, email, nombre y una descripción en texto libre, muchas veces de gente
**sin cuenta** (o sea, que ni aceptó los términos en la app). Las dos lecturas
pasan por `adminMiddleware`. Y el backend marcó como **bloqueante para
producción** la deuda de Ley 25.326 (datos personales) de este flujo: que la
pantalla esté lista no significa que el flujo pueda salir. No es decisión de
este repo.

### Search params calificados

`quoteStatus` / `quoteChannel` / `quoteOutcome` / `quoteUncontacted`. `status`
ya lo usan `/solicitudes` y `/leads/talleres`, `channel` `/notificaciones`.
→ `.claude/rules/notifications.md`.

### `leads.pedidos.index.tsx`, no `leads.pedidos.tsx`

Con un `leads.pedidos.tsx` con componente, `leads.pedidos.$quoteRequestId.tsx`
queda anidado adentro y renderiza en un `<Outlet/>` que la tabla no tiene: cambia
la URL y no la pantalla. Mismo patrón que `chats.index.tsx` +
`chats.$conversationId.tsx`.

### Las escrituras son SPs de `ops`, con botones en la ficha

La fila del listado no mueve estados (el listado sólo carga pedidos nuevos, ver
"Cargar un pedido a mano"). La ficha escribe (`QuoteRequestActions` +
`QuoteRequestNoteComposer`) por los **stored procedures de `ops` de la 011**
(`ops-write-actions.md`, sección 011), con el actor de la sesión. Botón por
estado: `received` → contactado; `contacted` → respondido con cantidad (0 vale);
abiertos → cerrar y nota interna; `closed` → ninguno, y lo dice. Reemplazan a los
cuatro scripts que el backend tenía en `scripts/sql/` y borró el 2026-09-15.

- **El guard corre también antes de cada SP**, en el handler, con sentinela
  `QUOTE_REQUESTS_UNAVAILABLE:`. La 011 se aplica aunque la tabla no exista
  (parámetros `text`), así que la función está y recién revienta al ejecutarse.
  Sin tabla la ficha corta en `QuoteRequestsUnavailable` y no hay botones, pero
  un `fetch` directo al endpoint no pasa por la UI.
- **`cancelled_by_user` no se ofrece.** `operatorCloseReasonSchema` lo excluye
  del enum derivado de `QUOTE_REQUEST_CLOSE_REASONS`; el SP igual lo rechaza.
- **Nota de auditoría ≠ nota interna.** El campo opcional de las tres
  transiciones es `p_note` → `ops.action_log`, y se rotula así. La nota interna
  es otro formulario, al pie del hilo que alimenta.
- **Una nota interna es UN renglón.** El SP concatena con salto de línea y
  `parseInternalNotes` parte por línea: un salto adentro de la nota la partiría,
  y la segunda mitad se leería como "sin fecha — escrita a mano". El schema
  colapsa los espacios en blanco antes de viajar.
- **El error vive en un componente que no se desmonta.** Una
  `INVALID_QUOTE_REQUEST_TRANSITION` (la persona canceló desde la app mientras
  el operador miraba) recarga la ficha para mostrar el estado real, y ese estado
  desmonta el formulario que falló. Por eso los dos componentes quedan montados
  en todos los estados, cerrado incluido, y el mensaje queda en ellos.
- **Cerrar pide confirmación en línea** con el resumen de lo que viaja, y
  bloquea los campos mientras tanto. "Sin preguntar" viaja `NULL`, no
  `no_response`.

El backend **no tiene** un endpoint con `AdminGuard` en `src/quotes` para esas
transiciones (sólo las del usuario: crear, cancelar, declarar resultado),
re-verificado con `grep` el 2026-09-15. Si algún día aparece, va por HTTP y
los SP se retiran. Si aparece un `UPDATE quote_requests` en
`quote-requests.repo.ts`, está mal.

### Plantillas de mensajes (`<QuoteTemplates/>`) — viven en la FICHA, no en el listado

`src/lib/quote-templates.ts` (la lista `QUOTE_TEMPLATES` + `renderQuoteTemplate()`)
+ `src/components/QuoteTemplates.tsx` (la UI, con pestañas cuando hay más de una
plantilla). Texto para copiar y pegar al contactar a la persona o al taller —
no toca `quote_requests` ni ninguna otra tabla (a diferencia de
`QuoteRequestActions`, que escribe por los SPs de la 011).

**Cuelga de `leads.pedidos.$quoteRequestId.tsx`, no de `leads.pedidos.index.tsx`.**
Primera versión la puso en el listado con placeholders `[corchetes]` a
completar a mano — estaba mal: una plantilla sin un pedido puntual al que
referirse no tiene con qué rellenarse sola, y esa es justo la utilidad. Vive en
la ficha, donde ya está cargado el `QuoteRequestDetail` de UN pedido.

`renderQuoteTemplate(template, detail)` reemplaza los `{{placeholders}}` de la
plantilla cruda con los datos de ESE `detail` — código público
(`quotePublicCode`), patente, vehículo (`catalogLabel` si el operador vinculó
uno con catálogo), descripción y zona. Un dato que el pedido no tiene sale como
aviso `[entre corchetes]` en el texto renderizado, no como un vacío silencioso
— eso es lo único que le queda al operador para completar a mano, y sólo
cuando de verdad falta.

**"Zona" SÍ tiene columna** — corregido el 2026-09-15 contra la base real. Esta
regla decía "`QuoteRequest` no tiene columna de zona/dirección" y era un
supuesto no verificado: `quote_requests` tiene `location_source` (`device` /
`typed`), `location_address`, `location_locality`, `location_province`,
`location_latitude/longitude/accuracy_meters` — probablemente de una migración
posterior a la 0093, no documentada acá porque no se había leído todavía. El
repo sólo lee `location_address` (ya viene armado como string legible por el
backend, ej. `"Av. Italia, Dique Luján, Provincia de Buenos Aires"`), agregada
a `READ_COLUMNS` y al SELECT de `findQuoteRequestDetail` en
`quote-requests.repo.ts`, y expuesta como `QuoteRequestDetail.locationAddress`.
**No se agregó al listado** (`QuoteRequestListItem`): sólo la usa la plantilla
de la ficha, y sumarla ahí sería leer una columna que ninguna pantalla
muestra — regla general del repo, no `select *`.

**Dos plantillas, y dos estilos de placeholder a propósito.** "Apertura" usa
`{{con_llaves}}` (auto-rellena contra `detail`). "Presupuesto" —agregada el
2026-09-15— usa `[con_corchetes]` para proveedor, precio, dirección, horarios,
whatsapp y "otros detalles": son datos de UN presupuesto de UN taller, y
`autolibre-backend-hex` sacó `quotes`/`quote_messages` del MVP (`.claude/rules/leads.md`,
sección "Una sola tabla, sin presupuestos por taller" más abajo) — no hay
columna de la que leerlos, ni la va a haber sin ese aggregate de vuelta. El
regex de `renderQuoteTemplate` sólo matchea `{{llaves}}`, así que un
`[corchete]` en el texto fuente pasa intacto — es la señal visual de "esto lo
completa el operador", y agregar un placeholder nuevo a una plantilla existente
es tan simple como elegir el estilo correcto: `{{llave}}` si hay una columna en
`QuoteRequestDetail`, `[corchete]` si no la hay y no la va a haber.

Editar el texto ya renderizado en el textarea antes de copiar es un borrador de
un solo uso —vive en el estado del componente (`edits`, por `id` de
plantilla)— y nunca escribe `QUOTE_TEMPLATES`. Cambiar de pedido (el componente
se remonta con la ficha) o recargar la página lo pierde a propósito: la
plantilla es la fuente de verdad, esto es un borrador de un solo uso.

### Por qué no hay control de estado en el listado

`origin/config-pedidos` traía otra 011 (`ops.advance_quote_request`: un SP que
movía de cualquier estado a cualquier estado) y un `QuoteStatusControl` en cada
fila del listado. Se descartó en el merge del 2026-09-15, con motivos técnicos
—ver `ops-write-actions.md`, "La 011 que se descartó"—; de esa rama quedaron
las plantillas, la lectura de `location_address` y Pedidos como pestaña default.

Si vuelve la idea de acciones rápidas en la fila, llaman a los MISMOS SPs que la
ficha. Un segundo camino de escritura para la misma transición es justo lo que
se sacó.

### El tablero (`quoteView=tablero`) — desde el 2026-09-27

Alcance: `src/components/QuoteBoard.tsx`, `src/components/ui/dialog.tsx`,
`QUOTE_VIEWS` / `QUOTE_REQUEST_TRANSITIONS` / `canMoveQuoteRequest` de
`~/lib/quote-requests`, y `CloseFields` / `ProposalsCountField` /
`isValidProposalsCount`, extraídos de `QuoteRequestActions.tsx`.

La otra vista de `/leads/pedidos`: una columna por estado (Recibido ·
Contactado · Respondido · Cerrado) y la tarjeta se ARRASTRA a otra columna para
moverla. Es el "acciones rápidas en la fila" que la sección de arriba dejaba
abierto, y cumple su condición: **llama a los MISMOS SPs que la ficha**
(`markQuoteRequestContactedFn` / `markQuoteRequestAnsweredFn` /
`closeQuoteRequestFn`). Si aparece un cuarto camino para mover un pedido, está
mal.

- **`quoteView`, calificado** (no `view`). En tablero el filtro de estado se
  esconde y el loader pide `quoteStatus: 'all'`: las columnas SON el estado.
  Los demás filtros (texto, canal, resultado, sin contactar) siguen valiendo, y
  el orden dentro de cada columna es el `sort`/`dir` de la lista.
- **`QUOTE_REQUEST_TRANSITIONS` es un ESPEJO de las guardas de los SPs**
  (`ops._assert_quote_request_status`): `received → contacted`,
  `contacted → answered`, cualquier abierto `→ closed`. `received → answered`
  NO está (el SP exige `contacted`), ni ningún retroceso, ni nada desde
  `closed`. Mientras se arrastra, las columnas que no aceptan la tarjeta se
  apagan y dicen por qué. Si el espejo y el SP divergen, gana el SP: el error
  vuelve legible y la tarjeta no se movió.
- **Todo movimiento pide confirmación.** El pedido original era "si es
  irreversible, preguntar", y en este dominio lo son TODOS: ningún SP
  retrocede. Soltar no escribe — abre un recuadro «¿Estás seguro?» con Sí / No
  que pide, en el mismo lugar, lo que la transición necesita: la cantidad de
  propuestas para respondido; motivo, resultado y nota para el hilo para
  cerrar. Son los campos de la ficha, extraídos a componentes compartidos:
  si «Sin preguntar» se explicara distinto en los dos lados, uno estaría mal.
- **Sin movimiento optimista.** La tarjeta cambia de columna recién cuando la
  base confirma y el loader se relee. «No» o un error no dejan nada que
  deshacer. Un `INVALID_QUOTE_REQUEST_TRANSITION` (la persona canceló desde la
  app) relee el tablero y deja el error en el recuadro.
- **«Propuestas» arranca VACÍO en el tablero**, no sembrado como en la ficha:
  el listado no trae cuántos presupuestos hay cargados en
  `ops.quote_request_response`, y sembrar con un número que no se leyó sería
  inventarlo. Mismo criterio: un campo vacío nunca viaja como cero.
- **Arrastre HTML5 nativo, sin librería.** No anda con teclado ni en táctil.
  Hubo un «Mover a…» por tarjeta como alternativa y **se sacó a pedido el
  2026-09-27** (no se usaba): para mover sin arrastrar está la ficha.
- **Un click en la tarjeta abre la ficha.** Es el link del `AL-n` ESTIRADO
  sobre la tarjeta (`after:absolute after:inset-0`), no un `onClick` sobre el
  `<article>`: sigue siendo un link real (Tab, botón del medio). Lleva
  `draggable={false}` —un link es arrastrable por sí mismo y arrastraría la
  URL— y el navegador no dispara `click` al terminar un arrastre, así que
  soltar una tarjeta no navega.
- **La nota interna suelta sigue en la ficha.** El tablero sólo mueve estados;
  la única nota que escribe es la del cierre, que viaja atómica con él (016).

### Cargar un pedido a mano (`<QuoteRequestComposer/>`) — desde el 2026-09-15

Segunda escritura de la pantalla: `ops.create_quote_request` (migración 012,
`migrations/012_ops_crear_pedido.sql`) inserta una fila nueva en
`quote_requests` para el pedido que llega de forma INFORMAL — llamada, en
persona, un referido — y por eso nunca pasó por el POST público de
app/web/whatsapp del backend.

`<QuoteRequestComposer/>` (`src/components/QuoteRequestComposer.tsx`) es el
botón "Cargar pedido" en el header de `leads.pedidos.index.tsx` — no vive en
la ficha porque no hay ficha todavía hasta que el pedido existe.
`createQuoteRequest()` en `quote-requests.repo.ts` llama al SP;
`createQuoteRequestFn` en `fn/quote-requests.ts` es el borde RPC, con el mismo
guard de disponibilidad que el resto.

#### Por qué un SP y no el endpoint público de creación — a diferencia de 011, ACÁ el backend SÍ tiene un camino

Éste es el primer caso de este archivo donde el backend tiene forma de crear
un `quote_request` (el POST público que usan app/web/whatsapp) y el panel
IGUAL usa un SP. No es una contradicción con la regla de "si el backend tiene
el camino, va por HTTP" (decisiones 4/4b del `CLAUDE.md`): ese POST es
ANÓNIMO por diseño — así se auto-atienden usuarios sin cuenta — y llamarlo
desde el panel dejaría la fila sin ningún rastro de qué admin la cargó. El SP
es lo que hace posible `ops.action_log` acá; el endpoint público ni siquiera
sabe que existe ese concepto.

**El `grep` al backend se corrió en el merge del 2026-09-15** (la rama no lo
había podido correr): `src/quotes` sólo tiene el `@Public() @Post()` anónimo y
el `@Post('app')` del usuario autenticado — ningún alta con `AdminGuard`. La
excepción aplica. El comentario de cabecera de la `.sql` todavía dice lo
contrario y nombra `ops.advance_quote_request` (descartado): no se editó para no
romperle el checksum a una base donde ya se haya aplicado.

#### El canal es una aproximación — no hay valor "informal" en el enum

`quote_request_channel` (relevado con `pg_enum`, no asumido) sólo tiene
`app | web | whatsapp`. Es un enum de `public`, del backend — este repo no lo
puede ampliar con un cuarto valor. El formulario pide elegir uno de los tres
igual (default `whatsapp`) en vez de inventar un valor que rompería el tipo;
el texto de ayuda en el compositor lo dice. La fila queda marcada aparte como
cargada a mano (ver abajo), así que el canal elegido no miente sobre CÓMO se
enteró el operador — es sólo la aproximación más cercana que el dominio del
backend permite representar.

#### `enteredManually` — leído de `raw_submission`, no de una columna nueva

`raw_submission` es NOT NULL y las submissions reales traen el body crudo del
cliente ahí. Un pedido cargado a mano no tiene ese body, así que en vez de
`'{}'::jsonb` (que se leería como "vino vacía, raro") el SP guarda
`{"source": "admin_manual_entry", "enteredBy": …, "enteredAt": …}` — metadata
real sobre el origen de la fila. `SELECT_COLUMNS` en `quote-requests.repo.ts`
deriva `entered_manually` de ahí (`raw_submission->>'source' = '
admin_manual_entry'`) para el listado Y la ficha; el listado lo muestra como
"Cargado a mano" bajo el código, la ficha lo suma al subtítulo. No hay columna
nueva que el backend tuviera que agregar.

#### Sin vincular usuario ni vehículo, a propósito — todavía

El compositor no ofrece buscar una cuenta o un auto existente para linkear
`user_id`/`vehicle_id`: hoy NINGUNA pantalla de `/leads/pedidos` tiene ese
picker — el operador vincula el vehículo a mano por SQL, como documenta
"El vehículo lo vincula el operador" más arriba. Agregar ese picker es
funcionalidad nueva y separada, no parte de cargar el pedido.

#### Sin idempotencia, a propósito

A diferencia de `BroadcastComposer` (que manda push a decenas de personas y
por eso necesita un `broadcastId` para no duplicar un envío masivo), acá un
double-submit crea como mucho UN pedido de más — mismo costo que cargarlo dos
veces en DBeaver. El componente usa un `inFlight` ref para el click doble;
no hay clave de idempotencia contra el servidor.

Si aparece un `INSERT INTO quote_requests` suelto en `quote-requests.repo.ts`
(en vez de pasar por `ops.create_quote_request`), está mal.

### El orden por default es el más nuevo primero — desde el 2026-09-15

Antes era `createdAt asc` (el más viejo arriba, leído como cola de trabajo —
"lo que más esperó va primero"). Pedido explícito: ahora es `createdAt desc`,
así que lo que acaba de entrar —incluido lo recién cargado a mano— es lo
primero que se ve al abrir la pantalla. `firstClick` del header "Pedido"
también pasó a `'desc'`, para que saltar a esa columna desde otra active el
mismo orden que el default. El orden viejo sigue disponible: clickear el
header de "Pedido" invierte.

### Derivar a un taller (`<PartnerCandidates/>`) — desde el 2026-09-15

Alcance: `src/components/PartnerCandidates.tsx`, `ops.set_quote_request_rubro`
(migración 013), `listPartnerCandidates` + `listPartnerZones` de
`src/server/partners.repo.ts`. Nace de
`.claude/plans/partners-derivacion.md`, que tiene el detalle completo — la
regla que sigue es el resumen operativo.

Contesta *"me entró este pedido: ¿a qué taller se lo mando?"*, hoy resuelto de
memoria por el operador. Cuelga de la FICHA (`leads.pedidos.$quoteRequestId.tsx`),
no del listado — necesita el pedido puntual (su rubro, su coordenada) al que
referirse.

**Dos escrituras, deliberadamente de forma distinta:**

- **Clasificar el rubro** es DATO: `ops.set_quote_request_rubro` guarda en
  `ops.quote_request_rubro` (no en `quote_requests` — ver
  `ops-write-actions.md`, sección de la 013). Habilita "¿qué rubros nos piden
  más?" con un `group by`.
- **Registrar la derivación** ("a qué taller se lo mandé") es NOTA INTERNA:
  reusa `ops.add_quote_request_internal_note` (011), el mismo hilo que ya
  muestra la ficha. **No hay una tabla de derivaciones** — no se puede
  contestar "¿cuánto le mandamos a cada taller y cuánto convirtió?" con una
  consulta, sólo leyendo el texto de las notas. Mismo límite que ya documenta
  más arriba "Una sola tabla, sin presupuestos por taller": si esa pregunta se
  vuelve importante, el arreglo es una tabla nueva con su SP, no un parser de
  `internal_notes`.

**El search param se llama `quoteRubro`**, calificado por dominio:
`partnerCategories` ya lo usa `/partners/listado` (`string[]`, desde el
2026-09-17) y `coverageRubros` lo usa `/partners/cobertura` (`string[]`) bajo
la misma clave semántica — un tercer nombre genérico repetiría la colisión de
`.claude/rules/notifications.md`. Cambiar el chip de rubro sólo cambia qué se
está MIRANDO (no persiste nada); la precedencia es **el search param gana, si
no está el default es el rubro guardado** en `ops.quote_request_rubro`.

### Filtrar candidatos por servicio — desde el 2026-10-21, filtro de CLIENTE

Un rubro es ancho («Motor» son una docena de servicios). El selector «Servicio» de
`PartnerCandidates` ofrece los `services` del CATÁLOGO de los rubros elegidos —también los que no
cubre nadie, con «(0)»: eso es un dato— y poda contra `matchedServices` de cada candidato, que ya
venía del repo. Dentro del selector es O (cubre alguno), igual que los multiselect de
`/partners/listado`. `useState`, sin search param, por el mismo motivo que zona (abajo). Al sacar un
rubro, sus servicios dejan de filtrar solos (se intersecan con las opciones vigentes): un filtro
invisible que vacía la lista es peor que perder la selección.

### Filtrar candidatos por zona y por aliado — desde el 2026-09-17, filtros de CLIENTE

`.claude/plans/cambios-2026-09-17.md`, punto C. Al 2026-09-17, **0 de 48
partners activos tienen coordenadas cargadas** en producción (la Fase 0 del
plan de abajo sigue sin correrse): `distanceKm` es `null` para todos, el
`ORDER BY` cae al desempate por tier/nombre, y con hasta 48 candidatos por
rubro el operador no tiene con qué acotar la lista salvo mirarla entera. Zona
(chips multiselect, contra `listPartnerZonesFn` — la MISMA lista que el chip
de zona de `/partners/listado`) y "Solo aliados" (`tier = 'founding'`)
resuelven eso.

Los dos van en `useState` de `PartnerCandidates.tsx`, **no en la URL**: a
diferencia de `quoteRubro`, que cambia la CONSULTA (el loader vuelve a pedir
candidatos de ese rubro), zona y aliado sólo PODAN lo que ya vino —como mucho
48 filas—, así que no hay round trip que ahorrar ni consulta que repetir.
Consecuencia aceptada: un link pegado no reproduce el filtro, sólo el rubro.
Si algún día eso importa, sube a la URL con nombres calificados
(`quoteCandidateZones`, `quoteCandidateTier`) — nunca `zone`/`tier` pelados.

Zona filtra por **contención** (`coverageZone.toLowerCase().includes(...)`),
igual que el filtro homónimo del listado y por el mismo motivo: varios
partners declaran dos zonas en el mismo campo de texto, y una igualdad exacta
los dejaría invisibles justo cuando el operador busca una de las suyas. "Solo
aliados" PODA la lista, no la reordena — `founding` ya es el desempate del
`ORDER BY` del repo, y convertirlo además en un criterio de orden del cliente
dejaría dos criterios peleando.

Los dos carteles ("X de N candidatos tienen ubicación", el aviso de share
bajo) se recalculan sobre la lista YA FILTRADA (`visibleCandidates`, no
`candidates`): si siguieran contando sobre el total, dirían "3 de 48" cuando
en pantalla sólo hay 5 filas visibles por el filtro de zona.

**Un partner sin coordenada no es un partner lejos.** `listPartnerCandidates`
calcula la distancia con Haversine inline (sin `postgis`/`earthdistance`:
disponibles pero no instaladas, e instalarlas es DDL global de `public`) y
devuelve `distanceKm: null` cuando falta la coordenada del partner O la del
pedido — nunca una distancia inventada. La UI lo muestra "sin ubicación" en
gris, mismo criterio que las celdas vacías de `scanner-compatibility.md`. Los
partners con `modality` "A domicilio" o "A distancia" (texto libre, no un
enum — ver `isRemoteModality` en `~/lib/partners`) van en un bloque aparte sin
distancia: ordenarlos por km los hundiría cuando podrían ser la mejor opción.

**El WhatsApp del partner usa el MISMO normalizador que el del pedido**
(`canonicalWhatsAppDigits` en `~/lib/partners`, del que `quoteWhatsAppUrl`
también depende): sin la forma canónica `549` + 10 dígitos, no hay link — 
adivinar el código de área le escribiría a otra persona.

La Fase 0 del plan (geocodificar las direcciones de los 43 partners sin
coordenadas) es un script one-off (`scripts/geocode-partners.mjs`), corrido a
mano, fuera del panel — no una dependencia de runtime. Sin ella el panel de
candidatos funciona igual, sólo que con menos partners ubicados (lo dice en
pantalla si son menos de la mitad).

### Presupuestos (`<QuoteResponses/>`) — desde el 2026-09-22, SIN PANTALLA desde el 2026-10-27

> **⚠ El 2026-10-27 la tarjeta se sacó y `QuoteResponses.tsx` se borró.** Todo se carga como
> propuesta («Propuestas», `quote-proposals.md`) y el mensaje «Presupuestos» sale de las propuestas
> activas. Lo de abajo sigue describiendo la tabla `ops.quote_request_response` (que queda, sólo
> para precargar) y el formato del mensaje, que no cambió.

Alcance: `src/lib/quote-responses.ts`, `src/server/quote-responses.repo.ts`,
`src/fn/quote-responses.ts`, `src/components/QuoteResponses.tsx`, la migración
015 (`ops-write-actions.md`) y `listPartnerOptions` de `partners.repo.ts`.

Contesta *"¿qué me contestó cada taller para este pedido?"*. El operador llama
o escribe, carga lo que le dijeron, y con eso arma UN mensaje de WhatsApp para
que la persona elija y **coordine el turno directamente con el taller**.

Reemplaza los dos lugares pobres donde eso vivía: una línea de `internal_notes`
("Taller X: $180.000, turno el jueves") y el número suelto de `proposals_count`.
Vive en la FICHA, no en el listado — mismo criterio que `QuoteTemplates` y
`PartnerCandidates`.

#### `response` en el código, "presupuesto" en la UI

Regla dura 7 no obliga a llamar igual a dos cosas distintas: obliga a lo
contrario. `proposal` es el sustantivo del backend para una oferta CON precio
(`quote_requests.proposals_count`), y una fila de acá puede no tenerlo. La UI
dice "Presupuestos" porque es la palabra del equipo — misma divergencia
deliberada que `tier` ↔ "Aliado" y `service_categories` ↔ "Rubro".

Si aparece un `QuoteProposal` en `ops`, está mal: dos tablas casi homónimas con
significados distintos es el peor de los mundos. Y **no confundir con
`assistant_proposals`**, que son las propuestas del chat de IA
(`metricas.md`, bloque 3).

#### El precio tiene TRES estados, y los tres dicen cosas distintas

| Valor | Significa | En el mensaje |
|---|---|---|
| `NULL` | el taller no pasó precio (un diagnóstico, "traelo y vemos") | **no hay renglón 💵** |
| `0` | sin cargo / bonificado | `💵 Sin cargo` |
| `> 0` | el precio, cerrado (`min = max`) o rango | `💵 $ 45.000 a $ 60.000` |

Ésta es la razón de ser de la tabla propia: el CHECK del backend es
`amount_min > 0` y NOT NULL, así que los dos primeros estados **no existen**
ahí. "Diagnóstico sin cargo" es literalmente lo que contestó uno de los
talleres del mensaje que motivó todo esto.

Un renglón "precio: a confirmar" se lee como un error nuestro; uno que no está,
no. Por eso `formatQuoteAmount` devuelve `null` y el renglón desaparece, en vez
de un "—".

El monto se tipea en castellano rioplatense (`parseAmount`): el punto es
separador de miles y la coma es decimal, al revés que `Number()`, que leería
`180.000` como ciento ochenta.

#### Un presupuesto es de UN taller, y el taller es de una de dos clases

`chk_ops_qrr_provider_identified` es `num_nonnulls(partner_id, provider_name) = 1`
— el mismo invariante que el backend eligió para su tabla, copiado a propósito
para que el backfill futuro no tenga que limpiar nada. *(Ese backfill ya no aplica: ver la
corrección del 2026-10-26 más arriba.)*

- **Del directorio**: se guarda el `partner_id` y **nada más**. Dirección,
  teléfono y horarios se leen de `partners` al mostrar, así que siguen al
  directorio si los corrigen. `chk_ops_qrr_contact_only_for_outsiders` rechaza
  una copia tipeada: una segunda verdad que envejece sola es peor que un join.
- **De afuera**: nombre, dirección y teléfono tipeados. **Esto es lo que no
  tenía dónde vivir**, y sin ello el mensaje no puede decirle a la persona
  adónde ir.

El selector ofrece sólo partners `active` (`listPartnerOptions`), aunque el SP
acepte uno pausado: **el SP valida representabilidad, el selector es decisión de
producto.** Un presupuesto viejo de un taller que después se pausó se sigue
leyendo y editando bien, y la fila lo avisa en ámbar.

#### El buscador de taller filtra en el CLIENTE

50 partners activos al 2026-09-22, y ya vienen enteros en el loader. Filtrar
sobre un array de 50 es instantáneo y no tiene estados de carga, de error ni de
carrera — a diferencia del picker de destinatarios de `BroadcastComposer`, que
SÍ va al servidor con debounce porque su universo son miles de usuarios. El día
que el directorio tenga cientos, esto pasa a ser un `searchPartnersFn` con la
misma forma que aquél.

Usa `normalizeForMatch` de `~/lib/catalog` (saca acentos y puntuación), así que
"perez" encuentra "Pérez" y "cars service" encuentra "H&G Cars Service".

**Tipear NO vincula.** Escribir "Autech" deja un taller de AFUERA llamado
Autech aunque Autech esté en el directorio: `partner_id` sólo se setea
eligiendo de la lista. Adivinar el id por nombre es lo que
`partner-approval.md` ya desaconseja con `nameCollisions` —dos partners se
pueden llamar igual—, así que en vez de adivinar el campo dice en qué modo está
y, si el texto coincide exacto con un partner, ofrece vincularlo en un click.

#### El orden es EDITORIAL, no por precio

`position`, con flechas ↑↓ en cada fila. En el mensaje real el primero era el
que daba diagnóstico sin cargo y en el día, no el más barato — y ninguno de los
tres tenía precio, así que ordenar por importe habría dado un orden arbitrario.

Reordenar manda la lista COMPLETA de ids al SP, no un "mové éste uno arriba":
con un movimiento relativo, dos pestañas reordenando a la vez dejan un orden
que ninguna pidió. El SP rechaza una lista incompleta, con duplicados o con
ajenos.

#### Una vencida NO entra en el mensaje

`splitQuoteResponsesForMessage` (en `~/lib/quote-templates`) parte la lista en
`included` / `expired`. Mandar un precio caducado es peor que mandar uno menos.

**Se dice en pantalla, en los dos lados** (la tarjeta y el compositor del
mensaje): un renglón que desaparece sin explicación es un bug desde el lado del
operador. `expired` lo calcula Postgres —la ficha es SSR completo y comparar
contra el reloj del navegador daría un mismatch de hidratación por fila, mismo
patrón que `age_minutes` en `/actividad`— y `null` (sin vigencia declarada) no
es `false` (vigente): la UI los distingue.

`valid_until` es un `date`, así que se mapea con un `toPlainDay` propio y no
con `toISOString().slice(0,10)` — `pg` lo entrega a medianoche LOCAL del
proceso y esa conversión devuelve el día ANTERIOR al este de UTC (la trampa que
`ai-costs.md` documenta para la serie diaria).

#### `proposals_count` y la cantidad de filas son DOS números, y no se sincronizan

`quote_requests.proposals_count` es del recorrido del pedido: lo escribe
`ops.mark_quote_request_answered` (011), que además lo exige para pasar a
`answered`. La 015 **no lo toca** — sincronizarlo con un `count(*)` sería mover
el estado del pedido de costado, sin pasar por su guarda de estado.

- `<QuoteResponses/>` avisa en **ámbar** cuando no coinciden. Es el síntoma de
  "cargué los presupuestos y me olvidé de marcarlo respondido".
- `<QuoteRequestActions/>` SIEMBRA el campo de «Marcar respondido» con la
  cantidad cargada, como valor inicial y nada más. Con cero cargados arranca
  VACÍO, no en "0" — mandar un cero que nadie escribió diría "llamamos y no
  conseguimos nada".

#### Se puede cargar en un pedido cerrado, y es a propósito

El SP no exige que el pedido esté abierto: una respuesta que llegó tarde es un
hecho real, y un presupuesto no es un estado. La ficha avisa en ámbar. El SP
valida representabilidad; la regla de negocio vive donde cambiar de opinión no
cuesta una migración.

#### Lo que NO entra todavía: el PDF

`quote_request_files` existe en el backend, con `purpose = 'budget'`. Adjuntar
el PDF necesita que el archivo llegue a DigitalOcean Spaces, y **ninguna
cantidad de SQL sube un archivo a un bucket** (`vehicle-manuals.md`). Es una
feature aparte, con el flujo de subida directa en cuatro llamadas. Decidido
fuera de alcance el 2026-09-22.

### El mensaje de WhatsApp (`<QuoteTemplates/>`, plantilla «Presupuestos»)

La forma sale de un mensaje que el operador mandó de VERDAD, no de una idea de
cómo debería ser. Eso decidió cuatro cosas que de otro modo se habrían elegido
al revés:

1. **UN mensaje, con todo lo necesario para avanzar** — dirección y teléfono
   del taller incluidos. El turno lo coordina la persona con el taller, no
   nosotros. Se evaluó partirlo en dos ("elegí" y después "coordiná") y se
   descartó: ese segundo paso no existe.
2. **Numerado**, para que la respuesta pueda ser "el 2".
3. **Cada renglón existe sólo si hay dato.** 📍 dirección · 📞 teléfono ·
   🕘 horarios (sólo del directorio) · 💵 precio · 📅 vigencia · el párrafo.
4. **La recomendación final es un `[corchete]`.** "Si querés avanzar rápido, X
   te da el diagnóstico sin costo" es juicio del operador sobre ese caso;
   ninguna plantilla la puede escribir sin inventar.

Cuatro detalles del armado que se descubrieron CORRIENDO el render
(`tmp/probe-mensaje.mjs`), no leyéndolo:

- **`{{intro}}` es el párrafo entero, no `{{cantidad}}` suelto.** Con un solo
  taller, "el detalle de cada uno para que elijas" no se sostiene (no hay entre
  qué elegir); con cero, "respuesta de cero talleres" se lee como un bug
  nuestro. Son tres redacciones en `introSentence()`.
- **El nombre del auto se destaca en Title Case** (`NISSAN NOTE` → `Nissan
  Note`), con los tokens de hasta 3 caracteres intactos (VW, BMW, KIA, 208).
  Es presentación y no toca el dato; sin eso el mensaje grita. Se usa
  `catalogShortLabel` (marca + modelo) y no `catalogLabel`: versión y año son
  precisión en una tarjeta y ruido en un WhatsApp.
- **El "por …" cita la descripción CRUDA del pedido.** El operador suele
  parafrasearla y queda mejor, pero parafrasear no lo puede hacer el panel sin
  inventar: se cita textual y se reescribe en el cuadro, que es editable.
- **Las fechas van con `formatDate`**, el mismo formateador del resto del
  panel, no el `YYYY-MM-DD` crudo.

**El contacto del taller es un link `wa.me`, no el número** (desde el
2026-11-13). En WhatsApp un número escrito no es un link: tocarlo abre un menú
y, si no coincide exacto con una cuenta, ofrece "Invitar a WhatsApp". El 📞
pasó a `💬 WhatsApp: https://wa.me/549…?text=…` con un saludo corto que nombra
el `AL-n` (`quoteEntryContact`, con `toWhatsAppAR` de `~/lib/whatsapp-ar`:
sólo arma el texto, no guarda nada). Los paréntesis van como `%28`/`%29`
porque el linkificador de WhatsApp puede cortar en `)`. Si el número no se
puede normalizar (no da 10 dígitos nacionales, o el 15 es ambiguo) queda el
📞 crudo y la tarjeta Mensajes lo avisa en ámbar al lado del taller — nunca
en el mensaje. Tests: `node --test "tests/*.test.ts"`. Al 2026-11-13, los 152
números de producción (WhatsApp de partners activos + talleres de afuera)
normalizan.

**El botón manda lo EDITADO**, no el render original: si mandara el original,
el operador editaría el cuadro y se preguntaría por qué llegó otra cosa.

El link sale con el MISMO criterio de teléfono que todo el repo
(`canonicalWhatsAppDigits`: `549` + 10 dígitos, sin adivinar la característica).
Sin botón hay **dos** causas y se explican por separado —el teléfono del pedido
no es canónico, o el mensaje pasa `WHATSAPP_TEXT_MAX`— porque una se arregla
corrigiendo el teléfono y la otra acortando el texto: un solo "no se puede"
mandaría a buscar mal.

`WHATSAPP_TEXT_MAX` (3.500) no es un límite de WhatsApp —un mensaje admite
decenas de miles— sino del largo de URL que tolera el navegador al abrir el
link, que no está especificado en ningún lado. Con cuatro talleres el mensaje
ronda los 900 caracteres.

`responses` baja como PROP desde el loader de la ficha, que ya las trae para la
tarjeta: pedirlas de nuevo sería otro snapshot, y el texto que se manda podría
no ser la lista que se ve dos tarjetas más abajo.

### El `AL-xxxx` en TODAS las plantillas — desde el 2026-09-23

Hasta acá sólo «Apertura» tenía `{{codigo}}`; «Presupuestos» no. Es la única
forma de trazar un pedido días después, con varias conversaciones encima, así
que se agregó ahí también (en el saludo) y quedó como una condición de las
cuatro plantillas que hoy existen.

**Guardrail en tiempo de módulo, no sólo una convención escrita**: al cargar
`~/lib/quote-templates`, un `filter` sobre `QUOTE_TEMPLATES` busca alguna sin
`{{codigo}}` en su `content` y, si encuentra una, **tira** con los `id` que
faltan. La próxima plantilla que alguien agregue sin el código no pasa
inadvertida — rompe fuerte apenas el módulo se importa, en vez de en silencio.
Se evaluó un chequeo a nivel de tipos (un template literal type que exija la
substring) y se descartó: TypeScript no puede expresar "esta string contiene
esta substring" de forma legible, y el `throw` en tiempo de módulo cubre el
mismo caso con mucho menos ceremonia.

### Dos plantillas más, para pedir cotización a un TALLER — desde el 2026-09-23

`cotizacion_red` («Pedir cotización — red») y `cotizacion_nuevo` («Pedir
cotización — taller nuevo»). A diferencia de «Apertura» y «Presupuestos», que
van a la PERSONA del pedido, estas dos llevan un tercer campo,
`audience: 'taller'`, en `QuoteTemplate` — y eso cambia dos cosas.

**Viaja MENOS dato, a propósito.** Nombre de la persona, teléfono, dirección
exacta y patente quedan afuera: el taller no los necesita para cotizar, y
mandárselos sin que haga falta es la misma deuda de Ley 25.326 que el backend
marcó como bloqueante para este flujo (ver más abajo, "Es dato personal"). Lo
que sí viaja: `{{codigo}}`, `{{vehiculo_taller}}` (`catalogLabel` con versión
y año, TitleCased, SIN patente — a diferencia de `{{vehiculo}}` que es para la
persona y sí la lleva), `{{pedido}}` y `{{localidad}}`.

**`{{localidad}}` es la línea entera, y desaparece entera si no hay dato.**
No es "Zona: {{localidad}}" con el prefijo fuera del placeholder — es
`{{localidad}}` sola en su propio renglón del template, y su valor ya trae el
`* Zona: …` armado. `renderQuoteTemplate` filtra, ANTES de sustituir, toda
línea cuyo único contenido sea un placeholder de `OPTIONAL_LINE_KEYS` (hoy
sólo `localidad`) que resolvió a `''` — mismo criterio que los renglones
📍📞 de `responsesBlock()`, sólo que ahí se arman a mano y acá el texto fuente
es estático. Localidad sale de `quote_requests.location_locality` (columna
nueva para el repo, sumada a `READ_COLUMNS` y al SELECT del detalle **junto**
con el tipo — `leads.md` ya avisa que leer una columna sin sumarla al guard
hace que el guard mienta), no de `location_address`: la dirección exacta es
justo lo que no tiene que viajar.

**`{{vehiculo_taller}}` sin vehículo o sin catálogo cae en un corchete**
(`[marca modelo versión año]`), nunca en una línea que desaparece — a
diferencia de `localidad`, el auto es el dato central del pedido y omitirlo
en silencio dejaría un mensaje que no dice para qué es.

**`audience: 'taller'' apaga el botón de WhatsApp genérico de
`<QuoteTemplates/>`.** Ese botón usa `canonicalWhatsAppDigits(detail.contactPhone)`
— el teléfono de la PERSONA. Con las plantillas nuevas activas, mandar por ahí
sería escribirle a quien no corresponde. `QuoteTemplates.tsx` sólo calcula
`digits`/`waUrl` cuando `active.audience === 'persona'`; para `'taller'` el
texto de "sin botón" cambia (dice que el envío va por el candidato elegido,
no por acá) y sólo queda copiar.

### Botón "Pedir cotización" en cada candidato de `PartnerCandidates`

El envío real de la plantilla «red» pasa por acá, no por el botón genérico de
arriba: cada fila de `PartnerCandidates` ya resolvía un link "WhatsApp" con un
saludo fijo (`partnerWhatsAppUrl`); desde el 2026-09-23 suma un segundo botón,
"Pedir cotización", que abre `wa.me/<taller>` con `renderQuoteTemplate` de la
plantilla `cotizacion_red` YA renderizada para ESE pedido (`whatsAppMessageUrl`,
mismo tope `WHATSAPP_TEXT_MAX`) — se calcula UNA vez en `PartnerCandidates`
(no depende del candidato) y se pasa a cada `CandidateRow`. Mismo criterio de
teléfono que todo el repo: sin `549` + 10 dígitos canónicos, no hay botón.

Para el taller NUEVO no hay botón: no está en el directorio, no tenemos su
número. El operador lo copia desde `<QuoteTemplates/>` y lo pega en su
WhatsApp con el número que consiga por fuera.

**Abrir el chat no escribe nada** — ni nota interna, ni derivación. Igual que
el link "WhatsApp" que ya existía. Si se quiere que quede registro de "a quién
le pedí cotización", el camino es el mismo de siempre: una nota interna a
mano vía "Registrar derivación", a un click de acá. Hacerlo automático
afirmaría que se mandó un mensaje que sólo se abrió — el link puede quedar sin
enviar en la pestaña de WhatsApp Web.

### La ficha, revisada el 2026-09-25 (`.claude/plans/pedidos-ficha-2026-09-25.md`)

Seis cambios sobre `/leads/pedidos/:id`, en cuatro fases. Relevado antes de
empezar: de los pedidos `app` de producción (los únicos con `vehicle_id`
real), el número de motor está vacío en `vehicles` en el 100% de los casos —
de ahí el bloque Vehículo de la Fase 4.

**Una sola nota que queda: el hilo.** Se sacaron del formulario la nota de
auditoría (`p_note`, iba a `ops.action_log` y nadie la leía después), «nota
interna del cierre» (`closed_reason`) y «nota del resultado» (`outcome_note`)
de `QuoteRequestActions`, y la nota interna POR presupuesto de
`<QuoteResponses/>`. Lo ya cargado en esos campos antes del cambio se sigue
mostrando (en el recorrido, o como texto de sólo lectura en la fila) — no se
borró nada, se dejó de pedir. Cerrar un pedido ahora tiene un solo campo de
texto, que se agrega al hilo **en la misma operación** que el cierre
(`p_internal_note` de `ops.close_quote_request`, migración 016 — ver
`.claude/rules/ops-write-actions.md`): antes eran dos llamadas, y la segunda
podía fallar (la persona canceló desde la app entre medio) dejando una nota
de un cierre que nunca pasó.

**Presupuestos, en formato compacto.** `ResponseRow` pasó de una tarjeta de
varias líneas a una fila: `N · nombre (+Aliado/pausado)` con el precio
alineado a la derecha y tabular, vigencia al lado, el detalle recortado a 2
líneas con «ver más», y dirección/teléfono/horario en una segunda línea
chica y truncada. Las acciones (↑↓/Editar/Borrar) son iconos siempre
visibles —no un menú que se abre, y no ocultos hasta el hover: el plan pidió
que sean accesibles por teclado, y un control que sólo aparece con el mouse
encima no lo es—. `QuoteResponse` sumó `partnerTier` (antes sólo se sabía si
era del directorio) para poder mostrar el badge «Aliado» en la fila.

**Rubros: multiselect, no un solo valor.** `ops.set_quote_request_rubro`
(013, un rubro por pedido) se reemplazó por `ops.set_quote_request_rubros`
(016, el CONJUNTO — un pedido puede pedir "frenos y suspensión", y el
candidato correcto es el que cubre el máximo de rubros pedidos, no sólo uno).
`quoteRubro` (string) pasó a `quoteRubros` (`string[]`, `multiSelectParam`).
`listPartnerCandidates` ordena primero por `matched_category_count DESC`,
recién después por distancia. `PartnerCandidates` usa el `MultiSelect` nuevo
(ver abajo) para elegir rubros y para el filtro de zona —antes chips sueltas,
que no escalaban a las ~30 zonas del directorio—, y cada fila de candidato
muestra qué rubros de los PEDIDOS cubre (`matchedCategories`), no sólo sus
servicios.

**`<MultiSelect/>` (`src/components/MultiSelect.tsx`), nuevo componente
compartido.** Trigger con resumen ("Motor, Frenos +1"), popover con casillas +
buscador (filtra en el cliente, `normalizeForMatch`), «Limpiar», contador.
Usa dos primitivas de shadcn agregadas para esto —`ui/popover.tsx` y
`ui/checkbox.tsx`, sin sombra por `design-system.md`—. Genérico a propósito:
no sabe nada de rubros ni de zonas, así que la próxima pantalla que necesite
"elegir varios de una lista cerrada" lo reusa en vez de reinventar chips.

**Plantillas de mensaje, editables desde el panel (migración 017).** Hasta
acá `QUOTE_TEMPLATES` era una constante de código: cambiar una palabra era un
commit. Ahora son versiones en `ops.quote_message_template_version`
(append-only: "editar" inserta una versión nueva, "volver atrás" reenvía el
contenido de una vieja). Las 4 de siempre quedan como SEMILLA — si una clave
no tiene ninguna versión guardada, se usa la del código; la primera edición
crea la versión 1. `listQuoteMessageTemplatesFn` hace el merge semilla+base
en el SERVIDOR, así que `QuoteTemplates` y `PartnerCandidates` (el botón
"Pedir cotización", que busca `cotizacion_red`) dejan de importar
`QUOTE_TEMPLATES` directo — las dos tienen que usar la MISMA versión,
editada o no. El editor (`Sheet` con «Editar plantilla» / «Nueva plantilla»)
tiene título, audiencia, textarea con el texto crudo, botones de variable
que insertan `{{llave}}` en el cursor (`TEMPLATE_VARIABLES`, catálogo cerrado
por audiencia — `persona` y `taller` no comparten todas), vista previa
renderizada con el pedido abierto, e historial con «usar esta versión». El
guardrail de `{{codigo}}` obligatorio se repite en TRES lugares ahora: el
`throw` en tiempo de módulo sobre la semilla, el `CHECK` de la tabla + el SP
(única barrera real para lo editado desde el panel), y zod del lado del
cliente. → `.claude/rules/ops-write-actions.md`, migración 017.

**Bloque «Vehículo» de sólo lectura (Fase 4).** Visible siempre que el pedido
tenga `vehicle_id`, sea o no `app`. VIN, número de motor **con la fuente**
(`vehicles` → cédula → seguro, en ese orden — nunca `vehicles` solo, porque
relevado el 2026-09-25 está vacío ahí en el 100% de los 8 pedidos `app` de
producción), kilometraje, los DTCs del ÚLTIMO escaneo con título
(`lookupDtc()`, mismo catálogo que `/escaneres/detecciones`), y una
`<MaintenanceTasks/>` plegable con las tareas de ESE auto. `null` ≠ `0` en
los DTCs: sin escaneo nunca no hay fecha; escaneado y sin códigos sí la
tiene. **De paso corrigió un bug real**: `listUserVehicleSummaries`
(`/usuarios`) contaba `diagnostic_dtcs` —sólo los códigos que alguien
BUSCÓ— en vez de `session_dtc_snapshots.codes` —todos los que trajo la
sesión—, mismo error que `.claude/rules/scan-detections.md` ya documentaba
para otra pantalla. Los dos ahora leen la misma fuente; si vuelven a
divergir, `/usuarios` y esta ficha van a decir dos números de DTC distintos
para el mismo auto.

**El kilometraje, desde el 2026-10-27, es el que ve la persona y lleva fecha.** No es
`vehicles.odometer_value` a secas: el backend lo compone (`Vehicle.currentOdometer`) con la base
que cargó a mano + lo que avanzó el contador de la ECU (`current_distance_since_dtc_clear_km −
distance_since_dtc_clear_baseline_km`). Mostrar sólo la base daba de menos en 10 de 28 autos
escaneados (hasta 841 km). La fecha sale de `vehicle_audit_logs` (`field = 'odometer'`, una fila por
cada CAMBIO que hace la persona, no en el alta), que el backend escribe desde el 13/09/2026: sin
fila y con alta posterior, el km es del alta; sin fila y con alta anterior, «sin fecha exacta: entre
el alta y el 13/09» — nunca una fecha inventada. Lo del escáner se fecha con
`dtc_clear_reading_at`. Ámbar pasados `ODOMETER_STALE_AFTER_DAYS` (90). `findVehicleOdometer` en
`quote-requests.repo.ts`; si el backend cambia la fórmula, se toca con ella. **Ojo**:
`/vehiculos/listado`, la ficha del vehículo y `/escaneres` todavía muestran la base sola.

`Tasks`/`TaskRow`/`TaskStateTag` se extrajeron de `/usuarios/:id` a
`src/components/MaintenanceTasks.tsx` (renombrado `MaintenanceTasks` en el
export) para que las dos pantallas compartan la forma — si "vencida" se ve
distinto en una de las dos, una está mal.

### Editar los datos de un pedido (`<QuoteRequestEditor/>`) — desde el 2026-09-27

El pedido casi nunca llega completo: por WhatsApp la persona escribe "necesito
un service" y el auto, la patente y la zona los va soltando en la charla. Hasta
acá la ficha no tenía dónde anotarlos (sólo el hilo de notas, que las plantillas
y los candidatos no leen), y el alta a mano exigía una patente que muchas veces
no hay.

Migración 018 (`ops-write-actions.md`). Tres cambios:

- **La patente es opcional en «Cargar pedido».** La base ya lo permitía
  (`plate` nullable); la exigía nuestro SP. Se normaliza a mayúsculas sin
  separadores (`AB 123 CD` → `AB123CD`), porque la columna es `varchar(7)`.
  Con cuenta de AutoLibre la base SÍ la exige, y la edición no deja vaciarla.
- **Vehículo escrito** (`vehicleText`; desde la migración 032 es
  `quote_requests.vehicle_description`, antes `ops.quote_request_vehicle_text`): lo que
  cuenta la persona, para cuando no hay `vehicle_id`. No es el vehículo
  VINCULADO (eso sigue sin picker, ver "Sin vincular usuario ni vehículo"). Las
  plantillas lo usan en este orden: catálogo del vinculado → escrito → patente
  → "tu auto" (`vehiclePhrase`); para el taller, catálogo → escrito →
  corchete. Sin patente, `{{patente}}` sale como corchete a completar.
- **«Editar datos»** en el header de la ficha: contacto, patente, vehículo
  escrito, descripción y monto declarado. Reemplazo completo — vaciar un
  opcional lo borra. Se siembra con la ficha al abrir.

Lo que NO edita, y el formulario lo dice:

- **La ubicación, ninguna — corregido el 2026-11-09.** Hasta acá editaba la
  zona tipeada (y mandaba la del GPS "tal cual" para que el SP la rechazara si
  cambiaba). Desde la migración 028 la ubicación tiene UN solo camino de
  escritura: «Corregir ubicación» (abajo). Mandarla "sin cambios" por el SP no
  alcanzaba: el formulario la lee al abrirse, y una corrección hecha entre el
  abrir y el Guardar (por HTTP, o la persona desde la app) quedaba pisada con
  la vieja. El editor la muestra de sólo lectura y apunta al botón. En una base
  sin la 028, `updateQuoteRequest` usa la firma de la 018 mandando la ubicación
  leída en la MISMA sentencia (subconsulta), no la del formulario: la carrera
  baja a microsegundos, no a cero — por eso la 028.
- **`raw_submission`**: lo que mandó la persona queda intacto al pie de la
  ficha. Corregir la descripción de un pedido de la app no pierde el original.
- **Canal, cuenta, vehículo vinculado y estado.** El canal es un hecho (o una
  aproximación ya elegida en el alta), la cuenta la pone la app, el vínculo al
  vehículo es otra feature, y el estado lo mueven los SP de la 011.

Un pedido cerrado también se edita: los datos no son el estado.

## Cómo verificar un cambio acá

`pnpm typecheck` + `pnpm build` (el build regenera `routeTree.gen.ts`, así que
una pestaña nueva o un `Link` a una ruta nueva sólo se validan DESPUÉS del
build).

### Presupuestos cargados en la lista y el tablero — desde el 2026-09-29

La tabla de `/leads/pedidos` tiene una columna **Presupuestos** (ordenable) y la
tarjeta del tablero muestra «N presupuestos»: cuántas filas hay en
`ops.quote_request_response` para ese pedido (`responseCount`). Es OTRO número
que «Propuestas» (`proposals_count`, lo que el operador declaró al marcar
respondido) y no se sincronizan. Desde el 2026-09-29 la lista y el tablero
muestran sólo «Presupuestos» (redundante con «Propuestas»); la columna va entre
Vehículo y Descripción, y `proposals_count` sigue en la ficha. `null` = la 015 no está aplicada (`—`), `0` = cero de verdad.
Van como subconsultas escalares con `to_regclass` previo (`listExtraColumns`).

Sin vehículo vinculado, la lista y el tablero muestran el **vehículo escrito**
(`vehicleText`, 018) en vez de «sin vehículo vinculado».

El filtro «todos, menos duplicados» es el chip «Todos» de Estado: los cerrados
como `duplicate` sólo entran con «Incluir duplicados / prueba».

### Filtro «Propuestas» (slider de 0 a 5) — desde el 2026-11-10

`quoteMaxProposals` (0..5, `QUOTE_MAX_PROPOSALS_FILTER`): pedidos con N
propuestas ACTIVAS **o menos** — el mismo número que la columna «Propuestas»
(`response_count`, sin las retiradas). `0` = sin propuestas; ausente = sin
filtro («Todas»). Es `<=` y no `<` a propósito: con `<`, la punta 0 del slider
no traería nada. Aplica a la lista y al tablero (mismo loader).

- Va en el `where` de AFUERA (`response_count` es un alias del SELECT interno).
- **Sólo con 0120–0122**: sin ellas `response_count` es NULL para todos y el
  filtro vaciaría la lista. El repo lo ignora y la pantalla no muestra el
  slider (`proposalsAvailable` viaja en el resultado de `listQuoteRequestsFn`).
- El slider escribe la URL 300 ms después del último movimiento: cada cambio
  de URL relanza el loader.
- Cuadre (producción, 2026-11-10): 82 con 0 · 13 con 1 · 24 con 2 · 23 con 3
  = 142 pedidos reales; el slider en 0 da 82 y en 2 da 119.

### Cambios del 2026-10-03

- **Contacto y cuenta, una sola columna.** La cuenta de AutoLibre es un renglón
  más de la celda de contacto ("Cuenta: …" o "sin cuenta"). El botón de
  WhatsApp **salió de la fila**: vive en la ficha. El sort key `account` sigue
  existiendo (un link viejo con `sort=account` no se rompe), pero ya no tiene
  header.
- **`{{zona}}` nunca es la dirección exacta.** `location_address` del GPS es
  calle y número ("Lourdes 2021"). `quoteZoneLabel()` en `~/lib/quote-templates`
  arma localidad + provincia (omitiendo la localidad si la provincia ya la
  nombra). Sin las dos, usa la dirección SÓLO si no tiene ningún dígito
  ("Bariloche", "Palermo"); si no, corchete. Como la variable es la misma,
  alcanza también a las versiones editadas en `ops` (017).
- **Candidatos ordenados por distancia.** `<PartnerCandidates/>` ordena del
  más cerca al más lejos (línea recta, Haversine); "sin ubicación" al final.
  Con más de un rubro pedido, el orden anterior ("más rubros cubiertos") queda
  a un chip. Los dos órdenes son del cliente; el `ORDER BY` del repo es sólo
  el orden estable de partida. Distancia con `formatKm` (`3,4 km`).
- **Vista de mapa** (`PartnerMap`, compartido con `/partners/listado`; Leaflet + tiles de OpenStreetMap, con
  atribución): pin del pedido (Action Dark) y un pin por candidato VISIBLE
  (mismos filtros de zona y aliado), verde si es aliado. Leaflet se importa
  adentro del efecto (toca `window`, la ficha es SSR). Los pines son
  `circleMarker` con color de token, no el PNG con sombra de Leaflet. El texto
  del popup va por `textContent` (el nombre de un partner es texto libre). El
  efecto depende de una firma del contenido, no de la identidad del array: el
  padre arma la lista en cada render. Los candidatos sin coordenadas no tienen
  pin, y la pantalla dice cuántos quedaron afuera. `listPartnerCandidates`
  devuelve `location` (`{lat,lng}` o `null`) — coordenadas del TALLER, no de
  una persona.

### Fotos del pedido (`<QuoteRequestPhotos/>`) — desde el 2026-10-03

Alcance: `src/lib/quote-photos.ts`, `src/server/quote-photos.repo.ts`,
`src/fn/quote-photos.ts`, `src/components/QuoteRequestPhotos.tsx`,
`adminFileSignedUrl` de `src/server/backend.ts`, la migración 020
(`ops-write-actions.md`).

`public.quote_request_files` (del backend): la persona adjunta fotos al pedir
desde la APP (`purpose = 'problem_photo'`, el archivo queda a SU nombre). Por
WhatsApp las manda en la charla; el operador las carga desde la ficha.

- **Listado y tablero**: «📷 N fotos» bajo el código / en la tarjeta
  (`photoCount`, subconsulta escalar con `to_regclass` previo, igual que
  `responseCount`). Cuenta TODO `quote_request_files`, también un presupuesto
  adjunto (`budget`).
- **Ver**: las miniaturas se piden al MONTAR la tarjeta, no en el loader — son
  URLs firmadas que vencen a los minutos y la ficha no depende del backend para
  pintarse. Van por **`GET /admin/files/:id/url`**, no por `/files/:id/url`:
  ese está acotado al dueño, y el dueño de una foto de la app es la persona
  (404 siempre para un admin). El server function recibe el PEDIDO y firma sólo
  los `file_id` atados a él: no firma un id cualquiera del payload. Un error en
  una foto no tira las demás (`allSettled`).
- **Cargar**: el flujo de subida directa de los manuales (upload-url → PUT del
  navegador → confirm, que mira los magic bytes) + `ops.add_quote_request_file`
  (020) para atarla al pedido. De a una foto: un error en la tercera no se lleva
  las dos primeras. JPG/PNG/WebP, tope del panel 20MB. La foto queda a nombre
  del admin (`files.user_id`) — es la auditoría de quién la cargó, y la ficha
  lo dice ("cargada por …").
- **Sin la 020** las fotos se ven y no se cargan; la tarjeta lo dice. Cada
  escritura re-chequea la 020 en el handler (`QUOTE_PHOTOS_UNAVAILABLE`), antes
  de pedir la URL de subida: si no se puede atar, no se sube nada.
- **No se borra ni se cambia** una foto: no hay endpoint, y un `DELETE` por SQL
  dejaría el archivo huérfano en Spaces.

Verificado el 2026-10-03 contra `main` del backend (69aa193, clon de lectura):
`GET /admin/files/:id/url` existe desde el 2026-09-30 (`AdminFileController`,
`AdminGuard`, `{ url, expiresAt }`, 15 minutos); foto = jpeg/png/webp
(`quote-request-file.vo.ts`, la misma lista que ofrece el panel); `src/quotes`
no tiene ningún `AdminGuard`; y la app no tiene ningún `GET` de pedidos (no lee
las fotos del backend).

**«Sin vista previa» con el motivo a la vista** (2026-10-03). La primera versión
escondía el error en el tooltip de cada miniatura. Ahora la tarjeta dice el
motivo una vez, en ámbar. Las dos causas reales, cada una con su texto:
`BACKEND_UNREACHABLE:<url>` (el fetch ni llegó — en desarrollo, sin
`AUTOLIBRE_BACKEND_URL` en el `.env`, el panel usa `localhost:3005`) y un 404
con `Cannot GET` (el backend desplegado todavía no tiene la ruta).

**Descargar** (2026-10-03): «Descargar» por foto y «Descargar todas (.zip)».
Van por dos endpoints del panel —`/api/pedidos/:id/fotos/:fileId` y
`/api/pedidos/:id/fotos-zip`— y no por la URL firmada: el backend firma sin
`Content-Disposition`, la URL es de otro dominio, y el navegador ignora
`download` y ABRE la foto. Los dos chequean rol (como `/api/metricas`), bajan
sólo archivos atados a ESE pedido, y responden en STREAMING: Vercel no aplica el
tope de 4.5MB a una respuesta streameada. El zip es `~/server/zip.ts`, modo
STORE sin dependencia (un JPEG no se comprime más), validado con `zipfile` de
Python (`tmp/probe-zip.mjs`). Nombre: `AL-1068-<nombre original>`.

### Corregir la ubicación (`<QuoteRequestLocationEditor/>`) — desde el 2026-11-09

Alcance: `src/lib/quote-location.ts`, `src/fn/quote-location.ts`,
`changeQuoteRequestLocation` + el modo `{ quoteLocation: true }` de `backendError`
en `src/server/backend.ts`, `src/components/QuoteRequestLocationEditor.tsx` (en el
campo «Zona» de la tarjeta Pedido de la ficha). Séptima vez que el `grep` dio
positivo: `PUT /admin/quote-requests/:id/location` (`AdminGuard`,
`ChangeQuoteRequestLocationDto`), el MISMO caso de uso que usa la persona desde la
app — last write wins entre los dos. **Es el único camino de escritura de la
ubicación**; si aparece un `UPDATE … location_*` en este repo, está mal.

- **Contrato**: `{ location: { source: 'typed', address } }` (sólo `address`,
  ≤ 300, no en blanco) o `{ source: 'device', latitude, longitude,
  accuracyMeters?, address?, locality?, province? }` (rangos, no (0,0), 300/120).
  Campos de más = 400: el zod es `.strict()` y espeja el DTO; un opcional en
  blanco NO viaja (nunca `''`). No hay "borrar": sólo reemplazar.
- **Sólo con el pedido abierto** (`QUOTE_LOCATION_EDITABLE_STATUSES`). Cerrado,
  el componente dice por qué en vez del botón.
- **Coordenadas**: coma o punto decimal (`-34,6037`), y un par pegado de Google
  Maps (`-34.6037, -58.3816`). Con coma decimal el separador tiene que ser `;`
  o espacio, o cada número con su parte decimal; lo ambiguo da `null` y se pide
  tipear lat y lng por separado (`parseCoordinatePair`).
- **Confirmación** con exactamente lo que viaja (el JSON) y lo que NO se rehace:
  los WhatsApp a talleres (`partner_outreach`) y las propuestas quedan como
  estaban. Con `typed` el backend limpia `geocoded_*` y re-geocodifica en
  segundo plano: el mapa dice «geocodificando…» unos segundos.
- **Errores** (`readableQuoteLocationError`, sentinela
  `QUOTE_LOCATION_ERROR:<json>` leída ANTES del aplanado de 401/403):
  400 `INVALID_STATE_TRANSITION` = cerrado (también "se cerró mientras tanto"):
  se relee la ficha, reintentar no sirve · 400 sin code = el mensaje del
  backend, citado · 404 «Cannot PUT» = backend sin el endpoint (no desplegado) ·
  404 = el pedido no existe · 409 = cambió dos veces, reintentar · **5xx o
  timeout = PUEDE haberse guardado** (falló encolar el geocode).
- **«Reintentar» reenvía el payload guardado (`pending`), idéntico**, nunca
  rearmado desde el formulario: el backend re-encola sin duplicar. Volver al
  formulario descarta el reintento. `inFlight` (ref) contra el doble click.
- **El componente se monta SIEMPRE** (también cerrado): un `closed` relee la
  ficha, y el mensaje que explica por qué no se guardó no puede desmontarse con
  el botón. Misma lección que `QuoteRequestActions`.
- Después de un 204 con `typed` avisa a `QuoteLocationSection` (`onTypedSaved`), que
  arranca el sondeo de la geocodificación (abajo). Misma dirección y ya
  geocodificada = el backend no re-encola, y no se sondea.

### Geocodificación: la hace el BACKEND — desde el 2026-11-09

Alcance: `src/server/quote-geocode.repo.ts` (sólo lectura), `QuoteGeocode` /
`QUOTE_GEOCODE_STATUSES` / `quoteMapLocation` de `~/lib/quote-requests`,
`src/components/QuoteLocationSection.tsx`, `requestQuoteRequestGeocode` de
`src/server/backend.ts`, `createQuoteRequestFn` y `QuoteRequestComposer`.

El backend (0140) geocodifica las ubicaciones TIPEADAS a
`quote_requests.geocoded_{at,latitude,longitude,locality,province}` (CHECK
`chk_quote_requests_geocoded_only_typed`). Lo encolan el alta pública/app, el PUT de
ubicación y `POST /admin/quote-requests/:id/geocode`. **El panel ya no tiene geocoder**:
`src/server/geocode.ts`, `geocodeQuietly`, `geocodeQuoteRequestFn` y «Ubicar en el mapa» se
borraron, y nada escribe `ops.quote_request_geocode`.

- **Lectura con guard PROPIO** (las 5 columnas en `information_schema`), NO en
  `READ_COLUMNS`: mismo motivo que la 0124/0143 — sumarlas apagaría la pantalla en una
  base sin la 0140.
- **Estado derivado** (`QuoteGeocodeStatus`): `device` · `located` (`geocoded_at` + lat/lng)
  · `not_found` (`geocoded_at` sin lat/lng = ZERO_RESULTS, DEFINITIVO: se corrige la
  dirección) · `pending` (`geocoded_at` NULL: en cola o nunca encolado, la base no los
  distingue; un error de Google tampoco escribe) · `legacy` (como `pending`, con un pin
  viejo de la 021 vigente para ESTA dirección) · `no_location`.
- **`quoteMapLocation`**: GPS → `geocoded_*` del backend → pin de la 021 SÓLO en `legacy`
  (siempre "aproximado") → nada. Devuelve `source` (`gps`/`backend`/`legacy`). Lo usan el
  loader (candidatos por distancia), el mapa y `PartnerCandidates`: un solo punto.
- **Localidad/provincia** del detalle siguen la regla del backend:
  `location_* ?? geocoded_*` (plantillas `{{zona}}`/`{{localidad}}`, la tarjeta). El listado y
  `/partners/cobertura` siguen con la cruda (no leen `geocoded_*`; el mapa de cobertura usa
  `LUGARES` por spec).
- **«Cargar pedido» con zona tipeada** llama a `POST …/geocode` después del alta: el SP inserta
  por SQL y el backend nunca lo encolaría solo. Un fallo NO convierte el alta en error:
  `geocodeRequested: false` y el compositor dice "creado, pero no se pudo pedir la
  geocodificación; usá «Geocodificar» en la ficha".
- **«Geocodificar»** (ficha, sólo abiertos, en `pending`/`legacy`) NO usa `POST …/geocode`:
  su jobId es fijo y BullMQ ignora un job igual completado en la última hora. Manda el PUT de
  ubicación con el cuerpo `typed` IDÉNTICO (no escribe nada, re-encola con jobId con timestamp),
  con el server function y los errores de «Corregir ubicación». Re-geocodificar algo que ya
  tiene `geocoded_at` no se puede salvo cambiando la dirección.
- **Sondeo**: sólo cuando el panel acaba de encolar (204 de «Geocodificar» o de «Corregir
  ubicación» con `typed`). «Geocodificando…» y `router.invalidate()` cada 5 s hasta que
  `geocoded_at` cambie respecto de antes, o 60 s; después: «Todavía no se ubicó: puede ser que
  el backend no tenga la clave de Google; reintentá más tarde». Efecto de browser, se limpia al
  desmontar (como `/conocimiento`).
- Al 2026-11-09 producción tiene 80 tipeados y 0 con `geocoded_at`: los pines que se ven hoy
  son `legacy`.

### El pin de un pedido con dirección tipeada (021) — desde el 2026-10-06, REEMPLAZADO el 2026-11-09

> **Reemplazado por la geocodificación del backend (arriba).** Lo de abajo describe el geocoder
> propio del panel, que ya no existe. Queda la LECTURA de `ops.quote_request_geocode` como
> fallback transicional (`legacy`), con el mismo chequeo de vigencia por `query`. Criterio de
> salida: hecho el backfill de producción de los tipeados abiertos, se borra esa lectura y una
> migración nueva dropea la tabla y el SP.

Síntoma: un pedido cargado a mano, o al que el operador le escribió la dirección, no tenía pin en el
mapa de candidatos ni distancia a ningún taller. No era un bug de pintado: `location_source = 'typed'`
no trae coordenadas, y `chk_quote_requests_location_coordinates_only_device` (del backend) PROHÍBE
guardarlas en `quote_requests`.

- El panel geocodifica la dirección tipeada (`src/server/geocode.ts`: Google si hay
  `GOOGLE_GEOCODING_API_KEY`, si no Nominatim con su `User-Agent`) y la guarda en
  `ops.quote_request_geocode` por `ops.set_quote_request_geocode` (021). Es una APROXIMACIÓN nuestra,
  no el GPS de la persona: por eso no va en `locationLatitude` sino en `geocodedLocation`.
- `quoteMapLocation(detail)` (`~/lib/quote-requests`) es el ÚNICO punto del pedido: GPS si lo hay, si
  no el geocodificado. Lo usan el loader (candidatos por distancia) y el mapa — si divergieran, la
  lista diría una distancia y el mapa mostraría otra.
- Se geocodifica solo después de «Cargar pedido» y de «Editar datos» (`geocodeQuietly`: un geocoder
  caído no convierte un guardado en error). Para los pedidos viejos o si falló, la ficha ofrece
  «Ubicar en el mapa» (`geocodeQuoteRequestFn`, fuerza el geocode).
- **Vigencia por `query`**: la fila guarda el texto que se geocodificó. Si la dirección cambió y no se
  rehízo, al leer no coincide y se ignora — mejor sin pin que con un pin en otro lado.
- `precise = false` (Nominatim matcheó la calle o la localidad, no la puerta — pasa casi siempre con
  altura en Argentina): se usa igual para ordenar, y el mapa y el texto dicen "aproximada".
- Nada de esto viaja a un taller: es el punto del pedido para el operador.

### Presupuestos por ítems, con opcionales (022) — desde el 2026-10-06

`ops.quote_request_response.items` (jsonb `[{label, amount, optional}]`). Con ítems, el SP DERIVA el
precio: `amount_min = amount_max = suma de los NO opcionales`; los opcionales no suman y se listan
aparte. Sólo opcionales = sin precio base. La suma en vivo del formulario (`quoteItemsTotals`) es una
vista previa: el número que queda guardado lo calcula el SP con la misma regla, así que no pueden
contradecirse.

- Formulario: «Detalle por ítems» con botones «+ Ítem» / «+ Opcional», una fila por ítem (qué es,
  precio, casilla "opcional") y el total + "con todos los opcionales". Con algún ítem, «Precio
  desde/hasta» desaparecen y se muestra el total calculado.
- Fila de la lista y mensaje de WhatsApp: los obligatorios debajo del 💵 total, los opcionales en un
  bloque «➕ Opcionales:» con su precio. Un presupuesto sin ítems sale igual que antes.
- Sin la 022 aplicada, `itemsAvailable` es `false`: el editor de ítems no aparece, el SELECT no nombra
  la columna y `p_items` no viaja (la firma de la 015 no lo conoce). Mandar ítems igual es
  `QUOTE_RESPONSE_ITEMS_UNAVAILABLE`, nunca un descarte silencioso del desglose.
- Un monto guardado vuelve al input con coma decimal (`amountToInput`): `parseAmount` lee el punto
  como separador de miles, y `String(60000.5)` se habría leído como 600005.


### Cambios del 2026-10-27

- **La ficha arranca con Contacto · Vehículo · Pedido** (y la tarjeta del vehículo vinculado),
  arriba de las plantillas, los presupuestos y los candidatos — que con varios talleres son una
  pantalla entera de scroll.
- **El mensaje «Presupuestos» suma `🔗 Perfil: https://autolibre.ai/proveedores/<slug>`** por cada
  taller del directorio. El slug se LEE de `public.partner_slugs` (backend, drizzle 0107,
  `is_current`), nunca se deriva del nombre: queda fijo aunque el partner se renombre y lleva sufijo
  si choca (`asistir24-2`, `la-esquina-del-neumatico-2` es Olivos). Derivarlo del nombre fallaba 3 de
  116, y uno de esos mandaba a la persona a otra sucursal. Sólo partners `active` (la web no publica
  los demás); un taller de afuera no tiene renglón. Sin `partner_slugs` en la base, no hay renglón
  (guard con `to_regclass`). La URL base es `PUBLIC_SITE_ORIGIN` en `~/lib/partners`.

### Clasificación por IA del backend (0124) — desde el 2026-10-27

El backend clasifica cada pedido NUEVO en background: `quote_requests.classified_at` +
`public.quote_request_services` (`service_id`, `score` en (0,1]). Sin backfill: los pedidos viejos
quedan `classified_at = NULL`. Lo lee `readAiClassification` (`quote-requests.repo.ts`) para la
ficha, con guard propio (`to_regclass` + la columna) — **no** está en `READ_COLUMNS`: sumarla ahí
apagaría `/leads/pedidos` en una base sin la 0124. Verificado en producción el 2026-10-27: existe,
0 clasificados.

- Vocabulario cruzado: la "familia" del backend (`service_categories`) es nuestro **rubro**; su
  "rubro" (`services`) es nuestro **servicio**. Se cruza por `slug`, nunca por nombre.
- Precedencia de rubros en `PartnerCandidates`: `quoteRubros` de la URL → los guardados en
  `ops.quote_request_rubro` → los rubros de los servicios sugeridos. La sugerencia nunca pisa lo que
  eligió una persona, y «Guardar clasificación» aparece para confirmarla.
- Los servicios sugeridos arrancan tildados en «Servicio» (valor inicial de `useState`, se cambian).
- `NULL` → «sin clasificación automática»; clasificado sin filas → «no encontró servicio»; nunca se
  preselecciona nada en esos dos casos.
- Scores sin calibrar: por debajo de `AI_SERVICE_LOW_SCORE` (0,5) se marcan «dudoso» en ámbar.
- **Ni una escritura a `quote_request_services`**: es output del clasificador.

### Para cuándo y repuestos (backend 0143) — desde el 2026-11-03

La app manda "¿Para cuándo?" y "¿Y los repuestos?" al pedir: `quote_requests.timing`
(`asap | this_week | date`), `preferred_date` (`date`, sólo con `timing = date`) y `parts_supply`
(`workshop | customer`). Lo lee `readTimingAndParts` (`quote-requests.repo.ts`) para la ficha, con
guard propio (las 3 columnas en `information_schema.columns`) — **no** está en `READ_COLUMNS`, por
el mismo motivo que la 0124. Sin la 0143 la ficha no muestra los campos; con ella, `NULL` = «No lo
dijo» (cliente viejo, landing, pedido cargado a mano). Sólo lectura: lo escribe la app.

- `preferred_date` sale como texto con `to_char(..., 'YYYY-MM-DD')` y se formatea con
  `formatPlainDay`, sin `new Date()`: `pg` entrega un `date` a la medianoche local y se correría un día.
- Etiquetas en `QUOTE_REQUEST_TIMING_LABELS` / `QUOTE_REQUEST_PARTS_SUPPLY_LABELS`; un valor que el
  espejo no conoce sale crudo, nunca en blanco.
- Verificado contra la base local con la 0143 (y con una columna borrada en una transacción revertida:
  el guard da `false`). Al 2026-11-03 la 0143 NO está en producción.

### «Contactado» sólo para WhatsApp y web, y el tablero partido — desde el 2026-11-20

- **`quoteNeedsManualContact(channel)`** (`~/lib/quote-requests`): sólo `whatsapp` y `web`. A un
  pedido de la app no hace falta escribirle: pasa a Respondido cuando se le cargan propuestas.
  **No cambia ningún estado en la base** (uno de la app sigue `received`).
- **Ficha**: «Marcar contactado» salió de «Acciones» y vive en `QuoteContactedCard`, entre Fotos y
  Despacho por WhatsApp, sólo para WhatsApp y web. Queda montada ya contactado («Contactado el …»)
  para que el aviso sobreviva al `invalidate()`.
- **«Sin contactar»** (columna, chip, tarjeta del resumen): `uncontactedPredicate` suma
  `channel <> 'app'`. Se toca junto con `quoteNeedsManualContact`.
- **Tablero** (`QUOTE_BOARD_COLUMNS`, `quoteBoardColumn`): Recibido · Contactado · Respondido 1 ·
  Respondido 2 · Respondido completo · Cerrado.
  - Un pedido de la app `received` va a **Contactado** («contactado automático (app)»): pendiente de
    presupuestos. No se arrastra a contactado ni a respondido (lo mueve la carga de propuestas); sí
    se puede cerrar.
  - Respondido se parte por propuestas ACTIVAS (`responseCount`, si no `proposals_count`): 1 (o 0),
    2, y completo con `QUOTE_PROMISED_PROPOSALS` = 3. Sirve para perseguir los que no llegaron a las
    tres prometidas. Entre esas tres columnas no hay arrastre: la cantidad decide.
  - Soltar en «Respondido · 2» precarga 2 en la cantidad del recuadro (se puede cambiar).

### El vehículo identificado entra al pedido (tarjeta T73NyHFN) — desde el 2026-11-24

`QuotePlateIdentifier` + `src/server/quote-vehicle-fill.ts` + migración 036.

- La patente del pedido precarga «Identificar vehículo» (y lo sigue si cambia).
- Después de identificar, lo identificado va a `vehicle_description` **sólo si estaba vacío**
  (SP con `p_expected = null`). Con texto a mano no se pisa: la tarjeta ofrece «Usar este
  vehículo», que manda lo que veía el operador como `expected` y el servidor re-deriva el texto
  (no viaja del cliente). `vehicle_catalog_id` lo sigue guardando el backend.
- Qué se usa como texto (`readVehicleSuggestion`): el catálogo del pedido; si no hay (p. ej.
  `insufficient_data`), marca + modelo + año del cache del backend (`vehicle_plate_lookups`).
- **Identificación automática al guardar, sólo si es GRATIS.** El proveedor de patentes factura cada
  consulta; el backend cachea los positivos sin vencimiento (`CachedVehicleDataProvider`). El alta y
  «Editar datos» identifican solos únicamente si la patente ya está en `vehicle_plate_lookups`
  (`plateIsCached`). Una patente nueva NO se consulta sola: queda precargada para el click.
- Nada de esto bloquea: errores de backend o de escritura vuelven como estado, nunca como excepción.

### Variables nuevas de plantillas (tarjeta bMtiAAQZ) — desde el 2026-11-24

`~/lib/quote-templates` (`applyTemplate`, `quoteTemplateValues`, `proposalTemplateValues`),
`QuoteTemplates.tsx`, migraciones 036 (cargar los datos) y 037 (formato por propuesta).

- **Una variable sin dato se lleva su línea entera** y después se juntan las líneas en blanco dobles.
  Las variables viejas que avisan con `[corchete]` siguen avisando (no devuelven `''`).
- Nuevas del pedido (persona y taller): `{{cuando}}`, `{{repuestos}}`, `{{servicios}}` (operador,
  si no IA sin dudosos), `{{motor}}` (spec del vehículo VINCULADO: sólo app), `{{fotos}}` (sólo la
  cantidad: las fotos son privadas, URL firmada de 15 min; nunca un link). Sólo persona: `{{nombre}}`.
- **Privacidad**: `values` se filtra por audiencia; una variable de persona en una plantilla de
  taller queda entre llaves y nunca se completa. Ninguna variable de taller trae contacto.
- `{{presupuestos}}` arma cada propuesta con el «Formato de cada propuesta» (audiencia `propuesta`,
  clave `propuesta_item`, 037): `{{numero}}`, `{{taller}}`, `{{recomendacion}}`,
  `{{direccion_taller}}`, `{{whatsapp_taller}}` (wa.me con `toWhatsAppAR`), `{{telefono_taller}}`
  (sólo si no se pudo armar el link), `{{horario_taller}}`, `{{perfil_taller}}`,
  `{{calificacion}}` (`partner_reviews`, todas las del partner; 0 filas en producción al
  2026-11-24), `{{monto}}`, `{{items}}`, `{{valido_hasta}}`, `{{detalle_propuesta}}`. La semilla
  reproduce el bloque de siempre + la calificación.
- El editor lista las variables de cada audiencia con un ejemplo y previsualiza con este pedido o
  con otro por su `AL-n` (`getQuoteTemplatePreviewFn`).
- «Cargar pedido» pide Para cuándo (con fecha), Repuestos y **Origen (obligatorio)**; «Editar
  datos» los edita (origen sólo en pedidos cargados a mano). `valid_until` de las propuestas ya
  estaba en el formulario («Vigente hasta (opcional)»).
- Tests: `tests/quote-templates.test.ts` (node --test, con un hook que resuelve `~/`).
- `partner_outreach` (template de Meta) no se tocó.

### «Avisos por WhatsApp» — desde el 2026-12-23

Listado y ficha, con `whatsappOptInLabel(channel, optIn)` (`~/lib/quote-requests`, testeado).

- **Fuente**: `quote_requests.whatsapp_opt_in` (backend), con guard propio (`whatsappOptInSql`), no en
  `READ_COLUMNS`. `null` = no se le preguntó, y **no es `false`**: «sin dato» ≠ «No».
- **En `web` y `whatsapp` decide el canal**, no la columna: «Sí, siempre». En `app`, lo que eligió la persona.
  Es la regla `customerProposalsApplies` del backend; si cambia allá, se cambia acá.
- Dice si le CORRESPONDE el aviso, no si salió: eso es «Aviso por WhatsApp» (`quote-proposals.md`).

### Cambios del 2026-12-14 (`docs/resumen-14-12.md`)

- **Cerrar como duplicado** volvió a la ficha (`QuoteDuplicateCloseCard`), APARTE de «Resultado y cierre»: no
  declara resultado; AL del original opcional (validado, no el mismo pedido) que va a la nota del cierre. El
  tablero ofrece lo mismo al soltar en Cerrado (`DuplicateCloseForm`). «Resultado y cierre» ya no ofrece
  `duplicate` entre los motivos. El panel no sugiere duplicados en ningún lado.
- **«Marcar contactado» salió de la ficha.** El estado `contacted` sigue: lo usan el tablero, «Sin contactar»
  y las métricas. «Acciones» sólo aparece en `contacted` (Marcar respondido).
- **Precio final** (053, `~/lib/quote-final-amount`): con «Fue», «¿Cuánto terminó pagando?» y «¿Qué le
  terminaron haciendo?» en `ops.quote_request_final_amount` (nombres de la tarjeta del back: `final_amount`,
  `work_done_text`). Monto 0 = «Fue · no gastó»: el SP escribe también el «¿gastó?» de la 051, que dejó de tener
  control propio (`QuoteSpendField` se borró). La ficha muestra Presupuestado vs Pagó con la diferencia en %.
  El tablero cierra con el mismo `QuoteResolvePanel` que la ficha. Pedido al back: `docs/pedido-backend-precio-final.md`.
- **Contacto directo** (054, `~/lib/quote-direct-contact`): tipo en «Cargar pedido»; guarda talleres y fecha en
  `ops.quote_request_direct_contact(_partner)`, y en la misma transacción marca el pedido contactado y
  respondido (cantidad = talleres). Sin `partner_outreach`. Seguimiento y Plan del día lo toman a los 3, 7 y 14
  días del contacto; al cerrar «Fue» se elige el taller y se atribuye para Liquidaciones (`partner_fee_attribution`).
  Que le aparezca al usuario en la app es del back (tarjeta «App: que un pedido vinculado desde el admin le aparezca»).
- **Despacho › «Otros talleres»** ordenados por distancia (km del backend; si no, Haversine contra
  `quoteMapLocation`), con «Cubre el rubro / en parte / no cubre». El rubro que cuenta es el del backend, que ya
  usa los servicios corregidos a mano (0155) si los hay.

### Cambios del 2026-12-24 (`docs/resumen-24-12.md`)

- **Ficha.** «Mensajes para copiar» es la última sección y arranca plegada. En «Resultado y cierre» hay dos botones
  al mismo nivel, «Cargar resultado y cerrar…» y «Cerrar como duplicado…» (`DuplicateCloseForm`); abrir uno esconde
  el otro. `QuoteDuplicateCloseCard` se borró. Con el pedido **cerrado**, «Estado y resultado» sube y Clasificación,
  Despacho y Propuestas arrancan plegadas. El orden se decide con el estado con el que se ABRIÓ (`useClosedLayout`):
  reordenar al cerrar desmontaría el aviso de éxito.
- **«Fue» sin taller** (`HiredWorkshopField`, `~/lib/quote-user-flow`): sin elegida ni atribución ni contacto
  directo, pregunta «¿A qué taller fue?». Propuesta → se elige ANTES de cerrar (HTTP); proveedor de la red →
  `attributePartnerFee`; «de afuera» → renglón en la nota; «No sé» → se cierra igual. En un pedido cerrado no se
  ofrecen propuestas de afuera (no hay dónde guardarlas). El tablero lee el contexto al abrir
  (`getQuoteHiredWorkshopContextFn`): `selectedProposalName` `undefined` es «no se sabe».
- **Los pasos no son atómicos**: taller → monto → declaración → cierre. `QUOTE_RESOLVE_PARTIAL:<pasos>|<error>` dice
  qué entró, y «Reintentar» manda sólo el resto.
- **«Editar datos»**: `editQuoteRequestProblems` dice por campo por qué «Guardar» está apagado. El panel se cierra
  apenas guarda; releer la ficha y reconocer la patente van en segundo plano (antes trababan el formulario hasta 30 s).
  El monto usa `parseAmount`: con `type=number`, «180.000» se guardaba como 180.
- **Listado y tablero** (`~/lib/quote-next-action`, `QuoteStateChips`): un solo chip de
  propuestas con color (sin propuestas rojo · 1 amarillo · 2 violeta · 3 verde; «Cerrado» aparte), chips de datos, y UNA acción en los abiertos: Cerrar (ya se declaró, o 21 días hábiles) → Insistir a
  talleres (sin propuestas, 1 día hábil) → Hacer seguimiento (3, 7 y 14 días hábiles; se apaga con un envío de la 041
  posterior al hito; día 3 violeta · 7 amarillo · 14 rojo). El reloj arranca en la primera propuesta ACTIVA, en la creación si no tiene, o en el contacto
  directo. La acción se calcula en el server function DESPUÉS de leer: por eso la consulta trae hasta 5000 filas y el
  corte de 500 va al final. Es una lectura: no toca estados, columnas del tablero, Seguimiento ni Plan del día (que
  cuentan distinto).
- La columna «Propuestas» de la lista se sacó: repetía el chip «N propuestas» de Estado. `sort=responses` sigue
  aceptándose en la URL, y el filtro por cantidad queda.
- **Días hábiles** (`~/lib/business-days`): los feriados se editan a mano en `NATIONAL_HOLIDAYS`. **2027 tiene sólo
  los de fecha fija**: completar cuando argentina.gob.ar lo publique.
- **«Contratados»** (`/leads/pedidos/contratados`, `~/lib/quote-hired`): el universo es el de Liquidaciones
  (`loadFeeFacts` + `classifyFeeJobs`); no se escribe una segunda definición. `listHiredExtras` sólo completa canal,
  patente, moneda, pagado y si la cuenta es admin. Montos vacíos = «sin dato», ARS y USD separados, y cada total dice
  sobre cuántos pedidos. Única escritura: asignar taller, con `PartnerFeeAttributeForm` (compartido con Liquidaciones).
- **Financiación y Seguros** (`~/lib/inquiries`, `public.inquiries`): `FN-n` y `SG-n`, sólo lectura. CUIT y sexo NO
  viajan en el listado: los pide `getFinancingInquirySensitiveFn` (POST) por fila.
