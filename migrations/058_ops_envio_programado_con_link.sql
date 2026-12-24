-- ═══════════════════════════════════════════════════════════════════════════
-- 058 — Lote programado y con link (AUT-202, 2026-12-24).
--
-- El piloto de seguros carga de una vez avisos para varias semanas, y cada uno
-- abre un WhatsApp. Lo programado espera en la cola del backend
-- (`notification_dispatch_requests`, `pending`) hasta su hora: recién ahí se
-- miran las preferencias y el dispositivo.
--
-- - `ops.enqueue_notification_batch` suma `p_send_at_local` (hora de pared de
--   Argentina, sin offset; NULL = sale ahora, como en la 055) y `link_url` por
--   ítem (`https://wa.me/…`, hasta 500, sin espacios, guardado byte a byte). Un
--   lote = un solo instante. Programado se encola aunque no haya dispositivo.
--   Errores nuevos: SEND_AT_IN_PAST, INVALID_BATCH_LINK, ALREADY_SCHEDULED.
--   Se borra la firma vieja: con las dos, una llamada de seis argumentos sería
--   ambigua. El código anterior del panel sigue andando por el DEFAULT.
-- - `ops.notification_batch_item` suma `scheduled_at` (NULL si salió en el
--   momento) y `cancelled_at`, con un único parcial (persona, instante): subir
--   dos veces el mismo archivo no manda dos veces.
-- - `ops.weekly_notification_count` (056) deja de contar lo programado a futuro:
--   sin eso, cargar el piloto silenciaría las reglas de esas personas por meses.
--
-- Requiere la 0194 de autolibre-backend-hex (`link_url` en la cola): sin ella
-- falla acá y no cambia nada. Todo lo demás de la 055 y la 056 queda igual.
-- ═══════════════════════════════════════════════════════════════════════════

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'notification_dispatch_requests' AND column_name = 'link_url'
  ) THEN
    RAISE EXCEPTION 'DISPATCH_LINK_COLUMN_MISSING: falta public.notification_dispatch_requests.link_url'
      USING HINT = 'Primero tiene que estar desplegado el backend con su migración 0194.';
  END IF;
END $$;

ALTER TABLE ops.notification_batch_item ADD COLUMN IF NOT EXISTS scheduled_at timestamptz;
ALTER TABLE ops.notification_batch_item ADD COLUMN IF NOT EXISTS cancelled_at timestamptz;
CREATE UNIQUE INDEX IF NOT EXISTS idx_ops_nbi_user_scheduled_unique
  ON ops.notification_batch_item (user_id, scheduled_at)
  WHERE scheduled_at IS NOT NULL AND cancelled_at IS NULL;

DROP FUNCTION IF EXISTS ops.enqueue_notification_batch(uuid, text, text, text, jsonb, uuid);

CREATE OR REPLACE FUNCTION ops.enqueue_notification_batch(
  p_batch_id      uuid,
  p_source        text,
  p_label         text,
  p_target_action text,
  p_items         jsonb,
  p_actor_id      uuid,
  p_send_at_local timestamp DEFAULT NULL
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
  v_link   text;
  v_queue  boolean;
  -- NULL = sale ahora. La hora de pared es SIEMPRE la de Argentina.
  v_at     timestamptz := p_send_at_local AT TIME ZONE 'America/Argentina/Buenos_Aires';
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

  -- Las cargas programadas van de a una: así el chequeo de ALREADY_SCHEDULED no
  -- tiene carrera (el índice único parcial queda de respaldo). Va antes del lock
  -- por lote: tomados al revés, dos cargas de varios lotes se podrían trabar.
  IF v_at IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtext('ops.notification_batch:scheduled'));
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('ops.notification_batch:' || p_batch_id::text));

  -- Idempotente: el mismo lote otra vez devuelve lo que ya hay, sin encolar.
  IF EXISTS (SELECT 1 FROM ops.notification_batch WHERE id = p_batch_id) THEN
    RETURN jsonb_build_object(
      'batch_id', p_batch_id, 'created', false,
      'queued', (SELECT count(*) FROM ops.notification_batch_item WHERE batch_id = p_batch_id AND outcome = 'queued'),
      'no_token', (SELECT count(*) FROM ops.notification_batch_item WHERE batch_id = p_batch_id AND outcome = 'no_token'));
  END IF;

  -- Después del reintento: repetir un lote ya cargado no falla porque pasó la hora.
  IF v_at <= now() THEN RAISE EXCEPTION 'SEND_AT_IN_PAST: %', p_send_at_local; END IF;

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
    v_link := v_item->>'link_url';
    IF v_link IS NOT NULL AND (char_length(v_link) > 500 OR v_link !~ '^https://wa\.me/\S+$') THEN
      RAISE EXCEPTION 'INVALID_BATCH_LINK: %', v_user;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM users WHERE id = v_user) THEN RAISE EXCEPTION 'USER_NOT_FOUND: %', v_user; END IF;
  END LOOP;
  IF (SELECT count(DISTINCT x->>'user_id') FROM jsonb_array_elements(p_items) x) <> v_n THEN
    RAISE EXCEPTION 'DUPLICATE_BATCH_USER';
  END IF;
  IF v_at IS NOT NULL THEN
    SELECT i.user_id INTO v_user
      FROM ops.notification_batch_item i
      JOIN jsonb_array_elements(p_items) x ON (x->>'user_id')::uuid = i.user_id
     WHERE i.scheduled_at = v_at AND i.cancelled_at IS NULL
     LIMIT 1;
    IF FOUND THEN RAISE EXCEPTION 'ALREADY_SCHEDULED: %', v_user; END IF;
  END IF;

  INSERT INTO ops.notification_batch (id, source, label, target_action, item_count, created_by)
  VALUES (p_batch_id, p_source, v_label, p_target_action, v_n, p_actor_id);

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    v_user := (v_item->>'user_id')::uuid;
    v_title := btrim(v_item->>'title');
    v_body := btrim(v_item->>'body');
    v_refs := coalesce(ARRAY(SELECT jsonb_array_elements_text(coalesce(v_item->'refs', '[]'::jsonb))), '{}');
    -- Programado se encola aunque hoy no tenga dispositivo: el token se mira al entregar.
    v_queue := v_at IS NOT NULL OR EXISTS (SELECT 1 FROM expo_push_tokens t WHERE t.user_id = v_user);

    IF v_queue THEN
      INSERT INTO notification_dispatch_requests (batch_id, user_id, title, body, scheduled_at, link_url)
      VALUES (p_batch_id, v_user, v_title, v_body, coalesce(v_at, now()), v_item->>'link_url')
      ON CONFLICT (batch_id, user_id) DO NOTHING;
      v_queued := v_queued + 1;
    ELSE
      v_none := v_none + 1;
    END IF;

    INSERT INTO ops.notification_batch_item (batch_id, user_id, title, body, refs, outcome, scheduled_at)
    VALUES (p_batch_id, v_user, v_title, v_body, v_refs, CASE WHEN v_queue THEN 'queued' ELSE 'no_token' END, v_at);

    -- Sin Fotomultas (052): cada patente de la persona pasa sola de estado.
    IF p_source = 'sinfotomultas' AND to_regclass('ops.sinfotomultas_lead') IS NOT NULL THEN
      FOREACH v_ref IN ARRAY v_refs LOOP
        IF v_ref ~ '^[A-Z0-9]{5,10}$' THEN
          INSERT INTO ops.sinfotomultas_lead (user_id, plate, state, updated_by)
          VALUES (v_user, v_ref, CASE WHEN v_queue THEN 'notified' ELSE 'no_token' END, p_actor_id)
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
                                            'queued', v_queued, 'no_token', v_none, 'target_action', p_target_action,
                                            'scheduled_at', v_at),
                         NULL);

  RETURN jsonb_build_object('batch_id', p_batch_id, 'created', true, 'queued', v_queued, 'no_token', v_none);
END;
$$;

/**
 * Avisos de una persona en los 7 días anteriores a `p_now` (cualquier origen),
 * más los encolados todavía sin procesar de esos mismos 7 días (si el cron del
 * backend estuviera apagado, una fila vieja sin procesar no bloquea para siempre).
 * Lo programado para después de `p_now` no cuenta (058).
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
             AND q.scheduled_at > p_now - interval '7 days' AND q.scheduled_at <= p_now)::int;
$$;
