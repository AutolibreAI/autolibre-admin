-- ═══════════════════════════════════════════════════════════════════════════
-- Pruebas de la migración 051 (fue y no gastó). BEGIN … ROLLBACK.
-- Pensada para la réplica PGlite (los pedidos sólo llenan `id`).
-- ═══════════════════════════════════════════════════════════════════════════

BEGIN;

CREATE TEMP TABLE t_result (caso text, ok boolean, detalle text) ON COMMIT DROP;
CREATE OR REPLACE FUNCTION pg_temp.check(p_caso text, p_ok boolean, p_detalle text DEFAULT NULL)
RETURNS void LANGUAGE sql AS $$ INSERT INTO t_result VALUES (p_caso, p_ok, p_detalle); $$;
CREATE OR REPLACE FUNCTION pg_temp.err(p_sql text)
RETURNS text LANGUAGE plpgsql AS $$
BEGIN EXECUTE p_sql; RETURN NULL; EXCEPTION WHEN OTHERS THEN RETURN SQLERRM; END; $$;

CREATE TEMP TABLE t_fix ON COMMIT DROP AS SELECT gen_random_uuid() AS actor_id, gen_random_uuid() AS q1;
INSERT INTO users (id, email, role, auth_provider, external_auth_id)
SELECT actor_id, 'test-051-' || actor_id || '@example.invalid', 'admin'::user_role, 'clerk'::auth_provider, 'test-051-' || actor_id
  FROM t_fix;
INSERT INTO quote_requests (id) SELECT q1 FROM t_fix;

DO $$
DECLARE f t_fix%ROWTYPE; v boolean; v_e text; v_n int;
BEGIN
  SELECT * INTO f FROM t_fix;

  PERFORM pg_temp.check('00 sin FK a public',
    NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'ops.quote_request_spend'::regclass AND contype = 'f'));

  v := ops.set_quote_request_spend(f.q1, true, f.actor_id);
  PERFORM pg_temp.check('01 no gasto', v AND (SELECT no_charge FROM ops.quote_request_spend WHERE quote_request_id = f.q1));

  v := ops.set_quote_request_spend(f.q1, true, f.actor_id);
  SELECT count(*) INTO v_n FROM ops.action_log WHERE action = 'quote_request.spend' AND target_id = f.q1;
  PERFORM pg_temp.check('02 mismo valor no loguea', v_n = 1, v_n::text);

  v := ops.set_quote_request_spend(f.q1, false, f.actor_id);
  PERFORM pg_temp.check('03 gasto', NOT v AND NOT (SELECT no_charge FROM ops.quote_request_spend WHERE quote_request_id = f.q1));

  v := ops.set_quote_request_spend(f.q1, NULL, f.actor_id);
  PERFORM pg_temp.check('04 null borra', v IS NULL AND NOT EXISTS (SELECT 1 FROM ops.quote_request_spend WHERE quote_request_id = f.q1));

  v_e := pg_temp.err(format('SELECT ops.set_quote_request_spend(%L, true, %L)', gen_random_uuid(), f.actor_id));
  PERFORM pg_temp.check('05 pedido inexistente', v_e LIKE 'QUOTE_REQUEST_NOT_FOUND%', v_e);

  v_e := pg_temp.err(format('SELECT ops.set_quote_request_spend(%L, true, NULL)', f.q1));
  PERFORM pg_temp.check('06 sin actor', v_e LIKE 'ACTOR_REQUIRED%', v_e);
END $$;

CREATE OR REPLACE FUNCTION pg_temp.actor() RETURNS uuid LANGUAGE sql AS $$ SELECT actor_id FROM t_fix $$;
CREATE OR REPLACE FUNCTION pg_temp.q() RETURNS uuid LANGUAGE sql AS $$ SELECT q1 FROM t_fix $$;
PREPARE p051 AS SELECT ops.set_quote_request_spend(p_quote_request_id => $1, p_no_charge => $2, p_actor_id => $3) AS v;
CREATE TEMP TABLE t_int ON COMMIT DROP AS EXECUTE p051(pg_temp.q(), true, pg_temp.actor());
SELECT pg_temp.check('07 integracion PREPARE', (SELECT v FROM t_int));
DEALLOCATE p051;

SELECT caso, CASE WHEN ok THEN 'PASA' ELSE 'FALLA' END AS estado, detalle FROM t_result ORDER BY caso;
SELECT count(*) FILTER (WHERE ok) AS pasaron, count(*) FILTER (WHERE NOT ok) AS fallaron, count(*) AS total FROM t_result;

ROLLBACK;
