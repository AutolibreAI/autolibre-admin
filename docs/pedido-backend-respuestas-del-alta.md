# Pedido al backend: editar las respuestas del alta de un proveedor (2026-12-09)

De: panel de administración (`autolibre-admin`). Para: Ramiro / Mateo (backend hex).

Tarjeta que destraba: «Panel admin: mejoras del front (tarjeta única)» (https://trello.com/c/jPHmoH4G),
bloque 7. Rama del panel: `modifs-9-12`. Amplía la parte de edición de
[`pedido-backend-respuestas-alta-y-matcheo.md`](pedido-backend-respuestas-alta-y-matcheo.md) (03/12),
que además pide el filtro del matcheo por tipo de vehículo.

## Situación hoy

- La ficha del proveedor (`/partners/:id`) ya muestra, de sólo lectura, el bloque «Respuestas del alta»:
  tipos de vehículo, si es especialista de marca y en cuáles, combustibles, servicios declarados y
  «otro», y cómo nos conoció. Sale de `partner_applications` vía `partners.application_id`.
- Los proveedores sin solicitud (cargados a mano o de la planilla vieja: 45 de 169 activos al 03/12)
  muestran «Sin datos del alta». No hay forma de cargarles estos datos.
- Editar estas respuestas en un proveedor ya publicado no tiene camino: lo que se edita en la solicitud
  (`ops.update_partner_application`, migración 010 del panel) no pasa al partner, y el panel no escribe
  esos campos en `partners` (no existen ahí).

## Pedido

- [ ] Llevar estas respuestas al **partner** (no sólo a la solicitud): `partners.vehicle_types text[]`,
  `partners.brand_specialized boolean`, `partners.how_found text` (+ «otro»), y usar las tablas que ya
  existen para marcas y combustibles (`partner_brands`, `partner_fuel_types`). Copiarlas desde la
  solicitud al aprobar (`POST /admin/partner-applications/:id/approval`) y hacer un backfill de los
  aprobados.
- [ ] `PUT /admin/partners/:id/onboarding-answers` (`AdminGuard`) con
  `{ vehicleTypes, brandSpecialized, brands, fuelTypes, declaredServices, serviceOther, howFound, howFoundOther }`,
  reemplazo completo, que también sirva para los proveedores sin solicitud.
- [ ] Devolverlas en la lectura que use el despacho (para el aviso y, después, el filtro por tipo).

## Por qué

En el AL-1257 se le ofreció una camioneta a un taller que no las toma; ese taller no tiene solicitud,
así que no hay ni dónde anotarlo. Mientras estos datos vivan sólo en la solicitud, un tercio de los
proveedores no los tiene y nadie los puede corregir.

## Listo cuando

- La ficha del proveedor puede editar las respuestas del alta (también sin solicitud) y lo guardado lo
  lee el despacho.
- Un proveedor aprobado desde una solicitud arranca con sus respuestas copiadas.
