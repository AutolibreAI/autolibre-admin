-- ═══════════════════════════════════════════════════════════════════════════
-- 046 — La campaña de un pedido cargado a mano (o corregida desde la ficha).
--
-- La landing web empieza a guardar la atribución de cada pedido en
-- `quote_requests.raw_submission.attribution` (claves snake_case: utm_source,
-- utm_medium, utm_campaign, utm_content, utm_term, gclid, fbclid, referrer,
-- landing_url, captured_at). Los pedidos que entran por WhatsApp y Nicolás
-- carga a mano (`raw_submission.source = 'admin_manual_entry'`, 012) no tienen
-- de dónde sacarla. Para la campaña «Antes de la ruta» (arranca el 2026-12-10)
-- hace falta etiquetarlos con la MISMA clave que la web, así un solo
-- `raw_submission->'attribution'->>'utm_campaign'` cuenta los dos canales.
--
-- ── EL GREP AL BACKEND (2026-12-01) ─────────────────────────────────────────
--
-- `AdminQuoteRequestController` (ubicación, patente, catálogo, servicios) no
-- tiene camino para `raw_submission`: la escribe sólo el alta pública. Misma
-- excepción que la 036 (`ops-write-actions.md`): SP de `ops` con auditoría. Si
-- el backend suma un endpoint de atribución, éste se retira.
--
-- ── POR QUÉ `raw_submission` Y NO UNA TABLA DE `ops` ────────────────────────
--
-- La 018 dice que `raw_submission` "es lo que llegó" y que editar el pedido no
-- lo reescribe. Esto es la excepción, acotada a UNA clave:
--
--   * La clave la define la web, no nosotros: es donde se lee la campaña de
--     todos los pedidos. Una tabla aparte (como `ops.quote_request_origin`)
--     obligaría a cada reporte a unir dos fuentes para la misma pregunta.
--   * Se escribe con MERGE (`||`), nunca reemplazando: el resto de
--     `raw_submission` y el resto de `attribution` (gclid, landing_url, …)
--     quedan intactos. Vacío borra SÓLO `utm_campaign`; si `attribution` queda
--     `{}` se saca la clave entera (la ficha esconde el bloque).
--   * El valor anterior queda en `ops.action_log` (before/after), así que lo que
--     mandó la web se puede reconstruir si alguien lo pisa desde la ficha.
--
-- No es el «Origen» de la 036 (`ops.quote_request_origin`: pauta de Meta,
-- flyer, boca a boca…). Origen es el CANAL por el que se enteró; campaña es la
-- pieza concreta. Conviven, no se mezclan.
--
-- ── NORMALIZACIÓN ───────────────────────────────────────────────────────────
--
-- `ops._normalize_quote_campaign`: trim, sin acentos (ñ → n), minúsculas,
-- espacios → guion. «Antes de la Ruta » → `antes-de-la-ruta`. Hasta 100
-- caracteres DESPUÉS de normalizar (`CAMPAIGN_TOO_LONG`). Vacío = sin campaña.
-- Espejo en TS: `normalizeQuoteCampaign` de `src/lib/quote-requests.ts`.
-- `translate` en vez de `unaccent`: la extensión no está garantizada en todas
-- las bases, y `lower()` con `C` no baja las mayúsculas acentuadas, por eso
-- se traducen antes.
--
-- ── LOS 8 GUARDRAILS ────────────────────────────────────────────────────────
--
--   1. Vive en `migrations/`.
--   2. SECURITY INVOKER (el default).
--   3. `SET search_path` fijo en cada función.
--   4. `p_actor_id` sale de la sesión de Clerk, jamás del payload.
--   5. `ops.action_log` dentro de la función. `before`/`after` = SÓLO
--      `{utm_campaign}`: `_redact_quote_request` (011) saca `raw_submission`
--      del log a propósito (GPS de la persona), y copiar `attribution` entera
--      sumaría `landing_url`/`referrer`, que pueden traer click ids.
--   6. Ninguna FK cruza a `public` (no crea tablas).
--   7. `FOR UPDATE` sobre el pedido (`_lock_quote_request`) antes de leer.
--   8. `quote_requests.updated_at` lo mueve su trigger.
--
-- Idempotente: `CREATE OR REPLACE` de firmas nuevas. Sin cambios = sin UPDATE
-- y sin log.
-- ═══════════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION ops._normalize_quote_campaign(p_text text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog
AS $$
  SELECT nullif(
    regexp_replace(
      btrim(lower(translate(
        coalesce(p_text, ''),
        'ÁÀÄÂÃÉÈËÊÍÌÏÎÓÒÖÔÕÚÙÜÛÑÇáàäâãéèëêíìïîóòöôõúùüûñç',
        'AAAAAEEEEIIIIOOOOOUUUUNCaaaaaeeeeiiiiooooouuuunc'
      ))),
      '\s+', '-', 'g'
    ),
    ''
  )
$$;

CREATE OR REPLACE FUNCTION ops.set_quote_request_campaign(
  p_quote_request_id uuid,
  p_actor_id         uuid,
  p_campaign         text,
  p_note             text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = pg_catalog, public, ops
AS $$
DECLARE
  v_campaign    text := ops._normalize_quote_campaign(p_campaign);
  v_raw         jsonb;
  v_attr_before jsonb;
  v_attr_after  jsonb;
BEGIN
  PERFORM ops.assert_actor(p_actor_id);
  -- El pedido tiene que existir, y su lock serializa dos ediciones.
  PERFORM ops._lock_quote_request(p_quote_request_id);

  IF char_length(v_campaign) > 100 THEN
    RAISE EXCEPTION 'CAMPAIGN_TOO_LONG: %', char_length(v_campaign)
      USING HINT = 'Hasta 100 caracteres, ya normalizada.';
  END IF;

  SELECT raw_submission INTO v_raw FROM quote_requests WHERE id = p_quote_request_id;

  IF v_raw IS NULL OR jsonb_typeof(v_raw) <> 'object' THEN
    RAISE EXCEPTION 'RAW_SUBMISSION_NOT_OBJECT'
      USING HINT = 'raw_submission no es un objeto JSON: no se le puede sumar la campaña.';
  END IF;

  v_attr_before := v_raw->'attribution';
  IF v_attr_before IS NOT NULL AND jsonb_typeof(v_attr_before) <> 'object' THEN
    RAISE EXCEPTION 'ATTRIBUTION_NOT_OBJECT'
      USING HINT = 'raw_submission.attribution existe y no es un objeto: no se pisa.';
  END IF;

  v_attr_after := CASE
    WHEN v_campaign IS NULL THEN coalesce(v_attr_before, '{}'::jsonb) - 'utm_campaign'
    ELSE coalesce(v_attr_before, '{}'::jsonb) || jsonb_build_object('utm_campaign', v_campaign)
  END;
  IF v_attr_after = '{}'::jsonb THEN
    v_attr_after := NULL;
  END IF;

  -- `{}` y ausente valen lo mismo: no se reescribe la fila por eso.
  IF coalesce(v_attr_after, '{}'::jsonb) = coalesce(v_attr_before, '{}'::jsonb) THEN
    RETURN jsonb_build_object('utm_campaign', v_attr_before->>'utm_campaign', 'changed', false);
  END IF;

  UPDATE quote_requests
     SET raw_submission = CASE
           WHEN v_attr_after IS NULL THEN raw_submission - 'attribution'
           ELSE raw_submission || jsonb_build_object('attribution', v_attr_after)
         END
   WHERE id = p_quote_request_id;

  IF (v_attr_before->>'utm_campaign') IS DISTINCT FROM (v_attr_after->>'utm_campaign') THEN
    PERFORM ops.log_action(
      p_actor_id, 'quote_request.set_campaign', 'public.quote_requests', p_quote_request_id,
      jsonb_build_object('utm_campaign', v_attr_before->>'utm_campaign'),
      jsonb_build_object('utm_campaign', v_attr_after->>'utm_campaign'),
      p_note
    );
  END IF;

  RETURN jsonb_build_object('utm_campaign', v_attr_after->>'utm_campaign', 'changed', true);
END;
$$;
