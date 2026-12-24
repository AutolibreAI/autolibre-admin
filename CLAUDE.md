# autolibre-admin — Panel de administración

Panel web interno de AutoLibre. Consume el mismo dominio que la app mobile y el backend hexagonal.

## Por qué existe este repo

Hoy **no hay panel**. El CLAUDE.md del backend lo dice explícitamente, en la nota de `marketplace/`:

> *"El Google Sheet se va. No hay sincronización, no hay cron: la fuente de verdad es Postgres. Y el
> admin opera con SQL directo (DBeaver), no con un panel web — de ahí que la sección 9 tenga triggers
> de `updated_at` y una función `approve_partner_application()`, que son la única cosa de su tipo en
> todo el schema."*

Eso es lo que este repo viene a reemplazar. Consecuencia directa y no negociable: **cada pantalla
tiene que sustituir una consulta que hoy alguien corre a mano en DBeaver.** Una pantalla que no
reemplaza a ninguna no tiene por qué existir todavía.

Corolario sobre `approve_partner_application(p_application_id, p_reviewer_id, p_coverage_zone)`: esa
función existe porque no había panel. Cuando el panel la reemplace, la condición que el backend le
puso sigue vigente — *"que se mantenga flaca: mueve estado y copia datos, no decide nada"*. Si el
panel necesita decidir algo, decide el panel o decide un caso de uso del backend, nunca la función.

## Repos hermanos (fuentes de verdad, en este orden)

| Repo | Path | Qué manda desde ahí |
|---|---|---|
| `autolibre-backend-hex` | `../autolibre-backend-hex` | Contratos de API, bounded contexts, vocabulario del dominio, DDL (`autolibre-ddl-ddd.md`) |
| `autolibre-mobile` | `../autolibre-mobile` | Design system (`modules/shared/ui/theme/tokens.ts`), patrón Clean/Hex adaptado a cliente |

**No se copian decisiones de producto de acá para allá.** Si el panel necesita un endpoint que no
existe, se agrega en el backend con su TDD, no se resuelve con un SQL desde el panel.

> **Excepción relevada el 2026-08-30, y es acotada.** Esa regla supone que "agregarlo en el backend"
> es una opción. Para el marketplace **no lo es**: `IPartnerRepository` expone sólo `findActive()` y
> `findActiveById()`, no hay ningún caso de uso que edite un partner, y `lead` sólo tiene
> `submit-lead`. El backend no puede editar un partner ni mover un lead — y su propio
> `lead-status.vo.ts` dice que *"el resto del recorrido lo mueve el equipo desde SQL"*.
>
> Ahí el panel escribe, vía stored procedures versionados de `ops`, con auditoría obligatoria. La
> regla completa, sus 8 guardrails y los dos SP que se decidió NO escribir están en
> `.claude/rules/ops-write-actions.md`. **Antes de escribir un SP nuevo hay que verificar que el
> backend realmente no tenga el camino** — la excepción se gana con un `grep`, no se asume.

> **El 2026-09-04 ese `grep` dio POSITIVO por primera vez, y el resultado es el opuesto.** Para
> cargar el manual de un vehículo el backend SÍ tiene el camino: existe el bounded context entero
> `vehicle-management/vehicle-catalog-manual`, con `POST /vehicle-catalog-manuals` bajo `AdminGuard`
> y `POST /files` para el archivo. Así que ahí **no** se escribe un SP: el panel llama al endpoint
> por HTTP, con el token de Clerk del admin logueado (misma instancia de Clerk, el token sirve tal
> cual).
>
> Y aunque el backend no lo tuviera, un SP tampoco alcanzaría: **el PDF va a DigitalOcean Spaces**,
> y ninguna cantidad de SQL pone un archivo en un bucket.
>
> Eso hizo de `/vehiculos/catalogo` la primera pantalla del panel cuyas escrituras no son SQL.
> → `.claude/rules/vehicle-manuals.md`
>
> **El 2026-09-14 el `grep` dio positivo por segunda vez**: `POST /notifications/broadcast`
> (`AdminGuard`) existe, y `/notificaciones` lo usa para mandar push ad-hoc. Ahí un SP no sólo
> sobra, estaría mal: se saltearía el filtro de preferencias (`announcement` silenciado) y las
> invariantes de `Notification.create()`. Son dos las pantallas que escriben por HTTP, y un solo
> cliente: `src/server/backend.ts`. → `.claude/rules/notifications.md`
>
> **El 2026-09-28, tercera vez**: `POST /knowledge-documents/markdown` (`AdminGuard`) para los
> documentos públicos del RAG, desde `/conocimiento`. → `.claude/rules/knowledge-documents.md`
>
> **El 2026-10-26, cuarta**: «Propuestas en la app» en `/leads/pedidos/:id` (`AdminQuoteRequestController`,
> 0120–0122 del backend). → `.claude/rules/quote-proposals.md`
>
> **El 2026-11-02, quinta — y esta vez el endpoint lo escribimos nosotros**: el logo de un partner
> (tarjeta «Logo» de `/partners/$partnerId`). El `grep` dio negativo y un SP no alcanzaba: el logo
> es una imagen PÚBLICA en Spaces, y `POST /files` deja privado. Se agregó en el backend (rama
> `feat/admin-partner-logo`) `PUT|DELETE /admin/partners/:id/logo` (`AdminGuard`), que normaliza con
> el MISMO `normalizeLogoDataUrl` que el alta de solicitudes, sube `public-read` y escribe
> `partners.logo_url`. Viaja como data URL en el JSON (≤ 512 KiB, lejos de los 4.5MB de Vercel). Sin
> `logo_url`, el perfil público cae al logo de la solicitud: «Quitar» puede volver a mostrar ése.
>
> **El 2026-11-04, sexta**: el despacho por WhatsApp a talleres (0142 del backend,
> `partner_outreach`), tarjeta «Despacho por WhatsApp» de `/leads/pedidos/:id`: borrador, aprobación
> y seguimiento, todo por HTTP; el kill switch `PARTNER_DISPATCH_ENABLED` viene apagado.
> → `.claude/rules/partner-dispatch.md`
>
> **El 2026-11-09, séptima**: «Corregir ubicación» de un pedido (`/leads/pedidos/:id`),
> `PUT /admin/quote-requests/:id/location` (`AdminGuard`) — el mismo caso de uso que usa la
> persona desde la app. Es el ÚNICO camino de escritura de la ubicación: la migración 028 se la
> sacó a `ops.update_quote_request` («Editar datos»). Mergeado en el backend, no desplegado: hasta
> el deploy contesta 404 «Cannot PUT» y la UI lo dice. → `.claude/rules/leads.md`

> **Si `../autolibre-backend-hex` no está clonado** (pasa en esta máquina), el `grep` se puede correr
> igual: `git clone --depth 1 https://github.com/AutolibreAI/autolibre-backend-hex.git` en el scratchpad
> funciona con las credenciales de git de la máquina. Así se verificó la 020 y `GET /admin/files/:id/url`
> el 2026-10-03. Leer, no commitear ahí.
>
> **En Windows el clon entero falla** (relevado el 2026-10-29): hay rutas de más de 260 caracteres en
> `src/vehicle-management/...` y el checkout aborta a la mitad. Lo que funciona es no hacer checkout:
> `git clone --depth 1 --no-checkout …` y buscar con `git grep <patrón> HEAD` (o
> `git show HEAD:<ruta>` para leer un archivo).

> `autolibre-backend` (sin `-hex`, en `ram_projects/`) es OTRO repo — monorepo npm `vehicle-care`.
> El que manda es el `-hex`. Si una ruta te lleva al otro, estás mirando el lugar equivocado.

## Stack

- **TanStack Start** (`@tanstack/react-start`) sobre **TanStack Router** file-based
- React 19 · Vite 8 · TypeScript 7 (`tsc --noEmit`)
- **Tailwind v4** (config CSS-first, sin `tailwind.config.js`) + **shadcn/ui** (estilo `new-york`)
- Nitro para el empaquetado por runtime (`@tanstack/nitro-v2-vite-plugin`)
- **Postgres directo** vía `pg` (`src/server/db.ts`) + **Clerk** para identidad
- Inspección de schema con el skill `db-connect` (solo lectura)
- **El gestor de paquetes es `pnpm`.** Igual que en el backend hex.

## Comandos

```bash
pnpm dev          # servidor de desarrollo en :3000
pnpm build        # build de producción → .output/
pnpm start        # correr el build (node-server)
pnpm typecheck    # tsc --noEmit

pnpm db:migrate         # aplica las migraciones PENDIENTES del schema `ops`
pnpm db:migrate:status  # qué hay aplicado y qué falta

pnpm vercel-build       # lo corre Vercel: migra `ops` y RECIÉN DESPUÉS buildea
```

`vercel-build` no se corre a mano — existe porque Vercel no tiene hook de post-deploy y el build es
el único momento donde el panel puede aplicar sus migraciones. Migra **sólo en el deploy de
producción**: las previews también buildean, y sin esa compuerta una rama sin mergear le escribiría
el schema a producción. → `.claude/rules/ai-costs.md`

> **Pendiente abierto el 2026-09-04, y toca justo acá.** Ese `--on-deploy` migra contra el
> `POSTGRES_DATABASE_URL` que tenga cargado el proyecto de Vercel, sea cual sea. Si esa
> variable apunta al **pooler** (`:25061/autolibre-pool`), el `pg_advisory_lock` de sesión
> del runner deja de proteger nada — ver la regla 2 más abajo. **Hay que verificar en el
> dashboard de Vercel que la variable use el puerto directo `:25060`.** No se puede
> verificar desde este repo.

**`pnpm db:migrate` migra SOLO `ops`**, el schema que este panel posee. `public` es del backend y lo
migra Drizzle desde `autolibre-backend-hex` — este runner no lo toca. Y `ops.schema_migrations` es
**por base**: aplicar en desarrollo no aplica en producción. → `.claude/rules/ai-costs.md`

### Variables de entorno

| Var | Para qué | Si falta |
|---|---|---|
| `POSTGRES_DATABASE_URL` | Todo el SQL del panel | Falla en la primera consulta, no al arrancar |
| `AUTOLIBRE_BACKEND_URL` | Subir manuales, mandar notificaciones ad-hoc y subir documentos de conocimiento, contra el backend hex. **Con el prefijo `/api/v1` incluido** | En dev usa `http://localhost:3005/api/v1`; en producción **falla** — adivinar una URL de producción es peor que fallar |
| `POSTHOG_EMBED_USO` · `_ACTIVACION` · `_PEDIDOS` · `_DIAGNOSTICO` · `_DEMANDA` | La URL `/embedded/` de cada tablero de PostHog de Métricas. Links públicos: **sin `VITE_`**, sólo servidor, nunca al repo | Esa pestaña dice «Falta configurar este tablero»; el resto anda |

Las dos fallan en el **primer uso**, nunca al cargar el módulo. En Vercel el entry serverless
importa todos los handlers de ruta por adelantado, así que un `throw` en scope de módulo se lleva
puesto el cold start entero — incluidas `/login` y `/api/health`, las únicas superficies que podían
decirte qué falta. → `src/server/db.ts`

Consultar la base (solo lectura, desde la raíz del repo):

```bash
node .claude/skills/db-connect/query.mjs "select ..."
```

**Nunca correr un build nativo ni `--allow-write` contra la base sin pedirlo.** La verificación es
`pnpm typecheck` + `pnpm build`.

## Reglas duras (no negociables)

1. **El design system NO se inventa.** Todo color, tipografía, espaciado y radio sale de
   `autolibre-mobile/modules/shared/ui/theme/tokens.ts`, portado a tokens CSS en `src/styles.css`.
   Un hex tipeado a mano en un componente es un bug. → `.claude/rules/design-system.md`
2. **El sistema es light-only y sin sombras.** No hay dark mode (en mobile `Colors.dark` espeja a
   `light` como fallback de tipado) y `Shadows` es `{ shadowOpacity: 0, elevation: 0 }` en los tres
   niveles. Las superficies se separan con **bordes**. Nada de `shadow-*`.
3. **El verde es acento, no protagonista.** La base visual es blanco/gris/Action Dark (`#1C2B1C`).
   `--primary` de shadcn es Action Dark, no el verde de marca — a propósito.
4. **Nada de trabajo de servidor fuera de `src/server/**`.** Ese árbol lleva el marcador
   `import '@tanstack/react-start/server-only'` y está bloqueado para el grafo del cliente por
   `importProtection` en `vite.config.ts`. Una violación rompe el build, no se filtra.
5. **Un search param no validado no existe.** Toda query string entra por `validateSearch` con un
   schema de zod en `src/lib/search.ts`. Ese mismo schema valida el payload del server function y del
   endpoint HTTP: una definición, tres puntos de aplicación.
6. **El modo de SSR se elige por ruta y se justifica en un comentario.** `true` / `'data-only'` /
   `false` no son gustos. → `.claude/rules/tanstack-start.md`
7. **El vocabulario es el del backend.** Se dice `Partner`, nunca `Provider` (el sufijo `Provider`
   está reservado para integraciones externas). `PartnerApplication` es el taller viniendo hacia
   nosotros; `Lead` es el usuario yendo hacia el taller. Confundirlos desalinea la conversación
   entera sin que nadie lo note.
8. **No inventar contenido de dominio.** Datos de ejemplo, entidades o pantallas fabricadas se
   marcan explícitamente como placeholder o no se escriben. **Ya no queda ninguno**: el 2026-08-30
   se borraron `src/server/placeholder-data.ts`, `records.repo.ts`, `fn/records.ts`, el dominio
   `RecordItem` de `src/lib/types.ts` y las pantallas `/records`, `/analytics` y `/settings` que lo
   renderizaban. Toda pantalla del panel lee hoy de Postgres.
   **Corolario operativo**: una pantalla nueva arranca escribiendo su consulta y verificándola con
   `node .claude/skills/db-connect/query.mjs`, no escribiendo un array de ejemplo "hasta que haya
   dato". Ese array sobrevive meses y termina en producción.
9. **No `git commit` salvo que se pida en ese turno.**

## Mapa del repo

```
migrations/                  # DDL del schema `ops` — versionado, lo aplica pnpm db:migrate
scripts/migrate.mjs          # el runner: checksum, advisory lock, transacción por migración

src/
├── routes/                  # File-based routing. Un archivo = una URL.
│   ├── __root.tsx           # Documento completo (<html> abajo) + fuentes + head
│   ├── _authed.tsx          # Layout pathless: guard de sesión + shell de la app
│   ├── _authed/             # Todo lo que requiere sesión
│   └── api/                 # Endpoints HTTP (server.handlers)
├── fn/                      # Server functions: el borde RPC tipado
│   └── middleware.ts        # request/function middleware (sesión, roles)
├── server/                  # SERVER-ONLY. Acceso a datos y secretos.
│   ├── db.ts                #   pool de pg — todo el SQL pasa por acá
│   ├── backend.ts           #   el ÚNICO cliente HTTP al backend hex (manuales, notificaciones ad-hoc, conocimiento)
│   └── session.ts           #   Clerk (quién) + users.role (qué puede)
├── lib/                     # Contratos compartidos: types, schemas de search, format, cn
├── components/
│   └── ui/                  # shadcn — generado, se edita solo con criterio
├── styles.css               # Design tokens + capa base de Tailwind
├── router.tsx               # createRouter + RouterContext
└── start.ts                 # createStart: defaultSsr + request middleware
```

### Pantallas, y qué consulta de DBeaver reemplaza cada una

La premisa del repo dice que una pantalla que no reemplaza ninguna consulta no tiene por qué existir.
Esta tabla es esa premisa hecha checklist: si una fila nueva no puede llenar la columna derecha, la
pantalla no va todavía.

| Ruta | SSR | Reemplaza |
|---|---|---|
| `/dashboard` | — | **Ya no es una pantalla**: Inicio se sacó el 2026-10-06 (era una versión reducida de `/metricas`). Queda como redirect a `/metricas` por favoritos y por la URL post-login de Clerk. Lo que se perdió y no está en Métricas: la lista «Qué hay que arreglar» (solicitudes trabadas, partners invisibles / sin coordenadas / sin contacto) — la parte de solicitudes sigue en `/solicitudes` |
| `/metricas` | `'data-only'` | **Desde el 2026-11-10 es un layout de pestañas**: Resumen (`metricas.index.tsx`, lo de abajo) + cinco tableros de PostHog embebidos (Uso y retención, Activación, Pedidos · uso en la app, Diagnóstico, Demanda y monetización), uno por ruta, con la URL en variables del servidor `POSTHOG_EMBED_*` → `.claude/rules/metricas.md`, "Tableros de PostHog". 1º del menú (Inicio se sacó el 2026-10-06). Desde esa fecha la card de Usuarios muestra el TOTAL de personas (app + sólo WhatsApp + sólo web, de `ChannelPeople`) con el desglose debajo. Antes era `/graficos`. Seis bloques: (1) las 4 cards del pulso de Inicio, reusadas vía `PulseRow`; (2) **la consulta que nadie corría** — qué % de los usuarios reales usó cada función (seguro, multas, chat IA, VTV, escáner, mantenimiento…), una docena de `count(distinct user_id)` en una sola sentencia; (3) Crecimiento: el alta de `users`/`vehicles` período a período (agrupado en hora de Buenos Aires desde el 2026-09-23, no UTC) + **altas con vehículo en el mismo proceso** (`onboardingSeries`, corte de 10 min) + la distribución de autos por usuario; (4) **Pedidos** — cuatro series sobre `quote_requests` + `ops.quote_request_response` (recibidos, propuestas por pedido, tiempo hasta contactado/respondido, red vs afuera), mismo corte de duplicados que la card de Inicio; (5) desde el 2026-09-24, **dónde están radicados** los autos activos: AMBA (CABA + los 40 municipios de la Región Metropolitana) / resto de PBA / interior por provincia, leído de `vehicle_plate_lookups` (→ `.claude/rules/vehicle-location.md`). Desde el 2026-10-03 Crecimiento suma **Partners** (la planilla vieja como piso, no como barra) y **personas por canal** —app / WhatsApp / web, cada persona una vez, cruzando teléfono y email de los pedidos—. Desde el 2026-10-21 Crecimiento arranca con **Usuarios activos** por período (las ramas del feed de `/actividad` + el refresh del token push; no existe un registro de aperturas de la app). No confundir con el `/analytics` borrado el 2026-08-30 (renderizaba `RecordItem` placeholder). → `.claude/rules/metricas.md` |
| `/actividad` | `true` | **La consulta que no se corría porque no se puede**: qué está pasando en la app, ahora. Cada pantalla del panel mira UNA tabla, así que esto son quince `select … order by created_at desc limit 20` sueltos y un merge a ojo por timestamp. Es un `UNION ALL` de 16 ramas —todo lo que sólo existe porque una persona tocó la app: alta, vehículo, chat, escaneo, los 4 documentos, mantenimiento, plan, pedido, consulta de multas, consulta de patente, dispositivo, login, feedback— con quién, qué, sobre qué auto y con qué resultado. Desde el 2026-09-25 tampoco entran los chats sin mensajes ni los pedidos cerrados como duplicado (duplicados y pruebas del equipo). Lo automático NO entra (las notificaciones son `/notificaciones`; de las multas entra la consulta, no las 659 filas del proveedor). Ni una escritura. → `.claude/rules/activity-feed.md` |
| `/actividad/:tipo/:id` | `true` | El `select * from <tabla> where id = '…'` más los joins de usuario y vehículo, para los SEIS tipos que todavía no tienen pantalla dueña (mantenimiento, plan, las dos consultas, dispositivo, login). Los otros diez no pasan por acá: la fila los manda directo a `/chats/:id`, `/escaneres/sesiones/:id`, `/documentos/:tipo/:id`, `/leads/pedidos/:id`, `/feedback`, `/usuarios/:id` o, desde el 2026-09-28, `/vehiculos/:id`, que muestran mucho más. El destino es un `<Link>` tipado por tipo, y el `default` no compila si aparece un tipo sin destino |
| `/comercial` | — | Layout de 5 pestañas (Hoy · Contactos · Resumen · Altas · API Chasis). Redirige a `/comercial/hoy`. Desde el 2026-11-11 (migración 030) el embudo es Por contactar → Contactado → Interesado → Registrado → Primer pedido → Trabajo confirmado (+ Descartado con motivo); sin la 030 la sección dice que falta → `.claude/rules/partner-prospects.md` |
| `/comercial/resumen` | `true` | Desde el 2026-11-11: el «¿cómo venimos?» que se contaba a mano en la planilla — contactos por estado, verificados, altas del mes, objeciones más repetidas (por proveedor, no por charla), trabajos/mes que piden para pagar (el último dato de cada uno) y los seguimientos vencidos o de hoy, filtrable por frente, zona, rubro, responsable y fechas. El rango acota las charlas y las altas, no el estado |
| `/comercial/altas` | `true` | Desde el 2026-11-11: la liquidación de fin de mes — las altas en el marketplace de un mes por «Conseguido por», con la fecha guardada al vincular; y las posibles altas sin vincular por teléfono (proveedor o solicitud), que se vinculan con un click y nunca solas |
| `/comercial/api-chasis` | `true` | Desde el 2026-11-11 (migración 031): la planilla aparte de la venta de la API de datos vehiculares a agencias — `ops.chasis_agency`, su propio embudo (contactada → vio informe → propuesta → cliente, + descartada), resumen con clientes, referidos cargados en Chasis y consultas/mes del pipeline, y filtros por zona, estado y responsable. «Usa Carbufy: sí» descarta con ese motivo |
| `/comercial/api-chasis/:id` | `true` | La ficha de la agencia y su historial de charlas (append-only), el aviso de cliente sin referido cargado y «Crear contacto de proveedor» si tiene taller propio (frente Corredor Norte; si el teléfono ya es un contacto, lo linkea sin duplicar) |
| `/comercial/liquidaciones` | `true` | «Liquidaciones a comerciales». Desde el 2026-11-26 (migración 045): el premio por cada alta de un comercial («Alta por») cuando el taller tiene su primer trabajo confirmado; sólo quien tiene «Cobra premio» en Equipo (los fundadores no); monto en `PREMIO_POR_ALTA` (a definir); pendiente → pagado / anulado con motivo, CSV, y aparte las altas con suscripción (histórico). Antes (039): primera cuota o fee del primer trabajo → `.claude/rules/partner-fees.md` |
| `/comercial/equipo` | `true` | Desde el 2026-11-20 (migración 035): el catálogo de personas del equipo (`ops.team_member`: nombre, rol, activa, usuario del panel opcional). Es la lista de «Alta por» de las solicitudes y, con usuario vinculado, de «Conseguido por» en Contactos (opción A). Una persona no se borra: se desactiva → `.claude/rules/team-sourcing.md`. Desde el 2026-11-26 (045) suma «Cobra premio» por persona |
| `/comercial/hoy` | `true` | El "¿a quién tenía que llamar hoy?" que se contestaba recorriendo a ojo el tablero de Ruta 2: seguimientos vencidos (rojo) y del día (hora de Buenos Aires), de contactos abiertos, por fecha. Desde el 2026-10-29 |
| `/comercial/contactos/:id` | `true` | Desde el 2026-11-11: la ficha del contacto (frente, lo que se sabe del proveedor, los 4 checks de verificación, vínculo y fecha de alta) y el **historial de charlas** (`ops.partner_prospect_interaction`, append-only), que reemplaza la nota que se pisaba en cada llamado. «Registrar charla» está pensado para el celular |
| `/comercial/contactos` | `true` | El tablero suelto de Ruta 2, para TODOS los proveedores que contacta el equipo comercial (Toby, a veces Nicolás): `ops.partner_prospect` (migración 024). Tarjetas con autoguardado por campo (parche, no reemplazo), contadores, filtros por estado/origen/rubro/comercial, alta manual y CSV con duplicados por teléfono (índice único sobre `549`+10 dígitos), y vínculo al partner real al pasar a Registrado. Orígenes ampliables desde el panel; rubros = `service_categories`. «Interesado» es violeta: el design system no tiene azul |
| `/solicitudes` | `true` | Desde el 2026-11-20 suma **«Alta por»** (migración 035): quién del equipo trajo cada solicitud — columna con selector inline, filtro `applicationSourcer` (persona o «sin asignar»), «Es mío» y el progreso «X de Y sin asignar»; en la ficha, el selector junto al estado y el historial. No es `reviewed_by_id` ni `how_found` → `.claude/rules/team-sourcing.md`. Las consultas 1–6 del runbook `aprobar-partner-application.sql` (borrado del backend el 2026-09-15; ver `partner-approval.md`). La ficha de una solicitud (`/solicitudes/$applicationId`) además EDITA todos sus campos vía `ops.update_partner_application` (migración 010) — `status` sigue aparte. Desde el 2026-09-23 la vista de lectura también muestra el "otros" de rubros y de "cómo nos conoció" (antes sólo se veían adentro del formulario de edición), y el listado marca "declaró otros". **Desde el 2026-11-05 «Aprobar» va por HTTP** a `POST /admin/partner-applications/:id/approval` (backend 0149/0150: partner + rubros + ubicación + dueño); el panel sólo guarda antes lo editado (010) y relee el conteo de rubros. Sin ese backend desplegado, aprobar dice "endpoint no disponible" → `partner-approval.md` |
| `/partners` | — | Layout de 2 pestañas. Redirige a `/partners/listado`. → `.claude/rules/partners-coverage.md` |
| `/partners/listado` | `true` | El listado del directorio, con los rubros (categorías) y servicios de cada uno, ordenable y filtrable por esas columnas. Antes era `/partners`. Desde el 2026-10-03, vista «Mapa» (`partnerView`) con los mismos filtros — el mismo `PartnerMap` que los candidatos de un pedido |
| `/partners/cobertura` | `'data-only'` | **La consulta que nadie corría**: dónde hay pedidos y no hay partners cerca, por rubro. Desde el 2026-10-22 es un MAPA (partidos del AMBA + comunas de CABA, `public/geo/zonas_amba.geojson`) que cruza los pedidos reales con los partners: un pedido está cubierto con 3+ partners de su rubro a ≤ R km, y cada zona tiene prioridad (Salir ya · Reforzar · Demanda latente · Cubierta). Vista secundaria «Tabla por rubro» (zona × los 10 rubros del spec, `partners / pedidos`). Reemplazó a la matriz texto-de-zona × 16 categorías. **v1 sin endpoint propio**: el GPS se pide pedido por pedido desde el navegador; lo que falta está en `docs/pedido-backend-cobertura.md` → `.claude/rules/coverage-map.md` |
| `/partners/propuestas` | `'data-only'` | **«Proveedores» desde el 2026-11-26** (la URL quedó de cuando era «Propuestas»): sin planes ni tope — por proveedor, propuestas del mes, trabajos confirmados (total y del mes), primer trabajo gratis, paquete vigente y por cobrar, con filtros, «Cargar paquete» y CSV → `.claude/rules/partner-fees.md` |
| `/partners/paquetes` | `true` | Desde el 2026-11-26 (migración 044): los paquetes de trabajos que el proveedor paga por adelantado (carga manual, anular con motivo), con estado, saldo, vencimiento y el CSV para la caja; arriba, los que vencen en 15 días → `.claude/rules/partner-fees.md`, «Paquetes» |
| `/partners/liquidaciones` | `true` | Desde el 2026-11-25 (migración 038): la cuenta que nadie llevaba — cuánto nos debe cada proveedor por los trabajos confirmados (ARS 20.000 c/u, `~/lib/partner-fees-config`), la cola para atribuir el proveedor a los `hired` sin propuesta elegida (tabla parche `ops.partner_fee_attribution`), los que el cliente y el equipo contradicen (En disputa), el mensaje de cobro por WhatsApp y el registro avisado / cobrado / anulado con CSV → `.claude/rules/partner-fees.md` |
| `/partners/plan-gratis` | `true` | Desde el 2026-11-26 (migración 042): la lista de a quién ya se le avisó el cambio del plan gratis (primer trabajo gratis, desde el segundo `FEE_POR_TRABAJO` por trabajo) que se llevaba en un chat — proveedores con plan efectivo gratis (`effectivePlans`, misma regla que Propuestas), «X de Y avisados», tilde con canal + nota y destilde con historial append-only (`ops.partner_free_plan_notice` + `_log`, control de pisada `FREE_PLAN_NOTICE_CHANGED`), WhatsApp con el aviso precargado. La ficha del partner lo muestra de sólo lectura. No toca Liquidaciones → `.claude/rules/partner-free-plan-notice.md` |
| `/partners/sellos` | `true` | Real desde el 2026-12-16 (AUT-149, migración 0178 del backend): el `select` sobre `seal_codes` para saber qué códigos del sello «Equipado por Autodiagnóstico» quedan libres, y el `curl` a `POST /admin/seal-codes` para pedir una tanda. Resumen (libres, reservados, canjeados, consumidos, talleres con el sello), lista con filtro, búsqueda y CSV completo, y quién tiene el sello. **Escribe por HTTP** y sólo genera códigos: otorgar, quitar y anular no existen en el backend. La ficha del partner los muestra de sólo lectura → `.claude/rules/partner-seals.md` |
| `/partners/$partnerId` | — | La ficha: carga manual de rubros (consultas 7–8 del runbook) + editor de estado, coordenadas, contacto, perfil y links. Desde el 2026-11-11 también **modalidad** (en local / a domicilio / mixto / a distancia, `ops.set_partner_modality`) y **mensaje de WhatsApp** (en Contacto), migración 029 → `ops-write-actions.md`. Desde el 2026-09-23, al lado del editor de rubros hay una tarjeta de sólo lectura con lo que el taller declaró al registrarse (rubros, "otros", marcas, combustibles) y el link a su solicitud — "vino de la planilla" cuando no hay `applicationId` |
| `/leads` | — | Layout de pestañas de las líneas de captación. Redirige a `/leads/pedidos` (default desde el 2026-09-15; Talleres pasó a ser la última pestaña). → `.claude/rules/leads.md` |
| `/leads/talleres` | `true` | El `UPDATE leads SET status = …` que el propio backend designó en `lead-status.vo.ts` |
| `/leads/seguros` | `true` | El `select … from insurances where expiration_date < now() + interval '30 days'` que hoy nadie corre — la cola de pólizas por vencer para ofrecer alternativas |
| `/leads/multas` | `true` | El `select` que cruza `vehicle_fine_syncs` → `fines` → `vehicles` → `users`: qué autos tienen deuda de multas, cuánto, desde cuándo y de quién. Ordenable y filtrable por columna. `/usuarios` ya lo tiene por vehículo dentro de una ficha; esto es la vista transversal |
| `/leads/pedidos` | `true` | El `listar-pedidos-de-presupuesto-abiertos.sql` que el backend tenía en `scripts/sql/` y borró el 2026-09-15 (`… where status <> 'closed' order by created_at`, aunque el default de esta pantalla ordena `createdAt desc` desde el 2026-09-15) más los cerrados que nadie mira: los `QuoteRequest` (NO `Lead`) con estado, canal, contacto, cuenta, patente vs vehículo vinculado, tiempos a contacto/respuesta, resultado del operador y del usuario. **La fila de la lista no mueve estados**; la lista escribe sólo **cargar un pedido informal a mano** (`ops.create_quote_request`, migración 012, botón "Cargar pedido"). Desde el 2026-09-27 hay una segunda vista, **tablero** (`?quoteView=tablero`, `QuoteBoard`): una columna por estado, y arrastrar la tarjeta corre la MISMA transición que la ficha (SPs de la 011/016), siempre con un recuadro «¿Estás seguro?» Sí/No que pide ahí mismo la cantidad de propuestas o el motivo/resultado/nota del cierre. `quote_requests` no existía en producción al 2026-09-14 y existe desde el 2026-09-15; el guard (`quoteRequestsAvailability`) sigue protegiendo contra una base que todavía no migró. → `.claude/rules/leads.md`. Desde el 2026-09-25 el resumen y el listado NO cuentan los cerrados como `duplicate` — el equipo los usa también para descartar sus pedidos de prueba; el listado los trae con el chip "Incluir duplicados / prueba" |
| `/leads/pedidos/:id` | `true` | El `select * from quote_requests where id = '…'` de antes de llamar, con el recorrido ordenado por timestamp, las `internal_notes` como hilo (sello en hora de Buenos Aires) y el `raw_submission`. **Escribe**: marcar contactado / respondido, cerrar y agregar nota interna, por los SPs de `ops` de la migración 011 con el actor de la sesión (`cancelled_by_user` no se ofrece: es de la app). Sin tabla no hay botones, y cada escritura re-chequea la disponibilidad en el handler. Suma plantillas de mensajes completadas con los datos del pedido (`QuoteTemplates`, no escriben nada) y el link a WhatsApp. Desde el 2026-09-22 **también carga lo que contestó cada taller** (`QuoteResponses`, migración 015, tabla `ops.quote_request_response`): con precio, con precio cero («sin cargo») o sin precio, con la dirección y el teléfono del taller de afuera del directorio. Desde el 2026-10-26 **«Propuestas en la app»** (`QuoteProposals`): publica hasta 3 propuestas en la app de la persona, precargables desde esos presupuestos — **escribe por HTTP** al backend (cuarta pantalla que lo hace), con guard propio → `.claude/rules/quote-proposals.md`. **Desde el 2026-10-27 es el único lugar de carga** (también para pedidos de WhatsApp/web sin cuenta): la tarjeta de presupuestos de `ops` se sacó, el mensaje «Presupuestos» sale de las propuestas activas, y arriba de la ficha dice bien grande por qué canal entró y si tiene cuenta. Con eso la plantilla «Presupuestos» arma SOLA el mensaje de WhatsApp —numerado, con 📍📞🕘💵— y el botón lo manda con el texto ya editado. Desde el 2026-09-23 el `AL-xxxx` va en las CUATRO plantillas (guardrail en tiempo de módulo) y hay dos más para pedirle cotización a un TALLER (`cotizacion_red`, `cotizacion_nuevo`) — con menos dato que las de la persona (sin nombre, teléfono ni patente: es la deuda de Ley 25.326 que el backend marcó bloqueante), y un botón "Pedir cotización" por candidato en `PartnerCandidates` que abre WhatsApp con la plantilla «red» ya renderizada. Revisado el 2026-09-25: las plantillas dejaron de ser una constante fija — son versiones editables en `ops.quote_message_template_version` (migración 017, la semilla de código queda como default hasta la primera edición), con un editor en `QuoteTemplates` (título, audiencia, variables, vista previa, historial con "usar esta versión"). Los rubros pasaron de uno a VARIOS por pedido (`ops.set_quote_request_rubros`, migración 016, reemplaza a la 013), y `PartnerCandidates` ordena a los candidatos por cuántos rubros pedidos cubren. El cierre agrega la nota al hilo en la MISMA operación (`p_internal_note`), y las notas de auditoría/cierre/resultado/presupuesto sueltas se sacaron del formulario — sólo queda el hilo. Suma una tarjeta de sólo lectura del vehículo vinculado (VIN, motor con su fuente, km, DTCs del último escaneo, tareas). Desde el 2026-09-27 **«Editar datos»** (`QuoteRequestEditor`, migración 018): contacto, patente, vehículo ESCRITO (`quote_requests.vehicle_description` desde la migración 032 — columna 0160 del backend, que la usa en el despacho; antes `ops.quote_request_vehicle_text`, que queda sin uso), descripción y monto — desde el 2026-11-09 (migración 028) ya NO la ubicación: la corrige **«Corregir ubicación»** (`QuoteRequestLocationEditor`) por HTTP a `PUT /admin/quote-requests/:id/location` (séptima pantalla/acción por HTTP), su único camino de escritura. Al lado, el estado de la geocodificación del BACKEND (`geocoded_*`, 0140) con «Geocodificar» (PUT con el cuerpo idéntico) y sondeo; «Ubicar en el mapa» y el geocoder del panel se retiraron. Y «Cargar pedido» ya no exige patente. Desde el 2026-10-03 **fotos**: las que adjuntó la persona en la app (`quote_request_files`, vistas por `GET /admin/files/:id/url`) y las que el operador carga desde la ficha (subida directa + `ops.add_quote_request_file`, migración 020); el listado y el tablero dicen cuántas tiene cada pedido. Desde el 2026-11-04 **«Despacho por WhatsApp»** (`PartnerDispatch`, arriba de Propuestas): el backend le manda el pedido a hasta 3 talleres; borrador, aprobación y seguimiento por HTTP (sexta pantalla que lo hace) → `.claude/rules/partner-dispatch.md` |
| `/leads/pedidos/seguimiento` | `true` | Desde el 2026-11-25 (migración 041): la página aparte con la que se le escribía a cada persona con pedidos sin resultado (el prototipo con `localStorage`), ahora en el admin: agrupado por persona, mensaje según el caso, respuestas rápidas, «Marcar enviado» guardado para el equipo y «Cargar resultado» desde la tarjeta (declarar en nombre de la persona + atribución de Liquidaciones) → `~/lib/quote-followup` |
| `/leads/pedidos/resolucion` | `true` | Desde el 2026-11-25: la planilla de «¿cómo terminó cada pedido?» que se armaba abriendo ficha por ficha. Una fila por pedido (app/web/WhatsApp, con y sin cuenta): contacto, rubro/servicio (operador → IA), propuestas activas, **resultado según el cliente y según el equipo en dos columnas**, taller elegido, fecha del trabajo, quién informó, estado/motivo y nota. Filtros `res*`, una sola sentencia con guards por pieza, y el primer **export CSV** del panel (`;` + BOM). Sólo lectura → `.claude/rules/quote-proposals.md` |
| `/leads/pedidos/plan` | `true` | Desde el 2026-12-09 (migración 048): el plan diario de pedidos que llegaba por mail desde una tarea programada, armado como tareas con reglas fijas (`~/lib/daily-plan`): sin propuestas (los «sin red» en rojo arriba), con 1 o 2, y admin y limpieza. Estado de cada tarea por día en `ops.daily_plan_task`, para todo el equipo. Mismo corte que Seguimiento |
| `/leads/pedidos/contratados` | `true` | Desde el 2026-12-24: el histórico de los pedidos que terminaron en contratación, por proveedor (default) o en lista, con lo presupuestado, lo pagado y el estado del cobro. Mismos trabajos que Liquidaciones (`loadFeeFacts` + `classifyFeeJobs`); asigna el taller a los que no lo tienen; CSV → `.claude/rules/leads.md`, «Cambios del 2026-12-24» |
| `/leads/financiacion` | `true` | Desde el 2026-12-24: el `select * from inquiries where kind = 'financing'` que nadie corría (`FN-n`). CUIT y sexo sólo a pedido, por fila. Las de seguros (`SG-n`) van arriba en `/leads/seguros` |
| `/leads/contactos` | — | **Nada todavía.** Pestaña "próximamente": la excepción relevada el 2026-09-06 a "una pantalla que no reemplaza una consulta no va". Se decidió mostrarlas como plan visible. → `.claude/rules/leads.md` |
| `/usuarios` | `true` | El `select * from users where email ilike '%…%'` de cada reclamo de soporte, más las dos columnas que no están en él: cuántos vehículos tiene y cuándo fue su última señal de vida |
| `/usuarios/revisar` | `true` | Desde el 2026-11-26 (migración 043): el cruce que nadie corría entre cuentas y talleres — cuentas `user` sin membresía cuyo mail/teléfono coincide con un taller o una solicitud, y cuentas vinculadas con el rol viejo. «Marcar revisado» en `ops` (el backend no tiene camino para vincular desde el admin) → `.claude/rules/account-types.md` |
| `/usuarios/:id` | `true` | **La consulta que nadie corría**: los ~29 `select` sueltos que hacían falta para saber qué tiene un usuario. En la práctica se miraban dos y el resto no se auditaba nunca |
| `/vehiculos` | — | Layout de 2 pestañas (era de 3 hasta el 2026-09-17: Catálogo y "Flota" se fusionaron). Antes era `/catalogo`. Redirige a `/vehiculos/catalogo`. → `.claude/rules/vehicles.md` |
| `/vehiculos/catalogo` | `true` | Los 210 modelos del catálogo con su flota, unificados: nada previo (`vehicle_catalog_manuals` tenía CERO filas contra ~80 catálogos, y el `INSERT` que hacía falta era **imposible** a mano — `file_id` referencia una fila de `files` que sólo existe si el PDF se subió a DigitalOcean Spaces) más la consulta que nadie corría, "¿cuáles son los modelos más comunes de la flota, y cómo se comporta cada uno?" (usuarios, km promedio, con multas, deuda total, escaneados). Universo completo: incluye los 30 modelos —de 210, al 2026-09-17— sin un solo auto, que antes la vieja pestaña "Flota" escondía y que son un pendiente real, no un resto (`vehicles` apunta al spec, no al catálogo, así que un modelo sin variante no puede tener auto). Cada fila se despliega (desde el 2026-09-23) y muestra QUIÉN tiene ese modelo — el espejo del toggle de `/usuarios`, al click, no en el loader → `.claude/rules/vehicles.md` |
| `/vehiculos/catalogo/:id` | `true` | Ídem, más el `select` de variantes de powertrain por modelo. **Escribe por HTTP al backend hex, no por SQL** (la otra que lo hace es `/notificaciones`) |
| `/vehiculos/listado` | `true` | El padrón entero de autos, uno por fila, sin deduplicar por patente, con lo que cuelga de cada uno (VTV, seguro, multas, deuda, tareas, escaneos). Es `UserVehicleSummary` de `/usuarios` pero transversal y con dueño. Desde el 2026-09-24 suma **la radicación** (columna + filtros por región y provincia): el cruce `vehicles` → `vehicle_plate_lookups` por patente, con la localidad de PBA pasada a partido para saber si es AMBA — que nadie armaba. → `.claude/rules/vehicle-location.md`. Desde el 2026-09-28 **todas** las columnas ordenan (26) y casi todas filtran con el control de su tipo — multiselect de marca/modelo, rangos numéricos y de fecha, chips de estado —, con DTC activos e inactivos, avisos sin leer, cédula, último escaneo, minutos escaneados, km desde el borrado y última actividad del auto: lo que traía la rama `listado-vehiculos` (2026-09-04), portado sobre este listado. La patente abre la ficha. → `.claude/rules/vehicles.md` |
| `/vehiculos/:vehicleId` | `true` | **La consulta que nadie corría**: la docena de `select` sueltos por `vehicle_id` que hace falta para saber "¿qué tan sano está este auto?". Identidad, dueño, radicación, los tres documentos (con link a su OCR si pasaron por OCR), el censo de 27 relaciones (con guard de existencia por tabla), DTC activos vs inactivos leídos de `session_dtc_snapshots` (no de `diagnostic_dtcs`), escaneos, chats con mensajes, avisos con el estado derivado de `/notificaciones`, multas, deudas de patente y tareas (`MaintenanceTasks`). Nació en la rama `listado-vehiculos` y se portó el 2026-09-28. Ni una escritura. → `.claude/rules/vehicles.md` |
| `/escaneres` | — | Layout de 4 pestañas. Redirige a `/escaneres/compatibilidad`. → `.claude/rules/scanner-compatibility.md` · `.claude/rules/scan-sessions.md` · `.claude/rules/scan-detections.md` · `.claude/rules/scan-compare.md` |
| `/escaneres/compatibilidad` | `true` | **La consulta que no se corría porque no se te ocurre**: con qué versión de auto —`TOYOTA COROLLA XEI 1.8 M/T 2013`, no "un Corolla"— funcionó cada escáner y con cuáles no. Cruza `driving_sessions` → `vehicles` → `vehicle_catalog_specs` → `vehicle_catalogs`, y separa los intentos que trajeron datos de los que engancharon y no trajeron nada. Cada celda abre el historial de esas conexiones (usuario, firmware, protocolo, VIN detectado, DTCs, qué produjo). Lo que sí pasaba: contestar "¿le recomiendo este escáner a un Vento?" de memoria |
| `/escaneres/sesiones` | `true` | El `select * from driving_sessions order by started_at desc` que nadie corre, más los `select count(*)` sueltos por `session_id`: cada escaneo en una fila con usuario, fecha, duración, DTCs (cuántos y cuáles), anomalías (cuántas, cuáles y de qué severidad), distancia desde el borrado de fallas, VIN detectado, batería, firmware y métricas de manejo. Ordenable y filtrable por columna. Desde el 2026-09-25 la fila ENTERA abre la ficha, y la ficha muestra cada PID como gráfico de rango con etiqueta y unidad, los DTC con título, la historia del auto y el último mantenimiento previo → `.claude/rules/scan-sessions.md` |
| `/escaneres/detecciones` | `true` | **La consulta que nadie arma**: cada código DTC y cada tipo de anomalía en una fila, con cuántas sesiones lo vieron (y %), en cuántos vehículos únicos (y %), en cuántos modelos del catálogo, desde/hasta cuándo, y el título del DTC leído de `src/server/dtc-codes.json`. Unnestea `session_dtc_snapshots.codes` (universo: sesiones `completed`) y el jsonb `driving_telemetry_analysis.anomalies` (universo: + con datos) en un `UNION ALL`. Arriba, un bloque con los DTC detectados que faltan cargar en el JSON. Vista transversal de lo que `/escaneres/sesiones` muestra fila por fila |
| `/escaneres/comparar` | `'data-only'` | **La consulta que nadie arma**: abrir el `metrics` de N escaneos del mismo modelo y compararlos a ojo — "¿cuál es el LTFT normal de un Vento 2.5?". Elegís un modelo y cuán parecidos (exacto / misma versión cualquier año / mismo modelo), después autos, escaneos y PIDs (multiselect); un gráfico de RANGO por PID con el valor típico por escaneo y por auto, agrupable por auto, DTCs, mantenimiento previo, año, km, caja o combustible. Las curvas en el tiempo no: están en DigitalOcean y no se tocan (decidido el 2026-09-25). Excluye lecturas dudosas (valores físicamente imposibles) con el conteo a la vista → `.claude/rules/scan-compare.md` |
| `/chats` | `true` | El `select * from conversations c join conversation_messages m on m.conversation_id = c.id where c.user_id = '…'` que hoy sería la única forma de ver de qué habló un usuario con el asistente — con lo que ese select no contesta solo: si es de diagnóstico o general (deriva de `vehicle_id`), con qué modelo, y cuántos mensajes mandó cada lado. Desde el 2026-09-25 las conversaciones SIN mensajes no se listan nunca (125 de 228 eran ruido) |
| `/chats/:id` | `true` | El chat completo, en orden — hoy inexistente como pantalla, sólo reconstruible mensaje por mensaje en DBeaver |
| `/conocimiento` | `true` | **Desde el 2026-10-29 es un layout de pestañas**: la pantalla de siempre vive en `conocimiento.index.tsx` (la URL y el ítem del menú no cambiaron) y `conocimiento.cambios.tsx` es la cola de cambios normativos (contra mock). Reemplaza el `curl -F file=@guia.md … POST /knowledge-documents/markdown` con un token de Clerk copiado a mano, más el `select id, title, status, failure_reason from knowledge_documents` para saber si la ingesta terminó, y —desde la 0102 del backend— seguir `supersedes_document_id` a mano para saber qué versión usa HOY el asistente. Lista los documentos PÚBLICOS del RAG agrupados en cadenas de versiones (en uso · en curso/fallida · historial), con refresco automático mientras haya alguno `pending`. **Escribe por HTTP** (tercera pantalla que lo hace): "Subir documento" y "Subir nueva versión" (`supersedesDocumentId`), markdown ≤ 1 MB, sólo `relevance = global`. Retirar un documento sin reemplazo no tiene endpoint en el backend → `.claude/rules/knowledge-documents.md` |
| `/documentos` | `true` | Los `select * from insurances / registration_cards / driver_licenses / vehicle_inspections where user_id = '…'` sueltos que hoy hacen falta para auditar lo que el OCR extrajo de un documento, más el cruce contra `vehicles` (patente OCR vs patente real, VIN, marca) que nadie corre. **Read-only**: editar necesita un SP de `ops` con auditoría, y mostrar el archivo necesita un endpoint admin en el backend — las dos cosas son un paso aparte |
| `/documentos/:tipo/:id` | `true` | Todos los campos que el OCR extrajo de un documento, contrastados campo por campo contra el vehículo. Los `:tipo` son `seguro`/`cedula`/`registro`/`vtv` |
| `/notificaciones` | `true` | Layout de 3 pestañas (Historial · Envíos · Reglas). **NO redirige**: el índice ES el historial, porque `/usuarios/:id` y `/operacion` ya linkeaban a la raíz con search params. → `.claude/rules/notifications.md` |
| `/notificaciones` (Historial) | `true` | El `select * from notifications where user_id = '…'` que hoy es la única forma de ver de qué le avisamos a alguien y si le llegó — con lo que ese select no contesta solo: el estado de entrega leído de `status` + `delivery_status` juntos (`sin_token` reintenta para siempre, `rechazada` es terminal), y `atrasada` deducido del reloj con el MISMO umbral que el `stuck` de `/operacion`. Relevado el 2026-09-07: 35 de 72 filas estaban atrasadas. **Escribe**: "Nueva notificación" (`BroadcastComposer`) manda un push ad-hoc a usuarios elegidos — reemplaza el `curl` a `POST /notifications/broadcast` con ids pegados a mano. Va por HTTP al backend, no por SQL; `?notificationBroadcastId=` filtra las filas de un envío, y desde el 2026-09-25 `?notificationRuleId=` las que generó una regla de vencimiento (se llega desde `/notificaciones/reglas`). Desde el 2026-09-16 los destinatarios se pueden **armar por condición** (`AudienceBuilder`): reemplaza el `select u.id from users u where <condición>` de DBeaver y pegar uuid de a uno — lo que viaja es `{field, op, value}` de enums cerrados, nunca SQL, y resuelve a ids explícitos ANTES de enviar |
| `/notificaciones/envios` | `true` | **La consulta que nadie corría**: el `group by source_id` que agrupa las filas de un envío ad-hoc. Hasta el 2026-09-16 el resultado de un envío se veía UNA vez, en el compositor, y se perdía al recargar |
| `/notificaciones/envios/:id` | `true` | Un envío: quién lo recibió, en qué estado quedó cada fila, y **qué hizo cada persona después** — seis acciones (cargó auto, documento, escaneo, chat, dispositivo, mantenimiento) medidas contra el momento de SU notificación, con el denominador honesto ("de los que NO lo habían hecho"). Es correlación y lo dice. Sin tabla de campañas: no se puede saber con qué condición se eligió la audiencia, ni cuánto tardaron en leerla (`notifications` no tiene `read_at`) |
| `/notificaciones/reglas` | `true` | Dos secciones. **Recordatorios de vencimiento**: el `select * from notification_rules` + el `count(*) … group by rule_id` contra `notifications` que nadie corría — las 22 reglas del backend (seguro, VTV, licencia, mantenimiento × días/km antes) agrupadas por documento, con avisos generados, último envío y el texto real del último aviso. **Sólo lectura**: el texto vive en el código del backend, y pausar/agregar espera la respuesta del backend (si su seed reactiva reglas en cada deploy) → `.claude/plans/reglas-de-vencimiento.md`. **Envíos programados**: las reglas del panel (`ops.notification_schedule`, migración 014), con alta, edición, pausa y baja; nacen pausadas y todavía no hay motor que las dispare. → `.claude/rules/notifications.md` |
| `/notificaciones/reglas/:id` | `true` | La ficha de un envío programado (`ops.notification_schedule`): edición completa, pausar/reanudar, borrar si no corrió nunca |
| `/notificaciones/calendario` | `'data-only'` | Desde el 2026-12-09: cuántos avisos salen cada día del mes por regla (envíos programados con la audiencia de hoy y el tope por persona + recordatorios de vencimiento) y quién recibe más de N por día o por semana. Sólo lectura (`~/lib/notification-calendar`). Al crear o editar una regla, «¿Sube la superposición?» |
| `/notificaciones/sinfotomultas` | `'data-only'` | Desde el 2026-12-09 (migración 052): el segmento «cotizó en Sin Fotomultas y no contrató», del CSV del panel de socio (`SINFOTOMULTAS_SOCIO_CSV_URL`, sólo servidor) cruzado por patente; estado por persona en `ops.sinfotomultas_lead`. No manda nada todavía |
| `/notificaciones/csv` | `'data-only'` | Desde el 2026-12-14 (migración 055): push personalizadas en lote desde un CSV (`user_id` o email, título ≤ 25, cuerpo ≤ 90, objetivo opcional), con vista previa y validación; una fila por persona en `notification_dispatch_requests` vía `ops.enqueue_notification_batch` (el cron del backend las entrega). El mismo SP usa Sin Fotomultas («Enviar a los pendientes»). Sin token: CSV para Brevo. → `.claude/rules/notifications.md` |
| `/whatsapp` | `'data-only'` | La bandeja de WhatsApp (HTTP a `/admin/whatsapp/*`, ver `.claude/plans/whatsapp-inbox.md`). Desde el 2026-11-20 en dos pestañas, **Proveedores** y **Usuarios** (`whatsappLine`), y con un **botón flotante** en todas las pantallas (`WhatsAppDock`, oculto en `/whatsapp`) que abre la misma bandeja en un panel lateral. La línea de cada conversación es PROVISORIA (número de un proveedor → Proveedores) hasta que el backend la guarde → `docs/pedido-backend-whatsapp-lineas.md`. Desde el 2026-12-14 (AUT-170) el hilo **muestra los adjuntos** (foto, sticker, audio, video, documento, con URL firmada por `GET /admin/files/:fileId/url`) y **asigna una foto a un pedido** del mismo contacto, sólo si el backend marca el adjunto `assignable` → plan, sección «Adjuntos» |
| `/alianzas` | `'data-only'` | Desde el 2026-11-25: los accesos a los tableros de las alianzas (Sin Fotomultas, Chasis; lugar para Asistir24, La Esquina del Neumático y Moni). Reemplaza tener los links guardados en otro lado. Ninguna expone API: son accesos. El de Sin Fotomultas da acceso sin login y vive en `ALLIANCE_DASHBOARD_SINFOTOMULTAS_URL` (servidor) → `~/lib/alliance-dashboards` |
| `/feedback` | `true` | El `select * from feedback order by submitted_at desc` + el join a `users` que hoy nadie corre — antes el feedback sólo se veía como una fila de `/actividad` o un contador en la ficha del usuario. Mensaje COMPLETO, sin truncar; filtros por plataforma y versión de app (data-driven); contexto por fila (autos, última actividad, cuántos feedbacks mandó esa persona). **Escribe** por HTTP: "Responder" abre `BroadcastComposer` con ese usuario ya cargado como destinatario, mismo `POST /notifications/broadcast` que `/notificaciones`. → `.claude/rules/feedback.md` |
| `/operacion` | `'data-only'` | Los cuatro `group by status` de las colas asincrónicas, el `where status='failed'` de motivos, y `vehicle_plate_lookup_misses` — que hoy nadie consultaba |
| `/ai-costos` | `'data-only'` | Nada previo: el consumo de IA no se medía |
| `GET /api/metricas` | — | Lo mismo que `/dashboard` + `/operacion`, en JSON, para un cron de guardia |

## Decisiones tomadas

### 1. El panel habla con Postgres directo, usando stored procedures

**Decidido.** Se aparta a propósito de la regla de mobile ("los adaptadores nuevos apuntan al backend
hex por default"), y el motivo es concreto: **el trabajo del admin ES el SQL que ya existe.**
`approve_partner_application()`, la vista `v_partner_application_queue` y los runbooks que vivían en
`autolibre-backend-hex/scripts/sql/` —hoy SPs de `ops` o pantallas de este repo— no son un detalle de implementación que convenga esconder detrás
de REST — son la lógica. Re-expresarlos como endpoints agregaría un salto sin agregar una regla.

Lo que esto **no** habilita: meter decisiones de dominio en SQL. La condición que el backend le puso
a `approve_partner_application()` sigue vigente — *mueve estado y copia datos, no decide nada.*

El acceso vive en `src/server/db.ts` (pool de `pg`, server-only). Todo pasa por ahí.

### 2. Auth: Clerk web + rol desde Postgres — IMPLEMENTADO

Son **dos chequeos independientes** y confundirlos es el bug que `src/server/session.ts` existe para
prevenir:

- **Clerk** contesta *"¿es una identidad real y logueada?"*. Dueño de la sesión. No sabe de roles.
- **Postgres** contesta *"¿qué tiene permitido?"*. La fila de `users` trae `role`, y es la única
  autoridad sobre eso.

Una sesión válida de Clerk **no alcanza** para entrar al panel: todos los usuarios de la app tienen
una. La clave de lookup es el par `(auth_provider, external_auth_id)`, **nunca el email**.

Piezas: `clerkMiddleware()` en `src/start.ts` · `<ClerkProvider>` en `__root.tsx` · `<SignIn />` en
`/login` · guard de admin en `_authed.tsx` · `/sin-acceso` para el logueado-que-no-es-admin ·
`adminMiddleware` en `src/fn/middleware.ts` para el lado servidor.

> El guard de ruta modela lo que la UI ofrece. **Un server function es un endpoint HTTP público**:
> el chequeo de rol va también ahí, siempre.

### 3. Las métricas de operación viven en un schema propio: `ops`

**Decidido.** El panel es dueño del schema `ops` en la misma base: lo crea, lo migra y lo consulta.
El repo del backend no lo conoce.

El motivo es que son bounded contexts distintos con dueños distintos. `public` es el DOMINIO y lo
migra Drizzle desde el backend; los costos de IA, las tarifas y la cobertura de instrumentación son
**operación del panel** — nadie de la app los lee. Meterlos en `public` los pondría bajo las
migraciones de otro repo y haría del panel un bloqueante de las suyas.

Lo que esto **no** habilita:

- **Ninguna FK cruza a `public`.** UUID pelado y `LEFT JOIN` al leer. Una FK cruzada vuelve a atar
  los dos schemas justo en lo que se quiso desatar.
- **Ningún DDL en runtime.** Las funciones de `ops` son nuestras, pero viven versionadas en
  `migrations/`. Aplicar DDL a mano desde DBeaver recrea el problema que este repo existe para matar.
- **No resuelve la medición.** El panel puede leer, agregar y preciar sin tocar el backend. **Medir
  no**: los tokens los devuelve el proveedor en la respuesta de la llamada, y esa llamada la hace el
  backend. Al 2026-08-27, la generación de imágenes de catálogo (1030 filas) y el análisis de
  telemetría (129) no graban ningún dato de consumo, y eso no se arregla desde este repo.

→ `.claude/rules/ai-costs.md`

### 4. Los manuales de vehículos se cargan por HTTP contra el backend hex

**Decidido el 2026-09-04.** Es la excepción a la decisión 1 (*"el panel habla con Postgres directo"*)
y fue la primera (la segunda es la 4b, abajo). Dos motivos, y cualquiera de los dos alcanza:

1. **El PDF va a DigitalOcean Spaces, no a Postgres.** El panel no tiene ese adapter, ni las
   credenciales, ni el sniffing de magic bytes con el que el backend rechaza un `.zip` renombrado a
   `.pdf`. Ninguna cantidad de SQL sube un archivo a un bucket.
2. **El backend ya tiene el camino completo**, a diferencia de partners y leads: el bounded context
   `vehicle-management/vehicle-catalog-manual` existe entero, con `POST /vehicle-catalog-manuals`
   bajo `AdminGuard`.

El acceso vive en `src/server/backend.ts` (server-only, igual que `db.ts`). Autentica con el session
token de Clerk del admin logueado — misma instancia de Clerk que la app, sin JWT template.

> **Corregido el 2026-09-04, después de que fallara en producción.** El panel PROXEABA el PDF a
> `POST /files` y Vercel lo cortaba: sus Serverless Functions limitan el cuerpo de una request a
> **4.5MB**, y es de plataforma — no se configura. Un manual de 300 páginas no llegaba ni al
> backend, y subir el límite de 10MB del backend tampoco lo habría arreglado.
>
> **El archivo ya no pasa por ningún servidor nuestro.** Se implementó subida directa (presigned
> PUT) en los dos repos: el panel pide una URL firmada, el NAVEGADOR sube a DigitalOcean Spaces, y
> recién después el backend confirma el objeto —verificando sus magic bytes, que la subida directa
> saltearía— y crea la fila. Son cuatro llamadas y sólo el PDF queda fuera de Vercel.
>
> Requiere **CORS en el bucket de Spaces**, que es configuración de DigitalOcean y no está
> versionada en ningún repo. → `.claude/rules/vehicle-manuals.md`

Lo que esto **no** habilita:

- **Ninguna cuenta de servicio.** La request va con la identidad del admin real, así que
  `files.user_id` queda a su nombre. Es la única auditoría que hay de quién subió cada manual —
  mismo criterio que `p_actor_id` en los SP de `ops`.
- **Ningún `INSERT INTO vehicle_catalog_manuals` desde el panel.** Si aparece uno, está mal: sería
  una fila apuntando a un `file_id` que el panel no puede crear, o un manual sin PDF.
- **No resuelve la descarga entre admins.** `GET /files/:id/url` está acotado al DUEÑO del archivo,
  así que el admin que subió es el único que puede bajarlo. No se arregla desde este repo.

→ `.claude/rules/vehicle-manuals.md`

### 4b. Las notificaciones ad-hoc se mandan por HTTP contra el backend hex

**Decidido el 2026-09-14.** Segunda excepción a la decisión 1, con el mismo cliente
(`src/server/backend.ts`) y la misma identidad (el token de Clerk del admin). El grep da positivo:
`POST /notifications/broadcast` bajo `AdminGuard`. Y un SP de `ops` estaría mal, no sólo de más:
el backend filtra a quien silenció `announcement` y arma cada fila con `Notification.create()`.

Lo que esto **no** habilita: ningún `INSERT INTO notifications` desde el panel, y ningún
`broadcastId` generado en el servidor (es la clave de idempotencia; lo genera el cliente, una vez
por campaña). → `.claude/rules/notifications.md`

### 4c. Los documentos de conocimiento del RAG se suben por HTTP contra el backend hex

**Decidido el 2026-09-28.** Tercera excepción a la decisión 1, mismo cliente y misma identidad. El
grep da positivo: `POST /knowledge-documents/markdown` bajo `AdminGuard`. Un `INSERT` sería
imposible: el markdown va a Spaces, el backend valida UTF-8 y `rag:skip` antes de subir, y la
ingesta corre asincrónica del otro lado. La lectura (estado y cadena de versiones) sí es SQL.

A diferencia de los manuales, **el archivo SÍ pasa por el server function** (`FormData` como `data`
de un server fn POST): el backend corta en 1MB y el techo de 4.5MB de Vercel no llega a morder. Si
el backend sube su límite por encima de ~4MB, hay que pasar a subida directa.
→ `.claude/rules/knowledge-documents.md`

### 4d. Las propuestas que la persona ve en la app se escriben por HTTP

**Decidido el 2026-10-26.** Cuarta excepción a la decisión 1, mismo cliente y misma identidad.
Enviar, corregir, retirar y cerrar la búsqueda van a `/admin/quote-requests…` (`AdminGuard`); la
lectura es SQL con su propio guard (el 2026-10-26 producción tenía la tabla vieja sin 0120–0122; al
2026-11-02 ya las tiene, y el guard queda por las bases que no migraron). Ninguna
escritura SQL a `quote_request_proposals`: el backend manda el push, asigna los lugares y reescribe
`proposals_count`. → `.claude/rules/quote-proposals.md`

## ⚠ Riesgo abierto: admins `native` heredados

Relevado el 2026-08-26 sobre la base real:

| role | auth_provider | filas |
|---|---|---|
| user | native | 1891 |
| **admin** | **native** | **761** |
| user | clerk | 124 |
| **admin** | **clerk** | **2** |

El 28% de la base figuraba como admin, todos `native` (era pre-Clerk). Huele a default mal migrado,
no a decisión.

**Hoy no pueden entrar**: el lookup está acotado a `auth_provider = 'clerk'` y una fila native nunca
matchea una identidad de Clerk.

### Corregido el 2026-09-04 — el mecanismo que decía esta nota no existe

Esta sección decía *"el día que alguien migre una cuenta native a Clerk, hereda admin"*. **Eso está
mal**, y se relevó contra el schema y contra `autolibre-backend-hex`:

**1. Una persona tiene exactamente UNA identidad.** `public.users` tiene dos índices únicos:

```
idx_users_email_unique              UNIQUE (email)
idx_users_external_identity_unique  UNIQUE (auth_provider, external_auth_id)
```

Una fila = una persona = una identidad. No puede existir una fila `native` y otra `clerk` para el
mismo email. *(Ojo: se crearon con `CREATE UNIQUE INDEX`, así que **no aparecen en `pg_constraint`**
— hay que preguntarle a `pg_indexes`. Mirar sólo `pg_constraint` devuelve el falso negativo de
"`users` sólo tiene PK".)*

**2. Los dos caminos de provisioning del backend RECHAZAN la migración.** Ninguno toca jamás
`auth_provider`, `external_auth_id` ni `role`:

| Camino | Qué hace si el email ya es de una fila `native` |
|---|---|
| Webhook — `HandleIdentityWebhookHandler.provision()` | `logger.warn(...)` y **`return`**. Devuelve 2xx a propósito para que Clerk no reintente. Fila no creada. |
| Perezoso — `AuthenticateUserHandler.provision()` | `throw ApplicationException(CONFLICT)` → 409. Fila no creada. |

Y `sync()` / `syncEmailFromProvider()` sólo escriben email, nombre y teléfono.

**Conclusión: la herencia automática de admin no puede pasar.** El único camino que queda es un
`UPDATE` manual y deliberado sobre la fila existente — una sentencia, hecha a mano, a sabiendas.

### Lo que SÍ pasa, y nadie lo había escrito

El riesgo real es el opuesto y es de cara al usuario: **quien tenga una fila `native` heredada no
puede sacar cuenta de AutoLibre por Clerk.** Se registra en Clerk, el provisioning encuentra el email
tomado y no crea nada. Termina con sesión válida de Clerk y **sin usuario de AutoLibre** — o sea, sin
app. Por el webhook la evidencia es un `logger.warn` y nada más; por el camino perezoso, un 409 en la
primera request autenticada.

Eso hace que `/usuarios?onlyLegacyNative=true` valga más de lo que decía: **esa lista no es "posibles
admins heredados", es "los emails cuyo registro por Clerk va a fallar en silencio"**.

No lo "arregles" ampliando la query del lookup. El arreglo es una auditoría de datos del lado del
backend, y no es decisión de este repo.

### Revisado el 2026-08-30 — el censo era de DEV, y producción está limpia

**El censo de arriba nunca fue "sobre la base real": es de DEV.** Relevado de nuevo el 2026-08-30
contra los dos destinos, uno al lado del otro:

| role · auth_provider | DEV (`localhost:5435/autolibre_ai_hex`) | PROD (`…ondigitalocean.com:25060/autolibre`) |
|---|---|---|
| user · native | 2385 | 0 |
| **admin · native** | **876** | **0** |
| user · clerk | 135 | 2 |
| admin · clerk | 2 | 1 |
| **total** | **3398** | **3** |

Dos conclusiones, y son opuestas entre sí:

1. **En producción el riesgo NO existe.** Cero filas `native`, de cualquier rol. Producción arrancó
   sobre Clerk y nunca arrastró la herencia. Los 34 partners que hay vinieron del `legacy_sheet`.
2. **En DEV el riesgo creció**: de 761 a 876 admins `native` en cuatro días. Es data sembrada, no
   usuarios reales — pero es la data contra la que se prueba el panel, así que toda pantalla tiene
   que sobrevivir a 876 admins sin romperse ni mentir.

#### Cómo se distinguen los destinos

`POSTGRES_DATABASE_URL` en `.env` tiene cuatro candidatas y se elige descomentando una:

| Destino | Base | Qué es |
|---|---|---|
| `localhost:5435` (Docker) · desde nov-2026 `localhost:5432` | `autolibre_ai_hex` | **DEV.** Es acá donde se desarrolla y se prueban las migraciones de `ops`. **Al 2026-11-19 es la que usa el `.env`** (`current_user = postgres`). |
| `db-pgsql-nyc1-…ondigitalocean.com:25060` | `autolibre` | **PRODUCCIÓN, directo.** No se toca para explorar. |
| `db-pgsql-nyc1-…ondigitalocean.com:25061/autolibre-pool` | `autolibre` | **PRODUCCIÓN, por el pooler (pgBouncer).** Era la del `.env` hasta noviembre de 2026; antes de escribir, verificá el host. Ver la trampa de abajo. |
| `…neon.tech` | `neondb` | sin relevar |

> **⚠ Corregido el 2026-09-04, segunda pasada — no existe ninguna base local.**
>
> Una nota anterior del mismo día concluyó que el `.env` apuntaba a una CUARTA base:
> `autolibre` en `127.0.0.1`, local, con 72 usuarios. **Es falso, y lo que falló es el
> método, no el dato.**
>
> El `.env` apunta al **pooler** de DigitalOcean (`:25061/autolibre-pool`). Se disca a
> pgBouncer, y pgBouncer disca al Postgres real por el loopback **del host de DigitalOcean**.
> El servidor contesta `127.0.0.1` con toda razón: es su propio loopback, no el tuyo.
>
> La evidencia que lo cierra, toda de la misma consulta:
>
> | Señal | Valor | Qué prueba |
> |---|---|---|
> | `inet_server_port()` | **25060** | Discamos al 25061. El salto del pooler está a la vista. |
> | `inet_client_addr()` | `127.0.0.1` | El cliente TAMBIÉN es loopback: no somos nosotros, es pgBouncer. |
> | `current_user` | **`doadmin`** | El rol de DigitalOcean managed. Un Docker local no lo tiene. |
> | Puertos locales 5432–5435 y 6432 | **todos cerrados** | No hay ningún Postgres corriendo en esta máquina. |
>
> **Corolario, y reemplaza a la regla anterior: `inet_server_addr()` NO distingue local de
> remoto, y detrás de un pooler miente en la dirección más peligrosa** — dice `127.0.0.1`
> justo cuando estás parado sobre producción. Quien lea *"127.0.0.1, es local, puedo escribir
> tranquilo"* borra datos reales.
>
> **La verdad está en el host que discaste, no en lo que el servidor contesta sobre sí
> mismo.** El chequeo bueno es leer el host de `POSTGRES_DATABASE_URL`, y corroborarlo con
> `current_user`: `doadmin` es DigitalOcean, nunca desarrollo.
>
> Trampa adjunta, y es la que hizo verosímil el error: en la URL del pooler el nombre
> después de la barra es el **nombre del pool**, no el de la base. La URL dice
> `…/autolibre-pool` y `current_database()` dice `autolibre`. Las dos cadenas son
> distintas y las dos son correctas.

Reglas que salen de esto y no son negociables:

1. **Ningún número de este repo significa nada sin decir contra qué base se sacó.** El chequeo es
   **el host de `POSTGRES_DATABASE_URL`**, corroborado con `select current_database(), current_user`.
   **`inet_server_addr()` no sirve para esto** — detrás del pooler devuelve `127.0.0.1` para
   producción, que es el falso negativo más caro posible. `current_user = doadmin` es DigitalOcean;
   desarrollo nunca lo es.
2. **`ops.schema_migrations` es por base.** Aplicar en DEV no aplica en PROD. Una migración nueva se
   prueba en DEV y recién después se aplica en PROD, a mano y a sabiendas.
   **Y a PROD se migra por el puerto DIRECTO (`:25060`), nunca por el pooler.**
   `scripts/migrate.mjs:258` toma un `pg_advisory_lock`, que es **de sesión** — el propio código lo
   dice en la línea 362. pgBouncer en modo transacción reparte las sentencias de una sesión entre
   conexiones distintas, así que el lock se toma en una y el `unlock` puede caer en otra: queda un
   lock colgado y, peor, dos deploys simultáneos dejan de serializarse. Al 2026-09-04 las 7
   migraciones ya están aplicadas en producción y no hay pendientes — la próxima es la que hay que
   cuidar. **Al 2026-09-09 la 010 (`ops.update_partner_application`, editar solicitudes) está
   escrita y probada pero NO aplicada en producción**: `pnpm db:migrate` con la URL del puerto
   directo antes de que el editor de `/solicitudes/$applicationId` funcione en prod.
   **Al 2026-09-15 la 011 (transiciones de pedidos de presupuesto) está aplicada en DEV y NO
   verificada en producción**: la aplica el `vercel-build` del próximo deploy de `main`. Es la
   única 011: la de `origin/config-pedidos` (`advance_quote_request`) se descartó en el merge
   → `.claude/rules/ops-write-actions.md`. **La 012 (`ops.create_quote_request`, cargar pedidos
   a mano) vino de esa rama en el segundo merge y NO está aplicada en DEV**: `pnpm db:migrate`
   antes de probar "Cargar pedido".
   **Al 2026-09-27 la 018 (editar pedidos, patente opcional) está escrita y probada en una
   réplica local (PGlite), NO aplicada en ninguna base.** Cambia la firma de
   `ops.create_quote_request`: sin la 018, "Cargar pedido" falla con `QUOTE_EDIT_UNAVAILABLE`.
   La aplica el `vercel-build` del próximo deploy de `main`; en DEV, `pnpm db:migrate`.
   **Al 2026-10-03 la 020 (atar fotos a un pedido) está escrita y su suite NO corrida; no está
   aplicada en ninguna base.** Sin ella las fotos se ven y no se cargan. *(Al 2026-10-06 la 020
   figura aplicada en producción.)*
   **Al 2026-10-06 la 021 (coordenada geocodificada de un pedido con dirección tipeada) y la 022
   (presupuestos por ítems con opcionales) están escritas y sus suites dieron 19/19 cada una en
   una réplica PGlite del schema de `quote_requests` de producción — NO corridas en DEV ni
   aplicadas en ninguna base.** Las aplica el `vercel-build` del próximo deploy de `main`. Sin la
   021 los pedidos tipeados siguen sin pin; sin la 022 se cargan presupuestos sin desglose.
   **Desde el 2026-11-09 la 021 es sólo lectura**: geocodifica el backend (0140, `geocoded_*`) y
   el panel no tiene más geocoder; `ops.quote_request_geocode` queda como fallback transicional
   hasta el backfill de producción de los tipeados abiertos → `leads.md`, "Geocodificación".
   **Al 2026-10-29 la 024 (seguimiento comercial, `ops.partner_prospect`) dio 79/79 en una réplica
   PGlite — NO corrida en DEV ni aplicada en ninguna base.** La aplica el `vercel-build` del próximo
   deploy de `main`; sin ella `/comercial` muestra "falta aplicar la migración 024".
   **Al 2026-11-11 la 031 (API Chasis: agencias y sus charlas) dio 64/64 en una réplica PGlite — NO
   aplicada en ninguna base.** Sin ella `/comercial/api-chasis` dice "falta la 031" y Hoy no muestra
   agencias.
   **Al 2026-11-11 la 030 (Comercial: ficha completa, estados nuevos y charlas) dio 78/78 en una
   réplica PGlite — NO aplicada en ninguna base.** Sin ella `/comercial` dice "falta la 030"; al
   aplicarse mapea los estados viejos.
   **Al 2026-11-11 la 029 (modalidad y mensaje de WhatsApp del partner) dio 27/27 en una réplica
   PGlite — NO aplicada en ninguna base.** Sin ella la ficha muestra los dos campos de sólo lectura
   con el aviso; la aplica el `vercel-build` del próximo deploy de `main`.
   **Al 2026-11-19 la 033 (la audiencia en SQL: `ops.resolve_audience`, validación del catálogo en las
   reglas y `notification_schedule.activated_at`) dio 123/123 en una réplica PGlite (y la suite de la
   014 sigue en 60/60 con ella). Aplicada en DEV el 2026-11-19 (`autolibre_ai_hex`, `postgres`,
   `localhost:5432`, junto con 027–032), NO en producción.** La paridad TS ↔ SQL
   (`tmp/probe-audiencia-paridad.mjs`) dio 23/23 en la réplica y 23/23 contra DEV (~15.000 usuarios;
   en las audiencias de más de 500 compara el total y los primeros 500, que es lo que devuelve la
   vista previa).
   **Al 2026-11-19 la 034 (el motor de envíos programados: `ops.enqueue_due_notifications()`, que el
   cron del backend llama cada 15 min y que sólo encola en `public.notification_dispatch_requests`)
   dio 70/70 en una réplica PGlite (033 y 014 siguen en 123/123 y 60/60). Aplicada en DEV el
   2026-11-19, NO en producción.** Prueba de punta a punta en DEV dentro de `BEGIN … ROLLBACK`: una
   regla diaria encoló 3 filas `pending` (= audiencia ∩ dispositivo ∩ no interno), con el título
   recortado y `scheduled_at` = la ocurrencia, y el segundo tick no duplicó ni la corrida ni las
   filas. Necesita la tabla del backend: sin ella la llamada entera falla con
   `DISPATCH_TABLE_MISSING`. → `.claude/rules/notifications.md`, "El motor de envíos programados".
   **Al 2026-11-20 la 035 («Alta por» y el catálogo del equipo, `ops.team_member`) dio 42/42 en una
   réplica PGlite (`tmp/run-035.mjs`) — NO aplicada en ninguna base.** Sin ella no hay selector ni
   columna de «Alta por» y Equipo dice qué falta → `.claude/rules/team-sourcing.md`.
   **Al 2026-11-24 la 036 (para cuándo, repuestos, origen y el vehículo identificado de un pedido)
   dio 32/32 y la 037 («Formato de cada propuesta») 9/9 en réplicas PGlite — NO aplicadas en
   ninguna base.** Sin la 036 la ficha y «Cargar pedido» no guardan esos datos (y lo dicen); sin la
   037 el formato de cada propuesta usa la semilla y no se puede guardar → `.claude/rules/leads.md`
   (tarjetas T73NyHFN y bMtiAAQZ), `ops-write-actions.md`.
   **Al 2026-11-25 la 038 (liquidaciones a proveedores, 33/33), la 039 (comisiones de los comerciales,
   10/10), la 040 (objetivo de las notificaciones, 9/9) y la 041 (seguimiento de pedidos, 7/7) dieron
   verde en réplicas PGlite — NO aplicadas en ninguna base.** Sin ella `/partners/liquidaciones` dice qué falta → `.claude/rules/partner-fees.md`.
   **Al 2026-11-26 la 042 (aviso del cambio del plan gratis, `ops.partner_free_plan_notice`) dio 32/32 en
   una réplica PGlite (`tmp/run-042.mjs`) — NO aplicada en ninguna base.** Sin ella
   `/partners/plan-gratis` dice qué falta y no escribe → `.claude/rules/partner-free-plan-notice.md`.
   **Al 2026-12-01 la 046 (la campaña de un pedido, `ops.set_quote_request_campaign`: MERGE de
   `raw_submission.attribution.utm_campaign`, la clave que escribe la landing) dio 20/20 en una
   réplica PGlite (`tmp/run-046.mjs`, rojo sin la 046) — NO aplicada en ninguna base.** Es la única
   escritura del panel sobre `raw_submission`, acotada a esa clave (ver la cabecera de la 046). Sin
   ella «Campaña» no aparece en «Editar datos» y el alta a mano avisa que no la guardó; el bloque
   «Origen web · atribución» de la ficha se lee igual.
   **Al 2026-12-09 la 048 (plan del día, 13/13), la 049 (canjes de prueba del taller de cabecera, 8/8),
   la 050 (audiencia «Mantenimientos realizados», CREATE OR REPLACE de las dos funciones de la 033), la 051
   («fue y no gastó», 8/8) y la 052 (segmento Sin Fotomultas, 11/11) están escritas y probadas en réplicas
   PGlite (la 050 sin suite propia) — NO aplicadas en ninguna base.** Producción tiene hasta la 047.
   **Al 2026-12-14 la 053 (precio final y qué le hicieron, 16/16), la 054 (contacto directo, 15/15), la 055
   (push en lote personalizadas, 20/20) y la 056 (tope semanal global + tokens muertos, 25/25; la suite de la
   034 sigue 70/70 con ella) dieron verde en réplicas PGlite — NO aplicadas en ninguna base.** Producción
   tiene hasta la 052 (048–052 aplicadas el 2026-12-09). Detalle y cómo probar: `docs/resumen-14-12.md`.
   *(Al 2026-12-16 los objetos de la 053 a la 056 existen en producción.)*
   **Al 2026-12-16 la 057 (cierre de pedidos desde el conector MCP, `ops.mcp_close_quote_request`) dio 64/64
   en un Postgres 18 descartable con un rol sin superusuario — NO aplicada en ninguna base.** Es la única
   `SECURITY DEFINER` de `ops` y crea dos roles NOLOGIN → `ops-write-actions.md`, «Migración 057».
   **Corregido el 2026-11-02: en producción están aplicadas de la 001 a la 024**, todas
   (`ops.schema_migrations`, `doadmin`, puerto 25060). Todos los "NO aplicada" de arriba (010 a 024)
   quedaron viejos para producción; para DEV no se relevó. Lo mismo con
   **0120–0122 del backend**: `quote_request_proposal_sends` existe en producción y «Propuestas en la
   app» funciona ahí — lo que dice `.claude/rules/quote-proposals.md` del 2026-10-26 ("producción no
   las tiene") es de esa fecha.
3. **La tabla del censo nunca debió vivir en un `.md`.** El número ahora se calcula solo:
   `adoptionPulse()` en `src/server/ops.repo.ts` devuelve `legacyNativeAdmins` y la pantalla de
   Inicio lo muestra — contra la base a la que el panel esté conectado, sea cual sea. Regla general:
   **si un número de la base aparece en un `.md`, es porque todavía no tiene pantalla.**

## Decisión abierta

**Cerrada el 2026-11-03: `user_role` pasa de `'provider'` a `'partner'`** con la migración 0138 del
backend (`ALTER TYPE … RENAME VALUE`, sin recrear el tipo). `src/lib/types.ts`, `~/lib/users`,
`usuarios.index.tsx` y `~/lib/activity-feed` ya espejan `'partner'`, y **se despliegan JUNTO con la
0138**: `users.repo.ts` castea el filtro a `$n::user_role`, así que un espejo desfasado de la base
es un 22P02. Un enum de front que no coincide con la base renderiza filas en blanco.

> **En curso (backend, cambio SDD `partner-identity`)**: ser partner es una RELACIÓN usuario↔taller
> (`partner_members`, 0141 — `drizzle/0141_partner_members.sql`; `partner_claim_codes`, 0144 — `drizzle/0144_partner_claim_codes.sql`), no
> un rol. Activo = `revoked_at IS NULL` (sin status ni `updated_at`; re-alta = fila nueva);
> `member_role` enum `owner|staff`; `verified_via` enum ABIERTO (hoy `admin_code`, va a sumar
> `whatsapp_otp`); `revoked_by_id` puede ser NULL en una revocada (SET NULL si se borró el admin). Emitir códigos de reclamo y
> revocar miembros van por HTTP (`POST /admin/partners/:id/claim-codes`,
> `POST /admin/partner-members/:id/revoke`); la lectura de miembros y códigos, por SQL con guard de
> `to_regclass`. **No escribir un SP sobre `partner_members`.** No asumir nombres de columnas hasta
> tener el DDL commiteado. Estado de un código: derivado (canjeado / revocado / invalidado / vencido / pendiente), sin columna; el código en claro NO está en la base.

> **Pedido abierto al backend (2026-10-03)**: reglas de notificación editables (texto, plazos, alta) en un solo modelo, y `users.phone` para deduplicar canales → `docs/pedido-backend-2026-10-03.md`.

## Índice de rules (`.claude/rules/`)

| Rule | Cubre |
|---|---|
| `design-system.md` | Tokens, mapeo a shadcn, qué está prohibido, tipografía |
| `tanstack-start.md` | Modos de SSR, streaming, loaders, search params, borde server-only |
| `backend-contracts.md` | Bounded contexts, vocabulario, auth Clerk, dónde vive cada dato |
| `database.md` | Cómo consultar, 42 tablas, enums, las dos funciones de app |
| `partner-approval.md` | La primera pantalla real: el runbook de aprobación de partners y sus trampas |
| `partners-coverage.md` | La sección `/partners` en pestañas: el vocabulario de UI (`Rubro`=categoría), el listado ampliado, y el tablero de cobertura VIEJO, reemplazado el 2026-10-22 por el mapa (eje de zonas en crudo, el invariante 1 partner=1 zona que hace sumable `categoryTotals`, por qué `chasis-y-frenos` no es columna, huecos y punto único de falla) |
| `partner-prospects.md` | Seguimiento comercial (`/comercial`): por qué una tabla de `ops` y no `partner_applications`, la edición como PARCHE por el autoguardado, el teléfono normalizado en SQL con espejo en TS (y el índice único de duplicados), rubros del catálogo, Interesado en violeta, la vista Hoy en hora de Buenos Aires, el vínculo al partner, el CSV, y cómo se probó en PGlite |
| `coverage-map.md` | El mapa de cobertura AMBA (`/partners/cobertura`): la v1 sin endpoint (GPS pedido por pedido desde el navegador, y lo que cuesta), por qué los 10 rubros salen del NOMBRE del servicio y no de las 16 categorías, las reglas copiadas del spec que se apartan del resto del repo (rubro por palabras, centros de localidad en vez del geocode de la 021, los 4 partners ubicados por texto, distancia equirectangular), «Demanda latente» sin usuarios, el geojson estático, y el probe que cuadra contra la sección 6 del spec |
| `ai-costs.md` | El schema `ops`: migraciones, costo NULL vs 0, precios con vigencia, qué NO se mide |
| `ops-metrics.md` | Métricas de operación: dueño del SQL, `failed` vs `stuck`, el predicado de "interno" |
| `activity-feed.md` | El feed `/actividad`: el corte "lo que hizo una persona" (y por qué quedan afuera las notificaciones, las multas del proveedor, la VTV consultada y las aceptaciones legales), el alias obligatorio en las 16 ramas del `UNION ALL`, el filtro de tipo que PODA en vez de filtrar, por qué NO hay `limit` por rama (con `q` afuera daría un resultado incorrecto), `age_minutes` calculado por Postgres para no romper la hidratación, el `<Link>` tipado cuyo `default` no compila si falta un destino, el id de `consulta_multas` que es el del vehículo, y la diferencia con `~/lib/activity` (las señales de churn) |
| `metricas.md` | La pantalla `/metricas` (antes `/graficos`): `PulseRow` compartido con Inicio, la tabla de adopción por función (una sola sentencia, "usuario real" reusado de `INTERNAL_PREDICATE`, VTV filtra `file_id IS NOT NULL`, orden fijo por % sin `SortHeader`), que Crecimiento agrupa en hora de Buenos Aires (a diferencia del resto del panel), las altas con vehículo en el mismo proceso (`onboardingSeries`, corte de 10 min), la sección Pedidos (`quoteRequestSeries`, el guard de dos niveles, por qué 2b/2d salen de `ops.quote_request_response` y no de `proposals_count`, y por qué "tiempo hasta respondido" es aproximado), y que no hay ninguna escritura |
| `ops-write-actions.md` | Los SP de `ops` que escriben `public`: por qué se permiten, los 8 guardrails, las dos minas, los dos SP que se decidió NO escribir, y la 011 (pedidos de presupuesto: la auditoría sin la ubicación exacta y los parámetros `text` porque la tabla no existe en producción; con botones en `/leads/pedidos/:id` e integración por `PREPARE` sin tipos). Suma la **015** (lo que contestó cada taller: por qué es una tabla de `ops` AUNQUE el backend tenga `quote_request_proposals` —no admite precio nulo ni el contacto de un taller de afuera, que son la mitad de los casos— y el `INSERT … SELECT` del backfill para el día que sí; el guardrail 8 invertido porque en `ops` no hay trigger; el precio con TRES estados y el CHECK en `>= 0`; el helper único compartido por alta y edición; el reorden con la lista completa y una sola entrada de log). Suma la **016** (rubros múltiples — `ops.quote_request_rubro` se DROPEA y recrea con PK compuesta, `set_quote_request_rubro` singular se retira por `set_quote_request_rubros`; y `p_internal_note` atómico con el cierre, DROP + CREATE otra vez la trampa de la 009) y la **017** (plantillas de mensaje versionadas, append-only, `before` con contenido real por primera vez en vez de `NULL`, `archived` con SP listo y sin botón todavía). Suma la **057** (cerrar pedidos desde el conector MCP: la única excepción a `SECURITY INVOKER` y sus seis condiciones, y el jsonb de estado y los códigos de error como contrato con `autolibre-mcp`) |
| `account-types.md` | Tipo de cuenta (Usuario / Partner / Partner + dueño / Admin): partner = membresía activa en `partner_members`, nunca `users.role`; «usuario real» = no interno Y Usuario o Partner + dueño (`realUserPredicate`), por dónde pasa cada conteo, y la cola `/usuarios/revisar` (043) |
| `users.md` | El expediente del usuario: por qué el censo es de 29 relaciones y no de 42, por qué el cero SE MUESTRA acá y se esconde en Inicio, y las dos escrituras que se decidió no hacer |
| `vehicles.md` | La sección Vehículos (antes `/catalogo`): las 2 pestañas (Catálogo y Flota se fusionaron el 2026-09-17), por qué el listado NO deduplica, por qué Catálogo agrupa por modelo y no por spec, el universo superconjunto (210 modelos, incluidos los 30 sin auto), el color de "Manuales" por dos columnas, los predicados compartidos con `fines.repo`/`users.repo`/`scanners.repo`, y `vehicle_tax_debts` vacía en producción. Desde el 2026-09-28 también el listado con todas las columnas ordenables y filtrables, y la ficha `/vehiculos/:vehicleId`: qué se portó de la rama `listado-vehiculos` y qué se corrigió al portarlo (DTC desde los snapshots, documentos por fecha y no por `status`, search params calificados, chats sin vacíos, censo con guard) |
| `vehicle-manuals.md` | Manuales de vehículos: por qué el manual cuelga del CATÁLOGO y no del spec, la subida directa a Spaces en cuatro llamadas (y por qué proxear el archivo era el error), el token de Clerk contra el backend, y las cuatro trampas (descarga acotada al dueño, el límite de plataforma que sólo aparece en producción, el doble salto `vehicles`→`specs`→`catalogs`, y la ausencia de UNIQUE) |
| `knowledge-documents.md` | Conocimiento (`/conocimiento`): los documentos PÚBLICOS del RAG. Lee por SQL y escribe por HTTP (`POST /knowledge-documents/markdown`); por qué acá el archivo SÍ se proxea (`FormData` como input de un server fn, 1MB del backend contra 4.5MB de Vercel); la cadena de versiones de la 0102 (varios sucesores `failed`, a lo sumo uno no fallido, `superseded_by` derivado con subconsulta escalar, `groupKnowledgeChains` puro con `current`/`inFlight`/`history`); cuándo NO se ofrece "nueva versión" (sin `current`, o con un sucesor `pending`); el sondeo cada 5 s que se apaga solo; `<!-- rag:skip -->`; el modo `detailed` de `backendError` (opt-in para no romper el `BACKEND_ERROR:404` de los manuales); y que retirar un documento sin reemplazo no tiene endpoint |
| `chats.md` | Chats de IA: por qué `type` y `title` no son columnas y cómo se derivan, por qué el modelo es texto libre y no un enum, por qué `q` va en el `where` de afuera, y las tres patas `LEFT` del join al vehículo |
| `feedback.md` | Feedback: por qué salió de `ACTIVITY_DETAIL_KINDS` y adónde linkea ahora, por qué no hay ventana por default, los search params calificados, y el botón "Responder" con `BroadcastComposer` (`presetRecipient`/`trigger`) |
| `documents.md` | Documentos OCR (`/documentos`): el predicado "es OCR" (`file_id IS NOT NULL`, + `source='manual'` para VTV), por qué el filtro de tipo se llama `kind` y no `type`, `mismatch` vs `missing` como flags separados, y por qué la pantalla es read-only y sin preview del archivo |
| `leads.md` | Las pestañas de `/leads`: por qué "sección" acá es vista de producto y no el `Lead` del backend, qué pestaña tiene datos y por qué las otras dos son "próximamente", por qué Contactos no se puede arrancar desde este repo, las trampas de Seguros (días del vencimiento y no de `status`, `JOIN` y no `LEFT`, aseguradora cruda, PDF no descargable) y las de Multas (grano = vehículo consultado, `$0` ≠ null, predicado `pending` compartido con `users.repo`, `ORDER BY` desde `Record` cerrado, "desactualizada" como lectura del reloj) y las de Pedidos (`QuoteRequest` ≠ `Lead`, una sola tabla sin presupuestos por taller, el guard de disponibilidad porque `quote_requests` no existe en producción, `outcome` vs `user_outcome` y `NULL` ≠ `no_response`, `closed` incluye cancelaciones del usuario, notas en hora de Buenos Aires, vehículo vinculado de otra cuenta, deuda de Ley 25.326, y las transiciones del operador como SPs de `ops` de la 011 con botones en la ficha: guard también antes de cada escritura, `p_note` de auditoría ≠ nota interna, nota de un solo renglón, error en el componente que no se desmonta) y los **presupuestos** (la premisa "no hay presupuestos por taller" quedó vieja el 2026-09-22 y está corregida ahí, DOS veces: existen, y NO van en la tabla del backend; el precio tiene tres estados —sin precio, sin cargo, con precio—, el taller es partner O nombre libre con su contacto, el orden es editorial y no por precio, una vigencia vencida no entra en el mensaje, `proposals_count` es otro número y no se sincroniza, y el PDF queda afuera). Suma el **mensaje de WhatsApp** armado desde esas filas, con las cuatro decisiones que salieron de un mensaje real del operador |
| `quote-proposals.md` | «Propuestas en la app» (tarjeta de `/leads/pedidos/:id`): lee por SQL con guard propio (la tabla vieja existe en producción sin 0120–0122), escribe por HTTP (enviar/corregir/retirar/cerrar búsqueda), la sentinela `QUOTE_PROPOSAL_ERROR` con `proposalIndex` 0-based, `sendId`/`closureId` generados por el cliente, los dos escritores de `proposals_count`, cerrar búsqueda ≠ cerrar pedido, nunca SQL a `quote_request_proposals`, y el orden de deploy (la 0120 falla con filas) |
| `partner-dispatch.md` | Despacho por WhatsApp (tarjeta de `/leads/pedidos/:id`, 0142 del backend): lee y escribe por HTTP (borrador, aprobar, seguimiento), el único SQL es el guard de `partner_outreach`; el modo `{ dispatch: true }` de `backendError` que lee el `code` ANTES del 403 para que `FEATURE_DISABLED` (kill switch, apagado por default) se vea neutro; `dispatchId` del cliente; `needs_info` (no `not_ready`); radio 5 km; sin sondeo porque el backend todavía no recibe respuestas; `PartnerCandidates` se mantiene a propósito |
| `partner-fees.md` | Liquidaciones a proveedores (038): la regla en un archivo de config, disputa vs sin atribuir vs liquidable, la atribución parche y por qué, el monto congelado al avisar/cobrar, el fee del comercial (primer trabajo del taller) y lo que se aproxima |
| `team-sourcing.md` | «Alta por» (035): el catálogo `ops.team_member` (sin depender de una cuenta del panel), la asignación vigente + historial append-only, el control de pisada `SOURCER_CHANGED` (para que «Es mío» no pise), inactiva no se asigna pero se sigue viendo, el conteo por fecha de la SOLICITUD, y la opción A de Comercial (`owner_id` sigue siendo un `users.id`) |
| `partner-free-plan-notice.md` | Aviso del cambio del plan gratis (042): vigente + historial append-only en `ops`, control de pisada `FREE_PLAN_NOTICE_CHANGED`, mismo estado = no-op (corregir = destildar y volver a tildar), plan gratis = `effectivePlans` (no se reimplementa), universo activos (+ pausados a pedido), el mensaje con el monto de `partner-fees-config`, y que NO toca Liquidaciones |
| `partner-members.md` | La tarjeta «Miembros» de `/partners/$partnerId` (`partner_members`, 0141 del backend): lee por SQL con guard (`to_regclass` + columnas), revoca SÓLO por HTTP (`POST /admin/partner-members/:id/revoke`, 204 idempotente, se relee con `router.invalidate()`), chequeo de que el miembro sea de ese partner antes del fetch, activo = `revoked_at IS NULL`, `verified_via` enum abierto (crudo si no hay etiqueta), `revoked_by_id` puede ser NULL. Desde el 2026-11-03 también los **códigos para reclamar** (`partner_claim_codes`, 0144, guard propio): estado derivado en Postgres, `code_hash` nunca se lee, emitir por HTTP decidido ANTES de llamar (archivado / dueño activo), 409 `CONFLICT` compartido, el código como secreto al portador que se muestra una sola vez |
| `partner-reviews.md` | Reseñas de proveedores y calificaciones de clientes: la única definición del promedio (la de la app), sin reseñas = «—», y que no hay moderación desde el panel |
| `partner-seals.md` | Sellos (`/partners/sellos` y la tarjeta de la ficha, 0178 del backend): lee por SQL con guard, genera códigos SÓLO por HTTP; el estado derivado en SQL (canjeado → consumido si la solicitud se descartó → reservado → libre), el origen (registro vs perfil) y por qué un canje sin usuario no es «usuario borrado», la tanda no idempotente con resultado incierto por default, los códigos al portador que sí se pueden volver a ver, y el CSV por tandas |
| `notifications.md` | Notificaciones: por qué `status` y `delivery_status` son dos ejes y cómo se combinan en un estado derivado, `sin_token` vs `rechazada` (reintenta para siempre vs terminal), el umbral de `atrasada` compartido con `ops.repo.ts`, por qué los search params van calificados (`notificationType`/`notificationState`/`notificationBroadcastId`), y la única escritura: el envío ad-hoc por HTTP a `POST /notifications/broadcast` (idempotencia por `broadcastId`, 204 sin cuenta, un id malo tira el lote). Suma las **audiencias por condición** (catálogo cerrado en vez de SQL libre, Y sin O, `null` no matchea, resolución a ids explícitos, el corte estable de 500 con `count(*) over ()`) y los **envíos** (un envío es un `group by source_id`, `DERIVED_STATE` exportado, las seis acciones de "qué pasó después" con el denominador "no lo había hecho antes", y las dos cosas que NO se pueden medir: la audiencia usada y el `read_at` que no existe) |
| `scanner-compatibility.md` | La matriz `/escaneres/compatibilidad`: las tres cosas que una celda puede decir (vacía ≠ `0/N` ≠ `K/N`), `noData` como deducción nuestra sobre `total_readings`, el grano = catálogo y no spec, el `GROUPING SETS` para `count(distinct)`, el pivot en JS, y `MIN_VEHICLES_FOR_CONFIDENCE` |
| `scan-sessions.md` | La lista `/escaneres/sesiones`: el corte de estado que se IMPORTA de `scanners.repo.ts` en vez de recopiarse, `scanState` calificado por dominio, anomalías leídas de un jsonb compactadas a `{type,severity,pid}` + `bySeverity` del summary, DTCs de `session_dtc_snapshots.codes`, `battery_volts` parseado sólo para ordenar, y por qué no hay escrituras ni detalle por sesión |
| `vehicle-location.md` | La radicación de vehículos: de dónde sale (`vehicle_plate_lookups`, domicilio del TITULAR, no del usuario), AMBA = los 40 municipios (decisión de producto del 2026-09-24, una sola constante), el clasificador de tres niveles (provincia normalizada, localidad → partido con el dataset de Georef, región), la regla de ambigüedad (nunca elegir partido por orden), los alias, "SQL agrupa por el crudo, JS clasifica" con la tabla inyectada por `unnest` (`locationJoin`), dónde se ve, los cuadres, y la trampa de los escapes `\uXXXX` que la herramienta decodifica |
| `scan-detections.md` | La tabla `/escaneres/detecciones`: fila = código DTC o tipo de anomalía; el `UNION ALL` de dos ramas con el CTE `scan_sessions`; **los DOS universos distintos** (DTC sobre sesiones `completed`, anomalía sobre las que trajeron datos — con el corte único P0171/P0170 desaparecían); el título del DTC desde `src/server/dtc-codes.json` server-only (`diagnostic_dtcs.standard_description` está 100% NULL) y el bloque de códigos sin cargar calculado sin los filtros; `sesiones` vs `disparos` para una anomalía multi-PID; severidad como `array_agg` + rank; search params calificados (`detectionKind`/`detectionSeverity`/`detectionFamily`); y por qué no hay escrituras ni detalle por fila |
| `scan-compare.md` | El comparador `/escaneres/comparar`: qué dato hay (el resumen por PID, no las curvas — DigitalOcean fuera), los tres niveles de "similar" sin adivinar cilindrada, el universo (JOIN al análisis y al catálogo), la selección en el cliente sobre un snapshot, el valor típico por escaneo Y por auto con el piso de `MIN_VEHICLES_FOR_CONFIDENCE`, por qué se AGRUPA en vez de pintar (no hay paleta categórica que pase), las lecturas dudosas de `~/lib/scan-pids`, y `PidRangeChart` compartido con la ficha |

## Cómo mantener esto vivo

- **Un bug o gotcha confirmado** → va a la rule cuyo alcance cubre los archivos donde muerde.
  Incluí el síntoma, el arreglo equivocado que probaste y por qué falló: los intentos fallidos son
  la parte valiosa.
- **Una ley nueva que aplica a todo** → a la lista de reglas duras de acá arriba.
- Lo que **no** va: cualquier cosa ya visible en el código, y cualquier cosa que solo importó para
  una tarea. Si una regla no se puede escribir como *"la próxima vez hacé X en vez de Y"*, todavía
  no es una regla.
