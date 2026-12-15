# Pedido al backend: correcciones del motor de envíos automáticos (2026-12-09)

De: panel de administración (`autolibre-admin`). Para: Ramiro / Mateo (backend hex).

Tarjeta que destraba: «Panel admin: mejoras del front (tarjeta única)» (https://trello.com/c/jPHmoH4G),
bloque 4, punto 6. Rama del panel: `modifs-9-12`.

## Situación hoy

- Las reglas del panel (`ops.notification_schedule`) se ejecutan: el cron del backend llama cada 15
  minutos a `ops.enqueue_due_notifications()` (migración 034 del panel), que encola en
  `public.notification_dispatch_requests`, y el backend manda el push. Desde el 20/11 sale, por ejemplo,
  «Cargá tu primer vehículo» cada 3 días a las 19:30. El panel ya no dice «falta el motor».
- **Lo que ya configura el admin en la regla**: audiencia, recurrencia y hora, desde/hasta, **tope por
  persona** (`max_per_user`, el motor lo respeta), con dispositivo, sin internas y el **objetivo**
  (`ops.notification_target`, migración 040). Nada de eso necesita back.
- Nuevo en el panel (09/12): Notificaciones › **Calendario** proyecta el mes con la audiencia de hoy y
  marca quién recibe más de 1 aviso por día o más de 3 por semana. Al 09/12, para diciembre: 763 personas
  con algún aviso, 59 con más de 1 en un día y 210 con más de 3 en una semana.

## Pedido

- [ ] **Después del tope, pasar a mensual + mail.** Hoy, cuando una persona llega a `max_per_user`, la
  regla deja de mandarle. Se quiere que siga, pero una vez por mes y por mail. Del lado del panel es
  configuración de la regla (dos columnas nuevas en `ops.notification_schedule`:
  `after_cap_recurrence` y `after_cap_channel`) y el motor de la 034 encolaría con ese canal; **falta
  que `notification_dispatch_requests` acepte un canal** (`push | email`) y que el backend sepa mandar
  mail (plantilla y proveedor). Confirmar el canal y el proveedor antes de que el panel agregue el campo.
- [ ] **Baja de tokens inválidos, con derivación a mail.** Cuando Expo devuelve `DeviceNotRegistered`
  (receipt), borrar o marcar el token en `expo_push_tokens` para que deje de contar como «tiene
  dispositivo», y si la persona no tiene ningún otro token, mandar el aviso por mail. Hoy esas filas
  quedan `sin_token` / `rechazada` y siguen sumando a la audiencia «con dispositivo».
- [ ] **Los recordatorios de vencimiento no tienen que salir a la medianoche.** Los de
  `notification_rules` se crean en el tick horario en que se cumple el offset y salen enseguida: un
  seguro que vence a las 00:00 dispara el aviso de madrugada. Fijar una hora de envío (p. ej. 10:00 de
  Buenos Aires, igual para todos) y dejarla en una constante o columna de la regla.
- [ ] **Registro de aperturas.** `notifications` no tiene `read_at` (sólo `status = 'read'`), así que el
  panel no puede medir cuánto tardan en abrir ni en qué horario abren más. Una columna `read_at` (o una
  tabla append-only de aperturas) escrita cuando la app marca la notificación como leída.
- [ ] (Opcional) **Variables `{nombre}` y `{patente}`** en el título y el mensaje de las reglas. Se
  podrían reemplazar en `ops.enqueue_due_notifications` (es del panel), pero `{patente}` necesita decidir
  qué auto usar cuando la persona tiene varios: si el backend prefiere reemplazarlas al procesar la
  fila, avisar y el panel no las toca.

## Por qué

La regla que más satura hoy no es una sola sino la suma: una persona con un auto sin VTV, sin seguro,
sin licencia y sin kilometraje recibe cuatro reglas mensuales distintas en la misma semana. El tope por
persona ayuda, pero sin una salida más espaciada (mensual + mail) se corta en seco. Y un token muerto
infla la audiencia «con dispositivo» sin que el aviso llegue a nadie.

## Listo cuando

- `notification_dispatch_requests` acepta el canal y el backend manda mail; el panel suma «después del
  tope» en el formulario de la regla.
- Un token rechazado por Expo deja de contar como dispositivo y la persona recibe el aviso por mail.
- Los recordatorios de vencimiento salen a la hora fijada, no a la medianoche.
- `notifications.read_at` existe y se completa al abrir.
