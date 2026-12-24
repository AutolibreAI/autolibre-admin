# Bandeja de WhatsApp (`/whatsapp`) — plan del panel

Estado: **plan, sin código de UI**. Esperando el contrato congelado de `autolibre-backend-hex`
(sesión `wpp-chat`, 2026-11-06). Contrato tentativo y estados de UI: los dos mensajes de esa sesión.

## Lo que hay hoy en el panel (relevado 2026-11-06)

- **El navegador NUNCA habla con el backend.** Todo pasa por server functions (`src/fn/*`) que llaman
  a `src/server/backend.ts`, el único cliente HTTP, con `bearerToken()` = `auth().getToken()` de Clerk
  del lado del SERVIDOR. El backend no tiene CORS (`vehicle-manuals.md`).
- Despacho por WhatsApp: `src/components/PartnerDispatch.tsx`, `src/fn/partner-dispatch.ts`,
  `dispatchFetch` + modo `{ dispatch: true }` de `backendError`, zod en `src/lib/partner-dispatch.ts`.
  Es el molde a copiar (sentinela JSON con status/code, `BACKEND_UNREACHABLE`, timeout, `cache: no-store`).
- Datos: **no hay TanStack Query**. Loaders de TanStack Router + `router.invalidate()`. El único
  sondeo es `/conocimiento` (`setInterval` + `invalidate`, se apaga solo).
- Idempotencia del cliente ya resuelta 3 veces (`broadcastId`, `sendId`, `dispatchId`):
  `crypto.randomUUID()` en el handler, se conserva ante error, se regenera sólo tras éxito.
- `/chats` ya existe y son los chats de IA → la ruta nueva es `/whatsapp`, search params `whatsapp*`.

## Pantallas

- `whatsapp.tsx` — layout de dos columnas (lista | hilo). En mobile, una u otra.
- `whatsapp.index.tsx` — lista sola + "elegí una conversación".
- `whatsapp.$conversationId.tsx` — hilo (UUID en la URL, NUNCA el número). SSR `'data-only'`:
  primera página por loader, después todo vive en estado del cliente.
- Ítem de nav «WhatsApp» con badge de no leídas (si el backend lo da barato).

## Componentes

`InboxList` · `InboxRow` (título = partners o número, preview por `kind`, hora, badge, ventana) ·
`Thread` (separadores de día, scroll hacia arriba carga páginas viejas) · `MessageBubble` (por `kind`:
text / template resumido / button_reply / unsupported / purged; autor = `sentBy.name` o «AutoLibre
(automático)»; estado sending→sent→delivered→read | failed | unknown) · `Composer` (contador de
ventana, estados deshabilitados) · `WindowBanner` / `OptedOutBanner`.

## Datos y sondeo

- Server functions en `src/fn/whatsapp-inbox.ts`, todas `adminMiddleware`; cliente en `backend.ts`
  (`whatsappFetch`, modo de error propio `{ whatsapp: true }` → `WHATSAPP_INBOX_ERROR:` + JSON).
- **El mock vive en UN archivo**: `src/server/whatsapp-inbox.mock.ts`, elegido en el server function
  con `WHATSAPP_INBOX_MOCK=1` (sólo DEV). La UI siempre pasa por el borde real.
- Estado del cliente: `useReducer` con `Map<id, Message>` / `Map<id, Conversation>`. **Merge por id,
  el que llega reemplaza** (at-least-once). Orden por `(createdAt, id)`.
- Sondeo (no `router.invalidate`, que rehace el loader y pierde el merge):
  - lista `changes` cada 10 s; hilo abierto `messages/changes` cada 4 s;
  - pausa con `document.hidden`; al volver, un tick inmediato;
  - un solo request en vuelo por stream (`AbortController`), backoff 2× hasta 60 s ante error;
  - cursor `after` guardado en ref; si el backend lo da vencido → recarga completa.
- Fase 2: el «timbre» SSE sólo dispara el MISMO tick. El sondeo queda como red de seguridad (60 s).

## Envío optimista

1. Enviar → `clientMessageId = crypto.randomUUID()`, burbuja `sending` con ese id. Lock `inFlight`.
2. 201/200 → reemplazar la burbuja por el DTO del backend (match por `clientMessageId`).
3. Red caída / timeout / 503 → la burbuja queda «no se pudo confirmar» con «Reintentar» que reusa EL
   MISMO id y texto. Texto editado = id nuevo.
4. 422 OUTSIDE_SESSION_WINDOW / RECIPIENT_OPTED_OUT → burbuja `failed` con el motivo, composer pasa
   al estado deshabilitado correspondiente sin esperar al próximo tick.
5. `unknown` → nunca auto-reenvío; se dice «no sabemos si salió».

## Marca de leído

`PUT /read` con el `createdAt` (o id, ver pedidos) del mensaje más nuevo RENDERIZADO, debounce 1,5 s,
sólo con la pestaña visible y el hilo scrolleado al fondo. Nunca "now".

## PII

Número: sin `console.*`, sin search params (búsqueda por número → body POST o nada en fase 1), sin
analytics, y `backendError` del modo whatsapp no copia el mensaje del backend si puede traer el número.

## Contrato — CONGELADO el 2026-11-06

Los 14 pedidos del panel se aceptaron. Las formas exactas están en `src/lib/whatsapp-inbox.ts` (zod),
una por endpoint (1 lista · 2 cambios · 3 por partner · 4 hilo · 5 cambios del hilo · 6 leído ·
7 envío). Lo que más fácil se pisa:

- El envío manda **`body`**, no `text` (del lado del panel sigue siendo `text`; `backend.ts` traduce).
- La respuesta del envío es el **mensaje esparcido** + `outcome`/`failureReason`/`serverNow`, sin la
  conversación. `messages/changes` tampoco trae la conversación: la trae el feed de la lista.
- Las listas se llaman `items`; el cursor de inicio del sondeo, `changesAfter`; el del hilo camina
  hacia atrás y se llama `nextCursor`.
- 503 = `SERVICE_UNAVAILABLE`; 400 `INVALID_CURSOR` → recarga completa.
- Las filas de `GET /admin/quote-requests/:id/outreach` traen `whatsappConversationId` (en el panel,
  `.optional()` hasta que el backend despliegue): «Abrir conversación» en `PartnerDispatch`.

## Rate limit — resuelto el 2026-11-06

El backend limitaba a **60 req/min por IP**, global, y todos los admins salen por las IPs de Vercel.
Resolución del backend: `/api/v1/admin/*` pasa a ~**600/min por IP**; el resto sigue en 60. Sigue
siendo por IP y NO por usuario, a propósito: el limitador corre antes de verificar el token, así que
una clave por usuario sería falsificable. Del lado del panel no cambia nada: sondeo de la lista cada 10 s con un hilo abierto y cada 15 s sin hilo, el del
hilo sólo cuando el feed de la lista trae esa conversación, y backoff 2× hasta 60 s ante cualquier
error (429 incluido). Un 429 en el envío es reintentable con el mismo `clientMessageId`.

## Estado al 2026-11-06

Scaffold completo contra el mock (`src/mocks/whatsapp-inbox.ts`, elegido en `src/fn/whatsapp-inbox.ts`
con `import.meta.env.DEV && WHATSAPP_INBOX_MOCK !== '0'`). `tsc` limpio. **Sin verificar en el
navegador** (pide login de Clerk). Para pasar al backend real: borrar el mock y el `if` de
`useMock()`. Pendiente: el badge de no leídas en el nav y el link desde la ficha del partner
(`getWhatsAppConversationsByPartnerFn` ya existe).

## Botón flotante y dos líneas — 2026-11-20

- **`WhatsAppDock`** (`src/components/WhatsAppDock.tsx`), montado en el shell (`_authed.tsx`, sólo
  admins): botón de 56 px abajo a la derecha (Action Dark, contador `status-red` con el total de
  no leídas; sin contador en 0) y un `Sheet` a la derecha. **En la ficha de una solicitud va arriba a
  la derecha** (decisión del 2026-11-20). **En `/whatsapp` no se muestra**: tapaba el «Enviar» del
  hilo y esa pantalla ya es la versión completa.
- El panel reusa `WhatsAppInboxProvider`, `ConversationList` (prop `onSelect`: la fila es un botón
  y el hilo se abre adentro) y `WhatsAppThread` (prop `onBack`). Cero lógica duplicada.
- **Un solo sondeo a la vez**: el de fondo (`useWhatsAppBackgroundPoll`, 20 s, ahora llamado desde
  el dock) se pausa en `/whatsapp` y con el panel abierto, porque ahí sondea el provider.
- **Dos pestañas, Proveedores y Usuarios**, también en `/whatsapp` (search param `whatsappLine`).
  Abre en la que tiene no leídas (Proveedores si las dos). No leídas arriba y resaltadas.
- **La línea es PROVISORIA**: `conversationLine()` usa `line` si el backend lo manda; si no, número
  de un proveedor → Proveedores, el resto → Usuarios. El backend no guarda la línea ni elige el
  número de salida por conversación → `docs/pedido-backend-whatsapp-lineas.md`. Hoy hay un solo
  número, así que toda respuesta sale por el de la conversación.
- `handoffRequestedAt` (pase a humano) ya es campo opcional del schema, sin UI.
- **Sonido apagado por defecto** (antes prendido): suena sólo con `'on'` en localStorage.
- Título de la pestaña «(N) …» con un `MutationObserver` sobre `<head>` (el router reescribe el
  `<title>` en cada navegación).
- Los no leídos POR pestaña salen de las conversaciones cargadas (primera página + lo que trae el
  sondeo); el total, del `unreadConversations` del backend. Con más de una página pueden no sumar
  igual: está pedido `unreadConversationsByLine`.

## Adjuntos y asignación a pedidos — AUT-170 (2026-12-14)

Contrato con el backend: engram `sdd/aut-170-whatsapp-attachments/contract` (proyecto
`autolibre-backend-hex`). El panel se escribió contra el contrato ANTES de que el backend tuviera
los endpoints; por eso todo es tolerante.

- **Forma.** El mensaje (M) suma `attachments[]` y el kind `media` (entrante sin texto con ≥1
  adjunto). Texto + foto llega como `text` con `attachments` no vacío: el hilo dibuja los dos.
  `unsupported_media` queda sólo para históricos. La preview de la lista con kind `media` trae el
  texto ya armado por el backend («Foto», «3 adjuntos»); sin texto, el panel dice «Adjunto».
- **Tolerancia (va primero).** `attachments` ausente o `null` = `[]`; `kind` y `status` del adjunto
  son `string` (uno nuevo se muestra crudo); todo campo salvo `id`/`kind`/`status` tiene default.
  **`assignable` vale `false` por default**: es lo único que hace aparecer la UI de asignar, así que
  contra un backend viejo los endpoints nuevos nunca se llaman.
- **Ver un adjunto.** `getWhatsAppAttachmentUrlFn({ fileId })` → `GET /admin/files/:fileId/url`
  (firma de ~15 min). Se pide al montar el adjunto (nunca en SSR), se cachea por `fileId` en el
  módulo, se re-firma un minuto antes de vencer y si el `<img>`/`<audio>`/`<video>` falla (con un
  freno de 5 s para no entrar en bucle con un archivo roto). Sin `expiresAt` legible se asumen 10 min.
  **Recibe el `fileId`, a diferencia de `getQuoteRequestPhotoUrlsFn`** (que lo saca de la base): el
  adjunto no tiene tabla del lado del panel, y el endpoint del backend ya exige `AdminGuard`, así
  que firmar un id cualquiera no le da a un admin nada que su token no le dé.
- **Estados.** `pending` → «Descargando…», `failed` → «No se pudo descargar», `too_large` →
  «Demasiado grande (más de 16 MB)». Un status desconocido se muestra crudo. Cuando un adjunto
  cambia de status el backend vuelve a mandar su mensaje en `messages/changes`, y el merge por id
  del hilo lo reemplaza: no hay sondeo propio de adjuntos.
- **Asignar.** Botón «Asignar a pedido» por adjunto `assignable` → popover con
  `GET /conversations/:id/quote-requests` (mismo teléfono, cualquier canal, **cerrados incluidos y
  marcados**, `n/6 fotos`, «Lleno» a las 6). Se relee en cada apertura. `POST …/assignments` y
  `DELETE …/assignments/:quoteRequestId` son idempotentes y devuelven el adjunto actualizado, que
  reemplaza al del hilo al toque (`withAttachment`). Los pedidos ya vinculados se ven siempre como
  links a `/leads/pedidos/$quoteRequestId`, con «quitar» sólo si `assignable`. El server function
  de quitar es POST; al backend va DELETE (`whatsappFetch` acepta DELETE desde acá).
- **Errores 422.** `ATTACHMENT_NOT_ASSIGNABLE` con `reason` (`not_stored` | `not_an_image`) y
  `PROBLEM_PHOTOS_LIMIT_REACHED` con `limit`. **Ojo: el contrato los escribe como `details.reason`,
  pero `ApplicationExceptionFilter` del backend esparce `details` en el cuerpo TOP-LEVEL.** El modo
  `whatsapp` de `backendError` lee los dos lugares; la sentinela suma `reason` y `limit`.
  404 sin `code` = backend sin el endpoint desplegado.
- **Copy PROVISIONAL**, todo en `~/lib/whatsapp-inbox`: `ATTACHMENT_KIND_LABELS`,
  `ATTACHMENT_STATUS_LABELS`, `attachmentsSummary`, `ATTACHMENT_ASSIGN_COPY`. Cambiarlo es tocar
  ese archivo y nada más.
- **Mock.** La conversación del número `…0006` (línea Usuarios) trae un adjunto de cada kind y
  status, y tres pedidos de ejemplo (uno vacío, uno cerrado con 1 foto, uno lleno con 6). La URL
  firmada del mock es un SVG que dice «Adjunto de ejemplo».
- **Tests.** `tests/whatsapp-inbox-attachments.test.ts` (`pnpm test`): tolerancia del zod, etiquetas,
  vencimiento de la firma, modo de render, errores de asignación y los helpers del selector.
- **Sin verificar en el navegador** (pide login de Clerk) ni contra el backend real (los endpoints
  §4–§6 todavía no existen al escribir esto).

## El contador avisaba y la bandeja no mostraba el mensaje — 2026-12-15

Contador, lista e hilo se actualizan por caminos distintos, y el estado se siembra UNA vez de lo que
trae el loader. Causas, de la que obligaba a recargar a la que sólo demoraba:

1. **Hilo reabierto con el caché del router.** Volver a un hilo lo montaba con los mensajes de la vez
   anterior (30 s fresco, 5 min guardado), y el hilo sólo pedía cambios cuando `changeSignal` subía
   DESPUÉS de montar: la señal de lo que llegó en el medio ya estaba consumida. La recarga de fondo
   del router también se descartaba. Ahora el hilo pide sus cambios **al montar**, desde el cursor de
   esa página, y mergea si `initial` cambia.
2. **Lista vieja al entrar.** Mismo caché, más el preload al pasar el mouse por el menú, y el primer
   sondeo a los 15 s. La ruta `/whatsapp` va con `gcTime: 0` y `preload: false`. No los saques.
3. **El backend cuenta en vivo y su feed va 2 s atrás** (`WHATSAPP_FEED_SETTLE_MS`): una vuelta podía
   traer «1 sin leer» sin la conversación. `unreadAheadOfFeed` → otra vuelta a los 2,5 s.
4. **Sondeo** (`~/lib/poller`): un `poke` con un pedido en vuelo se perdía y un pedido colgado lo
   mataba. Ahora se anota / vence a los 45 s. Despierta con visibilidad, foco y reconexión.
5. **Cursor vencido (24 h)**: recargaba la lista y no le avisaba al hilo abierto.
6. **No leídas en páginas sin cargar**: contaban en el total y no se veían en ningún lado. Las pestañas
   usan `unreadConversationsByLine` del backend y la lista avisa «Hay N sin leer más abajo».

Reglas: **nunca adelantar `updatedAt` en un cambio optimista** (descarta la versión del backend que
viene en camino); todo lo que llega pasa por `mergeConversations` / `mergeMessages`.

## Buscador — falta el backend (2026-12-15)

`GET /admin/whatsapp/conversations` acepta sólo `cursor`, `limit`, `line` y `waitingForHuman`; otro
parámetro es 400. No se hizo una búsqueda sobre lo cargado: parecería completa y no lo es. Al
hacerlo: el número NO puede ir en una URL (ni `?whatsappQ=` ni la query al backend), y una
conversación de clientes hoy no tiene nombre (la respuesta trae `phone` y `partners`, nada más).

## El chat no se sale de la pantalla, y «Sin responder» — 2026-12-24

- La grilla es `minmax(0,1fr)` con `min-w-0` en los hijos y `wrap-anywhere` en las burbujas. Con `1fr` a secas, un
  link largo estiraba el chat y escondía «Enviar».
- **«Sin responder»** (`whatsappUnanswered`, `isUnanswered`): el último mensaje es de la otra persona y no la atiende
  el bot. No es «no leído». Ordena por el que espera hace más tiempo. Filtra lo YA cargado: con más páginas muestra
  «N+» y «sobre las conversaciones cargadas». Es excluyente con «Esperando a una persona».
