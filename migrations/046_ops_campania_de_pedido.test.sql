-- ═══════════════════════════════════════════════════════════════════════════
-- Pruebas de la migración 046 (la campaña de un pedido en
-- `raw_submission.attribution.utm_campaign`).
--
--   node .claude/skills/db-connect/query.mjs --allow-write \
--        --file migrations/046_ops_campania_de_pedido.test.sql
--
-- o en una réplica PGlite: `tmp/run-046.mjs`.
--
-- Empieza en BEGIN y termina en ROLLBACK; crea su propio actor y sus pedidos.
-- ═══════════════════════════════════════════════════════════════════════════

BEGIN;

CREATE TEMP TABLE t_fix ON COMMIT DROP AS
SELECT gen_random_uuid() AS actor_id,
       gen_random_uuid() AS q1,
       gen_random_uuid() AS q2,
       gen_random_uuid() AS q3,
       gen_random_uuid() AS q4;

INSERT INTO users (id, email, role, auth_provider, external_auth_id)
SELECT actor_id, 'test-046-' || actor_id || '@example.invalid', 'admin'::user_role,
       'clerk'::auth_provider, 'test-046-' || actor_id
  FROM t_fix;

-- q1: alta a mano, sin atribución. q2: web con atribución completa.
-- q3: raw_submission que no es objeto. q4: attribution que no es objeto.
INSERT INTO quote_requests (id, channel, contact_phone, description, raw_submission)
SELECT q1, 'whatsapp'::quote_request_channel, '5491111111111', 'Service 046',
       '{"source": "admin_manual_entry", "enteredBy": "x"}'::jsonb FROM t_fix
UNION ALL
SELECT q2, 'web'::quote_request_channel, '5491122222222', 'Frenos 046',
       '{"description": "Frenos", "attribution": {"utm_source": "meta", "utm_medium": "paid",
         "utm_campaign": "black-friday", "gclid": "abc", "landing_url": "https://autolibre.ai/?gclid=abc"}}'::jsonb FROM t_fix
UNION ALL
SELECT q3, 'web'::quote_request_channel, '5491133333333', 'Otro 046', '[1, 2]'::jsonb FROM t_fix
UNION ALL
SELECT q4, 'web'::quote_request_channel, '5491144444444', 'Otro 046', '{"attribution": "x"}'::jsonb FROM t_fix;

CREATE TEMP TABLE t_result (caso text, ok boolean, detalle text) ON COMMIT DROP;

CREATE OR REPLACE FUNCTION pg_temp.check(p_caso text, p_ok boolean, p_detalle text DEFAULT NULL)
RETURNS void LANGUAGE sql AS $$
  INSERT INTO t_result VALUES (p_caso, p_ok, p_detalle);
$$;

CREATE OR REPLACE FUNCTION pg_temp.err(p_sql text)
RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE p_sql;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RETURN SQLERRM;
END;
$$;

-- ═══ Forma ══════════════════════════════════════════════════════════════════

DO $$
DECLARE v_n int;
BEGIN
  SELECT count(*) INTO v_n FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'ops' AND p.proname IN ('set_quote_request_campaign', '_normalize_quote_campaign');
  PERFORM pg_temp.check('01 dos funciones, sin sobrecargas', v_n = 2, v_n::text);

  SELECT count(*) INTO v_n FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'ops' AND p.proname IN ('set_quote_request_campaign', '_normalize_quote_campaign')
     AND (p.prosecdef OR p.proconfig IS NULL OR NOT EXISTS (
           SELECT 1 FROM unnest(p.proconfig) c WHERE c LIKE 'search_path=%'));
  PERFORM pg_temp.check('02 SECURITY INVOKER y search_path fijo', v_n = 0, v_n::text);
END $$;

-- ═══ Normalización ══════════════════════════════════════════════════════════

DO $$
BEGIN
  PERFORM pg_temp.check('10 trim + minúsculas + espacios a guion',
    ops._normalize_quote_campaign('  Antes de la Ruta  ') = 'antes-de-la-ruta',
    ops._normalize_quote_campaign('  Antes de la Ruta  '));
  PERFORM pg_temp.check('11 sin acentos (también mayúsculas y ñ)',
    ops._normalize_quote_campaign('CAMIÓN Ñandú  Verano') = 'camion-nandu-verano',
    ops._normalize_quote_campaign('CAMIÓN Ñandú  Verano'));
  PERFORM pg_temp.check('12 vacío y NULL = sin campaña',
    ops._normalize_quote_campaign('   ') IS NULL AND ops._normalize_quote_campaign(NULL) IS NULL);
END $$;

-- ═══ Alta y merge ═══════════════════════════════════════════════════════════

DO $$
DECLARE f t_fix; v_r jsonb; v_raw jsonb; v_n int;
BEGIN
  SELECT * INTO f FROM t_fix;

  v_r := ops.set_quote_request_campaign(f.q1, f.actor_id, 'Antes de la Ruta');
  SELECT raw_submission INTO v_raw FROM quote_requests WHERE id = f.q1;
  PERFORM pg_temp.check('20 sin atribución: la crea con utm_campaign normalizada',
    v_raw->'attribution' = '{"utm_campaign": "antes-de-la-ruta"}'::jsonb AND (v_r->>'changed')::boolean, v_raw::text);
  PERFORM pg_temp.check('21 no pisa el resto de raw_submission',
    v_raw->>'source' = 'admin_manual_entry' AND v_raw->>'enteredBy' = 'x', v_raw::text);

  v_r := ops.set_quote_request_campaign(f.q1, f.actor_id, 'antes-de-la-ruta');
  SELECT count(*) INTO v_n FROM ops.action_log WHERE target_id = f.q1 AND action = 'quote_request.set_campaign';
  PERFORM pg_temp.check('22 misma campaña: no-op, una sola entrada de log',
    NOT (v_r->>'changed')::boolean AND v_n = 1, v_n::text);

  v_r := ops.set_quote_request_campaign(f.q2, f.actor_id, 'Antes de la ruta');
  SELECT raw_submission INTO v_raw FROM quote_requests WHERE id = f.q2;
  PERFORM pg_temp.check('23 con atribución web: cambia SÓLO utm_campaign',
    v_raw->'attribution' = '{"utm_source": "meta", "utm_medium": "paid", "utm_campaign": "antes-de-la-ruta",
                             "gclid": "abc", "landing_url": "https://autolibre.ai/?gclid=abc"}'::jsonb
    AND v_raw->>'description' = 'Frenos', v_raw::text);

  SELECT count(*) INTO v_n FROM ops.action_log
   WHERE target_id = f.q2 AND action = 'quote_request.set_campaign'
     AND before = '{"utm_campaign": "black-friday"}'::jsonb
     AND after = '{"utm_campaign": "antes-de-la-ruta"}'::jsonb;
  PERFORM pg_temp.check('24 el log guarda el valor anterior y nada más', v_n = 1, v_n::text);
END $$;

-- ═══ Borrar ═════════════════════════════════════════════════════════════════

DO $$
DECLARE f t_fix; v_raw jsonb;
BEGIN
  SELECT * INTO f FROM t_fix;

  PERFORM ops.set_quote_request_campaign(f.q2, f.actor_id, '');
  SELECT raw_submission INTO v_raw FROM quote_requests WHERE id = f.q2;
  PERFORM pg_temp.check('30 vacío borra sólo utm_campaign',
    NOT (v_raw->'attribution' ? 'utm_campaign') AND v_raw->'attribution'->>'gclid' = 'abc', v_raw::text);

  PERFORM ops.set_quote_request_campaign(f.q1, f.actor_id, NULL);
  SELECT raw_submission INTO v_raw FROM quote_requests WHERE id = f.q1;
  PERFORM pg_temp.check('31 si attribution queda vacía, se saca la clave',
    NOT (v_raw ? 'attribution') AND v_raw->>'source' = 'admin_manual_entry', v_raw::text);
END $$;

-- ═══ Errores ════════════════════════════════════════════════════════════════

DO $$
DECLARE f t_fix; e text;
BEGIN
  SELECT * INTO f FROM t_fix;
  e := pg_temp.err(format('SELECT ops.set_quote_request_campaign(%L, %L, %L)', f.q1, f.actor_id, repeat('a', 101)));
  PERFORM pg_temp.check('40 CAMPAIGN_TOO_LONG', e LIKE 'CAMPAIGN_TOO_LONG%', e);
  e := pg_temp.err(format('SELECT ops.set_quote_request_campaign(%L, %L, %L)', f.q1, f.actor_id, repeat('a', 100)));
  PERFORM pg_temp.check('41 100 caracteres entran', e IS NULL, e);
  e := pg_temp.err(format('SELECT ops.set_quote_request_campaign(%L, %L, %L)', f.q3, f.actor_id, 'x'));
  PERFORM pg_temp.check('42 RAW_SUBMISSION_NOT_OBJECT', e LIKE 'RAW_SUBMISSION_NOT_OBJECT%', e);
  e := pg_temp.err(format('SELECT ops.set_quote_request_campaign(%L, %L, %L)', f.q4, f.actor_id, 'x'));
  PERFORM pg_temp.check('43 ATTRIBUTION_NOT_OBJECT', e LIKE 'ATTRIBUTION_NOT_OBJECT%', e);
  e := pg_temp.err(format('SELECT ops.set_quote_request_campaign(%L, %L, %L)', gen_random_uuid(), f.actor_id, 'x'));
  PERFORM pg_temp.check('44 QUOTE_REQUEST_NOT_FOUND', e LIKE 'QUOTE_REQUEST_NOT_FOUND%', e);
  e := pg_temp.err(format('SELECT ops.set_quote_request_campaign(%L, %L, %L)', f.q1, gen_random_uuid(), 'x'));
  PERFORM pg_temp.check('45 ACTOR_NOT_FOUND', e LIKE 'ACTOR_NOT_FOUND%', e);
  e := pg_temp.err(format('SELECT ops.set_quote_request_campaign(%L, NULL, %L)', f.q1, 'x'));
  PERFORM pg_temp.check('46 ACTOR_REQUIRED', e LIKE 'ACTOR_REQUIRED%', e);
END $$;

-- ═══ Integración: el SQL exacto de quote-requests.repo.ts, sin tipos ═══════

PREPARE p046_campaign AS
SELECT ops.set_quote_request_campaign(
  p_quote_request_id => $1,
  p_actor_id         => $2,
  p_campaign         => $3
) AS r;

CREATE OR REPLACE FUNCTION pg_temp.fix(p_col text) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v uuid;
BEGIN
  EXECUTE format($q$SELECT %I FROM t_fix$q$, p_col) INTO v;
  RETURN v;
END $$;

CREATE TEMP TABLE t_i1 ON COMMIT DROP AS EXECUTE p046_campaign(pg_temp.fix('q2'), pg_temp.fix('actor_id'), 'Antes de la ruta');

DO $$
DECLARE a jsonb;
BEGIN
  SELECT r INTO a FROM t_i1;
  PERFORM pg_temp.check('60 integración: campaña sin tipos', a->>'utm_campaign' = 'antes-de-la-ruta', a::text);
END $$;

DEALLOCATE p046_campaign;

SELECT caso,
       CASE WHEN ok THEN 'PASA' ELSE 'FALLA' END AS estado,
       detalle
  FROM t_result
 ORDER BY caso;

SELECT count(*) FILTER (WHERE ok)     AS pasaron,
       count(*) FILTER (WHERE NOT ok) AS fallaron,
       count(*)                        AS total
  FROM t_result;

ROLLBACK;
