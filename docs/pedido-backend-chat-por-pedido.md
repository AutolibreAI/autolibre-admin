# Pedido al backend: el chat con un taller, por pedido (2026-12-03, actualizado 2026-12-09)

De: panel de administración (`autolibre-admin`). Para: Ramiro (backend hex).

Tarjeta que destraba: «Admin › Pedido: ver el chat con el taller al cargar su propuesta»
(https://trello.com/c/VfsIXJot). Rama del panel: `modifs-3-12` (v1) y `modifs-9-12` (la ficha del pedido reordenada; nada nuevo del back).

## Situación hoy

- Al cargar la propuesta de un taller despachado por el sistema, el panel ya muestra el chat con ese
  taller al lado del formulario (versión 1). Lo arma así, sin endpoints nuevos:
  - el despacho de ese taller en ese pedido sale de `GET /admin/quote-requests/:id/outreach`
    (`templateSentAt`, `whatsappConversationId`);
  - los mensajes salen del hilo de la bandeja (`GET /admin/whatsapp/conversations/:id/messages`),
    desde el `templateSentAt`; lo anterior se pliega;
  - responder usa `POST /admin/whatsapp/conversations/:id/messages`, el mismo envío de la bandeja.
- **El hilo es uno por número de WhatsApp, no por pedido.** Si el taller tiene dos pedidos abiertos
  a la vez, el panel no puede saber de cuál es cada mensaje: hoy sólo avisa «Este taller tiene otro
  pedido abierto (AL-n): algunos mensajes pueden ser de ese pedido». Para ese aviso el panel lee
  `partner_outreach` por SQL (sólo lectura: `partner_id`, `quote_request_id`, `status`,
  `template_sent_at`, `closed_at`).
- Las respuestas de texto libre del taller no tienen ninguna referencia al pedido, y lo que se manda
  desde la bandeja (o desde el formulario de propuesta) sale con `correlation_ref = admin-inbox:<conversación>`.

## Pedido

- [ ] **Mensajes de un taller para un pedido**: `GET /admin/quote-requests/:id/outreach/:outreachId/messages`
  (o `…/partners/:partnerId/messages`), que devuelva sólo los mensajes de esa conversación que son
  de ese despacho, con la misma forma que `whatsappMessageSchema` de la bandeja y un `nextCursor`.
- [ ] **Etiquetar los entrantes** con el `partner_outreach` abierto más reciente de ese número
  (columna `partner_outreach_id` NULLABLE en el mensaje, o `correlation_ref = partner-outreach:<id>`
  como en los salientes del despacho).
- [ ] **Etiquetar los salientes del formulario de propuesta**: aceptar en
  `POST /admin/whatsapp/conversations/:id/messages` un campo opcional `partnerOutreachId` (uuid) y
  guardar `correlation_ref = partner-outreach:<id>` en vez de `admin-inbox:<conversación>`.
- [ ] (Opcional) En `GET /admin/quote-requests/:id/outreach`, sumar `lastInboundAt` por fila: el
  panel hoy calcula «respondió / sin respuesta» pidiendo las conversaciones del partner una por una.

## Por qué

Con dos pedidos abiertos al mismo taller, el operador puede copiar en la propuesta de un pedido el
precio que el taller pasó para el otro. El aviso lo mitiga, no lo resuelve: el filtro por pedido
tiene que ser confiable, y eso sólo lo puede garantizar quien recibe y manda los mensajes.

## Permisos

Sólo admins (`AdminGuard`), con el token de Clerk del admin, como la bandeja.

## Listo cuando

- El panel pide los mensajes de un taller para un pedido y recibe sólo los de ese despacho, aunque
  el taller tenga otro pedido abierto.
- Lo que se responde desde el formulario de propuesta queda etiquetado con ese despacho.
- El panel deja de leer `partner_outreach` por SQL para el aviso de «otro pedido abierto».
