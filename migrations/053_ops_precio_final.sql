-- ═══════════════════════════════════════════════════════════════════════════
-- 053 — Cuánto terminó pagando y qué le hicieron (2026-12-14).
--
-- Muchas veces el precio de la propuesta elegida no es el que se termina
-- pagando, y hay pedidos que se cierran sin propuesta con monto. La app lo va a
-- preguntar en el cierre (pedido al backend: docs/pedido-backend-precio-final.md,
-- con los MISMOS nombres de columna, `final_amount` y `work_done_text`, para que
-- migrar sea un INSERT … SELECT sin traducir). Mientras tanto la mayoría de los
-- cierres los carga el equipo desde la ficha, después de hablar con la persona.
--
-- - `ops.quote_request_final_amount`: lo vigente, una fila por pedido. Sin fila =
--   no se sabe. NO pisa el monto de la propuesta: se guardan los dos.
-- - `ops.quote_request_final_amount_log`: append-only, cada carga y cada borrado.
-- - `ops.set_quote_request_final_amount(...)`: reemplazo completo; los dos NULL
--   borran. Mismo valor = no-op sin log.
--
-- «¿Gastó?» (051) queda como un derivado: con monto, el SP le deja
-- `no_charge = (final_amount = 0)` por `ops.set_quote_request_spend` (su propio
-- log). «Fue · no gastó» = monto 0. Un monto borrado NO borra el «¿gastó?»: se
-- sabía si gastó aunque ya no se sepa cuánto. Sin la 051 aplicada, no se toca.
--
-- Guardrails de siempre: SECURITY INVOKER, search_path fijo, actor de la sesión,
-- `ops.action_log` adentro de la función, sin FK a `public` (pedido por UUID
-- pelado, validado con EXISTS), lock por pedido (advisory: puede no haber fila).
-- ═══════════════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS ops.quote_request_final_amount (
  quote_request_id uuid PRIMARY KEY,
  final_amount     numeric(12,2),
  work_done_text   text,
  set_at           timestamptz NOT NULL DEFAULT now(),
  set_by           uuid        NOT NULL,
  CONSTRAINT chk_ops_qrfa_amount_non_negative CHECK (final_amount IS NULL OR final_amount >= 0),
  CONSTRAINT chk_ops_qrfa_text_length CHECK (work_done_text IS NULL OR char_length(work_done_text) BETWEEN 1 AND 2000),
  CONSTRAINT chk_ops_qrfa_something CHECK (final_amount IS NOT NULL OR work_done_text IS NOT NULL)
);

CREATE TABLE IF NOT EXISTS ops.quote_request_final_amount_log (
  id                    uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  quote_request_id      uuid        NOT NULL,
  before_final_amount   numeric(12,2),
  before_work_done_text text,
  final_amount          numeric(12,2),
  work_done_text        text,
  actor_id              uuid        NOT NULL,
  created_at            timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ops_qrfa_log_quote ON ops.quote_request_final_amount_log (quote_request_id, created_at);

CREATE OR REPLACE FUNCTION ops.set_quote_request_final_amount(
  p_quote_request_id uuid,
  p_final_amount     numeric,
  p_work_done_text   text,
  p_actor_id         uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = pg_catalog, public, ops
AS $$
DECLARE
  v_text   text := nullif(btrim(coalesce(p_work_done_text, '')), '');
  v_before ops.quote_request_final_amount%ROWTYPE;
  v_after  jsonb;
BEGIN
  PERFORM ops.assert_actor(p_actor_id);
  IF p_quote_request_id IS NULL THEN RAISE EXCEPTION 'QUOTE_REQUEST_REQUIRED'; END IF;
  IF NOT EXISTS (SELECT 1 FROM quote_requests WHERE id = p_quote_request_id) THEN
    RAISE EXCEPTION 'QUOTE_REQUEST_NOT_FOUND: %', p_quote_request_id;
  END IF;
  IF p_final_amount IS NOT NULL AND p_final_amount < 0 THEN
    RAISE EXCEPTION 'INVALID_FINAL_AMOUNT: el monto no puede ser negativo';
  END IF;
  IF p_final_amount IS NOT NULL AND p_final_amount >= 10000000000 THEN
    RAISE EXCEPTION 'FINAL_AMOUNT_TOO_LARGE';
  END IF;
  IF v_text IS NOT NULL AND char_length(v_text) > 2000 THEN
    RAISE EXCEPTION 'WORK_DONE_TEXT_TOO_LONG';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('ops.quote_request_final_amount:' || p_quote_request_id::text));
  SELECT * INTO v_before FROM ops.quote_request_final_amount WHERE quote_request_id = p_quote_request_id;

  IF v_before.final_amount IS NOT DISTINCT FROM round(p_final_amount, 2)
     AND v_before.work_done_text IS NOT DISTINCT FROM v_text THEN
    RETURN jsonb_build_object('final_amount', v_before.final_amount, 'work_done_text', v_before.work_done_text);
  END IF;

  IF p_final_amount IS NULL AND v_text IS NULL THEN
    DELETE FROM ops.quote_request_final_amount WHERE quote_request_id = p_quote_request_id;
  ELSE
    INSERT INTO ops.quote_request_final_amount (quote_request_id, final_amount, work_done_text, set_by)
    VALUES (p_quote_request_id, round(p_final_amount, 2), v_text, p_actor_id)
    ON CONFLICT (quote_request_id) DO UPDATE
      SET final_amount = excluded.final_amount, work_done_text = excluded.work_done_text,
          set_at = now(), set_by = excluded.set_by;
  END IF;

  v_after := jsonb_build_object('final_amount', round(p_final_amount, 2), 'work_done_text', v_text);

  INSERT INTO ops.quote_request_final_amount_log
    (quote_request_id, before_final_amount, before_work_done_text, final_amount, work_done_text, actor_id)
  VALUES (p_quote_request_id, v_before.final_amount, v_before.work_done_text, round(p_final_amount, 2), v_text, p_actor_id);

  PERFORM ops.log_action(p_actor_id, 'quote_request.final_amount', 'public.quote_requests', p_quote_request_id,
                         jsonb_build_object('final_amount', v_before.final_amount, 'work_done_text', v_before.work_done_text),
                         v_after, NULL);

  -- «¿Gastó?» (051) como derivado del monto. Sin la 051, nada.
  IF p_final_amount IS NOT NULL AND to_regprocedure('ops.set_quote_request_spend(uuid,boolean,uuid)') IS NOT NULL THEN
    PERFORM ops.set_quote_request_spend(p_quote_request_id, p_final_amount = 0, p_actor_id);
  END IF;

  RETURN v_after;
END;
$$;
