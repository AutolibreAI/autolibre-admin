-- ═══════════════════════════════════════════════════════════════════════════
-- 048 — Plan del día de pedidos (`/leads/pedidos/plan`): el estado de cada
-- tarea (Pendiente → En curso → Hecho), con quién y cuándo, para todo el equipo.
--
-- Mismo mecanismo que la 041 («Marcar enviado» del seguimiento): una tabla de
-- `ops` y una función que escribe y deja `ops.action_log`. Las TAREAS no se
-- guardan: las genera la pantalla con reglas fijas (`~/lib/daily-plan`) a
-- partir de los pedidos. Acá sólo vive el estado de cada una, POR DÍA (el plan
-- de mañana arranca de cero). Sin fila = pendiente.
--
-- `task_key` es texto armado por la pantalla (`<pedido>:<tipo>` o
-- `partner-phone:<dígitos>`): no se valida contra `quote_requests` porque hay
-- tareas que no son de un pedido. Ninguna FK a `public`.
--
-- Control de pisada: `p_expected` es lo que vio el operador. Si otra persona la
-- cambió mientras tanto → DAILY_PLAN_TASK_CHANGED y la pantalla relee.
-- ═══════════════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS ops.daily_plan_task (
  plan_day   date        NOT NULL,
  task_key   text        NOT NULL,
  state      text        NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid        NOT NULL,
  PRIMARY KEY (plan_day, task_key),
  CONSTRAINT chk_ops_dpt_state CHECK (state IN ('in_progress', 'done')),
  CONSTRAINT chk_ops_dpt_key CHECK (length(btrim(task_key)) BETWEEN 1 AND 200)
);

CREATE OR REPLACE FUNCTION ops.set_daily_plan_task(
  p_plan_day date,
  p_task_key text,
  p_state    text,
  p_expected text,
  p_actor_id uuid
)
RETURNS text
LANGUAGE plpgsql
SET search_path = pg_catalog, public, ops
AS $$
DECLARE
  v_current text;
  v_target  uuid;
BEGIN
  PERFORM ops.assert_actor(p_actor_id);
  IF p_plan_day IS NULL THEN RAISE EXCEPTION 'PLAN_DAY_REQUIRED'; END IF;
  IF p_task_key IS NULL OR length(btrim(p_task_key)) = 0 OR length(p_task_key) > 200 THEN
    RAISE EXCEPTION 'TASK_KEY_REQUIRED';
  END IF;
  IF p_state IS NULL OR p_state NOT IN ('pending', 'in_progress', 'done') THEN
    RAISE EXCEPTION 'INVALID_TASK_STATE: %', p_state;
  END IF;
  IF p_expected IS NULL OR p_expected NOT IN ('pending', 'in_progress', 'done') THEN
    RAISE EXCEPTION 'INVALID_TASK_STATE: %', p_expected;
  END IF;

  -- Serializa dos toques simultáneos sobre la misma tarea (puede no haber fila).
  PERFORM pg_advisory_xact_lock(hashtext('ops.daily_plan_task:' || p_plan_day::text || ':' || p_task_key));

  SELECT state INTO v_current FROM ops.daily_plan_task WHERE plan_day = p_plan_day AND task_key = p_task_key;
  v_current := coalesce(v_current, 'pending');

  IF v_current <> p_expected THEN
    RAISE EXCEPTION 'DAILY_PLAN_TASK_CHANGED: %', v_current;
  END IF;
  IF v_current = p_state THEN
    RETURN v_current;
  END IF;

  IF p_state = 'pending' THEN
    DELETE FROM ops.daily_plan_task WHERE plan_day = p_plan_day AND task_key = p_task_key;
  ELSE
    INSERT INTO ops.daily_plan_task (plan_day, task_key, state, updated_by)
    VALUES (p_plan_day, p_task_key, p_state, p_actor_id)
    ON CONFLICT (plan_day, task_key)
      DO UPDATE SET state = excluded.state, updated_at = now(), updated_by = excluded.updated_by;
  END IF;

  -- `ops.action_log.target_id` es uuid NOT NULL: la tarea no tiene uno propio,
  -- así que se deriva de (día, clave). La clave va legible en `after`.
  v_target := md5(p_plan_day::text || ':' || p_task_key)::uuid;
  PERFORM ops.log_action(p_actor_id, 'daily_plan_task.set', 'ops.daily_plan_task', v_target,
                         jsonb_build_object('state', v_current),
                         jsonb_build_object('state', p_state, 'plan_day', p_plan_day, 'task_key', p_task_key), NULL);
  RETURN p_state;
END;
$$;
