-- ═══════════════════════════════════════════════════════════════════════════
-- 054 — Pedido de «contacto directo» (2026-12-14).
--
-- Alguien pide por WhatsApp el contacto de un taller («necesito un taller de
-- cajas automáticas») y el equipo le pasa el contacto de uno o varios. No hubo
-- despacho (`partner_outreach`) ni propuestas: se registra igual como pedido,
-- para que entre al seguimiento («¿contrataste?») y al cobro por trabajo
-- confirmado.
--
-- El pedido se crea con `ops.create_quote_request` (012/019/036) como todo alta a
-- mano; esto guarda, aparte, QUÉ talleres se le pasaron y CUÁNDO:
--
-- - `ops.quote_request_direct_contact`: una fila por pedido (el día del contacto).
-- - `ops.quote_request_direct_contact_partner`: los talleres, en el orden en que
--   se pasaron. Sin FK a `public` (UUID pelado, validado con EXISTS).
-- - `ops.set_quote_request_direct_contact(...)`: reemplazo completo del conjunto.
--   Mismo conjunto y misma fecha = no-op sin log. NO se borra: un pedido no deja
--   de ser de contacto directo.
--
-- No crea `partner_outreach` (no hubo despacho) ni toca `quote_requests`: lo que
-- el panel hace además (marcarlo contactado y respondido con la cantidad de
-- talleres, para que se pueda declarar el resultado) va por los SP de la 011, en
-- la misma transacción, desde el repo.
-- ═══════════════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS ops.quote_request_direct_contact (
  quote_request_id uuid PRIMARY KEY,
  contacted_on     date        NOT NULL,
  created_by       uuid        NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ops.quote_request_direct_contact_partner (
  quote_request_id uuid NOT NULL REFERENCES ops.quote_request_direct_contact (quote_request_id) ON DELETE CASCADE,
  partner_id       uuid NOT NULL,
  position         int  NOT NULL,
  PRIMARY KEY (quote_request_id, partner_id)
);
CREATE INDEX IF NOT EXISTS idx_ops_qrdcp_partner ON ops.quote_request_direct_contact_partner (partner_id);

CREATE OR REPLACE FUNCTION ops.set_quote_request_direct_contact(
  p_quote_request_id uuid,
  p_partner_ids      uuid[],
  p_contacted_on     date,
  p_actor_id         uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = pg_catalog, public, ops
AS $$
DECLARE
  v_today  date := (now() AT TIME ZONE 'America/Argentina/Buenos_Aires')::date;
  v_before jsonb;
  v_after  jsonb;
  v_n      int;
BEGIN
  PERFORM ops.assert_actor(p_actor_id);
  IF p_quote_request_id IS NULL OR NOT EXISTS (SELECT 1 FROM quote_requests WHERE id = p_quote_request_id) THEN
    RAISE EXCEPTION 'QUOTE_REQUEST_NOT_FOUND: %', p_quote_request_id;
  END IF;
  v_n := coalesce(cardinality(p_partner_ids), 0);
  IF v_n = 0 THEN RAISE EXCEPTION 'DIRECT_CONTACT_PARTNERS_REQUIRED'; END IF;
  IF v_n > 10 THEN RAISE EXCEPTION 'DIRECT_CONTACT_TOO_MANY_PARTNERS'; END IF;
  IF array_position(p_partner_ids, NULL) IS NOT NULL THEN RAISE EXCEPTION 'DIRECT_CONTACT_PARTNERS_REQUIRED'; END IF;
  IF (SELECT count(DISTINCT x) FROM unnest(p_partner_ids) x) <> v_n THEN
    RAISE EXCEPTION 'DIRECT_CONTACT_DUPLICATE_PARTNERS';
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(p_partner_ids) x WHERE NOT EXISTS (SELECT 1 FROM partners p WHERE p.id = x)) THEN
    RAISE EXCEPTION 'PARTNER_NOT_FOUND';
  END IF;
  IF p_contacted_on IS NULL THEN RAISE EXCEPTION 'DIRECT_CONTACT_DATE_REQUIRED'; END IF;
  IF p_contacted_on > v_today THEN RAISE EXCEPTION 'DIRECT_CONTACT_DATE_IN_FUTURE'; END IF;

  PERFORM pg_advisory_xact_lock(hashtext('ops.quote_request_direct_contact:' || p_quote_request_id::text));

  SELECT jsonb_build_object(
           'contacted_on', d.contacted_on,
           'partner_ids', (SELECT coalesce(jsonb_agg(p.partner_id ORDER BY p.position), '[]'::jsonb)
                             FROM ops.quote_request_direct_contact_partner p WHERE p.quote_request_id = d.quote_request_id))
    INTO v_before
    FROM ops.quote_request_direct_contact d WHERE d.quote_request_id = p_quote_request_id;

  v_after := jsonb_build_object('contacted_on', p_contacted_on, 'partner_ids', to_jsonb(p_partner_ids));
  IF v_before IS NOT DISTINCT FROM v_after THEN RETURN v_after; END IF;

  INSERT INTO ops.quote_request_direct_contact (quote_request_id, contacted_on, created_by)
  VALUES (p_quote_request_id, p_contacted_on, p_actor_id)
  ON CONFLICT (quote_request_id) DO UPDATE SET contacted_on = excluded.contacted_on, updated_at = now();

  DELETE FROM ops.quote_request_direct_contact_partner WHERE quote_request_id = p_quote_request_id;
  INSERT INTO ops.quote_request_direct_contact_partner (quote_request_id, partner_id, position)
  SELECT p_quote_request_id, x, i FROM unnest(p_partner_ids) WITH ORDINALITY AS t(x, i);

  PERFORM ops.log_action(p_actor_id, 'quote_request.direct_contact', 'public.quote_requests', p_quote_request_id,
                         v_before, v_after, NULL);
  RETURN v_after;
END;
$$;
