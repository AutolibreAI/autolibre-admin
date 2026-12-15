-- ═══════════════════════════════════════════════════════════════════════════
-- Pruebas de la migración 047 (más orígenes para un pedido cargado a mano).
-- BEGIN … ROLLBACK; crea su propio actor y su pedido.
-- ═══════════════════════════════════════════════════════════════════════════

BEGIN;

CREATE TEMP TABLE t_result (caso text, ok boolean, detalle text) ON COMMIT DROP;
CREATE OR REPLACE FUNCTION pg_temp.check(p_caso text, p_ok boolean, p_detalle text DEFAULT NULL)
RETURNS void LANGUAGE sql AS $$ INSERT INTO t_result VALUES (p_caso, p_ok, p_detalle); $$;

CREATE TEMP TABLE t_fix ON COMMIT DROP AS
SELECT gen_random_uuid() AS actor_id, gen_random_uuid() AS q1;

INSERT INTO users (id, email, role, auth_provider, external_auth_id)
SELECT actor_id, 'test-047-' || actor_id || '@example.invalid', 'admin'::user_role,
       'clerk'::auth_provider, 'test-047-' || actor_id
  FROM t_fix;

INSERT INTO quote_requests (id, channel, contact_phone, description, raw_submission)
SELECT q1, 'whatsapp'::quote_request_channel, '5491111111111', 'Service 047',
       '{"source": "admin_manual_entry"}'::jsonb FROM t_fix;

-- 01 · Una sola firma (sin sobrecarga).
SELECT pg_temp.check('01 una sola set_quote_request_origin',
  (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'ops' AND p.proname = 'set_quote_request_origin') = 1);

-- 02..05 · Los cuatro valores nuevos se guardan.
DO $$
DECLARE v text; f t_fix%ROWTYPE; r jsonb; i int := 2;
BEGIN
  SELECT * INTO f FROM t_fix;
  FOREACH v IN ARRAY ARRAY['google_ads', 'web_organic', 'whatsapp_direct', 'app'] LOOP
    r := ops.set_quote_request_origin(f.q1, f.actor_id, v);
    PERFORM pg_temp.check(lpad(i::text, 2, '0') || ' guarda ' || v, r->>'origin' = v, r::text);
    i := i + 1;
  END LOOP;
END $$;

-- 06 · Un valor viejo sigue andando.
SELECT pg_temp.check('06 meta_ads sigue',
  (ops.set_quote_request_origin((SELECT q1 FROM t_fix), (SELECT actor_id FROM t_fix), 'meta_ads'))->>'origin' = 'meta_ads');

-- 07 · Un valor fuera del catálogo se rechaza.
DO $$
DECLARE f t_fix%ROWTYPE;
BEGIN
  SELECT * INTO f FROM t_fix;
  BEGIN
    PERFORM ops.set_quote_request_origin(f.q1, f.actor_id, 'tiktok');
    PERFORM pg_temp.check('07 rechaza tiktok', false, 'no tiró');
  EXCEPTION WHEN OTHERS THEN
    PERFORM pg_temp.check('07 rechaza tiktok', SQLERRM LIKE 'INVALID_ORIGIN%', SQLERRM);
  END;
END $$;

-- 08 · El CHECK de la tabla acepta los nuevos (un INSERT directo no pasa por el SP).
DO $$
BEGIN
  INSERT INTO ops.quote_request_origin (quote_request_id, origin, actor_id)
  VALUES (gen_random_uuid(), 'google_ads', gen_random_uuid());
  PERFORM pg_temp.check('08 CHECK acepta google_ads', true);
EXCEPTION WHEN OTHERS THEN
  PERFORM pg_temp.check('08 CHECK acepta google_ads', false, SQLERRM);
END $$;

-- 09 · Cada cambio queda en el log (cinco cambios: 4 nuevos + meta_ads).
SELECT pg_temp.check('09 log',
  (SELECT count(*) FROM ops.action_log
    WHERE target_id = (SELECT q1 FROM t_fix) AND action = 'quote_request.set_origin') = 5);

SELECT caso, ok, detalle FROM t_result ORDER BY caso;

ROLLBACK;
