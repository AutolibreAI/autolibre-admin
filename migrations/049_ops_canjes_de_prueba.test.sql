-- ═══════════════════════════════════════════════════════════════════════════
-- Pruebas de la migración 049 (canjes de prueba). BEGIN … ROLLBACK.
-- Pensada para la réplica PGlite (users y preferred_partners mínimos + la 007).
-- ═══════════════════════════════════════════════════════════════════════════

BEGIN;

CREATE TEMP TABLE t_result (caso text, ok boolean, detalle text) ON COMMIT DROP;
CREATE OR REPLACE FUNCTION pg_temp.check(p_caso text, p_ok boolean, p_detalle text DEFAULT NULL)
RETURNS void LANGUAGE sql AS $$ INSERT INTO t_result VALUES (p_caso, p_ok, p_detalle); $$;
CREATE OR REPLACE FUNCTION pg_temp.err(p_sql text)
RETURNS text LANGUAGE plpgsql AS $$
BEGIN EXECUTE p_sql; RETURN NULL; EXCEPTION WHEN OTHERS THEN RETURN SQLERRM; END; $$;

CREATE TEMP TABLE t_fix ON COMMIT DROP AS SELECT gen_random_uuid() AS actor_id, gen_random_uuid() AS pp;
INSERT INTO users (id, email, role, auth_provider, external_auth_id)
SELECT actor_id, 'test-049-' || actor_id || '@example.invalid', 'admin'::user_role, 'clerk'::auth_provider, 'test-049-' || actor_id
  FROM t_fix;
INSERT INTO preferred_partners (id) SELECT pp FROM t_fix;

DO $$
DECLARE f t_fix%ROWTYPE; v boolean; v_e text; v_n int;
BEGIN
  SELECT * INTO f FROM t_fix;

  PERFORM pg_temp.check('00 sin FK a public',
    NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'ops.referral_redemption_test'::regclass AND contype = 'f'));

  v := ops.set_referral_redemption_test(f.pp, true, f.actor_id, '  cuenta de Nico  ');
  PERFORM pg_temp.check('01 marca', v AND (SELECT note FROM ops.referral_redemption_test WHERE preferred_partner_id = f.pp) = 'cuenta de Nico');

  v := ops.set_referral_redemption_test(f.pp, true, f.actor_id);
  SELECT count(*) INTO v_n FROM ops.action_log WHERE action = 'referral_redemption.test' AND target_id = f.pp;
  PERFORM pg_temp.check('02 re-marcar no loguea', v AND v_n = 1, v_n::text);

  v := ops.set_referral_redemption_test(f.pp, false, f.actor_id);
  PERFORM pg_temp.check('03 desmarca', NOT v AND NOT EXISTS (SELECT 1 FROM ops.referral_redemption_test WHERE preferred_partner_id = f.pp));

  v_e := pg_temp.err(format('SELECT ops.set_referral_redemption_test(%L, true, %L)', gen_random_uuid(), f.actor_id));
  PERFORM pg_temp.check('04 canje inexistente', v_e LIKE 'REDEMPTION_NOT_FOUND%', v_e);

  v_e := pg_temp.err(format('SELECT ops.set_referral_redemption_test(%L, true, NULL)', f.pp));
  PERFORM pg_temp.check('05 sin actor', v_e LIKE 'ACTOR_REQUIRED%', v_e);

  v_e := pg_temp.err(format('SELECT ops.set_referral_redemption_test(%L, true, %L, %L)', f.pp, f.actor_id, repeat('x', 501)));
  PERFORM pg_temp.check('06 nota larga', v_e LIKE 'NOTE_TOO_LONG%', v_e);
END $$;

CREATE OR REPLACE FUNCTION pg_temp.actor() RETURNS uuid LANGUAGE sql AS $$ SELECT actor_id FROM t_fix $$;
CREATE OR REPLACE FUNCTION pg_temp.pp() RETURNS uuid LANGUAGE sql AS $$ SELECT pp FROM t_fix $$;
PREPARE p049 AS SELECT ops.set_referral_redemption_test(p_preferred_partner_id => $1, p_test => $2, p_actor_id => $3, p_note => $4) AS ok;
CREATE TEMP TABLE t_int ON COMMIT DROP AS EXECUTE p049(pg_temp.pp(), true, pg_temp.actor(), NULL);
SELECT pg_temp.check('07 integracion PREPARE', (SELECT ok FROM t_int));
DEALLOCATE p049;

SELECT caso, CASE WHEN ok THEN 'PASA' ELSE 'FALLA' END AS estado, detalle FROM t_result ORDER BY caso;
SELECT count(*) FILTER (WHERE ok) AS pasaron, count(*) FILTER (WHERE NOT ok) AS fallaron, count(*) AS total FROM t_result;

ROLLBACK;
