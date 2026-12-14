# Resumen · pendientes del front al 14/12/26

Rama `modifs-14-12`, **sin commitear**. Plan: `docs/plan-14-12.md`. Migraciones nuevas: **053, 054, 055 y 056**, sólo
como archivo (no aplicadas en ninguna base). Producción quedó leída, nunca escrita.

Verificación al cierre: `vite build` OK · `tsc --noEmit` OK · `node --test "tests/*.test.ts"` **196/196** ·
suites SQL en réplica PGlite: 053 16/16, 054 15/15, 055 20/20, 056 25/25, y la de la 034 sigue 70/70 con la 056
aplicada (todas abortan en rojo sin su migración). **No hay `lint` en el repo** (ni script ni eslint): no se corrió.
**No miré nada en el navegador**: la pantalla pide login de Clerk y las migraciones no están en ninguna base.

---

## Bloque 1 · Cerrar como duplicado (regresión) — hecho

Se perdió en `3060431` al sacar `CloseFields` de la ficha (antes el cierre con motivo `duplicate` estaba en
«Acciones»).

- Ficha: tarjeta **«Cerrar como duplicado»** (`QuoteDuplicateCloseCard`), aparte de «Resultado y cierre». Un
  paso: pide (opcional) el AL del pedido original, lo valida (que exista y no sea el mismo) y cierra con
  `close_reason_code = 'duplicate'` por el SP de siempre (`ops.close_quote_request`), con la nota
  «Duplicado de AL-xxxx» en el hilo, en la misma operación. No declara resultado ni pregunta «¿Fue al taller?».
- «Resultado y cierre» ya no ofrece `duplicate` entre sus motivos.
- Tablero: soltar en «Cerrado» ofrece «Resultado y cierre» o «Es un duplicado o una prueba» (el mismo
  `DuplicateCloseForm`). Mismo SP, mismo resultado.
- Métricas, Plan del día y Seguimiento: sin cambios; todos siguen excluyendo `duplicate` con
  `notDuplicatePredicate`.
- El panel **no sugiere duplicados en ningún lado** (grep), así que no hubo nada que hacer con la ubicación.

Archivos: `src/components/QuoteRequestActions.tsx`, `src/components/QuoteUserFlow.tsx`,
`src/components/QuoteBoard.tsx`, `src/fn/quote-requests.ts` (`findQuoteRequestByCodeFn`),
`src/routes/_authed/leads.pedidos.$quoteRequestId.tsx`.

**Cómo probar**: abrí un pedido abierto → «Cerrar como duplicado» → escribí el AL de otro pedido → confirmar.
Recargá: queda cerrado, motivo Duplicado, nota «Duplicado de AL-…» en el hilo; desaparece de la lista (salvo
con «Incluir duplicados / prueba»), del Plan del día y del Seguimiento. En el tablero, arrastrá una tarjeta a
Cerrado y elegí «Es un duplicado».

## Bloque 2 · Ficha: ajustes chicos — hecho

1. **«Contactado» salió de la ficha** (la tarjeta y el «sin contactar hace N h» del Estado). El estado
   `contacted` NO se tocó: lo siguen usando el tablero (columna y arrastre), el chip/columna «Sin contactar»
   del listado, la serie de `/metricas` y el seguimiento. «Acciones» ahora sólo aparece en `contacted`
   («Marcar respondido»).
2. **Servicios**: el desplegable abre a `min(34rem, ancho de pantalla)` y los nombres hacen salto de línea
   (`MultiSelect` ganó `contentClassName` y `wrapLabels`).
3. **Despacho › «Otros talleres»**: ordenados por distancia al pedido, el más cerca primero, con los km (los del
   backend; si no vienen, Haversine contra la coordenada del taller y el punto del pedido, `quoteMapLocation`) y
   la marca «Cubre el rubro / Cubre en parte / No cubre el rubro». Sin ubicación, al final.

Archivos: `MultiSelect.tsx`, `PartnerCandidates.tsx`, `PartnerDispatch.tsx`, `src/lib/partner-dispatch.ts`,
`src/server/partner-dispatch.repo.ts`, `tests/partner-dispatch.test.ts`.

**Cómo probar**: en un pedido con rubros corregidos («Guardar clasificación»), abrí Despacho por WhatsApp →
«Otros talleres»: ordenados por km, con la marca de rubro. En «Talleres candidatos», abrí «Servicio»: los
nombres se leen completos.

## Bloque 3 · Resultado y cierre: cuánto pagó y qué le hicieron — hecho

- Con «Fue»: **«¿Cuánto terminó pagando?»** (con botón «No gastó ($ 0)») y **«¿Qué le terminaron haciendo?»**.
- Migración **053**: `ops.quote_request_final_amount` (`final_amount`, `work_done_text`, los nombres de la
  tarjeta del back) + historial append-only + `ops.set_quote_request_final_amount` (actor, `ops.action_log`,
  mismo valor = no-op, los dos vacíos = borrar).
- Ficha: bloque **Presupuestado (propuesta elegida) vs Pagó, con la diferencia en %**, y qué le hicieron;
  editable después del cierre.
- Tablero: cerrar abre el **mismo** panel de «Resultado y cierre» (`QuoteResolvePanel`), con fecha del trabajo,
  monto y descripción.
- Unificación con la 051: **monto 0 = «Fue · no gastó»**. El SP de la 053 escribe también el «¿gastó?» de la
  051, y el control suelto de la 051 (`QuoteSpendField`) se borró. Lo ya cargado en la 051 sin monto se muestra
  como «no gastó (sin monto)».
- Pedido al back: `docs/pedido-backend-precio-final.md` (columnas en el back, que la app y el panel escriban ahí,
  migrar lo de `ops`).

Archivos: `migrations/053_*`, `src/lib/quote-final-amount.ts`, `src/server/quote-final-amount.repo.ts`,
`src/fn/quote-final-amount.ts`, `src/fn/quote-user-flow.ts`, `QuoteUserFlow.tsx`, `QuoteBoard.tsx`, ficha,
`tests/quote-final-amount.test.ts`; borrado `src/components/QuoteSpendField.tsx`.

**Cómo probar** (con la 053 aplicada en DEV: `pnpm db:migrate`): ficha de un pedido respondido → «Resultado y
cierre» → Fue, fecha, monto, «qué le hicieron» → Guardar. Recargá: se ven Presupuestado, Pagó y la diferencia.
Repetí desde el tablero arrastrando a Cerrado.

## Bloque 4 · Pedido de contacto directo — hecho

- «Cargar pedido» tiene **Tipo: Pedido de presupuesto / Contacto directo**. Contacto directo pide además los
  talleres (uno o varios) y la fecha del contacto (hoy por defecto).
- Migración **054**: `ops.quote_request_direct_contact` + `…_partner`, `ops.set_quote_request_direct_contact`
  (1 a 10 talleres, existentes, fecha no futura, actor y log). Sin `partner_outreach`. En la misma transacción
  del alta el pedido queda contactado y respondido (cantidad = talleres), para que no aparezca como «sin
  contactar».
- Ficha (campo «Contacto directo» + etiqueta arriba), listado y tablero lo marcan con los talleres.
- Seguimiento y Plan del día: entra a los **3, 7 y 14 días desde el contacto** (sección «Contactos directos:
  ¿contrató?» en el plan). Al cerrar con «Fue» se elige con cuál de esos talleres, y se guarda la atribución que
  usa Liquidaciones → genera el fee como cualquier trabajo confirmado, salvo que el taller sea de cabecera del
  usuario (la regla de siempre).
- Que el pedido le aparezca al usuario en la app es del back: tarjeta **«App: que un pedido vinculado desde el
  admin le aparezca al usuario»** (https://trello.com/c/UHCtS2Y5). No se tocó.

Archivos: `migrations/054_*`, `src/lib/quote-direct-contact.ts`, `src/server/quote-direct-contact.repo.ts`,
`QuoteRequestComposer.tsx`, `quote-requests.repo.ts`/`fn`, `quote-followup`, `daily-plan` (lib/repo/fn/ruta),
seguimiento, listado, ficha, tests.

**Cómo probar** (con la 054): «Cargar pedido» → Contacto directo, dos talleres, fecha de hace 3 días. Aparece en
el listado y la ficha como «Contacto directo». En Seguimiento y en el Plan del día sale «¿contrató?». Cerralo
como Fue eligiendo uno de los dos talleres → aparece en Partners › Liquidaciones (Por cobrar) a nombre de ese
taller.

## Bloque 5 · Push en lote y personalizadas — hecho, sin back

Relevado antes de escribir (código del backend y lectura de producción): `notification_dispatch_requests.batch_id`
**no tiene FK**, y el cron `admin-dispatch` procesa **cualquier** fila `pending` (2.878 procesadas en
producción). Así que se puede sin back.

- Migración **055**: `ops.notification_batch` + `…_item` y `ops.enqueue_notification_batch` (valida todo antes:
  título ≤ 25, cuerpo ≤ 90, usuarios existentes, sin repetidos, ≤ 10.000; idempotente por lote; una fila por
  persona con token; sin token queda `no_token`; Sin Fotomultas pasa a Notificado / Sin token; objetivo con
  `ops.set_notification_target`; una entrada en `ops.action_log`).
- **Notificaciones › Sin Fotomultas**: «Enviar a los pendientes (N)» y «Enviar» por fila. El texto lo arma el
  servidor; una persona con varias patentes recibe un push (el de mayor ahorro). «Sin token: CSV para Brevo».
  Una fila encolada que el backend rechace también se ve como «Sin token».
- **Notificaciones › Envío desde CSV** (pestaña nueva, `/notificaciones/csv`): columnas `user_id` o `email`,
  `titulo`, `cuerpo`, `objetivo` opcional; vista previa con validación (largos, usuario existente, token,
  repetidas); confirmar manda por el mismo SP; CSV para Brevo de los sin token.
- Historial: «Envíos en lote (personalizados)» en Notificaciones › Envíos y en la pestaña CSV, con el progreso
  (pendientes / procesadas / rechazadas / entregadas / leídas / fallidas).

Archivos: `migrations/055_*`, `src/lib/notification-batch.ts`, `src/server/notification-batch.repo.ts`,
`src/fn/notification-batch.ts`, `src/components/NotificationBatches.tsx`, `notificaciones.csv.tsx`,
`notificaciones.sinfotomultas.tsx`, `notificaciones.envios.index.tsx`, `notificaciones.tsx`, `sinfotomultas`
(lib/repo), `src/lib/csv.ts`, `tests/notification-batch.test.ts`.

Probado: `tmp/probe-lote.mjs` (repo real contra la réplica) con un CSV de 20 filas: 18 válidas (15 con token),
2 con problema (título largo, usuario inexistente); se encolaron 15, 3 sin token; reenviar el mismo lote no
duplica.

**Cómo probar** (con la 055, en DEV): Notificaciones › Envío desde CSV → subí un CSV de prueba con
`email;titulo;cuerpo` de cuentas internas → revisá la vista previa → Confirmar. El lote aparece abajo como
pendiente y pasa a procesado cuando corre el cron del backend (cada 15 min, `ADMIN_DISPATCH_ENABLED=true`).
**Ojo**: en DEV los tokens son reales; usá cuentas propias.

## Bloque 6 · Saturación y tokens muertos — hecho

- Migración **056**:
  - **Tope semanal global** (`ops.notification_settings.weekly_cap`, default 3, entre 1 y 21,
    `ops.set_notification_weekly_cap` con actor y log). El motor (`_enqueue_due_notifications_at`, misma firma,
    sin sobrecarga) no le encola a quien ya tiene el tope en los 7 días anteriores, sumando todo lo que recibió
    (también vencimientos del backend y envíos sueltos, que el panel cuenta pero no frena). Los salteados quedan
    en `ops.notification_cap_skip` y en `capped_count` de la corrida (`skip_reason = 'weekly_cap'` si son todos).
  - **Tokens muertos**: «Requiere dispositivo» pasa a `ops.user_has_live_device` (tiene token y su último
    intento no falló por «not registered» después de su último registro de token).
- **Calendario**: arriba, el tope (editable) y «Bajar CSV» de las personas sin dispositivo vivo (nombre y mail,
  para mandar por mail). Nueva sección **«Lo que salió de verdad (últimos 30 días)»**: avisos por día
  (`notifications` + cola pendiente), en ámbar la parte de personas por encima del tope de su semana, lista de
  quiénes pasaron el tope y los salteados por regla y día. La proyección usa el mismo criterio de dispositivo vivo.
- Producción (lectura, 14/12): 182 de 744 personas con token tienen el dispositivo muerto; en 30 días salieron
  4.925 avisos.

Archivos: `migrations/056_*` (+ `.test.sql`), `migrations/034_….test.sql` (sube el tope a 21 si la 056 está:
prueba el motor, no el tope), `src/lib/notification-cap.ts`, `src/server/notification-cap.repo.ts`,
`src/fn/notification-cap.ts`, `src/components/NotificationCap.tsx`, `notificaciones.calendario.tsx`,
`notification-calendar.repo.ts`, `tests/notification-cap.test.ts`.

**Cómo probar**: Notificaciones › Calendario → ver «Lo que salió de verdad» (funciona sin la 056). Con la 056 en
DEV: cambiar el tope a 2 y guardar; «Bajar CSV» de sin dispositivo. El `.test.sql` cubre «una persona con 3
reglas el mismo día (y 1 aviso previo) recibe sólo hasta el tope».

## Bloque 7 · Verificación

1. **048 a 052: aplicadas en producción**, todas el 2026-12-09 (15:33 UTC, `ops.schema_migrations`). La 047, el
   2026-12-04. 053–056: no.
2. **Variables de entorno** (no cargadas):
   - `POSTHOG_PERSONAL_API_KEY` (+ `POSTHOG_PROJECT_ID`, `POSTHOG_HOST` opcional): la usa sólo Notificaciones ›
     Envíos › **Efecto por envío** cuando el objetivo es «Tocar Reclamar multas» (eventos de PostHog). Sin ella,
     ese efecto dice «Falta el dato: configurar POSTHOG_PERSONAL_API_KEY y POSTHOG_PROJECT_ID en el servidor.»;
     el resto de la pantalla anda.
   - `SINFOTOMULTAS_SOCIO_CSV_URL`: Notificaciones › **Sin Fotomultas** (segmento y, ahora, los envíos). Sin ella:
     «Falta el dato: configurar SINFOTOMULTAS_SOCIO_CSV_URL en el servidor.» (y si no es https, lo dice). Sin
     segmento no hay nada que enviar desde ahí; el envío desde CSV no depende de ella.
3. **Pantallas absorbidas**:
   - Seguimiento de pedidos (`/leads/pedidos/seguimiento`): **hecha** (041), y ahora suma los contactos directos.
   - Chat con el taller al cargar la propuesta (v1): **hecha** (`PartnerOutreachChat` en el Sheet de Propuestas).
     Queda la excepción documentada de leer `partner_outreach` hasta el chat filtrado por pedido (fuera de esta
     sesión).
   - Estudio de proveedores (`/partners/estudio`): **a medias** — lo real está; matcheos, vencidos sin
     respuesta, confirmación/disputa, motivos de «no contraté», vistas de perfil y clics son **mock**
     (`src/mocks/partner-study.ts`) hasta `GET /admin/partner-performance` del back.
   - Métricas del cobro por auto (`/metricas/cobro`): **a medias** — pantalla hecha con definiciones
     PROVISORIAS en `~/lib/cobro-metrics`; las definís vos antes del 21/12.

---

## Lo que quedó a medias, y por qué

- **Nada de esto está aplicado**: las 053–056 se aplican con el `vercel-build` del próximo deploy de `main` (o
  `pnpm db:migrate` en DEV). Sin ellas, cada pantalla dice qué falta y no escribe.
- **No se vio en el navegador** (login de Clerk + migraciones sin aplicar). Las suites y el probe cubren el SQL y
  los repos; la UI está typecheckeada pero sin mirar.
- **La proyección del Calendario no aplica el tope** (sigue proyectando cada regla entera); lo enviado real sí lo
  marca.
- **El campo de audiencia «Dispositivos registrados» (033) sigue contando tokens**, muertos incluidos. Lo que
  cambió es la bandera «Requiere dispositivo» del motor. Cambiar el campo es una migración espejo TS↔SQL aparte.
- La baja real de los tokens muertos es del back (tarjeta «Backend: correcciones del motor de notificaciones»).

## Decidí solo

- **Íconos**: el repo usa `lucide-react` en todas las pantallas; seguí con lucide, no sumé Phosphor.
- **Lint**: no existe script ni config de eslint en el repo; corrí build + typecheck + tests.
- Duplicado: tarjeta propia en la ficha (antes de «Resultado y cierre») y opción en el tablero al soltar en
  Cerrado. El AL del original es opcional y va a la nota del cierre.
- «Acciones» sólo se muestra con el pedido en `contacted` (es lo único que le quedaba: «Marcar respondido»).
- Precio final: la diferencia en % es contra el extremo más cercano del rango presupuestado (dentro del rango =
  0 %). Monto 0 = «no gastó» y reemplaza al control de la 051 (que se borró de la UI; la tabla de la 051 se sigue
  escribiendo).
- Contacto directo: el pedido queda contactado y respondido con cantidad = talleres pasados; los hitos 3/7/14
  cuentan desde la fecha del contacto y se reinicia «Marcar enviado» en cada hito.
- Sin Fotomultas: un push por persona aunque tenga varias patentes (el de mayor ahorro) y todas pasan de estado;
  una fila rechazada por el backend se muestra «Sin token».
- Tope: «semana» = los 7 días anteriores al tick (en el motor) y lunes a domingo (en el Calendario, como su
  proyección). Lo encolado sin procesar cuenta sólo si es de esos 7 días.
- Token muerto: por persona (todos sus tokens), con el último intento de entrega; si re-registra un token
  después, vuelve a estar vivo.
- La suite de la 034 sube el tope a 21 cuando la 056 está aplicada (si no, sus usuarios de prueba chocan el tope).

## Variables o configuración que tenés que cargar vos

- `SINFOTOMULTAS_SOCIO_CSV_URL` (servidor, https) — para Sin Fotomultas.
- `POSTHOG_PERSONAL_API_KEY` + `POSTHOG_PROJECT_ID` (607170) — para el efecto «Tocar Reclamar multas».
- En el backend, `ADMIN_DISPATCH_ENABLED=true` (en producción ya procesa) para que salgan los lotes.
- Aplicar 053–056 (deploy de `main`, o `pnpm db:migrate` en DEV antes de probar).

## Commit sugerido

Uno solo:

```
feat(admin): pendientes del 14/12 — duplicado, precio final, contacto directo, push en lote y tope semanal

- Ficha del pedido: vuelve «Cerrar como duplicado» (aparte de Resultado y cierre, también en el tablero);
  sale «Contactado»; servicios legibles; «Otros talleres» del despacho por distancia con marca de rubro.
- Resultado y cierre: cuánto pagó y qué le hicieron (053), Presupuestado vs Pagó; el tablero cierra con el
  mismo paso; «no gastó» = monto 0.
- Contacto directo (054): alta, marca en ficha/listado, seguimiento a 3/7/14 días y atribución a Liquidaciones.
- Push personalizadas en lote (055): Sin Fotomultas con un clic y envío desde CSV, con objetivo e historial.
- Notificaciones (056): tope semanal global en el motor, tokens muertos fuera de «con dispositivo», Calendario
  con lo enviado real y lista para mail.
- Migraciones 053–056 como archivo, con sus suites; pedido al back: precio final.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
```

## Prompt para actualizar Trello

> Usá el conector de Trello. **Primero mostrame la lista completa de cambios y esperá mi OK antes de tocar el
> tablero. No muevas ninguna tarjeta a ✅ Hecho.**
>
> 1. Tarjeta «Panel admin: mejoras del front (tarjeta única)» (https://trello.com/c/jPHmoH4G):
>    - Tildá en sus checklists los ítems de: cerrar un pedido como duplicado; sacar «Contactado» de la ficha;
>      desplegable de servicios más ancho; «Otros talleres» ordenados por distancia; y en «Pantallas absorbidas»,
>      los que están hechos: seguimiento de pedidos (`/leads/pedidos/seguimiento`) y chat con el taller al cargar
>      la propuesta (v1). NO tildes Estudio de proveedores (a medias: parte en mock hasta
>      `GET /admin/partner-performance`) ni métricas del cobro por auto (definiciones provisorias).
>    - Sumá como ítems tildados: «Precio final y qué le hicieron en Resultado y cierre (053)», «Pedido de
>      contacto directo (054)», «Tope semanal global de notificaciones (056)», «Tokens muertos fuera de “con
>      dispositivo” + lista para mail (056)».
>    - Un comentario por bloque (1 a 7) con lo hecho y lo pendiente, tomado de `docs/resumen-14-12.md`,
>      aclarando que está **sin mergear** (rama `modifs-14-12`) y que las migraciones 053–056 no están aplicadas.
> 2. En «Admin: mandar push en lote y personalizadas» (https://trello.com/c/Ag5ZIjCd): comentario con lo hecho
>    (055 sin back: Sin Fotomultas con un clic y por fila, envío desde CSV con vista previa, objetivo para
>    «Efecto por envío», CSV para Brevo, historial con progreso), sin mergear.
> 3. En «[P3] Notificaciones a usuarios» (https://trello.com/c/0ZWqUuH2): comentario con lo hecho (push en lote,
>    tope semanal de 3 configurable, tokens muertos, Calendario con lo enviado real), sin mergear.
> 4. Por `docs/pedido-backend-precio-final.md`: buscá primero si existe una tarjeta del mismo tema (por ejemplo
>    «🟠 9 · Cierre de pedidos», https://trello.com/c/Srn5nsGn). Si existe, comentá ahí con Contexto, Pedido y
>    Listo cuando copiados del documento, el link al documento y a la tarjeta del front (jPHmoH4G). Si no
>    existe, creá «Backend: precio final y qué le hicieron en el cierre» en 🛠️ Listo para desarrollar con eso
>    mismo. Sin nombrar a ningún dev.
> 5. Para tokens muertos ya existe «Backend: correcciones del motor de notificaciones»
>    (https://trello.com/c/FbOAuVPJ): comentá ahí que el panel ya los excluye y que falta la baja en el back
>    (182 personas al 14/12). Para que el contacto directo le aparezca al usuario, comentá en «App: que un pedido
>    vinculado desde el admin le aparezca al usuario» (https://trello.com/c/UHCtS2Y5) que ahora también aplica a
>    los contactos directos.
