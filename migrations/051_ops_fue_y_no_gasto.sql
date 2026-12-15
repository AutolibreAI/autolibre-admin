-- ═══════════════════════════════════════════════════════════════════════════
-- 051 — «Fue al taller y no gastó (revisión sin cargo)» (2026-12-09).
--
-- Métricas › Cobro por auto necesita saber, de los autos que FUERON al taller,
-- cuántos salieron sin gastar: objetivo < 30 % sobre 20 casos cerrados. El
-- backend no lo guarda (`user_outcome` sólo dice si fue). Mientras no exista
-- (pedido en docs/pedido-backend-metricas-cobro-por-auto.md), el equipo lo
-- carga desde la ficha del pedido, en `ops`, como el resto del flujo de
-- «Cargar resultado» del panel (041, 038).
--
-- Una fila por pedido; `no_charge` true = no gastó, false = gastó. Sin fila =
-- no se sabe (NO es «gastó»). El pedido va por UUID pelado, sin FK.
-- ═══════════════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS ops.quote_request_spend (
  quote_request_id uuid PRIMARY KEY,
  no_charge        boolean     NOT NULL,
  set_at           timestamptz NOT NULL DEFAULT now(),
  set_by           uuid        NOT NULL
);

/** `p_no_charge` NULL borra el dato (vuelve a «no se sabe»). */
CREATE OR REPLACE FUNCTION ops.set_quote_request_spend(
  p_quote_request_id uuid,
  p_no_charge        boolean,
  p_actor_id         uuid
)
RETURNS boolean
LANGUAGE plpgsql
SET search_path = pg_catalog, public, ops
AS $$
DECLARE
  v_before boolean;
BEGIN
  PERFORM ops.assert_actor(p_actor_id);
  IF p_quote_request_id IS NULL THEN RAISE EXCEPTION 'QUOTE_REQUEST_REQUIRED'; END IF;
  IF NOT EXISTS (SELECT 1 FROM quote_requests WHERE id = p_quote_request_id) THEN
    RAISE EXCEPTION 'QUOTE_REQUEST_NOT_FOUND: %', p_quote_request_id;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('ops.quote_request_spend:' || p_quote_request_id::text));
  SELECT no_charge INTO v_before FROM ops.quote_request_spend WHERE quote_request_id = p_quote_request_id;
  IF v_before IS NOT DISTINCT FROM p_no_charge THEN
    RETURN p_no_charge;
  END IF;

  IF p_no_charge IS NULL THEN
    DELETE FROM ops.quote_request_spend WHERE quote_request_id = p_quote_request_id;
  ELSE
    INSERT INTO ops.quote_request_spend (quote_request_id, no_charge, set_by)
    VALUES (p_quote_request_id, p_no_charge, p_actor_id)
    ON CONFLICT (quote_request_id)
      DO UPDATE SET no_charge = excluded.no_charge, set_at = now(), set_by = excluded.set_by;
  END IF;

  PERFORM ops.log_action(p_actor_id, 'quote_request.spend', 'public.quote_requests', p_quote_request_id,
                         jsonb_build_object('no_charge', v_before), jsonb_build_object('no_charge', p_no_charge), NULL);
  RETURN p_no_charge;
END;
$$;
