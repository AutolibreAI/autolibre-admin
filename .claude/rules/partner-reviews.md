# Reseñas de proveedores y calificaciones de clientes — desde el 2026-12-24

Alcance: `src/lib/partner-reviews.ts`, `src/server/partner-reviews.repo.ts`, `src/fn/partner-reviews.ts`,
`src/components/PartnerReviews.tsx`, las columnas de `/partners/listado` y `/partners/propuestas`, la tarjeta de
`/partners/$partnerId` y la de `/usuarios/:id`.

- **Una sola definición del promedio**, la de la app (backend, `partner-public-rating.policy.ts`): una reseña cuenta
  mientras `quote_requests.user_outcome = 'hired'`, **sin mirar la moderación** del comentario, y se redondea una vez
  (`Math.round(suma * 10 / cantidad) / 10`). La usan la ficha, los listados y `{{calificacion}}` de las plantillas.
  No la reescribas con un `avg()` en otra consulta.
- Sin reseñas es `null` y se muestra «—», nunca 0.
- La ficha lista también las que NO cuentan, y dice por qué.
- `customer_ratings` es la otra dirección (el taller sobre la persona): cuentan todas. Es interno: la app se lo
  muestra a la persona recién con 3.
- La columna de moderación es `comment_status`, y es del comentario, no de las estrellas.
- **Ni una escritura**: no hay moderación desde el panel. Guard con `to_regclass`.
- Tests: `tests/partner-reviews.test.ts`.
