-- ═══════════════════════════════════════════════════════════════════════════
-- Pruebas de la migración 055 (push en lote). BEGIN … ROLLBACK.
-- Pensada para la réplica PGlite: `users`, `expo_push_tokens`,
-- `notification_dispatch_requests` (con su único `(batch_id, user_id)`), la 040
-- (`ops.notification_target`) y la 052 (`ops.sinfotomultas_lead`).
-- ═══════════════════════════════════════════════════════════════════════════

BEGIN;

CREATE TEMP TABLE t_result (caso text, ok boolean, detalle text) ON COMMIT DROP;
CREATE OR REPLACE FUNCTION pg_temp.check(p_caso text, p_ok boolean, p_detalle text DEFAULT NULL)
RETURNS void LANGUAGE sql AS $$ INSERT INTO t_result VALUES (p_caso, p_ok, p_detalle); $$;
CREATE OR REPLACE FUNCTION pg_temp.err(p_sql text)
RETURNS text LANGUAGE plpgsql AS $$
BEGIN EXECUTE p_sql; RETURN NULL; EXCEPTION WHEN OTHERS THEN RETURN SQLERRM; END; $$;

CREATE TEMP TABLE t_fix ON COMMIT DROP AS
SELECT gen_random_uuid() AS actor_id, gen_random_uuid() AS u1, gen_random_uuid() AS u2, gen_random_uuid() AS u3,
       gen_random_uuid() AS b1, gen_random_uuid() AS b2;
INSERT INTO users (id, email, role, auth_provider, external_auth_id)
SELECT actor_id, 'test-055-a@example.invalid', 'admin'::user_role, 'clerk'::auth_provider, 'test-055-a' FROM t_fix
UNION ALL SELECT u1, 'test-055-1@example.invalid', 'user'::user_role, 'clerk'::auth_provider, 'test-055-1' FROM t_fix
UNION ALL SELECT u2, 'test-055-2@example.invalid', 'user'::user_role, 'clerk'::auth_provider, 'test-055-2' FROM t_fix
UNION ALL SELECT u3, 'test-055-3@example.invalid', 'user'::user_role, 'clerk'::auth_provider, 'test-055-3' FROM t_fix;
-- u1 y u3 con dispositivo; u2 sin.
INSERT INTO expo_push_tokens (user_id) SELECT u1 FROM t_fix UNION ALL SELECT u3 FROM t_fix;
-- u3 ya contrató en Sin Fotomultas: no se le cambia el estado.
INSERT INTO ops.sinfotomultas_lead (user_id, plate, state, updated_by) SELECT u3, 'CC333CC', 'contracted', actor_id FROM t_fix;

DO $$
DECLARE f t_fix%ROWTYPE; v jsonb; v_e text; v_n int; v_items jsonb;
BEGIN
  SELECT * INTO f FROM t_fix;

  PERFORM pg_temp.check('00 sin FK a public',
    NOT EXISTS (SELECT 1 FROM pg_constraint c JOIN pg_class r ON r.oid = c.confrelid JOIN pg_namespace n ON n.oid = r.relnamespace
                 WHERE c.contype = 'f' AND n.nspname = 'public'
                   AND c.conrelid IN ('ops.notification_batch'::regclass, 'ops.notification_batch_item'::regclass)));
  PERFORM pg_temp.check('00b una sola firma', (SELECT count(*) FROM pg_proc WHERE proname = 'enqueue_notification_batch') = 1);
  PERFORM pg_temp.check('00c SECURITY INVOKER', NOT (SELECT prosecdef FROM pg_proc WHERE proname = 'enqueue_notification_batch'));

  v_items := jsonb_build_array(
    jsonb_build_object('user_id', f.u1, 'title', 'Reducí tus multas', 'body', 'Ahorrá $120.000 con AutoLibre.', 'refs', jsonb_build_array('AA111AA')),
    jsonb_build_object('user_id', f.u2, 'title', 'Reducí tus multas', 'body', 'Tenés $90.000 en multas.', 'refs', jsonb_build_array('BB222BB')),
    jsonb_build_object('user_id', f.u3, 'title', 'Reducí tus multas', 'body', 'Te ayudamos.', 'refs', jsonb_build_array('CC333CC')));

  v := ops.enqueue_notification_batch(f.b1, 'sinfotomultas', 'Multas 17/12', 'claimed_fines', v_items, f.actor_id);
  PERFORM pg_temp.check('01 encola sólo con dispositivo', (v->>'queued')::int = 2 AND (v->>'no_token')::int = 1, v::text);
  PERFORM pg_temp.check('02 una fila por persona con su texto',
    (SELECT count(*) FROM notification_dispatch_requests WHERE batch_id = f.b1) = 2
    AND (SELECT body FROM notification_dispatch_requests WHERE batch_id = f.b1 AND user_id = f.u1) = 'Ahorrá $120.000 con AutoLibre.');
  PERFORM pg_temp.check('03 sin token no se encola',
    NOT EXISTS (SELECT 1 FROM notification_dispatch_requests WHERE batch_id = f.b1 AND user_id = f.u2)
    AND (SELECT outcome FROM ops.notification_batch_item WHERE batch_id = f.b1 AND user_id = f.u2) = 'no_token');
  PERFORM pg_temp.check('04 Sin Fotomultas: notificado y sin token',
    (SELECT state FROM ops.sinfotomultas_lead WHERE user_id = f.u1 AND plate = 'AA111AA') = 'notified'
    AND (SELECT state FROM ops.sinfotomultas_lead WHERE user_id = f.u2 AND plate = 'BB222BB') = 'no_token');
  PERFORM pg_temp.check('05 no pisa un «Contrató»',
    (SELECT state FROM ops.sinfotomultas_lead WHERE user_id = f.u3 AND plate = 'CC333CC') = 'contracted');
  PERFORM pg_temp.check('06 guarda el objetivo (040)',
    (SELECT action FROM ops.notification_target WHERE kind = 'envio' AND ref_id = f.b1) = 'claimed_fines');

  v := ops.enqueue_notification_batch(f.b1, 'sinfotomultas', 'Multas 17/12', 'claimed_fines', v_items, f.actor_id);
  PERFORM pg_temp.check('07 idempotente: el mismo lote no encola de nuevo',
    (v->>'created')::boolean = false AND (SELECT count(*) FROM notification_dispatch_requests WHERE batch_id = f.b1) = 2, v::text);
  SELECT count(*) INTO v_n FROM ops.action_log WHERE action = 'notification_batch.enqueue' AND target_id = f.b1;
  PERFORM pg_temp.check('08 un solo log por lote', v_n = 1, v_n::text);

  v_e := pg_temp.err(format('SELECT ops.enqueue_notification_batch(%L, %L, %L, NULL, %L, %L)', f.b2, 'csv', 'CSV',
    jsonb_build_array(jsonb_build_object('user_id', f.u1, 'title', repeat('x', 26), 'body', 'ok')), f.actor_id));
  PERFORM pg_temp.check('09 título de más de 25', v_e LIKE 'INVALID_BATCH_TITLE%', v_e);

  v_e := pg_temp.err(format('SELECT ops.enqueue_notification_batch(%L, %L, %L, NULL, %L, %L)', f.b2, 'csv', 'CSV',
    jsonb_build_array(jsonb_build_object('user_id', f.u1, 'title', 'ok', 'body', repeat('x', 91))), f.actor_id));
  PERFORM pg_temp.check('10 cuerpo de más de 90', v_e LIKE 'INVALID_BATCH_BODY%', v_e);

  v_e := pg_temp.err(format('SELECT ops.enqueue_notification_batch(%L, %L, %L, NULL, %L, %L)', f.b2, 'csv', 'CSV',
    jsonb_build_array(jsonb_build_object('user_id', gen_random_uuid(), 'title', 'ok', 'body', 'ok')), f.actor_id));
  PERFORM pg_temp.check('11 usuario inexistente', v_e LIKE 'USER_NOT_FOUND%', v_e);

  v_e := pg_temp.err(format('SELECT ops.enqueue_notification_batch(%L, %L, %L, NULL, %L, %L)', f.b2, 'csv', 'CSV',
    jsonb_build_array(jsonb_build_object('user_id', f.u1, 'title', 'a', 'body', 'b'),
                      jsonb_build_object('user_id', f.u1, 'title', 'c', 'body', 'd')), f.actor_id));
  PERFORM pg_temp.check('12 persona repetida', v_e LIKE 'DUPLICATE_BATCH_USER%', v_e);
  PERFORM pg_temp.check('13 un error no deja el lote a medias',
    NOT EXISTS (SELECT 1 FROM ops.notification_batch WHERE id = f.b2)
    AND NOT EXISTS (SELECT 1 FROM notification_dispatch_requests WHERE batch_id = f.b2));

  v_e := pg_temp.err(format('SELECT ops.enqueue_notification_batch(%L, %L, %L, NULL, %L, %L)', f.b2, 'otro', 'CSV',
    jsonb_build_array(jsonb_build_object('user_id', f.u1, 'title', 'a', 'body', 'b')), f.actor_id));
  PERFORM pg_temp.check('14 origen inválido', v_e LIKE 'INVALID_BATCH_SOURCE%', v_e);

  v_e := pg_temp.err(format('SELECT ops.enqueue_notification_batch(%L, %L, %L, NULL, %L, NULL)', f.b2, 'csv', 'CSV',
    jsonb_build_array(jsonb_build_object('user_id', f.u1, 'title', 'a', 'body', 'b'))));
  PERFORM pg_temp.check('15 sin actor', v_e LIKE 'ACTOR_REQUIRED%', v_e);

  v := ops.enqueue_notification_batch(f.b2, 'csv', 'Prueba CSV', NULL,
    jsonb_build_array(jsonb_build_object('user_id', f.u1, 'title', 'Hola', 'body', 'Probando')), f.actor_id);
  PERFORM pg_temp.check('16 CSV sin objetivo ni patentes',
    (v->>'queued')::int = 1 AND NOT EXISTS (SELECT 1 FROM ops.notification_target WHERE ref_id = f.b2));
END $$;

CREATE OR REPLACE FUNCTION pg_temp.actor() RETURNS uuid LANGUAGE sql AS $$ SELECT actor_id FROM t_fix $$;
CREATE OR REPLACE FUNCTION pg_temp.items() RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_array(jsonb_build_object('user_id', u3, 'title', 'Hola', 'body', 'Integración')) FROM t_fix $$;
PREPARE p055 AS SELECT ops.enqueue_notification_batch(
  p_batch_id => $1, p_source => $2, p_label => $3, p_target_action => $4, p_items => $5, p_actor_id => $6) AS v;
CREATE TEMP TABLE t_int ON COMMIT DROP AS
  EXECUTE p055(gen_random_uuid(), 'csv', 'Integración', NULL, pg_temp.items(), pg_temp.actor());
SELECT pg_temp.check('17 integracion PREPARE', (SELECT (v->>'queued')::int = 1 FROM t_int));
DEALLOCATE p055;

SELECT caso, CASE WHEN ok THEN 'PASA' ELSE 'FALLA' END AS estado, detalle FROM t_result ORDER BY caso;
SELECT count(*) FILTER (WHERE ok) AS pasaron, count(*) FILTER (WHERE NOT ok) AS fallaron, count(*) AS total FROM t_result;

ROLLBACK;
