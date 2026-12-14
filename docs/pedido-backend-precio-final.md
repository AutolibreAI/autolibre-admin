# Pedido al backend: cuánto terminó pagando y qué le hicieron, en el cierre del pedido (2026-12-14)

De: panel de administración (`autolibre-admin`). Tarjeta del front: «Panel admin: mejoras del front
(tarjeta única)» (https://trello.com/c/jPHmoH4G). Tarjeta relacionada: «🟠 9 · Cierre de pedidos»
(https://trello.com/c/Srn5nsGn). Rama del panel: `modifs-14-12`.

## Contexto

- El precio de la propuesta elegida muchas veces no es el que la persona termina pagando, y hay pedidos
  que se cierran sin ninguna propuesta con monto. Para el cobro por trabajo confirmado y para medir qué
  tan buenas son las propuestas, hace falta el monto real y qué se hizo.
- Hoy la mayoría de los cierres los carga el equipo desde el panel, después de hablar con la persona por
  WhatsApp. Mientras la app no lo pregunte, el panel lo guarda en su schema:
  `ops.quote_request_final_amount` (migración 053 del panel), con los nombres que pide la tarjeta de
  cierre: `final_amount` (`numeric(12,2)`, ≥ 0, `NULL` = no se sabe) y `work_done_text` (texto libre,
  hasta 2000). Historial append-only en `ops.quote_request_final_amount_log`, auditoría en
  `ops.action_log`.
- `final_amount = 0` es «fue y no gastó (revisión sin cargo)». El panel lo sincroniza con
  `ops.quote_request_spend` (051), que lee Métricas › Cobro por auto.
- El monto de la propuesta elegida (`quote_request_proposals.amount_min/max`) NO se pisa: se guardan
  los dos y la ficha muestra «Presupuestado» vs «Pagó» con la diferencia en %.

## Pedido

- [ ] Columnas en `quote_requests`: `final_amount numeric(12,2) NULL CHECK (final_amount >= 0)` y
  `work_done_text text NULL` (1..2000 caracteres), más quién y cuándo las cargó
  (`final_amount_source` `user | operator`, `final_amount_set_by_id`, `final_amount_set_at`), con el
  mismo criterio de procedencia que `user_outcome` (0169).
- [ ] La app las pregunta al declarar «Fui al taller» (tarjeta «🟠 9 · Cierre de pedidos»): «¿Cuánto
  terminaste pagando?» y «¿Qué te hicieron?», las dos opcionales.
- [ ] Endpoint admin para cargarlas en nombre de la persona, por ejemplo sumando `finalAmount` y
  `workDoneText` (opcionales, sólo con `outcome = hired`) a `POST /admin/quote-requests/:id/user-outcome`.
  `null` borra; un valor con otro `outcome` es 400.
- [ ] Una vez desplegado, migrar lo cargado en el panel:
  `UPDATE quote_requests q SET final_amount = f.final_amount, work_done_text = f.work_done_text,
  final_amount_source = 'operator', final_amount_set_by_id = f.set_by, final_amount_set_at = f.set_at
  FROM ops.quote_request_final_amount f WHERE f.quote_request_id = q.id AND q.final_amount IS NULL;`

## Listo cuando

- La app pregunta cuánto pagó y qué le hicieron al declarar que fue, y el backend lo guarda con su
  procedencia.
- El panel puede leer y escribir esas columnas por HTTP (el panel deja de escribir en `ops` y lee de
  `quote_requests`, con un guard por columnas como el de 0169).
- Lo cargado en `ops.quote_request_final_amount` está copiado a `quote_requests` y coincide fila por
  fila.
