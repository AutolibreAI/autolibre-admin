# Pedido al backend: respuestas del alta editables y tipo de vehículo en el matcheo (2026-12-03)

De: panel de administración (`autolibre-admin`). Para: Ramiro (backend hex).

Tarjeta que destraba: «Partners: ver las respuestas del onboarding en el perfil + filtrar el matcheo
por tipo de vehículo» (https://trello.com/c/ndA6FgmR). Rama del panel: `modifs-3-12`.

Relevado en producción el 2026-12-03 (`autolibre`, sólo lectura).

## Situación hoy

- En el AL-1257 (Chevrolet S10 2.8 TD 2013) se le propuso el pedido a Schilder Performance, que no
  recibe camionetas. Nada en el sistema lo sabía.
- El tipo de vehículo que atiende un taller existe sólo en la solicitud de alta
  (`partner_applications.vehicle_types`, texto del formulario: «Autos», «SUVs», «Pickups», «Motos»),
  y se llega por `partners.application_id`.
- De 169 partners activos, **45 no tienen solicitud** (planilla vieja o cargados a mano) y **8 la
  tienen sin tipos**: 53 «sin dato». Schilder es uno de los sin solicitud.
- El catálogo sólo distingue `car` / `motorcycle` (`vehicle_catalogs.vehicle_type`): no hay pickup
  ni SUV.
- Lo que ya hace el panel (sólo lectura): muestra todas las respuestas del alta en la ficha del
  partner, chips de tipo de vehículo y un aviso en cada candidato del despacho y de «Derivar a un
  taller» (moto vs. no moto; «Posible pickup / SUV» por una lista de modelos en
  `src/lib/vehicle-body.ts`), y un filtro por tipo en el listado. **No excluye a nadie.**

## Pedido

- [ ] **Editar desde el admin las respuestas del alta, también en partners sin solicitud** (p. ej.
  cargar «no toma pickups» en Schilder). Dos caminos, decidan ustedes:
  - A: columnas en `partners` (`vehicle_types text[]`, `brand_specialized boolean`, marcas y
    combustibles ya existen en `partner_brands` / `partner_fuel_types`) + `PUT /admin/partners/:id/vehicle-types`
    (`AdminGuard`), copiadas de la solicitud al aprobar.
  - B: permitir editarlas sobre la solicitud y crear una solicitud "manual" para los partners que no
    la tienen.
- [ ] **Excluir del matcheo** (borrador del despacho y candidatos) a los partners cuyo tipo declarado
  no incluye el del pedido. Los que no tienen dato **no** se excluyen. Que el borrador devuelva el
  motivo en `excluded[]` (p. ej. `vehicle_type_mismatch`), así el panel lo muestra.
- [ ] **Guardar el tipo de carrocería del vehículo del pedido** (auto / pickup / SUV / moto): en el
  catálogo (`vehicle_catalogs.body_type`) o inferido al identificar la patente.
- [ ] Si conviene, sumar en el mismo cambio **la gama de autos que atiende el taller** (tarjeta «Alta
  de proveedores: sumar a las preguntas la gama de autos»).

## Por qué

Mandarle un pedido a un taller que no lo puede hacer quema un lugar del despacho y una respuesta del
taller, y demora a la persona. El aviso del panel depende de que el operador lo lea; el filtro tiene
que estar donde se calcula el matcheo.

## Permisos

Sólo admins (`AdminGuard`), con el actor de la sesión.

## Listo cuando

- Desde la ficha de un partner (con o sin solicitud) se pueden cargar los tipos de vehículo por HTTP.
- El borrador del despacho no propone a un taller que declaró no atender ese tipo, y dice por qué.
- El pedido tiene un tipo de carrocería que el panel puede leer, y la lista de modelos de
  `src/lib/vehicle-body.ts` se puede retirar.
