# Pedido al backend: aviso por Slack de cada canje o baja de un código de taller de cabecera (2026-12-09)

De: panel de administración (`autolibre-admin`). Para: Ramiro / Mateo (backend hex).

Tarjeta que destraba: «Panel admin: mejoras del front (tarjeta única)» (https://trello.com/c/jPHmoH4G),
bloque 3. Rama del panel: `modifs-9-12`.

## Situación hoy

- Partners › Taller de cabecera (`/partners/cabecera`) y la ficha de cada proveedor ya muestran, por
  código, quién lo canjeó, cuándo, si lo quitó, sus autos activos, los pedidos que hizo después y si
  alguno terminó contratado con ese taller. Lo lee por SQL de `partner_referral_codes` +
  `preferred_partners` (`referral_code_id`, `removed_at`).
- El equipo se entera de un canje sólo si entra a mirar. El panel no puede avisar: no corre nada en
  segundo plano y no se entera de cuándo se inserta o se quita una fila de `preferred_partners`.
- «Prueba»: el panel marca canjes de prueba en `ops.referral_redemption_test` (migración 049 del
  panel). Las cuentas admin y los miembros del taller (`partner_members` activo) se excluyen solos.
- Al 09/12 hay 7 canjes en 4 códigos (SERMAY10 3, WM0T0R10 2, DGARAGE1 1, GRMECA10 1), todos de
  cuentas admin: 0 clientes reales.

## Pedido

- [ ] Al crear un `preferred_partners` con `referral_code_id` (canje) y al ponerle `removed_at`
  (baja), mandar un mensaje a un canal de Slack (webhook entrante en una variable de entorno del
  backend, p. ej. `SLACK_PARTNER_REFERRALS_WEBHOOK_URL`). Asincrónico: si Slack falla, el canje no
  falla.
- [ ] Contenido del mensaje: taller, código, usuario (nombre o email), autos activos cargados en ese
  momento, fecha y hora (Buenos Aires), si es canje o baja, y el link a la ficha del admin
  (`https://<panel>/partners/<partnerId>`).
- [ ] Sin aviso (o marcado «prueba» en el mensaje) cuando la cuenta es admin, es miembro activo de ese
  taller, o el canje está en `ops.referral_redemption_test`. Si leer `ops` desde el backend no es
  aceptable, alcanza con admin y miembros, y el panel deja de marcar «prueba» para el aviso.

## Por qué

El código de taller de cabecera es lo que trae clientes de cada taller (Ser May, W Motor, DiagTech, GR
Mecánica). Enterarse en el momento permite escribirle al cliente y al taller el mismo día.

## Listo cuando

- Un canje real deja un mensaje en el canal con los datos de arriba y el link a la ficha.
- Un canje de una cuenta admin no avisa (o avisa marcado «prueba»).
- Quitar el taller de cabecera desde la app avisa la baja.
