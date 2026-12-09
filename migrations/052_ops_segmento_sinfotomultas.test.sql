-- ═══════════════════════════════════════════════════════════════════════════
-- Pruebas de la migración 052 (segmento Sin Fotomultas). BEGIN … ROLLBACK.
-- Pensada para la réplica PGlite (users mínimos + helpers de la 007).
-- ═══════════════════════════════════════════════════════════════════════════

BEGIN;

CREATE TEMP TABLE t_result (caso text, ok boolean, detalle text) ON COMMIT DROP;
CREATE OR REPLACE FUNCTION pg_temp.check(p_caso text, p_ok boolean, p_detalle text DEFAULT NULL)
RETURNS void LANGUAGE sql AS $$ INSERT INTO t_result VALUES (p_caso, p_ok, p_detalle); $$;
CREATE OR REPLACE FUNCTION pg_temp.err(p_sql text)
RETURNS text LANGUAGE plpgsql AS $$
BEGIN EXECUTE p_sql; RETURN NULL; EXCEPTION WHEN OTHERS THEN RETURN SQLERRM; END; $$;

CREATE TEMP TABLE t_fix ON COMMIT DROP AS SELECT gen_random_uuid() AS actor_id, gen_random_uuid() AS u1;
INSERT INTO users (id, email, role, auth_provider, external_auth_id)
SELECT actor_id, 'test-052-' || actor_id || '@example.invalid', 'admin'::user_role, 'clerk'::auth_provider, 'test-052-' || actor_id FROM t_fix
UNION ALL
SELECT u1, 'test-052-' || u1 || '@example.invalid', 'user'::user_role, 'clerk'::auth_provider, 'test-052-' || u1 FROM t_fix;

DO $$
DECLARE f t_fix%ROWTYPE; v text; v_e text; v_n int;
BEGIN
  SELECT * INTO f FROM t_fix;

  PERFORM pg_temp.check('00 sin FK a public',
    NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'ops.sinfotomultas_lead'::regclass AND contype = 'f'));

  v := ops.set_sinfotomultas_lead(f.u1, 'AB123CD', 'notified', 'pending', f.actor_id);
  PERFORM pg_temp.check('01 notificado', v = 'notified');

  v_e := pg_temp.err(format('SELECT ops.set_sinfotomultas_lead(%L, %L, %L, %L, %L)', f.u1, 'AB123CD', 'contracted', 'pending', f.actor_id));
  PERFORM pg_temp.check('02 pisada', v_e LIKE 'SFM_LEAD_CHANGED%', v_e);

  v := ops.set_sinfotomultas_lead(f.u1, 'AB123CD', 'contracted', 'notified', f.actor_id);
  PERFORM pg_temp.check('03 contrato', v = 'contracted');

  v := ops.set_sinfotomultas_lead(f.u1, 'AA000AA', 'discarded', 'pending', f.actor_id);
  PERFORM pg_temp.check('04 otra patente, otra fila', (SELECT count(*) FROM ops.sinfotomultas_lead WHERE user_id = f.u1) = 2);

  v := ops.set_sinfotomultas_lead(f.u1, 'AB123CD', 'pending', 'contracted', f.actor_id);
  PERFORM pg_temp.check('05 pendiente borra', NOT EXISTS (SELECT 1 FROM ops.sinfotomultas_lead WHERE user_id = f.u1 AND plate = 'AB123CD'));

  SELECT count(*) INTO v_n FROM ops.action_log WHERE action = 'sinfotomultas_lead.set' AND actor_id = f.actor_id;
  PERFORM pg_temp.check('06 un log por cambio', v_n = 4, v_n::text);

  v_e := pg_temp.err(format('SELECT ops.set_sinfotomultas_lead(%L, %L, %L, %L, %L)', f.u1, 'ab 123', 'notified', 'pending', f.actor_id));
  PERFORM pg_temp.check('07 patente sin normalizar', v_e LIKE 'INVALID_PLATE%', v_e);

  v_e := pg_temp.err(format('SELECT ops.set_sinfotomultas_lead(%L, %L, %L, %L, %L)', gen_random_uuid(), 'AB123CD', 'notified', 'pending', f.actor_id));
  PERFORM pg_temp.check('08 usuario inexistente', v_e LIKE 'USER_NOT_FOUND%', v_e);

  v_e := pg_temp.err(format('SELECT ops.set_sinfotomultas_lead(%L, %L, %L, %L, NULL)', f.u1, 'AB123CD', 'notified', 'pending'));
  PERFORM pg_temp.check('09 sin actor', v_e LIKE 'ACTOR_REQUIRED%', v_e);
END $$;

CREATE OR REPLACE FUNCTION pg_temp.actor() RETURNS uuid LANGUAGE sql AS $$ SELECT actor_id FROM t_fix $$;
CREATE OR REPLACE FUNCTION pg_temp.u() RETURNS uuid LANGUAGE sql AS $$ SELECT u1 FROM t_fix $$;
PREPARE p052 AS SELECT ops.set_sinfotomultas_lead(p_user_id => $1, p_plate => $2, p_state => $3, p_expected => $4, p_actor_id => $5) AS state;
CREATE TEMP TABLE t_int ON COMMIT DROP AS EXECUTE p052(pg_temp.u(), 'AC999ZZ', 'no_token', 'pending', pg_temp.actor());
SELECT pg_temp.check('10 integracion PREPARE', (SELECT state FROM t_int) = 'no_token');
DEALLOCATE p052;

SELECT caso, CASE WHEN ok THEN 'PASA' ELSE 'FALLA' END AS estado, detalle FROM t_result ORDER BY caso;
SELECT count(*) FILTER (WHERE ok) AS pasaron, count(*) FILTER (WHERE NOT ok) AS fallaron, count(*) AS total FROM t_result;

ROLLBACK;
