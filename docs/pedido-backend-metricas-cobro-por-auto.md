# Pedido al backend: datos para medir el cobro por auto que va (2026-12-03)

De: panel de administración (`autolibre-admin`). Para: Ramiro (backend hex).

Tarjeta que destraba: «Admin: medir las métricas del modelo de cobro por auto que va»
(https://trello.com/c/g4Xri7eZ), relacionada con «Ordenar las métricas y definir las del cobro por
auto que va» (https://trello.com/c/EHBfcRM7). Rama del panel: `modifs-3-12`.

## Situación hoy

El panel tiene «Métricas › Cobro por auto» (`/metricas/cobro`) con las métricas de las pruebas. Salen
de lo que ya hay (resultados de los pedidos, Liquidaciones y Paquetes), salvo dos que muestran «Sin
dato» porque el dato no se registra en ningún lado:

1. **Autos que fueron al taller y no gastaron (revisión sin cargo)**: objetivo < 30 % sobre 20 casos
   cerrados. Al cerrar un pedido (por la persona en la app o por el equipo) no queda si gastó, ni el
   monto real del trabajo.
2. **Precio por rubro aceptado (lavaderos, gomerías y similares)**: objetivo 10 proveedores que
   aceptan el precio y no se dan de baja. Hoy hay un solo fee para todos (config del panel) y no se
   registra si un proveedor aceptó su precio ni si se dio de baja por el precio.

## Pedido

- [ ] **Monto real del trabajo al declarar el resultado**: en `POST /admin/quote-requests/:id/user-outcome`
  (y en el flujo de la app), con «Fue», un campo opcional `spentAmount` (numeric ≥ 0, ARS) o un booleano
  `noCharge` («revisión sin cargo»). Columna en `quote_requests` (p. ej. `user_outcome_spent_amount`).
- [ ] **Baja de un proveedor con motivo**: hoy `partners.status = 'paused' | 'archived'` no dice por
  qué. Un motivo cerrado (`price`, `no_jobs`, `closed`, `other`) y la fecha, en la tabla o en un log,
  escrito por el caso de uso que pausa/archiva.
- [ ] (Si el precio por rubro se confirma) **Precio por rubro**: dónde vive el precio que se le
  ofrece a cada rubro y si el proveedor lo aceptó (fecha). Puede vivir en el panel (`ops`) si el
  backend no lo necesita: confirmarlo antes de hacer nada.

## Por qué

Las pruebas del modelo vencen el 15/12 y dos de las seis métricas no se pueden medir con lo que hay.
Inventarlas con un proxy (p. ej. "propuesta sin cargo" = "no gastó") daría un número que no es lo
que se quiere saber.

## Listo cuando

- El panel puede contar, entre los «fue» cerrados del período, cuántos no gastaron.
- El panel puede contar los proveedores de un rubro que aceptaron su precio y siguen activos, y los
  que se dieron de baja por el precio.
