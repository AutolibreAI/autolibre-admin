# Pedido al backend: sellos de proveedores (2026-11-03)

> **Vigencia (2026-12-16): este pedido quedó reemplazado en parte.** El backend sumó los sellos con
> otro modelo (AUT-149, migración 0178): `seals` (`slug`, `name`, `code_prefix`), `seal_codes` (códigos
> de un solo uso) y `partner_seals` (`source`: `code | admin`, `seal_code_id`, `granted_at`). El panel ya
> los usa: ver `.claude/rules/partner-seals.md`.
>
> - **Reemplazado**: las tablas `seals` y `partner_seals` de «Qué falta», y todo «Qué hay hoy» (el mock
>   de redes y aseguradoras y el importador de CSV se sacaron del panel).
> - **Sin hacer y en pausa** («Sellos completos con filtro»): tipos de sello, estados
>   pendiente/verificado, vencimientos, asignar y revocar a mano, importar el listado de una red,
>   `partners.cuit` y el filtro del catálogo. Si se retoma, hay que rehacer el pedido sobre la 0178.

De: panel de administración (`autolibre-admin`). Para: Ramiro (backend hex).

Tarjeta: [Sellos de proveedores](https://trello.com/c/QcG4ngc8).

Relevado en producción el 2026-11-03 (`autolibre`, `doadmin`, puerto 25060), sólo lectura.

## Qué hay hoy

- **Aliado** es real: `partners.tier = founding`, se cambia desde Perfil en la ficha.
- Redes de talleres y aseguradoras: la tarjeta «Sellos» de la ficha (asignar, verificar, revocar,
  historial, vencido calculado contra hoy) y la pestaña Partners › Sellos (importar el CSV de una
  red y cruzarlo contra los proveedores) son de ejemplo: no se guarda nada.
- El cruce del CSV es real y determinístico: teléfono normalizado (igual que Comercial), dirección
  normalizada, nombre exacto. Nunca por parecido. CUIT se lee pero no cruza: `partners.cuit` no
  existe.

## Qué falta

- [ ] Tabla `seals`: `id`, `slug`, `name`, `kind` (`alliance | network | insurer`),
  `requires_expiry boolean`.
- [ ] Tabla `partner_seals`: `partner_id`, `seal_id`, `status` (`pending | verified | revoked`;
  `expired` se deduce de `expires_at`), `source`, `verified_at`, `expires_at`, `granted_by`,
  `revoked_at`, `revoked_by`. Un vigente por proveedor y por sello.
- [ ] `partners.cuit` (nullable) para cruzar listados por CUIT.
- [ ] `POST /admin/partners/:id/seals` (asignar), `POST /admin/partner-seals/:id/verify`,
  `POST /admin/partner-seals/:id/revoke`.
- [ ] `POST /admin/seal-imports`: filas YA cruzadas y confirmadas por una persona en el panel
  (`partnerId`, `sealId`, `status`, `source`, `expiresAt`). El backend no vuelve a cruzar.
- [ ] Lectura de sellos por proveedor para el filtro del catálogo de la app.

## Permisos

Sólo admins (`AdminGuard`), auditado con el actor de la sesión. La lectura pública (catálogo de la
app) sólo devuelve sellos `verified` y no vencidos.

## Listo cuando

- Asignar, verificar y revocar un sello desde la ficha sobrevive a recargar, con historial.
- Importar un CSV de una red deja asignados los proveedores confirmados, y ninguno dos veces.
- La app puede filtrar el catálogo por sello.

## Preguntas abiertas

1. ¿Aliado pasa a ser un sello más (y `tier` se retira) o conviven?
2. ¿Qué redes y aseguradoras vienen en el primer listado, y qué columnas trae el CSV?
3. ¿El listado de una red alcanza para «verificado», o siempre entra «pendiente»?
4. ¿Un sello vencido se muestra en la app como vencido o desaparece?
