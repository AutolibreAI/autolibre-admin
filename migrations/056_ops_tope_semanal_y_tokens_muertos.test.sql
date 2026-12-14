-- ═══════════════════════════════════════════════════════════════════════════
-- Pruebas de la migración 056 (tope semanal global y tokens muertos).
--
-- BEGIN … ROLLBACK. Necesita 007, 014, 033, 034 (y 050 si está) y las tablas
-- del backend `expo_push_tokens`, `notifications` y
-- `notification_dispatch_requests`. Pensada para la RÉPLICA, igual que la 034:
-- los destinatarios salen de `ops.resolve_audience` sobre TODA la base, y los
-- números esperados suponen que los únicos usuarios son los de esta suite.
-- ═══════════════════════════════════════════════════════════════════════════

BEGIN;

CREATE TEMP TABLE t_result (caso text, ok boolean, detalle text) ON COMMIT DROP;

CREATE OR REPLACE FUNCTION pg_temp.check(p_caso text, p_ok boolean, p_detalle text DEFAULT NULL)
RETURNS void LANGUAGE sql AS $$
  INSERT INTO t_result VALUES (p_caso, coalesce(p_ok, false), p_detalle);
$$;

-- ── Fixtures ───────────────────────────────────────────────────────────────

CREATE TEMP TABLE t_u (label text PRIMARY KEY, id uuid NOT NULL) ON COMMIT DROP;
INSERT INTO t_u VALUES
  ('actor', gen_random_uuid()),  -- admin, sin dispositivo
  ('ua',    gen_random_uuid()),  -- con dispositivo, ya recibió 1 aviso esta semana
  ('ub',    gen_random_uuid()),  -- con dispositivo, sin avisos
  ('ud',    gen_random_uuid()),  -- token MUERTO (último envío: not registered)
  ('ur',    gen_random_uuid());  -- falló not registered, pero re-registró el token después

CREATE OR REPLACE FUNCTION pg_temp.uid(p_label text) RETURNS uuid LANGUAGE sql AS $$
  SELECT id FROM t_u WHERE label = p_label;
$$;

INSERT INTO users (id, email, role, auth_provider, external_auth_id)
SELECT id, 'test-056-' || label || '-' || id || '@example.invalid',
       CASE label WHEN 'actor' THEN 'admin'::user_role ELSE 'user'::user_role END,
       'clerk'::auth_provider, 'test-056-' || id
  FROM t_u;

INSERT INTO expo_push_tokens (user_id, updated_at)
SELECT id, '2026-03-01T00:00:00Z' FROM t_u WHERE label IN ('ua', 'ub', 'ud');
INSERT INTO expo_push_tokens (user_id, updated_at)
SELECT id, '2026-03-05T00:00:00Z' FROM t_u WHERE label = 'ur';

-- ua: un aviso entregado hace 2 días (cuenta en la semana).
INSERT INTO notifications (user_id, source_type, status, delivery_status, sent_at, created_at)
SELECT id, 'broadcast', 'sent', 'sent', '2026-03-08T12:00:00Z', '2026-03-08T12:00:00Z'
  FROM t_u WHERE label = 'ua';
-- ua: otro de hace 10 días (NO cuenta).
INSERT INTO notifications (user_id, source_type, status, delivery_status, sent_at, created_at)
SELECT id, 'broadcast', 'sent', 'sent', '2026-02-28T12:00:00Z', '2026-02-28T12:00:00Z'
  FROM t_u WHERE label = 'ua';
-- ud y ur: el último intento falló por FCM not registered (el 03/03).
INSERT INTO notifications (user_id, source_type, status, delivery_status, delivery_error, sent_at, created_at)
SELECT id, 'broadcast', 'sent', 'failed', 'The recipient device is not registered with FCM.',
       '2026-03-03T12:00:00Z', '2026-03-03T12:00:00Z'
  FROM t_u WHERE label IN ('ud', 'ur');

UPDATE ops.notification_schedule SET active = false WHERE active;

CREATE TEMP TABLE t_s (label text PRIMARY KEY, id uuid NOT NULL) ON COMMIT DROP;
CREATE OR REPLACE FUNCTION pg_temp.sid(p_label text) RETURNS uuid LANGUAGE sql AS $$
  SELECT id FROM t_s WHERE label = p_label;
$$;

-- Regla diaria a las 09:00 de Buenos Aires, activa, para usuarios no admin.
CREATE OR REPLACE FUNCTION pg_temp.mk(p_label text) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v uuid;
BEGIN
  v := (ops.create_notification_schedule('056 ' || p_label, 'Título 056', 'Cuerpo 056',
        '[{"field":"isAdmin","op":"no"}]'::jsonb,
        '{"kind":"daily","atHour":9,"atMinute":0}'::jsonb, '2026-01-01'::date, pg_temp.uid('actor'),
        NULL, NULL, true, false)->>'id')::uuid;
  UPDATE ops.notification_schedule SET activated_at = '2020-01-01T00:00:00Z', active = true WHERE id = v;
  INSERT INTO t_s VALUES (p_label, v);
  RETURN v;
END;
$$;

CREATE OR REPLACE FUNCTION pg_temp.got(p_label text) RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(string_agg(t.label, ',' ORDER BY t.label), '')
    FROM notification_dispatch_requests q
    JOIN ops.notification_schedule_run r ON r.id = q.batch_id
    JOIN t_u t ON t.id = q.user_id
   WHERE r.schedule_id = pg_temp.sid(p_label);
$$;

CREATE OR REPLACE FUNCTION pg_temp.capped(p_label text) RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(string_agg(t.label || ':' || c.week_count, ',' ORDER BY t.label), '')
    FROM ops.notification_cap_skip c
    JOIN ops.notification_schedule_run r ON r.id = c.run_id
    JOIN t_u t ON t.id = c.user_id
   WHERE r.schedule_id = pg_temp.sid(p_label);
$$;

-- ═══════════════════════════════════════════════════════════════════════════
-- 01–09 Forma y configuración
-- ═══════════════════════════════════════════════════════════════════════════

DO $$
DECLARE v int; v_n int;
BEGIN
  SELECT weekly_cap INTO v FROM ops.notification_settings WHERE id = 1;
  PERFORM pg_temp.check('01 el tope arranca en 3', v = 3, v::text);

  SELECT count(*) INTO v_n FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'ops' AND p.proname = '_enqueue_due_notifications_at';
  PERFORM pg_temp.check('02 el motor no quedó sobrecargado', v_n = 1, v_n::text);

  SELECT count(*) INTO v_n FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid JOIN pg_namespace n ON n.oid = t.relnamespace
    JOIN pg_class rt ON rt.oid = c.confrelid JOIN pg_namespace rn ON rn.oid = rt.relnamespace
   WHERE c.contype = 'f' AND n.nspname = 'ops' AND rn.nspname = 'public';
  PERFORM pg_temp.check('03 ninguna FK de ops a public', v_n = 0, v_n::text);

  BEGIN
    PERFORM ops.set_notification_weekly_cap(0, pg_temp.uid('actor'));
    PERFORM pg_temp.check('04 tope 0 se rechaza', false);
  EXCEPTION WHEN OTHERS THEN
    PERFORM pg_temp.check('04 tope 0 se rechaza', SQLERRM LIKE 'INVALID_WEEKLY_CAP%', SQLERRM);
  END;

  BEGIN
    PERFORM ops.set_notification_weekly_cap(22, pg_temp.uid('actor'));
    PERFORM pg_temp.check('05 tope 22 se rechaza', false);
  EXCEPTION WHEN OTHERS THEN
    PERFORM pg_temp.check('05 tope 22 se rechaza', SQLERRM LIKE 'INVALID_WEEKLY_CAP%', SQLERRM);
  END;

  BEGIN
    PERFORM ops.set_notification_weekly_cap(3, NULL);
    PERFORM pg_temp.check('06 sin actor se rechaza', false);
  EXCEPTION WHEN OTHERS THEN
    PERFORM pg_temp.check('06 sin actor se rechaza', SQLERRM LIKE 'ACTOR_%', SQLERRM);
  END;

  SELECT count(*) INTO v_n FROM ops.action_log WHERE action = 'notification_settings.weekly_cap';
  v := ops.set_notification_weekly_cap(3, pg_temp.uid('actor'));
  PERFORM pg_temp.check('07 mismo valor: no-op sin log',
    v = 3 AND (SELECT count(*) FROM ops.action_log WHERE action = 'notification_settings.weekly_cap') = v_n);

  v := ops.set_notification_weekly_cap(5, pg_temp.uid('actor'));
  PERFORM pg_temp.check('08 cambiar el tope: queda y deja log',
    v = 5 AND (SELECT weekly_cap FROM ops.notification_settings WHERE id = 1) = 5
      AND EXISTS (SELECT 1 FROM ops.action_log WHERE action = 'notification_settings.weekly_cap'
                     AND after->>'weekly_cap' = '5' AND before->>'weekly_cap' = '3'));
  PERFORM ops.set_notification_weekly_cap(3, pg_temp.uid('actor'));
EXCEPTION WHEN OTHERS THEN
  PERFORM pg_temp.check('0x forma y configuración', false, SQLERRM);
END $$;

-- ═══════════════════════════════════════════════════════════════════════════
-- 10–19 Dispositivo vivo y conteo semanal
-- ═══════════════════════════════════════════════════════════════════════════

DO $$
BEGIN
  PERFORM pg_temp.check('10 ua tiene dispositivo vivo', ops.user_has_live_device(pg_temp.uid('ua')));
  PERFORM pg_temp.check('11 ud: token muerto (not registered) no cuenta como vivo',
    NOT ops.user_has_live_device(pg_temp.uid('ud')));
  PERFORM pg_temp.check('12 ur: re-registró el token después del fallo, vuelve a estar vivo',
    ops.user_has_live_device(pg_temp.uid('ur')));
  PERFORM pg_temp.check('13 actor sin tokens: no vivo', NOT ops.user_has_live_device(pg_temp.uid('actor')));
  PERFORM pg_temp.check('14 ua lleva 1 aviso en los 7 días al 10/03 (el de hace 10 días no)',
    ops.weekly_notification_count(pg_temp.uid('ua'), '2026-03-10T12:30:00Z') = 1,
    ops.weekly_notification_count(pg_temp.uid('ua'), '2026-03-10T12:30:00Z')::text);
  PERFORM pg_temp.check('15 ub lleva 0',
    ops.weekly_notification_count(pg_temp.uid('ub'), '2026-03-10T12:30:00Z') = 0);
EXCEPTION WHEN OTHERS THEN
  PERFORM pg_temp.check('1x dispositivo y conteo', false, SQLERRM);
END $$;

-- ═══════════════════════════════════════════════════════════════════════════
-- 20–29 Tres reglas el mismo día, tope 3: ua (1 previo) recibe sólo 2
-- ═══════════════════════════════════════════════════════════════════════════

DO $$
DECLARE v_n int; v_run record;
BEGIN
  PERFORM pg_temp.mk('r1');
  PERFORM pg_temp.mk('r2');
  PERFORM pg_temp.mk('r3');

  -- 09:00 de Buenos Aires = 12:00 UTC.
  SELECT count(*) INTO v_n FROM ops._enqueue_due_notifications_at('2026-03-10T12:30:00Z');
  PERFORM pg_temp.check('20 el tick procesó las tres reglas', v_n = 3, v_n::text);

  -- Las tres reglas se crean en la misma transacción (mismo created_at): el
  -- orden entre ellas es por id, así que no se fija cuál de las tres saltea.
  PERFORM pg_temp.check('21 ub y ur reciben las tres; ud (token muerto) ninguna',
    (SELECT bool_and(pg_temp.got(l) LIKE '%ub,ur' AND pg_temp.got(l) NOT LIKE '%ud%') FROM unnest(ARRAY['r1','r2','r3']) l),
    pg_temp.got('r1') || ' | ' || pg_temp.got('r2') || ' | ' || pg_temp.got('r3'));
  PERFORM pg_temp.check('22 ua (con 1 previo) recibe sólo 2 de las 3: llega al tope de 3',
    (SELECT count(*) FROM unnest(ARRAY['r1','r2','r3']) l WHERE pg_temp.got(l) LIKE 'ua,%') = 2);
  PERFORM pg_temp.check('23 la que la salteó la registra, con su conteo semanal',
    (SELECT string_agg(pg_temp.capped(l), '') FROM unnest(ARRAY['r1','r2','r3']) l) = 'ua:3',
    (SELECT string_agg(pg_temp.capped(l), '|') FROM unnest(ARRAY['r1','r2','r3']) l));

  SELECT * INTO v_run FROM ops.notification_schedule_run r
   WHERE r.schedule_id IN (SELECT id FROM t_s) AND r.capped_count > 0;
  PERFORM pg_temp.check('24 esa corrida dice capped_count = 1 y sale igual a los demás',
    v_run.capped_count = 1 AND v_run.status = 'sent' AND v_run.matched = 2,
    v_run.capped_count || ' ' || v_run.status || ' ' || v_run.matched);
  PERFORM pg_temp.check('25 las otras dos no saltearon a nadie',
    (SELECT count(*) FROM ops.notification_schedule_run r
      WHERE r.schedule_id IN (SELECT id FROM t_s) AND r.capped_count = 0) = 2);

  SELECT count(*) INTO v_n FROM notification_dispatch_requests WHERE user_id = pg_temp.uid('ua');
  PERFORM pg_temp.check('26 ua tiene 2 filas encoladas (1 previo + 2 = el tope de 3)', v_n = 2, v_n::text);

  SELECT count(*) INTO v_n FROM ops._enqueue_due_notifications_at('2026-03-10T12:45:00Z');
  PERFORM pg_temp.check('28 el segundo tick de la misma ocurrencia no hace nada', v_n = 0, v_n::text);
EXCEPTION WHEN OTHERS THEN
  PERFORM pg_temp.check('2x tope global', false, SQLERRM);
END $$;

-- ═══════════════════════════════════════════════════════════════════════════
-- 30–39 Al día siguiente: todos llegaron al tope, la regla se saltea entera
-- ═══════════════════════════════════════════════════════════════════════════

DO $$
DECLARE v_run record;
BEGIN
  UPDATE ops.notification_schedule SET active = (id = pg_temp.sid('r1')) WHERE id IN (SELECT id FROM t_s);
  PERFORM ops._enqueue_due_notifications_at('2026-03-11T12:30:00Z');
  -- ua: 1 + 2 = 3 · ub: 3 · ur: 3 → nadie.
  SELECT * INTO v_run FROM ops.notification_schedule_run
   WHERE schedule_id = pg_temp.sid('r1') AND occurrence_at = '2026-03-11T12:00:00Z';
  PERFORM pg_temp.check('30 todos al tope: corrida skipped con motivo weekly_cap',
    v_run.status = 'skipped' AND v_run.skip_reason = 'weekly_cap' AND v_run.capped_count = 3,
    v_run.status || ' ' || coalesce(v_run.skip_reason, '-') || ' ' || v_run.capped_count);

  -- Una semana después el conteo vuelve a bajar.
  -- A la semana siguiente lo encolado el 10/03 ya quedó fuera de la ventana.
  PERFORM pg_temp.check('31 una semana después ub vuelve a 0',
    ops.weekly_notification_count(pg_temp.uid('ub'), '2026-03-18T12:30:00Z') = 0,
    ops.weekly_notification_count(pg_temp.uid('ub'), '2026-03-18T12:30:00Z')::text);
  -- Lo procesado deja de contar como cola: cuenta la notificación que creó el backend.
  UPDATE notification_dispatch_requests SET status = 'processed', processed_at = '2026-03-10T12:45:00Z'
   WHERE user_id = pg_temp.uid('ub');
  INSERT INTO notifications (user_id, source_type, status, created_at)
  SELECT pg_temp.uid('ub'), 'broadcast', 'pending', '2026-03-10T12:45:00Z' FROM generate_series(1, 2);
  PERFORM pg_temp.check('32 procesado: cuenta por notifications, no dos veces',
    ops.weekly_notification_count(pg_temp.uid('ub'), '2026-03-11T12:30:00Z') = 2,
    ops.weekly_notification_count(pg_temp.uid('ub'), '2026-03-11T12:30:00Z')::text);
EXCEPTION WHEN OTHERS THEN
  PERFORM pg_temp.check('3x regla entera salteada', false, SQLERRM);
END $$;

-- ═══════════════════════════════════════════════════════════════════════════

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
