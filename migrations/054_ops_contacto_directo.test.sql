-- ═══════════════════════════════════════════════════════════════════════════
-- Pruebas de la migración 054 (contacto directo). BEGIN … ROLLBACK.
-- Pensada para la réplica PGlite (pedidos y partners mínimos).
-- ═══════════════════════════════════════════════════════════════════════════

BEGIN;

CREATE TEMP TABLE t_result (caso text, ok boolean, detalle text) ON COMMIT DROP;
CREATE OR REPLACE FUNCTION pg_temp.check(p_caso text, p_ok boolean, p_detalle text DEFAULT NULL)
RETURNS void LANGUAGE sql AS $$ INSERT INTO t_result VALUES (p_caso, p_ok, p_detalle); $$;
CREATE OR REPLACE FUNCTION pg_temp.err(p_sql text)
RETURNS text LANGUAGE plpgsql AS $$
BEGIN EXECUTE p_sql; RETURN NULL; EXCEPTION WHEN OTHERS THEN RETURN SQLERRM; END; $$;

CREATE TEMP TABLE t_fix ON COMMIT DROP AS
SELECT gen_random_uuid() AS actor_id, gen_random_uuid() AS q1, gen_random_uuid() AS p1, gen_random_uuid() AS p2;
INSERT INTO users (id, email, role, auth_provider, external_auth_id)
SELECT actor_id, 'test-054-' || actor_id || '@example.invalid', 'admin'::user_role, 'clerk'::auth_provider, 'test-054-' || actor_id
  FROM t_fix;
INSERT INTO quote_requests (id) SELECT q1 FROM t_fix;
INSERT INTO partners (id, name) SELECT p1, 'Taller Uno' FROM t_fix UNION ALL SELECT p2, 'Taller Dos' FROM t_fix;

DO $$
DECLARE f t_fix%ROWTYPE; v jsonb; v_e text; v_n int; v_today date := (now() AT TIME ZONE 'America/Argentina/Buenos_Aires')::date;
BEGIN
  SELECT * INTO f FROM t_fix;

  PERFORM pg_temp.check('00 sin FK a public',
    NOT EXISTS (SELECT 1 FROM pg_constraint c JOIN pg_class r ON r.oid = c.confrelid JOIN pg_namespace n ON n.oid = r.relnamespace
                 WHERE c.contype = 'f' AND n.nspname = 'public'
                   AND c.conrelid IN ('ops.quote_request_direct_contact'::regclass, 'ops.quote_request_direct_contact_partner'::regclass)));
  PERFORM pg_temp.check('00b una sola firma', (SELECT count(*) FROM pg_proc WHERE proname = 'set_quote_request_direct_contact') = 1);
  PERFORM pg_temp.check('00c SECURITY INVOKER', NOT (SELECT prosecdef FROM pg_proc WHERE proname = 'set_quote_request_direct_contact'));

  v := ops.set_quote_request_direct_contact(f.q1, ARRAY[f.p2, f.p1], v_today, f.actor_id);
  PERFORM pg_temp.check('01 alta con dos talleres en orden',
    (SELECT array_agg(partner_id ORDER BY position) FROM ops.quote_request_direct_contact_partner WHERE quote_request_id = f.q1) = ARRAY[f.p2, f.p1]
    AND (SELECT contacted_on FROM ops.quote_request_direct_contact WHERE quote_request_id = f.q1) = v_today);

  v := ops.set_quote_request_direct_contact(f.q1, ARRAY[f.p2, f.p1], v_today, f.actor_id);
  SELECT count(*) INTO v_n FROM ops.action_log WHERE action = 'quote_request.direct_contact' AND target_id = f.q1;
  PERFORM pg_temp.check('02 mismo conjunto no loguea', v_n = 1, v_n::text);

  v := ops.set_quote_request_direct_contact(f.q1, ARRAY[f.p1], v_today - 2, f.actor_id);
  PERFORM pg_temp.check('03 reemplazo completo',
    (SELECT count(*) FROM ops.quote_request_direct_contact_partner WHERE quote_request_id = f.q1) = 1
    AND (SELECT contacted_on FROM ops.quote_request_direct_contact WHERE quote_request_id = f.q1) = v_today - 2);
  SELECT count(*) INTO v_n FROM ops.action_log
   WHERE action = 'quote_request.direct_contact' AND target_id = f.q1 AND before IS NOT NULL;
  PERFORM pg_temp.check('04 log con antes y después', v_n = 1, v_n::text);

  v_e := pg_temp.err(format('SELECT ops.set_quote_request_direct_contact(%L, ARRAY[]::uuid[], %L, %L)', f.q1, v_today, f.actor_id));
  PERFORM pg_temp.check('05 sin talleres', v_e LIKE 'DIRECT_CONTACT_PARTNERS_REQUIRED%', v_e);

  v_e := pg_temp.err(format('SELECT ops.set_quote_request_direct_contact(%L, ARRAY[%L,%L]::uuid[], %L, %L)', f.q1, f.p1, f.p1, v_today, f.actor_id));
  PERFORM pg_temp.check('06 taller repetido', v_e LIKE 'DIRECT_CONTACT_DUPLICATE_PARTNERS%', v_e);

  v_e := pg_temp.err(format('SELECT ops.set_quote_request_direct_contact(%L, ARRAY[%L]::uuid[], %L, %L)', f.q1, gen_random_uuid(), v_today, f.actor_id));
  PERFORM pg_temp.check('07 taller inexistente', v_e LIKE 'PARTNER_NOT_FOUND%', v_e);

  v_e := pg_temp.err(format('SELECT ops.set_quote_request_direct_contact(%L, ARRAY[%L]::uuid[], %L, %L)', f.q1, f.p1, v_today + 2, f.actor_id));
  PERFORM pg_temp.check('08 fecha futura', v_e LIKE 'DIRECT_CONTACT_DATE_IN_FUTURE%', v_e);

  v_e := pg_temp.err(format('SELECT ops.set_quote_request_direct_contact(%L, ARRAY[%L]::uuid[], NULL, %L)', f.q1, f.p1, f.actor_id));
  PERFORM pg_temp.check('09 sin fecha', v_e LIKE 'DIRECT_CONTACT_DATE_REQUIRED%', v_e);

  v_e := pg_temp.err(format('SELECT ops.set_quote_request_direct_contact(%L, ARRAY[%L]::uuid[], %L, %L)', gen_random_uuid(), f.p1, v_today, f.actor_id));
  PERFORM pg_temp.check('10 pedido inexistente', v_e LIKE 'QUOTE_REQUEST_NOT_FOUND%', v_e);

  v_e := pg_temp.err(format('SELECT ops.set_quote_request_direct_contact(%L, ARRAY[%L]::uuid[], %L, NULL)', f.q1, f.p1, v_today));
  PERFORM pg_temp.check('11 sin actor', v_e LIKE 'ACTOR_REQUIRED%', v_e);
END $$;

CREATE OR REPLACE FUNCTION pg_temp.actor() RETURNS uuid LANGUAGE sql AS $$ SELECT actor_id FROM t_fix $$;
CREATE OR REPLACE FUNCTION pg_temp.q() RETURNS uuid LANGUAGE sql AS $$ SELECT q1 FROM t_fix $$;
CREATE OR REPLACE FUNCTION pg_temp.p2() RETURNS uuid[] LANGUAGE sql AS $$ SELECT ARRAY[p2] FROM t_fix $$;
PREPARE p054 AS SELECT ops.set_quote_request_direct_contact(
  p_quote_request_id => $1, p_partner_ids => $2, p_contacted_on => $3, p_actor_id => $4) AS v;
CREATE TEMP TABLE t_int ON COMMIT DROP AS EXECUTE p054(pg_temp.q(), pg_temp.p2(), '2026-12-01', pg_temp.actor());
SELECT pg_temp.check('12 integracion PREPARE', (SELECT v->>'contacted_on' = '2026-12-01' FROM t_int));
DEALLOCATE p054;

SELECT caso, CASE WHEN ok THEN 'PASA' ELSE 'FALLA' END AS estado, detalle FROM t_result ORDER BY caso;
SELECT count(*) FILTER (WHERE ok) AS pasaron, count(*) FILTER (WHERE NOT ok) AS fallaron, count(*) AS total FROM t_result;

ROLLBACK;
