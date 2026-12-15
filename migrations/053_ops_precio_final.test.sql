-- ═══════════════════════════════════════════════════════════════════════════
-- Pruebas de la migración 053 (precio final y qué le hicieron). BEGIN … ROLLBACK.
-- Pensada para la réplica PGlite (los pedidos sólo llenan `id`), con la 051.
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
SELECT actor_id, 'test-053-' || actor_id || '@example.invalid', 'admin'::user_role, 'clerk'::auth_provider, 'test-053-' || actor_id
  FROM t_fix;
INSERT INTO quote_requests (id) SELECT q1 FROM t_fix;

DO $$
DECLARE f t_fix%ROWTYPE; v jsonb; v_e text; v_n int;
BEGIN
  SELECT * INTO f FROM t_fix;

  PERFORM pg_temp.check('00 sin FK a public',
    NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'ops.quote_request_final_amount'::regclass AND contype = 'f'));
  PERFORM pg_temp.check('00b una sola firma',
    (SELECT count(*) FROM pg_proc WHERE proname = 'set_quote_request_final_amount') = 1);
  PERFORM pg_temp.check('00c SECURITY INVOKER',
    NOT (SELECT prosecdef FROM pg_proc WHERE proname = 'set_quote_request_final_amount'));

  v := ops.set_quote_request_final_amount(f.q1, 185000.456, '  Cambio de pastillas y discos  ', f.actor_id);
  PERFORM pg_temp.check('01 alta con monto y texto',
    (SELECT final_amount = 185000.46 AND work_done_text = 'Cambio de pastillas y discos'
       FROM ops.quote_request_final_amount WHERE quote_request_id = f.q1));
  PERFORM pg_temp.check('02 deriva gastó (051)',
    (SELECT NOT no_charge FROM ops.quote_request_spend WHERE quote_request_id = f.q1));

  v := ops.set_quote_request_final_amount(f.q1, 185000.46, 'Cambio de pastillas y discos', f.actor_id);
  SELECT count(*) INTO v_n FROM ops.quote_request_final_amount_log WHERE quote_request_id = f.q1;
  PERFORM pg_temp.check('03 mismo valor no loguea', v_n = 1, v_n::text);

  v := ops.set_quote_request_final_amount(f.q1, 0, NULL, f.actor_id);
  PERFORM pg_temp.check('04 monto 0 = no gastó',
    (SELECT no_charge FROM ops.quote_request_spend WHERE quote_request_id = f.q1)
    AND (SELECT final_amount = 0 AND work_done_text IS NULL FROM ops.quote_request_final_amount WHERE quote_request_id = f.q1));

  SELECT count(*) INTO v_n FROM ops.quote_request_final_amount_log
   WHERE quote_request_id = f.q1 AND before_final_amount = 185000.46 AND final_amount = 0;
  PERFORM pg_temp.check('05 el historial guarda antes y después', v_n = 1, v_n::text);

  v := ops.set_quote_request_final_amount(f.q1, NULL, 'Sólo la descripción', f.actor_id);
  PERFORM pg_temp.check('06 sin monto no toca el gastó',
    (SELECT no_charge FROM ops.quote_request_spend WHERE quote_request_id = f.q1)
    AND (SELECT final_amount IS NULL FROM ops.quote_request_final_amount WHERE quote_request_id = f.q1));

  v := ops.set_quote_request_final_amount(f.q1, NULL, '   ', f.actor_id);
  PERFORM pg_temp.check('07 los dos vacíos borran',
    NOT EXISTS (SELECT 1 FROM ops.quote_request_final_amount WHERE quote_request_id = f.q1));

  v_e := pg_temp.err(format('SELECT ops.set_quote_request_final_amount(%L, -1, NULL, %L)', f.q1, f.actor_id));
  PERFORM pg_temp.check('08 negativo', v_e LIKE 'INVALID_FINAL_AMOUNT%', v_e);

  v_e := pg_temp.err(format('SELECT ops.set_quote_request_final_amount(%L, 1, %L, %L)', f.q1, repeat('x', 2001), f.actor_id));
  PERFORM pg_temp.check('09 texto largo', v_e LIKE 'WORK_DONE_TEXT_TOO_LONG%', v_e);

  v_e := pg_temp.err(format('SELECT ops.set_quote_request_final_amount(%L, 1, NULL, %L)', gen_random_uuid(), f.actor_id));
  PERFORM pg_temp.check('10 pedido inexistente', v_e LIKE 'QUOTE_REQUEST_NOT_FOUND%', v_e);

  v_e := pg_temp.err(format('SELECT ops.set_quote_request_final_amount(%L, 1, NULL, NULL)', f.q1));
  PERFORM pg_temp.check('11 sin actor', v_e LIKE 'ACTOR_REQUIRED%', v_e);

  SELECT count(*) INTO v_n FROM ops.action_log WHERE action = 'quote_request.final_amount' AND target_id = f.q1;
  PERFORM pg_temp.check('12 action_log por cada cambio', v_n = 4, v_n::text);
END $$;

CREATE OR REPLACE FUNCTION pg_temp.actor() RETURNS uuid LANGUAGE sql AS $$ SELECT actor_id FROM t_fix $$;
CREATE OR REPLACE FUNCTION pg_temp.q() RETURNS uuid LANGUAGE sql AS $$ SELECT q1 FROM t_fix $$;
PREPARE p053 AS SELECT ops.set_quote_request_final_amount(
  p_quote_request_id => $1, p_final_amount => $2, p_work_done_text => $3, p_actor_id => $4) AS v;
CREATE TEMP TABLE t_int ON COMMIT DROP AS EXECUTE p053(pg_temp.q(), '25000', 'Service', pg_temp.actor());
SELECT pg_temp.check('13 integracion PREPARE', (SELECT (v->>'final_amount')::numeric = 25000 FROM t_int));
DEALLOCATE p053;

SELECT caso, CASE WHEN ok THEN 'PASA' ELSE 'FALLA' END AS estado, detalle FROM t_result ORDER BY caso;
SELECT count(*) FILTER (WHERE ok) AS pasaron, count(*) FILTER (WHERE NOT ok) AS fallaron, count(*) AS total FROM t_result;

ROLLBACK;
