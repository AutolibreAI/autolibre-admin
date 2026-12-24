# Notificaciones (`/notificaciones`, `/notificaciones/envios`)

Alcance: `src/lib/notifications.ts`, `src/server/notifications.repo.ts`,
`src/fn/notifications.ts`, `src/routes/_authed/notificaciones.index.tsx`,
`src/components/BroadcastComposer.tsx`, `broadcastNotification` y
`getBroadcastStatus` en `src/server/backend.ts`, y el link en el bloque `Notifications` de
`src/routes/_authed/usuarios.$userId.tsx`.

Desde el 2026-09-16 suma dos capacidades, cada una con su sección al final de
este archivo: **armar la audiencia por condición** (`src/lib/audience.ts`,
`src/server/audience.repo.ts`, `src/components/AudienceBuilder.tsx`) y **ver los
envíos ya hechos con lo que pasó después** (`src/lib/campaigns.ts`,
`src/server/campaigns.repo.ts`, el layout `notificaciones.tsx` y las dos rutas de
`notificaciones.envios.*`).

## Qué consulta reemplaza

El `select * from notifications where user_id = '…'` — hoy la única forma de ver
de qué le avisamos a una persona y si le llegó. El censo de `/usuarios/:id`
cuenta esa relación pero no la muestra; `/operacion` la agrega en cuatro números
(`ok` / `failed` / `stuck` / `retrying`) y manda acá para el detalle. Esta
pantalla es la fila.

Es listado solo, **sin detalle por notificación**: una notificación no tiene
subcolección (a diferencia de un chat con sus mensajes), así que una ruta
`/notificaciones/:id` no reemplazaría ninguna consulta nueva. Si algún día hace
falta ver `provider_message_ids` o `receipts_checked_at` crudos, ahí sí.

## `status` y `delivery_status` son DOS ejes — leer uno sin el otro miente

`notifications.status` es `pending | sent | read` (el ciclo de vida de la fila).
`notifications.delivery_status` es `null | sent | failed | no_token` (qué dijo el
proveedor push). La pantalla los combina en un estado derivado —
`NOTIFICATION_STATES` en `~/lib/notifications` — y **el orden de los `WHEN` del
`CASE` importa**: `read` gana, después las marcas del proveedor, y al final el
reloj.

| Estado derivado | `status` | `delivery_status` | Qué significa |
|---|---|---|---|
| `leida` | `read` | — | La persona la abrió. |
| `entregada` | `sent` | `sent` | Aceptada por el proveedor. |
| `rechazada` | `sent` | `failed` | El proveedor la aceptó y **un receipt la rechazó después** (`receipts_checked_at`). `status` ya quedó en `sent`: es TERMINAL, no se reintenta. |
| `sin_token` | `pending` | `no_token` | Se intentó, la persona no tiene dispositivo. `notification-delivery.cron` NO toca `status`, así que **se reintenta cada minuto para siempre**. |
| `atrasada` | `pending` | `null` | Nunca se intentó y el `scheduled_at` venció hace más de 30 min. **Deducción nuestra, no un estado del dominio.** |
| `programada` | `pending` | `null` | Nunca se intentó, todavía en ventana. |
| `enviada` | `sent` | `null` | Se mandó, sin confirmación de entrega. No aparece en prod hoy; la red por si aparece. |
| `desconocida` | cualquier otro | | La combinación que el `CASE` no cubre. Se ve, no se esconde. |

**`sin_token` y `rechazada` se ven parecido y son opuestos**: uno reintenta para
siempre, el otro no reintenta nunca. Es la misma distinción que `stuck` vs
`retrying` en `.claude/rules/ops-metrics.md`, y confundirlas manda a "arreglar"
lo que el backend ya está reintentando solo.

## `atrasada` es deducción del reloj — y el umbral vive en UN lugar

`NOTIFICATION_DELAYED_AFTER_MIN = 30` en `~/lib/notifications.ts`. 30 min porque
`notification-delivery.cron` corre cada minuto: media hora sin un solo intento
no es lentitud, es el cron caído.

**`src/server/ops.repo.ts` IMPORTA esa constante** para el `stuck` de la cola de
notificaciones de `/operacion`. No están duplicadas a propósito: las dos
pantallas tienen que decir lo mismo sobre la misma notificación. Si alguien
vuelve a poner un `30` literal en `ops.repo.ts`, es un bug esperando a divergir
— misma familia que `INTERNAL_PREDICATE` entre `ops.repo.ts` y `v_ai_usage`.

Que sea derivada no es licencia para presentarla como dato del dominio: la UI la
pinta ámbar, no roja (el cron la va a reintentar; algo hay que mirar pero no
está perdida), igual que `stuck` en `/operacion` y `noData` en `/escaneres`.

> **Relevado el 2026-09-07 contra producción: 35 de 72 notificaciones estaban
> `atrasada`** — pendientes, `scheduled_at` vencido hace 1 a 7 días, sin un solo
> intento de entrega. No es un caso de borde inventado para la tabla: es el
> estado real de más de la mitad de la base, y `/operacion` ya lo estaba
> contando como `stuck`. La pantalla lo hace visible fila por fila.

## Los search params se llaman `notificationType`, `notificationState` y `notificationBroadcastId`

No es cosmética: **las dos colisiones que estos nombres esquivan ya rompieron
un build de producción**, el 2026-09-07, al mergear esta rama contra `main`.

TanStack Router arma un tipo unión de **todos** los search params del router
(`FullSearchSchema`), y el spread `{...prev}` de un updater
`<Link search={(prev) => ({ ...prev, … })}>` arrastra el tipo ancho. Dos rutas
que usan la misma clave con enums distintos rompen el typecheck **en la ruta
ajena**, no en la propia:

| Clave | Quién más la usa | Síntoma exacto |
|---|---|---|
| `kind` | `/documentos` — `z.enum(['all','cedula','registro','seguro','vtv'])` | `Type 'string' is not assignable to '"all" \| "cedula" \| …'` en `documentos.index.tsx` |
| `state` | `/vehiculos/listado` — `z.enum(['all','active','archived'])` | `Type '"active"' is not assignable to '"atrasada" \| "entregada" \| …'` en `notificaciones.index.tsx` |

Ninguno de los dos archivos había sido tocado. Y **el build de Vercel no
typecheckea**, así que en el merge el error salió por otro lado — sólo
`pnpm typecheck` los muestra.

Lo que hace esto especialmente traicionero: la versión anterior de esta rule
recomendaba `kind` como el nombre SEGURO para esquivar el `type` de `/chats`.
Lo era — hasta que `/documentos` eligió `kind` por exactamente el mismo motivo,
en otra rama. **Esquivar un nombre tomado eligiendo otro nombre genérico sólo
mueve la colisión de lugar.**

Regla que reemplaza a la anterior: **un search param con enum o tipo propio se
nombra CALIFICADO por su dominio** — `notificationType`, `notificationState`,
`vehicleType`. No `type`, no `kind`, no `state`. Un nombre genérico es un
nombre que otra pantalla va a querer.

- La columna en la base y el campo de `NotificationListItem` siguen siendo
  `type` y `state`. Sólo cambia la llave de la URL.
- `notificationBroadcastId` (uuid) filtra `source_type = 'broadcast' and
  source_id = …`, en el WHERE INTERNO igual que `user_id` (son columnas
  crudas). No se llama `broadcastId` por la misma regla, aunque hoy nadie más
  lo use.
- `q`, `sort`, `dir`, `userId` se comparten sin problema: coinciden en tipo
  (`string`, o enums que cada ruta valida por su lado). El conflicto es
  `string` contra `enum`, o dos enums disjuntos.
- Antes de nombrar uno nuevo: `grep -rn "<clave>:" src/lib/*.ts`.

## El filtro de tipo y canal es data-driven; el de estado es cerrado

- `notificationType` y `channel`: las opciones salen de `listNotificationFacets()` —
  `select distinct` sobre la base. Un valor nuevo del enum aparece en los chips
  sin tocar código, mismo criterio que `listDistinctChatModels` en
  `chats.repo.ts`. `NOTIFICATION_TYPE_LABELS` tiene los valores del enum a
  mano (siete, con `announcement`) sólo para la etiqueta legible; un valor sin
  label se muestra CRUDO.
- `notificationState`: es vocabulario NUESTRO (derivado, no un enum del backend), así que la
  lista es cerrada en `~/lib/notifications` y los chips son fijos.

`facets.channels.length > 1` esconde el grupo de canal mientras haya un solo
canal (hoy todo es `push`): un filtro con una sola opción es ruido.

## El join al vehículo es LEFT en las tres patas

```sql
left join vehicles v on v.id = n.vehicle_id
left join vehicle_catalog_specs vcs on vcs.id = v.vehicle_catalog_spec_id
left join vehicle_catalogs vc on vc.id = vcs.vehicle_catalog_id
```

`notifications.vehicle_id` es nullable — una notificación de licencia de
conducir (`source_type = 'driver_license'`) no tiene auto. Hoy el 100% de las
filas de prod tiene `vehicle_id`, pero un `join` (no `left`) en cualquiera de
las tres patas haría desaparecer del listado a las que no — misma trampa que
documentan `chats.md` y `scanner-compatibility.md`. `vehicles` apunta al SPEC,
no al catálogo: son dos saltos.

## `q` y todos los filtros van en el WHERE de AFUERA

Igual que `chats.repo.ts` y por el mismo motivo: `state` es una expresión
calculada (el `CASE`) y `q` busca sobre `title` / `body` / `vehicle_plate`, que
no son columnas de `notifications` — son el join o el CASE, y no existen todavía
en el nivel del WHERE interno. El envoltorio `select * from (...) s` está por
eso. **La única excepción es `user_id`**: es columna cruda de `notifications`,
así que va en el WHERE interno y acota el barrido antes de calcular nada (lo
mismo `source_type`/`source_id` de `notificationBroadcastId`).

## `adminMiddleware` en todos los server functions

El cuerpo de una notificación es lo que le mostramos a la persona sobre su auto:
patente, vencimiento de documentos, códigos de falla. Un server function es un
endpoint HTTP público — mismo criterio que `users.ts` y `chats.ts`. Sin el guard
cualquier sesión válida de la app se baja el historial de avisos de cualquiera,
o le manda un push a quien quiera.

## La única escritura: el envío ad-hoc, por HTTP

"Nueva notificación" (`BroadcastComposer`) manda un push a usuarios elegidos a
mano. **No escribe Postgres**: llama a `POST /notifications/broadcast` del
backend hex (`AdminGuard`) con el token de Clerk del admin, desde
`broadcastNotification` en `backend.ts`. `notifications.repo.ts` sigue siendo de
solo lectura; lo que suma es el buscador de destinatarios. El progreso de un envío
ya no se lee de Postgres: lo informa el backend (`getBroadcastStatus`, más abajo).

> **Desde 2026-12-08 el envío es asincrónico** (rama
> `feat/notifications-async-broadcast` del backend, e2e en verde, **sin desplegar**
> al escribir esto). El POST guarda la campaña y la encola en BullMQ; un job crea
> las notificaciones en lotes de 500. Hasta el deploy, producción sigue con el
> contrato viejo (204, tope 500, 400 por usuario inexistente) y el panel lo tolera:
> acepta cualquier 2xx y, si el GET de progreso da 404 «Cannot GET», lo dice en vez
> de mostrar un número.

**Por qué no un SP de `ops`**: el grep al backend da positivo, y con eso alcanza
(`ops-write-actions.md`). Pero además un `INSERT` estaría mal: se saltearía el
filtro de preferencias (el backend descarta a quien silenció `announcement` en
push) y `Notification.create()`, que deriva `type` de
`source_type` (`broadcast → announcement`) y trimea título y cuerpo.

Las trampas, todas verificadas contra el código del backend:

- **`broadcastId` es la clave de idempotencia y la genera el CLIENTE.** Cada fila
  queda `source_type = 'broadcast'`, `source_id = broadcastId`, y
  `idx_notifications_adhoc_source_unique (user_id, source_type, source_id)` + `ON
  CONFLICT DO NOTHING` descartan la repetida. El compositor genera UNO al abrirse
  y lo conserva tras un error, un cierre del panel o un doble click; lo regenera
  sólo después de un envío exitoso. Un timeout puede haber creado las filas:
  reintentar con el mismo id es lo que evita el push doble.
- **Mismo id + texto editado no hace nada**: con el backend asincrónico la
  primera versión de la campaña gana (título, cuerpo y destinatarios). Reenviar
  una campaña abierta la vuelve a encolar; una cerrada (`completed`/`failed`) no
  hace nada. La UI lo avisa después de un intento.
- **202 sin cuerpo = en cola, no "creadas".** El progreso se consulta con
  `GET /notifications/broadcast/:id` (`getBroadcastStatus` → server fn
  `getBroadcastProgress`): `pending` → `processing` → `completed` | `failed`, con
  `requestedCount` (distintos), `createdCount` y `skippedCount`. `SentResult` lo
  sondea cada 2 s el primer minuto y cada 10 s hasta los 5 (los reintentos de la
  cola son 5 con backoff desde 10 s); después ofrece «Consultar de nuevo». Las
  reglas del sondeo son puras y están testeadas (`broadcastPollDelay`,
  `tests/broadcast-status.test.ts`). Contar `notifications` por `source_id`
  justo después del 202 diría "0 creadas" de una campaña que está andando.
- **`skippedCount` junta tres cosas que el backend no distingue**: usuario que
  ya no existe, quien silenció `announcement`, y quien ya tenía la fila. La UI
  dice las tres, sin adivinar. Un userId inexistente YA NO tira el lote.
- **400 es sólo validación** (más de 10.000, un id que no es uuid, lista vacía,
  texto largo): sentinela `BROADCAST_REJECTED:`. **5xx** (Redis caído) puede dejar
  la campaña guardada sin encolar: sentinela `BROADCAST_NOT_QUEUED:`, y el
  arreglo es reenviar el MISMO envío. Las dos las traduce `readableBroadcastError`.
- **`completed` es creación, no entrega.** El cron de entrega manda ~500 push por
  minuto: 2.000 tardan ~4 minutos en salir aunque el estado ya esté cerrado. La
  UI lo dice cuando son más de 500.
- **`failed` es terminal**: lo creado queda creado; reenviar el mismo id no hace
  nada y uno nuevo le repite el push a quienes ya lo tienen. La UI lo muestra
  como error y manda al detalle del envío.
- **Sin token no es error**: la fila se crea y queda `sin_token`, reintentando
  para siempre. Por eso el buscador trae `pushTokens` y el chip lo pinta ámbar
  AL ELEGIR, no después.
- **Sin deep link todavía.** La fila no lleva destino en la app; agregarlo toca
  backend y mobile, es otra feature.
- `scheduledAt` sale de un `datetime-local` (hora local del navegador) pasado a
  UTC con `toISOString()`. El schema exige futuro: el backend acepta uno pasado y
  lo manda ya, que casi siempre es un error de zona horaria sin vuelta atrás.
- Los topes (10.000 destinatarios, mensaje 500) espejan el DTO del backend; el
  título (25) es nuestro. El de destinatarios era 500 mientras el alta fue un
  INSERT sincrónico. 10.000 uuids son ~390 KB de payload, lejos de los 4.5 MB de
  Vercel. Con listas de miles el compositor pinta a lo sumo 200 chips
  (`CHIP_EXPANDED_MAX`) y dice cuántos faltan.

## Las escrituras que se descartaron

Una notificación existente es un hecho que pasó, no un estado que el admin mueva
— mismo criterio que `driving_sessions` y `conversations`. Y las dos escrituras
que van a tentar ya se descartaron en
`.claude/rules/ops-write-actions.md`, con motivo técnico y no con la regla:

- **Reintentar una fallida** → no-op. `notification-delivery.cron` ya reintenta
  cada minuto sin tope; `markAsFailed()` / `markAsNoToken()` no tocan `status`.
- **Cortar el loop de una `sin_token`** → no se puede honestamente:
  `notification_status` es `pending | sent | read`, **no hay estado terminal de
  falla**. El arreglo real es un valor nuevo en ese enum, que vive en el schema
  del backend. Empujar `scheduled_at` al futuro es un workaround que reescribe
  un campo del dominio para un efecto que ese campo no significa.

Si aparece un `UPDATE` / `INSERT` en `notifications.repo.ts`, está mal — también
para crear: eso va por `backend.ts`.

## Audiencias por condición (`AudienceBuilder`) — desde el 2026-09-16

Alcance: `src/lib/audience.ts`, `src/server/audience.repo.ts`,
`previewNotificationAudience` en `src/fn/notifications.ts`,
`src/components/AudienceBuilder.tsx`.

Reemplaza el `select u.id, u.email from users u where <condición>` de DBeaver
seguido de pegar los uuid de a uno en el buscador del compositor. Con 48
usuarios sin vehículo cargado eso no se hacía: se mandaba de a uno, o no se
mandaba.

### Lo que viaja NO es SQL, y esa es toda la defensa

Una condición es `{field, op, value}` con `field` y `op` de **enums cerrados** y
`value` un entero validado por zod. La expresión SQL vive en `AUDIENCE_SQL`
(`audience.repo.ts`), un `Record` que los tipos obligan a cubrir — mismo patrón
que `SORT_COLUMNS` en `users.repo.ts`. El único dato del llamador que llega a la
consulta es `value`, y va por parámetro.

Acá pesa más que en un `ORDER BY`: un server function es un endpoint HTTP
público, y el resultado de esta consulta decide **a quiénes les suena el
teléfono**. Un campo de texto libre que llegue al `where` no es una mejora de
producto, es una inyección.

Corolario: **una condición que no está en `~/lib/audience` no se puede pedir.**
Agregarla son dos líneas (el catálogo y la expresión), nunca un input libre.

### Se combinan con Y, nunca con O

Un armador con `OR` necesita paréntesis, y un paréntesis mal puesto le manda un
push a gente que no corresponde sin que nada lo delate. Para una unión, son dos
envíos. No es una limitación a "mejorar después": es la decisión.

### `null` no matchea, y es lo que nadie espera

«Último escaneo · fue hace más de · 30 días» NO incluye a quien nunca escaneó: en
SQL eso da `null` y el `where` lo descarta. Para esa gente está el operador
«nunca pasó», que es otra condición y se elige a propósito. El corte de cada
campo está en su `hint`, que la UI muestra: el corte no se adivina.

### Los cortes no se inventan: se repiten

`scansOk` es el `completed` + `total_readings > 0` de `scanners.repo.ts`.
`chats` exige al menos un mensaje, como `usageAdoption`. `pendingFines` es el
`status = 'pending'` de `fines.repo.ts`. `isInternal` es `INTERNAL_PREDICATE`.
`lastActivity` es `lastSignalSql('u.id')` **sin piso**, para que `null` siga
significando "se registró y no hizo nada" igual que en `/usuarios`. Si alguno
diverge, dos pantallas del panel dicen dos verdades sobre el mismo usuario.

### El grupo «Vehículos» — desde el 2026-09-17, grano VEHÍCULO y no usuario

`.claude/plans/cambios-2026-09-17.md`, punto A, Fase 1. Hasta acá todo el
catálogo era de grano usuario, y eso tiene un hueco real: un usuario con dos
autos puede tener uno asegurado y el otro no, y ninguna condición de grano
usuario los separa. Relevado el 2026-09-17 contra producción — de 95 usuarios
con **algún** auto sin seguro, sólo 90 tienen **ningún** seguro cargado; los 5
de diferencia son exactamente la gente que el catálogo viejo no podía
alcanzar.

Los seis campos nuevos (`vehicleWithoutInsurance`, `vehicleWithoutVtv`,
`vehicleWithoutRegistration`, `vehicleWithPendingFines`, `vehicleNeverScanned`,
`vehicleWithoutOdometer`) son `kind: 'flag'` — sí/no — y comparten la forma
`vehicleFlag()` de `audience.repo.ts`: `EXISTS (un auto no archivado de este
usuario que cumple X)`.

**Sólo "alguno", nunca "todos".** Con cero autos no archivados, `NOT EXISTS (un
auto que sí cumple)` sería vacuamente verdadero — le mandaría un push a los 51
usuarios sin ningún vehículo cargado, exactamente el error opuesto (y más caro)
al de `null` que no matchea, documentado arriba. "Alguno" no tiene esa mina: la
`EXISTS` da `false` sola sin autos. Si algún día hace falta "todos", es un
cuantificador nuevo — no una reinterpretación de éste.

`vehicleWithoutVtv` tuvo que ELEGIR entre "no subió el documento" y "no tiene
una VTV vigente": son preguntas distintas. Se eligió la primera —el predicado
de "es OCR" de `documents.md`, `file_id is not null and source = 'manual'`—
para no contar el lookup por patente como si fuera un documento cargado. La
elección está en el `hint` del campo, para que no haya que leer el SQL para
saberla. `vehicleNeverScanned` importa `OK` de `scanners.repo.ts` (requiere el
alias `ds`, que `OK` trae cableado) en vez de repetir el corte a mano —mismo
motivo que el resto del catálogo: si diverge de la matriz de `/escaneres`, dos
pantallas dicen dos verdades del mismo auto.

**Lo que este grupo NO resuelve**: personalizar el TEXTO del envío con el auto
("cargá el seguro de tu Vento"). Eso es la Fase 2 del mismo plan y necesita que
el backend acepte un vehículo por destinatario —`POST /notifications/broadcast`
hoy sólo recibe `userIds` con un único `title`/`body` para todo el lote, y las
276 filas `source_type = 'broadcast'` de producción tienen `vehicle_id` NULL,
verificado el 2026-09-17—. El grupo «Vehículos» resuelve la mitad que SÍ se
puede sin tocar el backend: filtrar a quién le llega.

### La condición resuelve a destinatarios EXPLÍCITOS antes de enviar

"Usar estos N" trae la lista de usuarios y la vuelca en los mismos chips que el
buscador a mano; después de eso el envío es el de siempre, un `POST` con
`userIds`. **La audiencia NO se manda como condición.** Dos motivos, y cualquiera
alcanza:

- el backend recibe ids, y **un solo id inválido le tira el lote entero**;
- **quien manda ve a quién le manda antes de apretar Enviar.** Una audiencia que
  se resuelve del lado del servidor en el momento del envío le manda un push a un
  grupo que nadie miró.

Por lo mismo, cargar una condición **reemplaza** la lista en vez de sumarse:
sumar dos condiciones sería un `OR` encubierto, que es justo lo que el armador no
ofrece.

### El corte en el tope tiene que ser ESTABLE

`AUDIENCE_RECIPIENT_LIMIT` es el mismo tope que el envío: 10.000 desde el envío
asincrónico (era 500). `matched` (el total real) y `recipients` (los que entran en un envío) son dos
números distintos y los dos se muestran: mandarle a 10.000 de 13.000 sin decirlo es la
peor versión de esta pantalla. El orden es `created_at, id` —los más viejos
primero— y eso es parte del contrato: si el corte no fuera determinista,
previsualizar dos veces armaría dos grupos distintos y el segundo envío le
repetiría el push a la mitad.

Los tres conteos salen de `count(*) over ()`, que Postgres calcula ANTES del
`limit`, en la MISMA consulta que trae las filas. Con una segunda consulta serían
dos snapshots, y el total de arriba podría no corresponderse con la lista de
abajo — que es justo el número que se lee antes de apretar Enviar.

### La vista previa es POST

Es la única lectura del módulo que no es GET: el payload es un array de
condiciones y una query string tiene tope de largo. El método sigue a la FORMA
del pedido, no a si escribe.

## Envíos (`/notificaciones/envios`, `/notificaciones/envios/:id`) — desde el 2026-09-16

Alcance: `src/lib/campaigns.ts`, `src/server/campaigns.repo.ts`,
`listNotificationCampaigns` / `getNotificationCampaign` en `src/fn/notifications.ts`,
`src/routes/_authed/notificaciones.tsx` (layout), `notificaciones.envios.index.tsx`,
`notificaciones.envios.$broadcastId.tsx`.

### Un envío no es una entidad: es un `group by source_id`

No hay tabla de campañas. Un envío es el conjunto de filas de `notifications` con
`source_type = 'broadcast'` y el mismo `source_id` — el `broadcastId` que el
compositor genera como clave de idempotencia. Todo lo que muestran las dos
pantallas se deriva de esas filas.

Lo que se gana: **un envío aparece aunque el panel se haya caído justo después de
mandarlo.** La verdad la tiene Postgres, no un registro nuestro.

Lo que se paga, y está dicho en pantalla: **no se puede saber con qué condición se
eligió la audiencia.** Eso vive en el compositor mientras está abierto. Guardarlo
sería una tabla en `ops` (el panel es dueño de ese schema) con su migración, y se
decidió explícitamente NO hacerlo el 2026-09-16. Si algún día se hace, la lista se
sigue armando desde `notifications` y la metadata entra por `LEFT JOIN`: un envío
sin fila en `ops` tiene que seguir apareciendo.

### Lo otro que no se puede medir: cuánto tardaron en leerla

`notifications` tiene `status = 'read'` pero **no una columna `read_at`** (ni
`updated_at`). Se sabe que la abrió, nunca cuándo. No se estima con
`receipts_checked_at` —que es del proveedor push, no de la persona— ni con nada
más: es un agujero del schema del backend. Mismo criterio que `CANT_MEASURE_YET`
en `metricas.md`: una fila que no se puede medir se declara, no se rellena con un
número plausible.

### `DERIVED_STATE` se EXPORTA, no se recopia

`campaigns.repo.ts` lo importa de `notifications.repo.ts`. Una segunda copia del
`CASE` haría que el mismo envío se lea distinto en la lista y en el historial, sin
ningún error que lo delate — mismo motivo por el que `scanners.repo.ts` exporta
`OK`/`NO_DATA` para `scan-sessions.repo.ts`. Consecuencia mecánica: **`$1` es
siempre el umbral de `atrasada`** en toda consulta de `campaigns.repo.ts`.

### "Qué pasó después" — las seis acciones, y por qué son las mismas siempre

`CAMPAIGN_OUTCOMES` (`~/lib/campaigns`) es una lista cerrada, con la misma forma
declarativa que `USER_ACTIVITY_SIGNALS` de `~/lib/activity`. Sin una tabla en
`ops` no hay dónde guardar "el objetivo de ESTA campaña", así que se miran las
seis siempre — y sale más honesto de lo que parece: si una campaña que pedía
cargar la VTV termina con tres personas escaneando el auto y ninguna cargando el
documento, eso también es un resultado, y un objetivo único lo habría escondido.

Cuatro cosas que el código hace y no hay que romper:

1. **El denominador es "no lo había hecho antes".** Por cada persona se traen las
   DOS preguntas (¿antes?, ¿después?) y el resumen se arma sobre quienes NO lo
   habían hecho. "12 de 48 cargaron un auto" no significa nada si 30 de esos 48 ya
   tenían uno. Sin nadie a quien le faltara, el % es `—`, no `0%`.
2. **El momento de referencia es por PERSONA** (`coalesce(sent_at, scheduled_at)`
   fila por fila), no el `min()` del lote. Casi siempre coinciden; si una fila
   quedó pendiente tres días, medir contra el envío del resto le atribuiría todo
   lo que esa persona hizo mientras tanto.
3. **Es correlación, no causa**, y la UI lo dice: no hay grupo de control y las
   seis acciones pasan solas todo el tiempo. El número igual sirve — sin él no hay
   ninguno.
4. **Las columnas se llaman `had_0` / `did_0`, por índice.** Los `key` del catálogo
   son camelCase (`pushToken`) y Postgres pliega a minúscula todo identificador sin
   comillas: `had_pushToken` volvería como `had_pushtoken` y el mapeo de vuelta
   daría `undefined`, que en esta tabla se lee como "no lo hizo" — mismo criterio
   que `mapCensus` en `users.repo.ts`.

El resumen se agrega en **JS y no en SQL** a propósito: las dos vistas (el total
de arriba y la fila por persona) tienen que salir del MISMO snapshot, o los
totales no cuadran con las filas.

`quote_requests` NO está en la lista, aunque "pidió un presupuesto" sería el
resultado más valioso: esa tabla puede no existir en la base (`leads.md`, el guard
de disponibilidad), y una consulta que explota con un 500 en una pantalla que hoy
no necesita ningún guard cuesta más que el dato que agrega.

### El índice de `/notificaciones` NO redirige

`leads.tsx` y `vehiculos.tsx` mandan a su primera pestaña porque nadie linkeaba a
la raíz. Acá sí: `usuarios.$userId.tsx` y `/operacion` apuntan a `/notificaciones`
con search params, y un redirect los haría rebotar. El índice ES el historial; la
pestaña «Historial» lleva `activeOptions={{ exact: true }}` porque
`/notificaciones/envios` empieza con `/notificaciones`.

### `campaignSort` / `campaignDir`, y el `searchKeys` de `SortHeader`

Misma regla de siempre: `sort`/`dir` ya los usa `/notificaciones` con un enum
disjunto. Para no copiar un tercer `SortHeader` local, el componente compartido
tomó una prop opcional `searchKeys`. La alternativa era duplicar el control, que
es justo lo que ese archivo existe para no tener.

## Recordatorios de vencimiento (`notification_rules`) — desde el 2026-09-25

Alcance: `src/lib/notification-rules.ts`, `src/server/notification-rules.repo.ts`,
`src/fn/notification-rules.ts`, `src/components/NotificationRuleCards.tsx`, la
sección de arriba de `notificaciones.reglas.index.tsx`, y el filtro
`notificationRuleId` del Historial. Plan: `.claude/plans/reglas-de-vencimiento.md`.

`public.notification_rules` es del BACKEND: plantillas globales (**sin
`user_id`**) de "N días/km antes de que venza X". 22 filas al 2026-09-25, todas
`push` · `before` · `active`, sembradas por el backend el 2026-08-30.
`notifications.rule_id` apunta a la que generó cada aviso (nulo para todo lo
demás). **No confundir con `ops.notification_schedule`** (migración 014, las
reglas que crea el panel): en el código son `NotificationRule` vs
`NotificationSchedule`, y en la UI "Recordatorios de vencimiento" vs "Envíos
programados", las dos secciones de `/notificaciones/reglas`.

### Escrituras por HTTP — desde el 2026-11-19

Ni un `UPDATE`/`INSERT` en `notification-rules.repo.ts`: agregar, pausar y
reactivar van al backend (rama `feat/notifications-admin-rules`, `AdminGuard`),
por `createNotificationRule` / `setNotificationRuleActive` de `backend.ts`. La
mina que frenaba esto no existe: el seed del backend es un script manual que
falla ante una tupla existente, así que una pausa desde el panel sobrevive a los
deploys.

| Acción | Endpoint | Respuesta |
|---|---|---|
| Agregar | `POST /admin/notification-rules` `{sourceType, offsetUnit, offsetValue}` | 201 `{id}` · 409 `CONFLICT` + `existingRuleId`/`existingRuleActive` |
| Pausar / reactivar | `PATCH /admin/notification-rules/:id` `{active}` | 204, idempotente · 404 si no existe |

- `sourceType` ∈ seguro, VTV, licencia, mantenimiento (`MANAGEABLE_RULE_SOURCES`);
  `km` sólo para mantenimiento; `offsetValue` 0..10000. Canal (`push`) y
  dirección (`before`) los fija el backend.
- **Las 5 filas viejas de `registration_card` no muestran control**: el backend
  da 400. El server function lo corta por SQL antes del fetch
  (`NOTIFICATION_RULE_NOT_MANAGEABLE`).
- **Un 409 de una regla PAUSADA ofrece «Reactivarlo»**, no un error: es la
  misma tupla. Errores con el modo `notificationRule` de `backendError`
  (`NOTIFICATION_RULE_ERROR:` + JSON, lo lee `parseNotificationRuleError`).
- **Rige desde la próxima corrida del cron de detección (cada hora)**, y la UI
  lo dice. Después de cada escritura, `router.invalidate()`.
- **"Editar" = pausar + agregar.** `notifications.rule_id` sigue apuntando a la
  vieja, así el historial queda bien. Por eso no hay botón de editar.
- No hay GET en el backend: la lectura sigue siendo SQL.

### Cuatro hechos relevados contra producción, que deciden cualquier escritura futura

1. **El texto no está en la tabla.** Lo arma el backend en código. La pantalla
   muestra el último aviso real como ejemplo y dice que no se edita. (El de
   mantenimiento sale "custom de tu vehículo…": bug del backend, reportado.)
2. **Los avisos se crean justo a tiempo**, en el tick horario en que el offset
   se cumple — nunca hay filas con `scheduled_at` futuro. Un cambio de regla
   correría desde la próxima hora.
3. **El motor recupera offsets vencidos, a veces** (un seguro recibió el de 30
   y el de 15 días en el mismo tick; otro no). La regla exacta no se sabe y no
   se adivina: agregar o reactivar una regla podría disparar una ráfaga.
4. **El offset es la identidad de la regla.** La dedupe es
   `UNIQUE (rule_id, source_id)` y la FK de `notifications` es `ON DELETE
   RESTRICT`. Un `UPDATE … SET offset_value` le cambiaría el significado a los
   avisos ya mandados y bloquearía el nuevo para quien recibió el viejo:
   "cambiar 30 → 45" es crear la de 45 y pausar la de 30. Con avisos, se pausa;
   nunca se borra.

### El conteo es subconsulta escalar; el ejemplo, un `lateral … limit 1`

Un `left join notifications` + `group by` multiplicaría la fila. El ejemplo de
cada tarjeta es el aviso más reciente del GRUPO (se elige en JS entre los de
cada regla). Es una notificación real, con póliza y aseguradora: por eso
`listNotificationRulesFn` pasa por `adminMiddleware` aunque las reglas sean
globales.

Una regla con 0 avisos **se muestra en 0**, no se esconde: "VTV 1 día antes: 0"
es un dato (al 2026-09-25, 9 de 22 nunca sonaron).

### `notificationRuleId` en el Historial

Calificado, igual que `notificationBroadcastId`. Filtra `n.rule_id` en el WHERE
INTERNO (columna cruda). El listado suma `rule` (`LEFT JOIN
notification_rules`: casi ninguna fila tiene regla) para decir "Seguro · 30 días
antes" en la columna de origen y en el chip del filtro sin otra consulta. El
link "N avisos" de la tarjeta es un `<Link search={{ notificationRuleId }}>`
con objeto literal, no spread (`partners-coverage.md`).

Cuadre: la suma de "avisos" de las tarjetas = `count(*) from notifications
where rule_id is not null` (78 al 2026-09-25), y el Historial filtrado por cada
regla trae exactamente su conteo. `tmp/probe-reglas.mjs` carga los módulos
reales y verifica las dos cosas.

## La audiencia en SQL (migración 033) — desde el 2026-11-19

El motor de envíos programados lo corre el BACKEND (un cron que va a llamar a
`ops.enqueue_due_notifications()`, otra migración), y ese cron no tiene el
TypeScript del panel. Por eso el catálogo de `~/lib/audience` existe ahora
también en SQL: `ops.resolve_audience(jsonb) → SETOF uuid`. Esto da vuelta la
decisión de la 014 ("no se reimplementa el catálogo"), y la cabecera de la 033
dice por qué.

- **Hay DOS copias del catálogo, y se tocan juntas.** `AUDIENCE_SQL` +
  `conditionSql` (`audience.repo.ts`) y `ops._audience_field_expr` +
  `ops._audience_field_ops` + `ops._audience_condition_sql` (033). Las
  expresiones son copia TEXTUAL (incluidos `OK`, `INTERNAL_PREDICATE` y
  `lastSignalSql('u.id')`, que en SQL quedaron escritos a mano: si
  `USER_ACTIVITY_SIGNALS` suma una señal, hay que sumarla en la 033 vía una
  migración nueva). Agregar un campo es: el catálogo TS, `AUDIENCE_SQL`, y una
  migración con `CREATE OR REPLACE` de las dos funciones de `ops`.
- **La prueba de que no divergieron es `tmp/probe-audiencia-paridad.mjs`**:
  corre ~20 audiencias por `previewAudience` real (vite) y por
  `ops.resolve_audience`, y compara ids. Correrlo después de tocar cualquiera de
  los dos lados.
- **Lo que TS rechaza, SQL rechaza**: campo fuera del catálogo
  (`INVALID_AUDIENCE_FIELD`), operador fuera de `def.ops ?? OPERATORS_BY_KIND`
  (`INVALID_AUDIENCE_OPERATOR`), falta o sobra el número
  (`AUDIENCE_VALUE_REQUIRED` / `AUDIENCE_VALUE_NOT_ALLOWED`), número no entero o
  fuera de 0..3650 (`INVALID_AUDIENCE_VALUE`). `ops._validate_notification_conditions`
  (misma firma que la 014) ahora aplica todo eso al guardar una regla: una regla
  que el cron no pueda resolver no se guarda. Las ya guardadas no se revalidan.
- **`value` nunca entra al texto**: viaja por `EXECUTE … USING` como `int[]` y
  cada condición lo lee como `$1[n]`; `field`/`op` salen de un CASE cerrado.
- **Mismo universo que la vista previa**: `users` entero, sin filtros por
  default, orden `created_at, id`, sin el tope de 500. Excluir internos o
  exigir dispositivo es de quien llama (las banderas `exclude_internal` /
  `require_device` de la regla), no de la audiencia.
- **`activated_at`** (`ops.notification_schedule`): lo estampa
  `set_notification_schedule_active` en false→true; true→true no lo mueve y una
  pausa lo conserva. CHECK: activa ⇒ con `activated_at`. El cron va a mirar sólo
  ocurrencias posteriores, así reanudar no dispara las que "se perdió".
- La suite (`033_….test.sql`) está pensada para la réplica `tmp/replica-033.sql`
  (los fixtures no llenan los NOT NULL/FK reales de `vehicles` y compañía):
  `node tmp/run-033.mjs` con `PGLITE_DIR`. Contra una base real, el probe.

## El motor de envíos programados (migración 034) — desde el 2026-11-19

`ops.enqueue_due_notifications()` lo llama el cron del BACKEND cada 15 minutos.
**El panel no manda nada y el motor tampoco**: sólo inserta `batch_id`,
`user_id`, `title`, `body` y `scheduled_at` en `public.notification_dispatch_requests`
(tabla del backend, que nunca se altera desde acá), y el backend procesa esas
filas con su caso de uso. `status`, `reject_reason` y `processed_at` son del
backend; `public.notifications`, también.

- **Una corrida por ocurrencia.** Por regla activa se calcula la ÚLTIMA
  ocurrencia `<= now()` en hora de Buenos Aires (`AT TIME ZONE`), con su FECHA
  dentro de `[starts_on, ends_on]` y `>= activated_at`. El freno de la doble
  corrida es el UNIQUE `(schedule_id, occurrence_at)` de la 014 con
  `ON CONFLICT DO NOTHING`; no hay advisory lock. El id de la corrida es el
  `batch_id`.
- **Ventana de 6 h** (inclusive). Más vieja: corrida `skipped` /
  `missed_window`, sólo la última, una vez.
- **Destinatarios al momento del tick**: la 033 ∩ dispositivo (si
  `require_device`) ∩ no interna (si `exclude_internal`, `INTERNAL_PREDICATE`
  textual) ∩ `max_per_user` contando filas de corridas anteriores de ESA regla
  con `status <> 'rejected'`. Cero → `skipped` / `no_recipients`.
- **Una regla rota no tira las demás**: la corrida se inserta antes del
  subbloque y el handler la marca `failed` con el error. Una `recurrence`
  ilegible devuelve `failed` sin corrida (sin ocurrencia no hay clave), y lo
  va a devolver en cada tick hasta que se arregle.
- **La única que corta la llamada entera: `DISPATCH_TABLE_MISSING`**. Si se
  tragara por regla, quemaría las ocurrencias en corridas `failed`.
- **Sin `ops.action_log`**: la auditoría del motor es la tabla de corridas; el
  log sigue siendo para lo que hace una persona.
- `monthlyDay` sólo admite 1–28 (014), así que no hay "31 de febrero";
  `weekly.weekdays` es 0 (domingo) … 6, como `extract(dow)`; `everyNDays`
  cuenta desde `starts_on`.
- **El backend purga las filas cerradas** (`processed` / `rejected`) de
  `notification_dispatch_requests` 180 días después de `processed_at`; las
  `pending` nunca. El historial de envíos de una regla que se lea de ahí no va
  más atrás; `ops.notification_schedule_run` sí queda entera.
- **Para probar en DEV, cuidado con la audiencia**: los tokens de
  `expo_push_tokens` en DEV son reales (Expo de verdad, sin push falso) y hay
  personas de afuera con token. No hay condición "este usuario": acotá con el
  catálogo (p. ej. «Alta · hace menos de N días») y verificá con
  `ops.resolve_audience` ∩ dispositivo ∩ no interno ANTES de activar. Con el
  backend: `ADMIN_DISPATCH_ENABLED=true` (exacto); el cron corre a :00/:15/:30/:45
  UTC y la regla tiene que activarse ANTES de la ocurrencia.
- `now()` es inyectable: `ops._enqueue_due_notifications_at(p_now)`. Suite en la
  réplica: `node tmp/run-034.mjs` con `PGLITE_DIR`.

## Push en lote (055) y tope semanal + tokens muertos (056) — desde el 2026-12-14

- **Lote personalizado sin back** (`~/lib/notification-batch`, `notificaciones.csv.tsx`, Sin Fotomultas):
  `ops.enqueue_notification_batch` inserta UNA fila por persona, con su título y cuerpo, en
  `public.notification_dispatch_requests` con un `batch_id` propio (`ops.notification_batch`). Relevado contra
  el backend: `batch_id` no tiene FK y el cron `admin-dispatch` procesa CUALQUIER fila `pending` (crea la
  notificación con `source_type = 'broadcast'`, `source_id = batch_id`). Idempotente por `(batch_id, user_id)`;
  sin token no se encola (`outcome = 'no_token'`). Objetivo por `ops.set_notification_target('envio', …)` (040).
- **Tope semanal global** (`ops.notification_settings.weekly_cap`, default 3, configurable en Calendario): el
  motor (056 reemplaza `_enqueue_due_notifications_at`, misma firma) no le encola a quien ya tiene ≥ tope en los
  7 días anteriores al tick (`ops.weekly_notification_count`: `notifications` de cualquier origen + cola
  `pending` de esos 7 días). Los salteados quedan en `ops.notification_cap_skip` y la corrida en
  `capped_count`; si son todos, `skip_reason = 'weekly_cap'`. Los recordatorios de vencimiento del backend
  cuentan pero no se frenan. La suite de la 034 sube el tope a 21 si la 056 está (prueba el motor, no el tope).
- **Dispositivo vivo**: «Requiere dispositivo» pasa a `ops.user_has_live_device` = tiene token y su último
  intento no falló por «not registered» después del último `updated_at` de sus tokens.
  `listDeadTokenUsers` (`notification-cap.repo.ts`) es la MISMA regla en TS para poder bajar la lista sin la
  056: se tocan juntas. El campo de audiencia «Dispositivos registrados» (033) sigue contando tokens: no se tocó.
- Calendario suma «Lo que salió de verdad» (30 días, `buildSentHistory`, semanas lunes a domingo) y los
  salteados por el tope. La proyección NO aplica el tope.

## Lote programado y con link (058, AUT-202) — desde el 2026-12-24

- **CSV**: `fecha_envio` (DD/MM/AAAA) y `hora` (HH:MM), las dos o ninguna; ninguna = sale ahora, como en la
  055. `objetivo` tiene doble lectura: si empieza con `http://` o `https://` es el link, si no la métrica;
  también vale la columna `link`. Las columnas de más se ignoran.
- **La hora es de pared, de Argentina**, y viaja como texto (`2026-12-29 10:00`) hasta el SP, que la convierte
  con `AT TIME ZONE`. Nunca armes un `Date` con ella: quedaría en la zona del navegador o del servidor.
- **Un lote = un instante** (`groupBatches`): por eso una persona puede venir en varias fechas y sigue valiendo
  el único `(batch_id, user_id)`. `enqueueCsvBatches` manda todos los lotes en UNA transacción: entra todo o nada.
  Todos llevan el mismo nombre; en la lista se distinguen por «Programado para…».
- **El link** es `https://wa.me/` + algo, ≤ 500, sin espacios. La regla está en `isBatchLink` y en el SP
  (`INVALID_BATCH_LINK`): se tocan juntas. Va byte a byte; no lo decodifiques ni lo pases por `new URL()`.
  Sumar otro host pide además tocar la allowlist de la app.
- **Programado se encola aunque hoy no haya dispositivo**: la fila queda `pending` en la cola del backend hasta
  15 minutos antes, ahí se miran las preferencias, y el token al entregar. `no_token` es sólo de lo inmediato.
- **Subir dos veces el mismo archivo** da `ALREADY_SCHEDULED` y no escribe nada (único parcial
  `(user_id, scheduled_at)` en `ops.notification_batch_item`). Reintentar la misma vista previa no duplica: los
  ids de los lotes nacen con ella. Para corregir, se suben sólo las filas nuevas.
- **El tope semanal no cuenta lo programado a futuro** (`ops.weekly_notification_count`): si lo contara, cargar
  una campaña larga silenciaría las reglas de esas personas hasta que termine.
- **Cancelar** no tiene pantalla. A mano, en una sola transacción y siempre con `status = 'pending'`:

  ```sql
  BEGIN;
  WITH c AS (
    UPDATE public.notification_dispatch_requests
       SET status = 'rejected', reject_reason = 'cancelled', processed_at = now()
     WHERE user_id = :u AND scheduled_at = :t AND status = 'pending'
    RETURNING batch_id, user_id)
  UPDATE ops.notification_batch_item i SET cancelled_at = now()
    FROM c WHERE i.batch_id = c.batch_id AND i.user_id = c.user_id;
  COMMIT;
  ```

- **Orden de deploy**: primero el backend con su 0194 (`link_url`). Sin esa columna la 058 falla con
  `DISPATCH_LINK_COLUMN_MISSING` y corta el build. El código y la 058 van juntos: sin ella fallan el envío por
  CSV, el de Sin Fotomultas y las listas de lotes.
- Suite: `058_….test.sql`, 33/33 en una base local descartable con el esquema del backend. NO aplicada en
  ninguna base compartida al 2026-12-24.

## Cómo verificar un cambio acá

`pnpm typecheck` + `pnpm build` (en esta máquina: `& ".\node_modules\.bin\vite.CMD" build`
y después `tsc.CMD --noEmit` — el build regenera `routeTree.gen.ts`, así que un
search param nuevo sólo se valida DESPUÉS del build). Y el chequeo de borde
server-only:

```bash
grep -rl "POSTGRES_DATABASE_URL\|sqlOne\|DERIVED_STATE" .output/public
```

Cero resultados. `~/server/notifications.repo` no está en el grafo del cliente.
