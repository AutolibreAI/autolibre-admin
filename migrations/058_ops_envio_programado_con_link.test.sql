-- ═══════════════════════════════════════════════════════════════════════════
-- Pruebas de la migración 058 (lote programado, con link). BEGIN … ROLLBACK.
-- Necesita 007, 040, 052, 055, 056 y las tablas del backend `users`,
-- `expo_push_tokens`, `notifications` y `notification_dispatch_requests` con su
-- columna `link_url` (0194 de autolibre-backend-hex). Datos inventados.
-- ═══════════════════════════════════════════════════════════════════════════

BEGIN;

CREATE TEMP TABLE t_result (caso text, ok boolean, detalle text) ON COMMIT DROP;
CREATE OR REPLACE FUNCTION pg_temp.check(p_caso text, p_ok boolean, p_detalle text DEFAULT NULL)
RETURNS void LANGUAGE sql AS $$ INSERT INTO t_result VALUES (p_caso, coalesce(p_ok, false), p_detalle); $$;
CREATE OR REPLACE FUNCTION pg_temp.err(p_sql text)
RETURNS text LANGUAGE plpgsql AS $$
BEGIN EXECUTE p_sql; RETURN NULL; EXCEPTION WHEN OTHERS THEN RETURN SQLERRM; END; $$;

-- u1 con dispositivo, u2 sin.
CREATE TEMP TABLE t_fix ON COMMIT DROP AS
SELECT gen_random_uuid() AS actor_id, gen_random_uuid() AS u1, gen_random_uuid() AS u2;
INSERT INTO users (id, email, role, auth_provider, external_auth_id)
SELECT actor_id, 'test-058-a@example.invalid', 'admin'::user_role, 'clerk'::auth_provider, 'test-058-a' FROM t_fix
UNION ALL SELECT u1, 'test-058-1@example.invalid', 'user'::user_role, 'clerk'::auth_provider, 'test-058-1' FROM t_fix
UNION ALL SELECT u2, 'test-058-2@example.invalid', 'user'::user_role, 'clerk'::auth_provider, 'test-058-2' FROM t_fix;
INSERT INTO expo_push_tokens (user_id, token) SELECT u1, 'test-058-token' FROM t_fix;

-- Un ítem, y la llamada como texto (para `pg_temp.err`).
CREATE OR REPLACE FUNCTION pg_temp.item(p_user uuid, p_link text DEFAULT NULL) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_strip_nulls(jsonb_build_object('user_id', p_user, 'title', 'Hola', 'body', 'Probando', 'link_url', p_link)); $$;
CREATE OR REPLACE FUNCTION pg_temp.call(p_batch uuid, p_items jsonb, p_at text) RETURNS text LANGUAGE sql AS $$
  SELECT format('SELECT ops.enqueue_notification_batch(%L, %L, %L, NULL, %L, %L, %L)',
                p_batch, 'csv', 'Programado', p_items, (SELECT actor_id FROM t_fix), p_at); $$;

DO $$
DECLARE
  f t_fix%ROWTYPE; v jsonb; v_e text; v_bad text;
  b1 uuid := gen_random_uuid(); b2 uuid := gen_random_uuid(); b3 uuid := gen_random_uuid(); b4 uuid := gen_random_uuid();
  -- Con caracteres escapados y una mayúscula: tiene que llegar byte a byte.
  v_link text := 'https://wa.me/5491100000000?text=Hola%2C%20quiero%20cotizar%20%C3%A1&x=A+b';
BEGIN
  SELECT * INTO f FROM t_fix;

  PERFORM pg_temp.check('00 una sola firma', (SELECT count(*) FROM pg_proc WHERE proname = 'enqueue_notification_batch') = 1);
  PERFORM pg_temp.check('00b SECURITY INVOKER', NOT (SELECT prosecdef FROM pg_proc WHERE proname = 'enqueue_notification_batch'));

  -- ── Programado ──────────────────────────────────────────────────────────
  v := ops.enqueue_notification_batch(b1, 'csv', 'Programado', NULL,
    jsonb_build_array(pg_temp.item(f.u1, v_link), pg_temp.item(f.u2)), f.actor_id, '2099-12-29 10:00');
  PERFORM pg_temp.check('01 programado: sin token también se encola',
    (v->>'queued')::int = 2 AND (v->>'no_token')::int = 0, v::text);
  PERFORM pg_temp.check('02 10:00 de Argentina = 13:00 UTC',
    (SELECT bool_and(scheduled_at = '2099-12-29T13:00:00Z'::timestamptz) FROM notification_dispatch_requests WHERE batch_id = b1));
  PERFORM pg_temp.check('03 link byte a byte, y NULL si no trae',
    (SELECT link_url FROM notification_dispatch_requests WHERE batch_id = b1 AND user_id = f.u1) = v_link
    AND (SELECT link_url IS NULL FROM notification_dispatch_requests WHERE batch_id = b1 AND user_id = f.u2));
  PERFORM pg_temp.check('04 el ítem guarda su instante',
    (SELECT count(*) FROM ops.notification_batch_item
      WHERE batch_id = b1 AND scheduled_at = '2099-12-29T13:00:00Z' AND cancelled_at IS NULL AND outcome = 'queued') = 2);

  SET LOCAL TimeZone = 'Asia/Tokyo';
  PERFORM ops.enqueue_notification_batch(b2, 'csv', 'Programado', NULL,
    jsonb_build_array(pg_temp.item(f.u1)), f.actor_id, '2099-12-30 10:00');
  SET LOCAL TimeZone = 'UTC';
  PERFORM pg_temp.check('05 no depende de la zona de la sesión; misma persona en otra fecha vale',
    (SELECT scheduled_at FROM notification_dispatch_requests WHERE batch_id = b2) = '2099-12-30T13:00:00Z'::timestamptz);

  -- ── Repetir ─────────────────────────────────────────────────────────────
  v := ops.enqueue_notification_batch(b1, 'csv', 'Programado', NULL,
    jsonb_build_array(pg_temp.item(f.u1, v_link), pg_temp.item(f.u2)), f.actor_id, '2099-12-29 10:00');
  PERFORM pg_temp.check('06 reintento del mismo lote: no duplica',
    (v->>'created')::boolean = false AND (SELECT count(*) FROM notification_dispatch_requests WHERE batch_id = b1) = 2, v::text);
  v := ops.enqueue_notification_batch(b1, 'csv', 'Programado', NULL,
    jsonb_build_array(pg_temp.item(f.u1)), f.actor_id, '2000-01-01 10:00');
  PERFORM pg_temp.check('07 reintento cuando la hora ya pasó: devuelve lo que hay, no falla',
    (v->>'created')::boolean = false, v::text);

  v_e := pg_temp.err(pg_temp.call(b3, jsonb_build_array(pg_temp.item(f.u1)), '2099-12-29 10:00'));
  PERFORM pg_temp.check('08 mismo archivo con otro lote: ALREADY_SCHEDULED', v_e LIKE 'ALREADY_SCHEDULED%', v_e);
  PERFORM pg_temp.check('09 y no escribe nada',
    NOT EXISTS (SELECT 1 FROM ops.notification_batch WHERE id = b3)
    AND NOT EXISTS (SELECT 1 FROM notification_dispatch_requests WHERE batch_id = b3));
  v_e := pg_temp.err(format(
    'INSERT INTO ops.notification_batch_item (batch_id, user_id, title, body, outcome, scheduled_at) VALUES (%L, %L, %L, %L, %L, %L)',
    b2, f.u2, 'a', 'b', 'queued', '2099-12-29T13:00:00Z'));
  PERFORM pg_temp.check('10 el índice único lo respalda', v_e LIKE '%idx_ops_nbi_user_scheduled_unique%', v_e);
  UPDATE ops.notification_batch_item SET cancelled_at = now() WHERE batch_id = b1 AND user_id = f.u1;
  PERFORM ops.enqueue_notification_batch(b3, 'csv', 'Programado', NULL,
    jsonb_build_array(pg_temp.item(f.u1)), f.actor_id, '2099-12-29 10:00');
  PERFORM pg_temp.check('11 lo cancelado se puede volver a programar',
    EXISTS (SELECT 1 FROM notification_dispatch_requests WHERE batch_id = b3 AND user_id = f.u1));

  -- ── Errores ─────────────────────────────────────────────────────────────
  v_e := pg_temp.err(pg_temp.call(b4, jsonb_build_array(pg_temp.item(f.u1)), '2020-01-01 10:00'));
  PERFORM pg_temp.check('12 pasado: SEND_AT_IN_PAST', v_e LIKE 'SEND_AT_IN_PAST%', v_e);
  v_e := pg_temp.err(pg_temp.call(b4, jsonb_build_array(pg_temp.item(f.u1)),
    (now() AT TIME ZONE 'America/Argentina/Buenos_Aires')::text));
  PERFORM pg_temp.check('13 exactamente ahora: SEND_AT_IN_PAST', v_e LIKE 'SEND_AT_IN_PAST%', v_e);
  FOREACH v_bad IN ARRAY ARRAY['', 'http://wa.me/1', 'https://wa.me/', 'https://wa.me', 'https://wa.me.evil.com/1',
                               'https://wa.me@evil.com/1', 'https://evil.com/wa.me/1', 'whatsapp://send', ' https://wa.me/1',
                               'https://wa.me/1?text=a b', 'https://wa.me/' || repeat('1', 487)] LOOP
    v_e := pg_temp.err(pg_temp.call(b4, jsonb_build_array(pg_temp.item(f.u1, v_bad)), NULL));
    PERFORM pg_temp.check('14 link inválido: «' || left(v_bad, 30) || '»', v_e LIKE 'INVALID_BATCH_LINK%', v_e);
  END LOOP;
  PERFORM pg_temp.check('15 ningún error deja el lote a medias', NOT EXISTS (SELECT 1 FROM ops.notification_batch WHERE id = b4));

  -- ── Sin fecha: igual que la 055 ─────────────────────────────────────────
  v := ops.enqueue_notification_batch(b4, 'csv', 'Ahora', NULL,
    jsonb_build_array(pg_temp.item(f.u1, 'https://wa.me/' || repeat('1', 486)), pg_temp.item(f.u2)), f.actor_id);
  PERFORM pg_temp.check('16 sin fecha: sale ahora y sin token no se encola',
    (v->>'queued')::int = 1 AND (v->>'no_token')::int = 1
    AND (SELECT scheduled_at FROM notification_dispatch_requests WHERE batch_id = b4) = now(), v::text);
  PERFORM pg_temp.check('17 link de 500 justos',
    (SELECT char_length(link_url) FROM notification_dispatch_requests WHERE batch_id = b4) = 500);
  PERFORM pg_temp.check('18 el ítem inmediato no ocupa un instante',
    (SELECT bool_and(scheduled_at IS NULL) FROM ops.notification_batch_item WHERE batch_id = b4));

  -- ── Tope semanal ────────────────────────────────────────────────────────
  -- u1 tiene 2 programadas en 2099 y 1 que sale ahora; u2, sólo 1 en 2099.
  PERFORM pg_temp.check('19 el tope de hoy no cuenta lo programado a futuro',
    ops.weekly_notification_count(f.u1, now()) = 1 AND ops.weekly_notification_count(f.u2, now()) = 0,
    ops.weekly_notification_count(f.u1, now()) || ' ' || ops.weekly_notification_count(f.u2, now()));
  PERFORM pg_temp.check('20 llegada la fecha, sí cuenta', ops.weekly_notification_count(f.u2, '2099-12-29T13:00:00Z') = 1);
END $$;

-- Con parámetros nombrados y tipados, como llama el panel.
CREATE OR REPLACE FUNCTION pg_temp.actor() RETURNS uuid LANGUAGE sql AS $$ SELECT actor_id FROM t_fix $$;
CREATE OR REPLACE FUNCTION pg_temp.items() RETURNS jsonb LANGUAGE sql AS $$ SELECT jsonb_build_array(pg_temp.item(u2)) FROM t_fix $$;
PREPARE p058 AS SELECT ops.enqueue_notification_batch(
  p_batch_id => $1, p_source => $2, p_label => $3, p_target_action => $4, p_items => $5::jsonb, p_actor_id => $6,
  p_send_at_local => $7::timestamp) AS v;
CREATE TEMP TABLE t_int ON COMMIT DROP AS
  EXECUTE p058(gen_random_uuid(), 'csv', 'Integración', NULL, pg_temp.items(), pg_temp.actor(), '2099-12-31 09:30');
SELECT pg_temp.check('21 integracion PREPARE', (SELECT (v->>'queued')::int = 1 FROM t_int));
DEALLOCATE p058;

SELECT caso, CASE WHEN ok THEN 'PASA' ELSE 'FALLA' END AS estado, detalle FROM t_result ORDER BY caso;
SELECT count(*) FILTER (WHERE ok) AS pasaron, count(*) FILTER (WHERE NOT ok) AS fallaron, count(*) AS total FROM t_result;

ROLLBACK;
