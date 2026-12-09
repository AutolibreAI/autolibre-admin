# Pedido al backend: marcar que un taller despachado «no lo toma» (2026-12-09)

De: panel de administración (`autolibre-admin`). Para: Ramiro / Mateo (backend hex).

Tarjeta que destraba: «Panel admin: mejoras del front (tarjeta única)» (https://trello.com/c/jPHmoH4G),
bloque 1, punto 5. Rama del panel: `modifs-9-12`.

## Situación hoy

- La ficha del pedido (`/leads/pedidos/:id`) muestra cada taller despachado con su estado:
  sin respuesta · detalles enviados · le interesa · rechazó · propuesta cargada, a partir de
  `GET /admin/quote-requests/:id/outreach` (y de las propuestas activas del pedido).
- Pasa seguido que un taller contesta «Sí, me interesa» (queda `interested` / `details_sent`) y después,
  al ver los detalles, dice por chat que no lo hace. Caso real: AL-1295 (Autolima, Vasile Mecánica y
  Lomayler, los tres en `details_sent` al 09/12).
- El backend no tiene ninguna transición admin a `declined`: `AdminPartnerOutreachController` sólo
  expone `GET …/dispatch-draft` y `POST …/dispatches` (`git grep` sobre `6ee64fe`, 03/12). El panel no
  escribe `partner_outreach` por SQL (regla del repo: el contacto lo mueve el backend).
- Por eso el botón «No lo toma» está **deshabilitado** con un tooltip que remite a este pedido.

## Pedido

- [ ] `POST /admin/partner-outreach/:id/decline` (`AdminGuard`), cuerpo
  `{ reason?: 'not_rubro' | 'not_brand' | 'no_slot' | 'other', note?: string (≤ 500) }`.
  - Pasa el contacto a `declined` desde `approved`, `template_sent`, `interested` o `details_sent`
    (también después de un «Sí»). Desde `declined` es idempotente (204). Desde `expired`, `failed` o
    `cancelled`: 400 `INVALID_STATE_TRANSITION`.
  - Guarda el motivo y la nota (columnas `decline_reason` / `decline_note` NULLABLE, o en `cancel_reason`
    si prefieren reutilizarla), y quién lo marcó (`declined_by`) con `closed_at = now()`.
  - Libera el lugar del despacho (`slot`) igual que un `declined` del taller, para poder mandárselo a otro.
  - No le manda nada al taller.
- [ ] Devolver `declineReason` (y `declinedBy`) en `GET /admin/quote-requests/:id/outreach`.

## Por qué

Sin esto, el pedido sigue figurando con tres talleres interesados cuando ninguno lo va a hacer: el plan
del día no lo marca como «sin red» y nadie sale a buscar otro taller. El motivo (rubro, marca, turno)
sirve además para corregir los datos del taller y el matcheo.

## Permisos

Sólo admins (`AdminGuard`), con el token de Clerk del admin.

## Listo cuando

- El botón «No lo toma» de la ficha llama al endpoint (en el panel es pasar
  `OUTREACH_DECLINE_AVAILABLE` a `true` en `src/lib/partner-dispatch.ts` y cablear el POST).
- En AL-1295, marcar Autolima «No lo toma · sin turno» lo deja en «Rechazó» al releer, con el motivo.
