-- ═══════════════════════════════════════════════════════════════════════════
-- 047 — Más orígenes para un pedido cargado a mano (2026-12-03).
--
-- Tarjetas «[Ramiro] Origen de cada pedido (UTM + etiqueta de Google Ads) en
-- /pedido» (la parte del admin) y «Trazabilidad: registrar de dónde viene cada
-- pedido y cada usuario».
--
-- `ops.quote_request_origin` (036) aceptaba siete valores. Se suman cuatro, sin
-- tocar los que hay ni reescribir ninguna fila:
--   google_ads       — Google (pauta)            → grupo «Google»
--   web_organic      — la web, sin pauta         → grupo «Web orgánica»
--   whatsapp_direct  — escribió por WhatsApp     → grupo «WhatsApp directo»
--   app              — vino por la app           → grupo «App»
--
-- La lista de `/leads/pedidos` muestra y filtra por GRUPO
-- (`~/lib/quote-source`, `ORIGIN_TO_GROUP`); los valores viejos se mapean al
-- leer (meta_ads e instagram_organic → Meta; flyer, partner, taller, boca a boca
-- y otro → Otro). Nada se migra.
--
-- Guardrails (ops-write-actions.md): la función se reemplaza con la MISMA firma
-- de la 036 (CREATE OR REPLACE, sin sobrecarga) y el resto del cuerpo queda
-- igual: actor, lock del pedido, log con before/after, mismo estado = no-op.
-- ═══════════════════════════════════════════════════════════════════════════

ALTER TABLE ops.quote_request_origin DROP CONSTRAINT IF EXISTS chk_ops_qro_origin;
ALTER TABLE ops.quote_request_origin ADD CONSTRAINT chk_ops_qro_origin CHECK (
  origin IN ('meta_ads', 'instagram_organic', 'flyer', 'partner', 'workshop', 'word_of_mouth', 'other',
             'google_ads', 'web_organic', 'whatsapp_direct', 'app')
);

CREATE OR REPLACE FUNCTION ops.set_quote_request_origin(
  p_quote_request_id uuid,
  p_actor_id         uuid,
  p_origin           text,
  p_note             text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = pg_catalog, public, ops
AS $$
DECLARE
  v_origin text := nullif(btrim(coalesce(p_origin, '')), '');
  v_before jsonb;
  v_after  jsonb;
BEGIN
  PERFORM ops.assert_actor(p_actor_id);
  -- El pedido tiene que existir (sin FK no hay nada más que lo garantice), y
  -- su lock serializa dos ediciones del mismo origen.
  PERFORM ops._lock_quote_request(p_quote_request_id);

  IF v_origin IS NOT NULL
     AND v_origin NOT IN ('meta_ads', 'instagram_organic', 'flyer', 'partner', 'workshop', 'word_of_mouth', 'other',
                          'google_ads', 'web_organic', 'whatsapp_direct', 'app') THEN
    RAISE EXCEPTION 'INVALID_ORIGIN: %', v_origin;
  END IF;

  SELECT to_jsonb(o) INTO v_before FROM ops.quote_request_origin o WHERE o.quote_request_id = p_quote_request_id;

  IF v_origin IS NULL THEN
    DELETE FROM ops.quote_request_origin WHERE quote_request_id = p_quote_request_id;
  ELSIF v_before IS NULL THEN
    INSERT INTO ops.quote_request_origin (quote_request_id, origin, actor_id)
    VALUES (p_quote_request_id, v_origin, p_actor_id);
  ELSIF v_before->>'origin' <> v_origin THEN
    UPDATE ops.quote_request_origin
       SET origin = v_origin, actor_id = p_actor_id, updated_at = now()
     WHERE quote_request_id = p_quote_request_id;
  END IF;

  SELECT to_jsonb(o) INTO v_after FROM ops.quote_request_origin o WHERE o.quote_request_id = p_quote_request_id;

  IF (v_before->>'origin') IS DISTINCT FROM (v_after->>'origin') THEN
    PERFORM ops.log_action(
      p_actor_id, 'quote_request.set_origin', 'ops.quote_request_origin', p_quote_request_id,
      v_before, v_after, p_note
    );
  END IF;

  RETURN jsonb_build_object('origin', v_after->>'origin');
END;
$$;
