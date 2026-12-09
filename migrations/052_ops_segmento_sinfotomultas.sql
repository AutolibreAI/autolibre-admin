-- ═══════════════════════════════════════════════════════════════════════════
-- 052 — Sin Fotomultas: estado de cada persona del segmento «cotizó y no
-- contrató» (`/notificaciones/sinfotomultas`, 2026-12-09).
--
-- El segmento sale del CSV del panel de socio de Sin Fotomultas (variable del
-- servidor), cruzado por patente con `vehicles`. Acá sólo vive lo que hace el
-- equipo con cada persona: Notificado · Sin token · Contrató · Descartado. Sin
-- fila = Pendiente. Clave = (usuario, patente): el mismo auto puede estar en
-- varias cuentas, y una cuenta puede tener varios autos cotizados.
--
-- Operación del panel, en `ops`, mismo mecanismo que la 041 y la 048: quién y
-- cuándo, log en `ops.action_log`, control de pisada con `p_expected`. Ninguna
-- FK a `public`.
-- ═══════════════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS ops.sinfotomultas_lead (
  user_id    uuid        NOT NULL,
  plate      text        NOT NULL,
  state      text        NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid        NOT NULL,
  PRIMARY KEY (user_id, plate),
  CONSTRAINT chk_ops_sfm_state CHECK (state IN ('notified', 'no_token', 'contracted', 'discarded')),
  CONSTRAINT chk_ops_sfm_plate CHECK (plate ~ '^[A-Z0-9]{5,10}$')
);

CREATE OR REPLACE FUNCTION ops.set_sinfotomultas_lead(
  p_user_id  uuid,
  p_plate    text,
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
  IF p_user_id IS NULL THEN RAISE EXCEPTION 'USER_REQUIRED'; END IF;
  IF p_plate IS NULL OR p_plate !~ '^[A-Z0-9]{5,10}$' THEN RAISE EXCEPTION 'INVALID_PLATE'; END IF;
  IF p_state IS NULL OR p_state NOT IN ('pending', 'notified', 'no_token', 'contracted', 'discarded') THEN
    RAISE EXCEPTION 'INVALID_LEAD_STATE: %', p_state;
  END IF;
  IF p_expected IS NULL OR p_expected NOT IN ('pending', 'notified', 'no_token', 'contracted', 'discarded') THEN
    RAISE EXCEPTION 'INVALID_LEAD_STATE: %', p_expected;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM users WHERE id = p_user_id) THEN
    RAISE EXCEPTION 'USER_NOT_FOUND: %', p_user_id;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('ops.sinfotomultas_lead:' || p_user_id::text || ':' || p_plate));
  SELECT state INTO v_current FROM ops.sinfotomultas_lead WHERE user_id = p_user_id AND plate = p_plate;
  v_current := coalesce(v_current, 'pending');
  IF v_current <> p_expected THEN
    RAISE EXCEPTION 'SFM_LEAD_CHANGED: %', v_current;
  END IF;
  IF v_current = p_state THEN
    RETURN v_current;
  END IF;

  IF p_state = 'pending' THEN
    DELETE FROM ops.sinfotomultas_lead WHERE user_id = p_user_id AND plate = p_plate;
  ELSE
    INSERT INTO ops.sinfotomultas_lead (user_id, plate, state, updated_by)
    VALUES (p_user_id, p_plate, p_state, p_actor_id)
    ON CONFLICT (user_id, plate)
      DO UPDATE SET state = excluded.state, updated_at = now(), updated_by = excluded.updated_by;
  END IF;

  v_target := md5(p_user_id::text || ':' || p_plate)::uuid;
  PERFORM ops.log_action(p_actor_id, 'sinfotomultas_lead.set', 'ops.sinfotomultas_lead', v_target,
                         jsonb_build_object('state', v_current),
                         jsonb_build_object('state', p_state, 'user_id', p_user_id, 'plate', p_plate), NULL);
  RETURN p_state;
END;
$$;
