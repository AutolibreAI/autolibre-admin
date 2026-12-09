-- ═══════════════════════════════════════════════════════════════════════════
-- 049 — Taller de cabecera: marcar un canje como «prueba».
--
-- Un canje es una fila de `public.preferred_partners` con `referral_code_id`
-- (la persona cargó el código de un taller). Al 09/12/26 los 7 canjes de
-- producción son pruebas del equipo, y contarlos inflaría lo que trae cada
-- taller. Las cuentas Admin y los miembros del propio taller ya se excluyen
-- solos al leer; esto cubre el resto (una cuenta común de alguien del equipo).
--
-- Es operación del panel: nadie de la app lo lee. Va en `ops`, por canje
-- (`preferred_partners.id` como UUID pelado, sin FK). Sin fila = no es prueba.
-- ═══════════════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS ops.referral_redemption_test (
  preferred_partner_id uuid PRIMARY KEY,
  marked_at            timestamptz NOT NULL DEFAULT now(),
  marked_by            uuid        NOT NULL,
  note                 text,
  CONSTRAINT chk_ops_rrt_note CHECK (note IS NULL OR length(note) <= 500)
);

CREATE OR REPLACE FUNCTION ops.set_referral_redemption_test(
  p_preferred_partner_id uuid,
  p_test                 boolean,
  p_actor_id             uuid,
  p_note                 text DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SET search_path = pg_catalog, public, ops
AS $$
DECLARE
  v_was boolean;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
BEGIN
  PERFORM ops.assert_actor(p_actor_id);
  IF p_preferred_partner_id IS NULL THEN RAISE EXCEPTION 'REDEMPTION_REQUIRED'; END IF;
  IF p_test IS NULL THEN RAISE EXCEPTION 'TEST_FLAG_REQUIRED'; END IF;
  IF v_note IS NOT NULL AND length(v_note) > 500 THEN RAISE EXCEPTION 'NOTE_TOO_LONG'; END IF;
  IF NOT EXISTS (SELECT 1 FROM preferred_partners WHERE id = p_preferred_partner_id) THEN
    RAISE EXCEPTION 'REDEMPTION_NOT_FOUND: %', p_preferred_partner_id;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('ops.referral_redemption_test:' || p_preferred_partner_id::text));
  v_was := EXISTS (SELECT 1 FROM ops.referral_redemption_test WHERE preferred_partner_id = p_preferred_partner_id);
  IF v_was = p_test THEN
    RETURN p_test;
  END IF;

  IF p_test THEN
    INSERT INTO ops.referral_redemption_test (preferred_partner_id, marked_by, note)
    VALUES (p_preferred_partner_id, p_actor_id, v_note);
  ELSE
    DELETE FROM ops.referral_redemption_test WHERE preferred_partner_id = p_preferred_partner_id;
  END IF;

  PERFORM ops.log_action(p_actor_id, 'referral_redemption.test', 'public.preferred_partners', p_preferred_partner_id,
                         jsonb_build_object('test', v_was), jsonb_build_object('test', p_test, 'note', v_note), NULL);
  RETURN p_test;
END;
$$;
