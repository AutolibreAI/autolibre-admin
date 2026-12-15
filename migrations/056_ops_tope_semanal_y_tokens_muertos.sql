-- ═══════════════════════════════════════════════════════════════════════════
-- 056 — Tope global de avisos por persona y tokens muertos (2026-12-14).
--
-- Relevado el 14/12 en producción (últimos 7 días): 371 de 516 personas
-- recibieron 3 o más avisos y 154 recibieron 4 o más. Y en 14 días hubo 589
-- envíos fallidos, todos «The recipient device is not registered with FCM»: en
-- «Cargá tu primer vehículo» fallan 179 de 415 porque se reintenta a las mismas
-- personas.
--
-- 1. Tope semanal por persona en el motor del panel (034), además del
--    `max_per_user` de cada regla: una persona no recibe un aviso de una regla
--    recurrente si en los 7 días anteriores al tick ya recibió `weekly_cap`
--    notificaciones (de CUALQUIER origen: reglas del panel, envíos ad-hoc y
--    recordatorios de vencimiento del backend — se cuentan, aunque el panel no
--    los pueda frenar) o tiene filas encoladas sin procesar. Configurable
--    (`ops.notification_settings`, default 3). A quien se saltea por el tope se
--    lo registra en `ops.notification_cap_skip` (y la corrida guarda cuántos en
--    `capped_count`): el Calendario lo muestra.
--
-- 2. Tokens muertos: `ops.user_has_live_device(user)` = tiene algún token y NO
--    está muerto. Muerto = su último intento de entrega (`delivery_status` sent o
--    failed) falló con «not registered» y ningún token suyo se re-registró
--    después (`expo_push_tokens.updated_at`). `notifications` no guarda por qué
--    token salió cada envío, así que la unidad es la persona; con 1,01 tokens por
--    persona en producción, es lo mismo que «todos sus tokens». La regla
--    «Requiere dispositivo» (`require_device`) del motor usa esto. Hasta que el
--    backend los dé de baja (tarjeta «Backend: correcciones del motor de
--    notificaciones»).
--
-- `ops._enqueue_due_notifications_at` se reemplaza con la MISMA firma de la 034
-- (CREATE OR REPLACE, sin sobrecarga). Todo lo demás de la 034 queda igual.
-- ═══════════════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS ops.notification_settings (
  id          smallint    PRIMARY KEY DEFAULT 1,
  weekly_cap  int         NOT NULL DEFAULT 3,
  updated_by  uuid,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_ops_ns_singleton CHECK (id = 1),
  CONSTRAINT chk_ops_ns_weekly_cap CHECK (weekly_cap BETWEEN 1 AND 21)
);
INSERT INTO ops.notification_settings (id, weekly_cap) VALUES (1, 3) ON CONFLICT (id) DO NOTHING;

ALTER TABLE ops.notification_schedule_run ADD COLUMN IF NOT EXISTS capped_count int;

CREATE TABLE IF NOT EXISTS ops.notification_cap_skip (
  run_id     uuid NOT NULL REFERENCES ops.notification_schedule_run (id) ON DELETE CASCADE,
  user_id    uuid NOT NULL,
  -- Cuántos avisos tenía en los 7 días anteriores al tick (incluye los encolados).
  week_count int  NOT NULL,
  PRIMARY KEY (run_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_ops_ncs_user ON ops.notification_cap_skip (user_id);

/** Cambia el tope semanal. Mismo valor = no-op sin log. */
CREATE OR REPLACE FUNCTION ops.set_notification_weekly_cap(p_cap int, p_actor_id uuid)
RETURNS int
LANGUAGE plpgsql
SET search_path = pg_catalog, public, ops
AS $$
DECLARE
  v_before int;
BEGIN
  PERFORM ops.assert_actor(p_actor_id);
  IF p_cap IS NULL OR p_cap NOT BETWEEN 1 AND 21 THEN RAISE EXCEPTION 'INVALID_WEEKLY_CAP: %', p_cap; END IF;
  SELECT weekly_cap INTO v_before FROM ops.notification_settings WHERE id = 1 FOR UPDATE;
  IF v_before IS NOT DISTINCT FROM p_cap THEN RETURN p_cap; END IF;
  INSERT INTO ops.notification_settings (id, weekly_cap, updated_by, updated_at)
  VALUES (1, p_cap, p_actor_id, now())
  ON CONFLICT (id) DO UPDATE SET weekly_cap = excluded.weekly_cap, updated_by = excluded.updated_by, updated_at = now();
  PERFORM ops.log_action(p_actor_id, 'notification_settings.weekly_cap', 'ops.notification_settings',
                         '00000000-0000-0000-0000-000000000001'::uuid,
                         jsonb_build_object('weekly_cap', v_before), jsonb_build_object('weekly_cap', p_cap), NULL);
  RETURN p_cap;
END;
$$;

/**
 * ¿Tiene un dispositivo VIVO? Algún token, y su último intento de entrega no
 * falló por «not registered» (o se re-registró un token después).
 */
CREATE OR REPLACE FUNCTION ops.user_has_live_device(p_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = pg_catalog, public, ops
AS $$
  SELECT EXISTS (SELECT 1 FROM expo_push_tokens t WHERE t.user_id = p_user_id)
     AND NOT coalesce((
       SELECT n.delivery_status::text = 'failed'
              AND n.delivery_error ILIKE '%not registered%'
              AND coalesce(n.sent_at, n.created_at) >= (SELECT max(t.updated_at) FROM expo_push_tokens t WHERE t.user_id = p_user_id)
         FROM notifications n
        WHERE n.user_id = p_user_id AND n.delivery_status::text IN ('sent', 'failed')
        ORDER BY coalesce(n.sent_at, n.created_at) DESC
        LIMIT 1), false);
$$;

/**
 * Avisos de una persona en los 7 días anteriores a `p_now` (cualquier origen),
 * más los encolados todavía sin procesar de esos mismos 7 días (si el cron del
 * backend estuviera apagado, una fila vieja sin procesar no bloquea para siempre).
 */
CREATE OR REPLACE FUNCTION ops.weekly_notification_count(p_user_id uuid, p_now timestamptz)
RETURNS int
LANGUAGE sql
STABLE
SET search_path = pg_catalog, public, ops
AS $$
  SELECT (SELECT count(*) FROM notifications n
           WHERE n.user_id = p_user_id
             AND n.created_at > p_now - interval '7 days' AND n.created_at <= p_now)::int
       + (SELECT count(*) FROM notification_dispatch_requests q
           WHERE q.user_id = p_user_id AND q.status::text = 'pending'
             AND q.scheduled_at > p_now - interval '7 days')::int;
$$;

/**
 * El motor, con el reloj inyectado. Igual a la 034 más: «Requiere dispositivo»
 * sin tokens muertos, y el tope semanal global con los salteados registrados.
 */
CREATE OR REPLACE FUNCTION ops._enqueue_due_notifications_at(p_now timestamptz)
RETURNS TABLE (schedule_id uuid, occurrence_at timestamptz, status text, matched int, error text)
LANGUAGE plpgsql
VOLATILE
SET search_path = pg_catalog, public, ops
AS $fn$
#variable_conflict use_column
DECLARE
  v_s       record;
  v_occ     timestamptz;
  v_run_id  uuid;
  v_ids     uuid[];
  v_matched int;
  v_sent    int;
  v_capped  int;
  v_cap     int;
BEGIN
  IF to_regclass('public.notification_dispatch_requests') IS NULL THEN
    RAISE EXCEPTION 'DISPATCH_TABLE_MISSING: public.notification_dispatch_requests no existe'
      USING HINT = 'Falta la migración del backend que crea la cola de envíos. No se encoló nada.';
  END IF;

  SELECT weekly_cap INTO v_cap FROM ops.notification_settings WHERE id = 1;
  v_cap := coalesce(v_cap, 3);

  FOR v_s IN
    SELECT s.* FROM ops.notification_schedule s
     WHERE s.active
     ORDER BY s.created_at, s.id
  LOOP
    BEGIN
      v_occ := ops._notification_schedule_latest_occurrence(
        v_s.recurrence, v_s.starts_on, v_s.ends_on, p_now);
    EXCEPTION WHEN OTHERS THEN
      schedule_id := v_s.id; occurrence_at := NULL; status := 'failed';
      matched := NULL; error := SQLERRM;
      RETURN NEXT;
      CONTINUE;
    END;

    CONTINUE WHEN v_occ IS NULL;
    CONTINUE WHEN v_s.activated_at IS NULL OR v_occ < v_s.activated_at;
    CONTINUE WHEN EXISTS (
      SELECT 1 FROM ops.notification_schedule_run r
       WHERE r.schedule_id = v_s.id AND r.occurrence_at = v_occ);

    IF p_now - v_occ > interval '6 hours' THEN
      v_run_id := NULL;
      INSERT INTO ops.notification_schedule_run AS r
        (schedule_id, occurrence_at, status, skip_reason, started_at, finished_at)
      VALUES (v_s.id, v_occ, 'skipped', 'missed_window', p_now, p_now)
      ON CONFLICT (schedule_id, occurrence_at) DO NOTHING
      RETURNING r.id INTO v_run_id;

      IF v_run_id IS NOT NULL THEN
        schedule_id := v_s.id; occurrence_at := v_occ; status := 'skipped';
        matched := NULL; error := 'missed_window';
        RETURN NEXT;
      END IF;
      CONTINUE;
    END IF;

    v_run_id := NULL;
    INSERT INTO ops.notification_schedule_run AS r (schedule_id, occurrence_at, status, started_at)
    VALUES (v_s.id, v_occ, 'pending', p_now)
    ON CONFLICT (schedule_id, occurrence_at) DO NOTHING
    RETURNING r.id INTO v_run_id;

    CONTINUE WHEN v_run_id IS NULL;

    BEGIN
      -- La audiencia de la regla, como en la 034, pero «Requiere dispositivo»
      -- pide un dispositivo VIVO. Y el tope semanal global: los que ya llegaron
      -- quedan registrados en `ops.notification_cap_skip` y no se encolan. Una
      -- sola sentencia (CTE con INSERT), sin tablas temporales.
      WITH cand AS (
        SELECT u.id, ops.weekly_notification_count(u.id, p_now) AS week_count
          FROM ops.resolve_audience(v_s.conditions) AS a(id)
          JOIN users u ON u.id = a.id
         WHERE (NOT v_s.require_device OR ops.user_has_live_device(u.id))
           AND (NOT v_s.exclude_internal
                OR NOT coalesce(
  split_part(lower(u.email), '@', 2) IN (SELECT d.domain FROM ops.excluded_email_domains d),
  false
))
           AND (v_s.max_per_user IS NULL
                OR (SELECT count(*)
                      FROM notification_dispatch_requests q
                      JOIN ops.notification_schedule_run pr ON pr.id = q.batch_id
                     WHERE pr.schedule_id = v_s.id
                       AND pr.id <> v_run_id
                       AND q.user_id = u.id
                       AND q.status::text <> 'rejected') < v_s.max_per_user)
      ), skipped AS (
        INSERT INTO ops.notification_cap_skip (run_id, user_id, week_count)
        SELECT v_run_id, c.id, c.week_count FROM cand c WHERE c.week_count >= v_cap
        ON CONFLICT DO NOTHING
        RETURNING 1
      )
      SELECT (SELECT count(*) FROM skipped)::int,
             coalesce((SELECT array_agg(c.id) FROM cand c WHERE c.week_count < v_cap), ARRAY[]::uuid[])
        INTO v_capped, v_ids;

      v_matched := cardinality(v_ids);

      INSERT INTO notification_dispatch_requests (batch_id, user_id, title, body, scheduled_at)
      SELECT v_run_id, x.id, btrim(v_s.title), btrim(v_s.body), v_occ
        FROM unnest(v_ids) AS x(id)
      ON CONFLICT (batch_id, user_id) DO NOTHING;
      GET DIAGNOSTICS v_sent = ROW_COUNT;

      UPDATE ops.notification_schedule_run r
         SET status       = CASE WHEN v_matched = 0 THEN 'skipped' ELSE 'sent' END,
             skip_reason  = CASE WHEN v_matched = 0 THEN CASE WHEN v_capped > 0 THEN 'weekly_cap' ELSE 'no_recipients' END END,
             matched      = v_matched,
             sent_count   = v_sent,
             capped_count = v_capped,
             finished_at  = p_now
       WHERE r.id = v_run_id;

      schedule_id := v_s.id; occurrence_at := v_occ;
      status := CASE WHEN v_matched = 0 THEN 'skipped' ELSE 'enqueued' END;
      matched := v_matched;
      error := CASE WHEN v_matched = 0 THEN CASE WHEN v_capped > 0 THEN 'weekly_cap' ELSE 'no_recipients' END END;
      RETURN NEXT;
    EXCEPTION WHEN OTHERS THEN
      UPDATE ops.notification_schedule_run r
         SET status = 'failed', error = SQLERRM, finished_at = p_now
       WHERE r.id = v_run_id;

      schedule_id := v_s.id; occurrence_at := v_occ; status := 'failed';
      matched := NULL; error := SQLERRM;
      RETURN NEXT;
    END;
  END LOOP;
END;
$fn$;
