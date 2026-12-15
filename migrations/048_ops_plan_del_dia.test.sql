-- ═══════════════════════════════════════════════════════════════════════════
-- Pruebas de la migración 048 (plan del día). BEGIN … ROLLBACK.
-- Pensada para la réplica PGlite (users mínimos + helpers de la 007).
-- ═══════════════════════════════════════════════════════════════════════════

BEGIN;

CREATE TEMP TABLE t_result (caso text, ok boolean, detalle text) ON COMMIT DROP;
CREATE OR REPLACE FUNCTION pg_temp.check(p_caso text, p_ok boolean, p_detalle text DEFAULT NULL)
RETURNS void LANGUAGE sql AS $$ INSERT INTO t_result VALUES (p_caso, p_ok, p_detalle); $$;
CREATE OR REPLACE FUNCTION pg_temp.err(p_sql text)
RETURNS text LANGUAGE plpgsql AS $$
BEGIN EXECUTE p_sql; RETURN NULL; EXCEPTION WHEN OTHERS THEN RETURN SQLERRM; END; $$;

CREATE TEMP TABLE t_fix ON COMMIT DROP AS SELECT gen_random_uuid() AS actor_id;
INSERT INTO users (id, email, role, auth_provider, external_auth_id)
SELECT actor_id, 'test-048-' || actor_id || '@example.invalid', 'admin'::user_role, 'clerk'::auth_provider, 'test-048-' || actor_id
  FROM t_fix;

DO $$
DECLARE f t_fix%ROWTYPE; v text; v_e text; v_n int;
BEGIN
  SELECT * INTO f FROM t_fix;

  PERFORM pg_temp.check('00 una sola firma',
    (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'ops' AND p.proname = 'set_daily_plan_task') = 1);
  PERFORM pg_temp.check('00b sin FK a public',
    NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'ops.daily_plan_task'::regclass AND contype = 'f'));

  v := ops.set_daily_plan_task('2026-12-09', 'q1:client_info', 'in_progress', 'pending', f.actor_id);
  PERFORM pg_temp.check('01 pendiente a en curso', v = 'in_progress'
    AND (SELECT state FROM ops.daily_plan_task WHERE task_key = 'q1:client_info') = 'in_progress', v);

  v_e := pg_temp.err(format('SELECT ops.set_daily_plan_task(%L, %L, %L, %L, %L)', '2026-12-09', 'q1:client_info', 'done', 'pending', f.actor_id));
  PERFORM pg_temp.check('02 pisada', v_e LIKE 'DAILY_PLAN_TASK_CHANGED%', v_e);

  v := ops.set_daily_plan_task('2026-12-09', 'q1:client_info', 'done', 'in_progress', f.actor_id);
  PERFORM pg_temp.check('03 en curso a hecho', v = 'done', v);

  v := ops.set_daily_plan_task('2026-12-10', 'q1:client_info', 'in_progress', 'pending', f.actor_id);
  PERFORM pg_temp.check('04 otro dia arranca pendiente', v = 'in_progress'
    AND (SELECT count(*) FROM ops.daily_plan_task WHERE task_key = 'q1:client_info') = 2, v);

  v := ops.set_daily_plan_task('2026-12-09', 'q1:client_info', 'pending', 'done', f.actor_id);
  PERFORM pg_temp.check('05 hecho a pendiente borra la fila', v = 'pending'
    AND NOT EXISTS (SELECT 1 FROM ops.daily_plan_task WHERE plan_day = '2026-12-09' AND task_key = 'q1:client_info'), v);

  SELECT count(*) INTO v_n FROM ops.action_log WHERE action = 'daily_plan_task.set' AND actor_id = f.actor_id;
  PERFORM pg_temp.check('06 un log por cambio', v_n = 4, v_n::text);

  v := ops.set_daily_plan_task('2026-12-09', 'q2:stale', 'pending', 'pending', f.actor_id);
  SELECT count(*) INTO v_n FROM ops.action_log WHERE action = 'daily_plan_task.set' AND actor_id = f.actor_id;
  PERFORM pg_temp.check('07 sin cambio no loguea', v = 'pending' AND v_n = 4, v_n::text);

  v_e := pg_temp.err(format('SELECT ops.set_daily_plan_task(%L, %L, %L, %L, %L)', '2026-12-09', 'q1:x', 'hecho', 'pending', f.actor_id));
  PERFORM pg_temp.check('08 estado invalido', v_e LIKE 'INVALID_TASK_STATE%', v_e);

  v_e := pg_temp.err(format('SELECT ops.set_daily_plan_task(%L, %L, %L, %L, NULL)', '2026-12-09', 'q1:x', 'done', 'pending'));
  PERFORM pg_temp.check('09 sin actor', v_e LIKE 'ACTOR_REQUIRED%', v_e);

  v_e := pg_temp.err(format('SELECT ops.set_daily_plan_task(%L, %L, %L, %L, %L)', '2026-12-09', '  ', 'done', 'pending', f.actor_id));
  PERFORM pg_temp.check('10 clave vacia', v_e LIKE 'TASK_KEY_REQUIRED%', v_e);
END $$;

-- Integración con el SQL exacto del repo (parámetros sin tipo, como `pg`).
PREPARE p048 AS SELECT ops.set_daily_plan_task(p_plan_day => $1, p_task_key => $2, p_state => $3, p_expected => $4, p_actor_id => $5) AS state;
CREATE OR REPLACE FUNCTION pg_temp.actor() RETURNS uuid LANGUAGE sql AS $$ SELECT actor_id FROM t_fix $$;
CREATE TEMP TABLE t_int ON COMMIT DROP AS EXECUTE p048('2026-12-11', 'q9:stale', 'done', 'pending', pg_temp.actor());
SELECT pg_temp.check('11 integracion PREPARE', (SELECT state FROM t_int) = 'done');
DEALLOCATE p048;

SELECT caso, CASE WHEN ok THEN 'PASA' ELSE 'FALLA' END AS estado, detalle FROM t_result ORDER BY caso;
SELECT count(*) FILTER (WHERE ok) AS pasaron, count(*) FILTER (WHERE NOT ok) AS fallaron, count(*) AS total FROM t_result;

ROLLBACK;
