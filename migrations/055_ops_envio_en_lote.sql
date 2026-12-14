-- ═══════════════════════════════════════════════════════════════════════════
-- 055 — Push en lote y personalizadas (2026-12-14).
--
-- `POST /notifications/broadcast` manda el MISMO texto a todos. Para las multas
-- (y cualquier lista con datos por persona) hace falta un título y un cuerpo por
-- persona. Sin tocar el backend: `public.notification_dispatch_requests` ya
-- acepta una fila por persona con su `title`, `body` y un `batch_id`, y el cron
-- `admin-dispatch` del backend (cada 15 min) convierte TODA fila `pending` en una
-- notificación (`source_type = 'broadcast'`, `source_id = batch_id`), la haya
-- creado o no `ops.enqueue_due_notifications()` (034). Relevado el 2026-12-14:
-- `batch_id` no tiene FK, el único es `(batch_id, user_id)`, y en producción ya
-- procesó 2.878 filas. Esta migración no altera esa tabla: sólo inserta, como
-- la 034.
--
-- - `ops.notification_batch`: el lote (origen, nombre, objetivo, quién y cuándo).
--   Su `id` ES el `batch_id`, así el lote aparece solo en Notificaciones › Envíos
--   (un envío es un `group by source_id`) y «Efecto por envío» lo mide por el
--   objetivo de `ops.notification_target` (040, `kind = 'envio'`).
-- - `ops.notification_batch_item`: una fila por persona: su texto, las
--   referencias (las patentes, en Sin Fotomultas) y si se encoló o no tenía
--   dispositivo. El estado de entrega se lee de `notification_dispatch_requests`
--   y de `notifications`.
-- - `ops.enqueue_notification_batch(...)`: valida, crea el lote, encola una fila
--   por persona CON dispositivo (`expo_push_tokens`) y marca a las demás «sin
--   token». IDEMPOTENTE: el mismo `batch_id` otra vez no encola nada (una
--   persona, una vez por lote). En Sin Fotomultas además pasa cada patente a
--   «Notificado» o «Sin token» (052), salvo las que ya están «Contrató» o
--   «Descartado».
--
-- Topes del panel: título ≤ 25, cuerpo ≤ 90 (los del resto de Notificaciones; el
-- backend admite 100 y 500). Hasta 10.000 personas por lote.
-- Guardrails: SECURITY INVOKER, search_path fijo, actor de la sesión, log en
-- `ops.action_log` adentro, sin FK a `public` (las de ops → ops sí).
-- ═══════════════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS ops.notification_batch (
  id            uuid        PRIMARY KEY,
  source        text        NOT NULL,
  label         text        NOT NULL,
  target_action text,
  item_count    int         NOT NULL,
  created_by    uuid        NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_ops_nb_source CHECK (source IN ('sinfotomultas', 'csv')),
  CONSTRAINT chk_ops_nb_label CHECK (char_length(btrim(label)) BETWEEN 1 AND 120),
  CONSTRAINT chk_ops_nb_target CHECK (target_action IS NULL OR target_action ~ '^[a-z_]{1,40}$')
);

CREATE TABLE IF NOT EXISTS ops.notification_batch_item (
  batch_id uuid   NOT NULL REFERENCES ops.notification_batch (id) ON DELETE CASCADE,
  user_id  uuid   NOT NULL,
  title    text   NOT NULL,
  body     text   NOT NULL,
  refs     text[] NOT NULL DEFAULT '{}',
  outcome  text   NOT NULL,
  PRIMARY KEY (batch_id, user_id),
  CONSTRAINT chk_ops_nbi_outcome CHECK (outcome IN ('queued', 'no_token'))
);
CREATE INDEX IF NOT EXISTS idx_ops_nbi_user ON ops.notification_batch_item (user_id);

CREATE OR REPLACE FUNCTION ops.enqueue_notification_batch(
  p_batch_id      uuid,
  p_source        text,
  p_label         text,
  p_target_action text,
  p_items         jsonb,
  p_actor_id      uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = pg_catalog, public, ops
AS $$
DECLARE
  v_label  text := nullif(btrim(coalesce(p_label, '')), '');
  v_n      int;
  v_item   jsonb;
  v_user   uuid;
  v_title  text;
  v_body   text;
  v_refs   text[];
  v_token  boolean;
  v_queued int := 0;
  v_none   int := 0;
  v_ref    text;
BEGIN
  PERFORM ops.assert_actor(p_actor_id);
  IF p_batch_id IS NULL THEN RAISE EXCEPTION 'BATCH_ID_REQUIRED'; END IF;
  IF p_source IS NULL OR p_source NOT IN ('sinfotomultas', 'csv') THEN
    RAISE EXCEPTION 'INVALID_BATCH_SOURCE: %', p_source;
  END IF;
  IF v_label IS NULL OR char_length(v_label) > 120 THEN RAISE EXCEPTION 'INVALID_BATCH_LABEL'; END IF;
  IF p_target_action IS NOT NULL AND p_target_action !~ '^[a-z_]{1,40}$' THEN
    RAISE EXCEPTION 'INVALID_TARGET_ACTION: %', p_target_action;
  END IF;
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' THEN RAISE EXCEPTION 'BATCH_ITEMS_REQUIRED'; END IF;
  v_n := jsonb_array_length(p_items);
  IF v_n = 0 THEN RAISE EXCEPTION 'BATCH_ITEMS_REQUIRED'; END IF;
  IF v_n > 10000 THEN RAISE EXCEPTION 'BATCH_TOO_LARGE'; END IF;
  IF to_regclass('public.notification_dispatch_requests') IS NULL THEN
    RAISE EXCEPTION 'DISPATCH_TABLE_MISSING';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('ops.notification_batch:' || p_batch_id::text));

  -- Idempotente: el mismo lote otra vez devuelve lo que ya hay, sin encolar.
  IF EXISTS (SELECT 1 FROM ops.notification_batch WHERE id = p_batch_id) THEN
    RETURN jsonb_build_object(
      'batch_id', p_batch_id, 'created', false,
      'queued', (SELECT count(*) FROM ops.notification_batch_item WHERE batch_id = p_batch_id AND outcome = 'queued'),
      'no_token', (SELECT count(*) FROM ops.notification_batch_item WHERE batch_id = p_batch_id AND outcome = 'no_token'));
  END IF;

  -- Validación completa ANTES de escribir nada: un error no deja un lote a medias.
  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    BEGIN
      v_user := (v_item->>'user_id')::uuid;
    EXCEPTION WHEN others THEN
      RAISE EXCEPTION 'INVALID_BATCH_USER: %', v_item->>'user_id';
    END;
    IF v_user IS NULL THEN RAISE EXCEPTION 'INVALID_BATCH_USER: null'; END IF;
    v_title := btrim(coalesce(v_item->>'title', ''));
    v_body := btrim(coalesce(v_item->>'body', ''));
    IF char_length(v_title) NOT BETWEEN 1 AND 25 THEN RAISE EXCEPTION 'INVALID_BATCH_TITLE: %', v_user; END IF;
    IF char_length(v_body) NOT BETWEEN 1 AND 90 THEN RAISE EXCEPTION 'INVALID_BATCH_BODY: %', v_user; END IF;
    IF NOT EXISTS (SELECT 1 FROM users WHERE id = v_user) THEN RAISE EXCEPTION 'USER_NOT_FOUND: %', v_user; END IF;
  END LOOP;
  IF (SELECT count(DISTINCT x->>'user_id') FROM jsonb_array_elements(p_items) x) <> v_n THEN
    RAISE EXCEPTION 'DUPLICATE_BATCH_USER';
  END IF;

  INSERT INTO ops.notification_batch (id, source, label, target_action, item_count, created_by)
  VALUES (p_batch_id, p_source, v_label, p_target_action, v_n, p_actor_id);

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    v_user := (v_item->>'user_id')::uuid;
    v_title := btrim(v_item->>'title');
    v_body := btrim(v_item->>'body');
    v_refs := coalesce(ARRAY(SELECT jsonb_array_elements_text(coalesce(v_item->'refs', '[]'::jsonb))), '{}');
    v_token := EXISTS (SELECT 1 FROM expo_push_tokens t WHERE t.user_id = v_user);

    IF v_token THEN
      INSERT INTO notification_dispatch_requests (batch_id, user_id, title, body, scheduled_at)
      VALUES (p_batch_id, v_user, v_title, v_body, now())
      ON CONFLICT (batch_id, user_id) DO NOTHING;
      v_queued := v_queued + 1;
    ELSE
      v_none := v_none + 1;
    END IF;

    INSERT INTO ops.notification_batch_item (batch_id, user_id, title, body, refs, outcome)
    VALUES (p_batch_id, v_user, v_title, v_body, v_refs, CASE WHEN v_token THEN 'queued' ELSE 'no_token' END);

    -- Sin Fotomultas (052): cada patente de la persona pasa sola de estado.
    IF p_source = 'sinfotomultas' AND to_regclass('ops.sinfotomultas_lead') IS NOT NULL THEN
      FOREACH v_ref IN ARRAY v_refs LOOP
        IF v_ref ~ '^[A-Z0-9]{5,10}$' THEN
          INSERT INTO ops.sinfotomultas_lead (user_id, plate, state, updated_by)
          VALUES (v_user, v_ref, CASE WHEN v_token THEN 'notified' ELSE 'no_token' END, p_actor_id)
          ON CONFLICT (user_id, plate) DO UPDATE
            SET state = excluded.state, updated_at = now(), updated_by = excluded.updated_by
            WHERE ops.sinfotomultas_lead.state NOT IN ('contracted', 'discarded');
        END IF;
      END LOOP;
    END IF;
  END LOOP;

  -- Objetivo del lote (040): lo mide «Efecto por envío» por su `source_id`.
  IF p_target_action IS NOT NULL AND to_regprocedure('ops.set_notification_target(text,uuid,text,uuid)') IS NOT NULL THEN
    PERFORM ops.set_notification_target('envio', p_batch_id, p_target_action, p_actor_id);
  END IF;

  PERFORM ops.log_action(p_actor_id, 'notification_batch.enqueue', 'ops.notification_batch', p_batch_id, NULL,
                         jsonb_build_object('source', p_source, 'label', v_label, 'items', v_n,
                                            'queued', v_queued, 'no_token', v_none, 'target_action', p_target_action),
                         NULL);

  RETURN jsonb_build_object('batch_id', p_batch_id, 'created', true, 'queued', v_queued, 'no_token', v_none);
END;
$$;
