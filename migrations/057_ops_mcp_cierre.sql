-- ═══════════════════════════════════════════════════════════════════════════
-- 057 — Cierre de pedidos desde el conector MCP, acotado.
--
-- Un admin cierra un pedido desde Claude. El MCP se conecta con un rol que NO
-- puede tocar ninguna tabla: lo único que puede ejecutar es el wrapper de acá,
-- que valida y llama a `ops.close_quote_request` (016), la misma función que
-- usa el panel.
--
-- ── ES `SECURITY DEFINER`, Y ES LA EXCEPCIÓN ──────────────────────────────
--
-- La regla del repo es INVOKER (007). Acá no alcanza: con INVOKER, la
-- credencial del MCP necesitaría UPDATE sobre `quote_requests`, y quien la
-- tuviera podría saltearse todas las validaciones. Las condiciones que hacen
-- aceptable la excepción están en `.claude/rules/ops-write-actions.md`:
--   * el dueño es un rol NOLOGIN con los permisos mínimos, no el de migración;
--   * EXECUTE se le saca a PUBLIC en la misma transacción que crea la función;
--   * el wrapper valida sesión, motivo, actor, estado y declaración;
--   * el bloque final verifica los permisos y aborta la migración entera.
--
-- ── LOS ROLES ─────────────────────────────────────────────────────────────
--
--   autolibre_mcp_definer  NOLOGIN, dueño del wrapper.
--   autolibre_mcp_writer   NOLOGIN, grupo con EXECUTE del wrapper y nada más.
--
-- El rol de LOGIN del MCP no se nombra acá: lo crea una persona y lo suma al
-- grupo después. Un `GRANT` condicionado a que el rol exista (como la 026)
-- omite el permiso en silencio si todavía no está.
--
-- ── PARA FASES SIGUIENTES ─────────────────────────────────────────────────
--
-- Reemplazar SÓLO con `CREATE OR REPLACE` y la misma firma: conserva dueño y
-- permisos. Un `DROP` + `CREATE` los pierde, y la función nueva nace con
-- EXECUTE para PUBLIC.
-- ═══════════════════════════════════════════════════════════════════════════

-- ── 1. Roles ────────────────────────────────────────────────────────────────

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'autolibre_mcp_definer') THEN
    CREATE ROLE autolibre_mcp_definer NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'autolibre_mcp_writer') THEN
    CREATE ROLE autolibre_mcp_writer NOLOGIN;
  END IF;
END $$;

-- Sin esto, un rol sin superusuario (`doadmin`) no puede transferirle la
-- propiedad de la función ni reemplazarla más adelante: desde Postgres 16,
-- crear un rol da ADMIN sobre él, pero no SET ni INHERIT.
GRANT autolibre_mcp_definer TO CURRENT_USER;

-- ── 2. Permisos mínimos ─────────────────────────────────────────────────────

GRANT USAGE ON SCHEMA public, ops TO autolibre_mcp_definer;

-- SELECT de la fila entera: los helpers de la 011 hacen `to_jsonb` de la fila.
-- UPDATE sólo de lo que escribe `ops.close_quote_request`; alcanza para el
-- `FOR UPDATE`. `updated_at` lo pone el trigger y no necesita permiso.
GRANT SELECT ON public.quote_requests TO autolibre_mcp_definer;
GRANT UPDATE (status, closed_at, close_reason_code, closed_reason, outcome, outcome_note, internal_notes)
  ON public.quote_requests TO autolibre_mcp_definer;

GRANT SELECT (id, role, auth_provider) ON public.users TO autolibre_mcp_definer;

GRANT INSERT ON ops.action_log TO autolibre_mcp_definer;
GRANT SELECT (actor_id, action, target_table, target_id, note) ON ops.action_log TO autolibre_mcp_definer;

GRANT USAGE ON SCHEMA ops TO autolibre_mcp_writer;

-- ── 3. El wrapper ───────────────────────────────────────────────────────────

/**
 * Cierra UN pedido, en nombre de un admin que confirmó una vista previa.
 *
 * `p_operation_id` nace en la vista previa e identifica la operación: queda en
 * `ops.action_log.note` como `mcp:<uuid>`. Repetir la llamada con el mismo id
 * devuelve `already_applied` y no escribe.
 *
 * `p_expected_state` es el estado que vio el admin. El MCP arma el mismo jsonb
 * (`autolibre-mcp/src/writes/quote-state.ts`): si cambia acá, cambia allá y
 * sube `v`. No lleva timestamps, porque su texto depende del TimeZone.
 *
 * `p_internal_note` y `p_accept_unattributed` son de la fase 4. Están en la
 * firma para no tener que cambiarla; mientras tanto, usarlos se rechaza.
 *
 * NO devuelve lo que devuelve `close_quote_request`, que es la fila completa,
 * con el nombre y el teléfono de la persona.
 */
CREATE OR REPLACE FUNCTION ops.mcp_close_quote_request(
  p_quote_request_id    uuid,
  p_close_reason_code   text,
  p_outcome             text,
  p_actor_id            uuid,
  p_operation_id        uuid,
  p_expected_state      jsonb,
  p_internal_note       text    DEFAULT NULL,
  p_accept_unattributed boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_row   record;
  v_state jsonb;
  v_after jsonb;
BEGIN
  -- Las funciones que esto llama fijan `search_path = pg_catalog, public, ops`
  -- sin `pg_temp`, y Postgres busca las tablas temporales PRIMERO. Corriendo
  -- con permisos del dueño, una tabla temporal `users` plantada por quien llama
  -- taparía a la real. Se rechaza cualquier sesión que tenga temporales.
  IF pg_my_temp_schema() <> 0 THEN
    RAISE EXCEPTION 'MCP_UNSAFE_SESSION'
      USING HINT = 'La sesión tiene tablas temporales. Reintentar en una conexión limpia.';
  END IF;

  IF p_quote_request_id IS NULL
     OR p_operation_id IS NULL
     OR p_expected_state IS NULL
     OR p_accept_unattributed IS TRUE
     OR nullif(btrim(p_internal_note), '') IS NOT NULL
     OR NOT coalesce(
          (p_close_reason_code IN ('no_workshops_found', 'duplicate') AND p_outcome IS NULL)
          OR (p_close_reason_code = 'no_user_response' AND p_outcome = 'no_response'),
          false)
  THEN
    RAISE EXCEPTION 'MCP_CLOSE_NOT_ALLOWED'
      USING HINT = 'Sólo no_workshops_found y duplicate sin resultado, o no_user_response con no_response.';
  END IF;

  -- `ops.assert_actor` no mira el rol a propósito (007): en el panel eso es de
  -- `adminMiddleware`. Acá no hay middleware, así que lo valida el wrapper.
  IF NOT EXISTS (
    SELECT 1
      FROM public.users u
     WHERE u.id = p_actor_id
       AND u.role::text = 'admin'
       AND u.auth_provider::text = 'clerk'
  ) THEN
    RAISE EXCEPTION 'MCP_ACTOR_NOT_ADMIN';
  END IF;

  SELECT q.* INTO v_row
    FROM public.quote_requests q
   WHERE q.id = p_quote_request_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'QUOTE_REQUEST_NOT_FOUND: %', p_quote_request_id;
  END IF;

  -- Va después del lock: la segunda de dos confirmaciones simultáneas espera
  -- acá arriba y recién entonces ve la fila de auditoría de la primera.
  IF EXISTS (
    SELECT 1
      FROM ops.action_log l
     WHERE l.target_table = 'public.quote_requests'
       AND l.target_id = p_quote_request_id
       AND l.actor_id = p_actor_id
       AND l.action = 'quote_request.close'
       AND split_part(l.note, ' ', 1) = 'mcp:' || p_operation_id::text
  ) THEN
    RETURN jsonb_build_object(
      'status',            'already_applied',
      'quote_request_id',  v_row.id,
      'public_number',     v_row.public_number,
      'close_reason_code', v_row.close_reason_code,
      'outcome',           v_row.outcome,
      'closed_at',         v_row.closed_at
    );
  END IF;

  IF v_row.status::text = 'closed' THEN
    RAISE EXCEPTION 'MCP_ALREADY_CLOSED';
  END IF;

  v_state := jsonb_build_object(
    'v',                             1,
    'status',                        v_row.status,
    'outcome',                       v_row.outcome,
    'user_outcome',                  v_row.user_outcome,
    'user_outcome_source',           v_row.user_outcome_source,
    'user_outcome_performed_on',     v_row.user_outcome_performed_on,
    'user_outcome_not_hired_reason', v_row.user_outcome_not_hired_reason,
    'selected_proposal_id',          v_row.selected_proposal_id,
    'proposals_count',               v_row.proposals_count,
    'contacted',                     v_row.contacted_at IS NOT NULL,
    'answered',                      v_row.answered_at IS NOT NULL
  );
  IF v_state IS DISTINCT FROM p_expected_state THEN
    RAISE EXCEPTION 'MCP_STATE_CHANGED';
  END IF;

  -- Un cierre no puede contradecir lo que la persona declaró. `pending`
  -- («todavía no decidí») NO bloquea: decisión del usuario, 2026-12-16.
  IF v_row.user_outcome::text = 'hired' THEN
    RAISE EXCEPTION 'MCP_HIRED_REQUIRES_RESOLUTION'
      USING HINT = 'Ya declaró que fue al taller. Se cierra desde el panel.';
  END IF;
  IF v_row.user_outcome::text = 'not_hired' AND p_close_reason_code = 'no_user_response' THEN
    RAISE EXCEPTION 'MCP_DECLARATION_CONFLICT'
      USING HINT = 'Ya declaró que no fue: no se puede cerrar como que no contestó.';
  END IF;

  v_after := ops.close_quote_request(
    p_quote_request_id  => p_quote_request_id,
    p_close_reason_code => p_close_reason_code,
    p_actor_id          => p_actor_id,
    p_outcome           => p_outcome,
    p_note              => 'mcp:' || p_operation_id::text
  );

  RETURN jsonb_build_object(
    'status',            'closed',
    'quote_request_id',  v_after->'id',
    'public_number',     v_after->'public_number',
    'close_reason_code', v_after->'close_reason_code',
    'outcome',           v_after->'outcome',
    'closed_at',         v_after->'closed_at'
  );
END;
$$;

REVOKE ALL ON FUNCTION ops.mcp_close_quote_request(uuid, text, text, uuid, uuid, jsonb, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ops.mcp_close_quote_request(uuid, text, text, uuid, uuid, jsonb, text, boolean)
  TO autolibre_mcp_writer;

-- El dueño nuevo necesita CREATE sobre el schema sólo en el instante del cambio.
GRANT CREATE ON SCHEMA ops TO autolibre_mcp_definer;
ALTER FUNCTION ops.mcp_close_quote_request(uuid, text, text, uuid, uuid, jsonb, text, boolean)
  OWNER TO autolibre_mcp_definer;
REVOKE CREATE ON SCHEMA ops FROM autolibre_mcp_definer;

-- ── 4. Verificación: si algo no quedó como se espera, no queda nada ─────────
--
-- Un GRANT sin derecho a darlo es un WARNING, no un error: sin este bloque la
-- migración terminaría «bien» con permisos de menos, o de más si la base tiene
-- `ALTER DEFAULT PRIVILEGES`.

DO $$
DECLARE
  c_wrapper  constant regprocedure :=
    'ops.mcp_close_quote_request(uuid,text,text,uuid,uuid,jsonb,text,boolean)'::regprocedure;
  c_definer  constant regrole := 'autolibre_mcp_definer'::regrole;
  c_writer   constant regrole := 'autolibre_mcp_writer'::regrole;
  v_esperado text[] := ARRAY[
    'definer schema ops USAGE',
    'definer ops.action_log INSERT',
    'definer ops.action_log.action SELECT',
    'definer ops.action_log.actor_id SELECT',
    'definer ops.action_log.note SELECT',
    'definer ops.action_log.target_id SELECT',
    'definer ops.action_log.target_table SELECT',
    'definer public.quote_requests SELECT',
    'definer public.quote_requests.close_reason_code UPDATE',
    'definer public.quote_requests.closed_at UPDATE',
    'definer public.quote_requests.closed_reason UPDATE',
    'definer public.quote_requests.internal_notes UPDATE',
    'definer public.quote_requests.outcome UPDATE',
    'definer public.quote_requests.outcome_note UPDATE',
    'definer public.quote_requests.status UPDATE',
    'definer public.users.auth_provider SELECT',
    'definer public.users.id SELECT',
    'definer public.users.role SELECT',
    'definer function ops.mcp_close_quote_request EXECUTE',
    'writer schema ops USAGE',
    'writer function ops.mcp_close_quote_request EXECUTE'
  ];
  v_real     text[];
  v_tabla    text;
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_roles
     WHERE oid IN (c_definer, c_writer)
       AND (rolcanlogin OR rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls)
  ) THEN
    RAISE EXCEPTION 'MCP_GRANTS_CHECK: los roles del MCP tienen que ser NOLOGIN y sin atributos';
  END IF;

  IF EXISTS (SELECT 1 FROM pg_auth_members WHERE member IN (c_definer, c_writer)) THEN
    RAISE EXCEPTION 'MCP_GRANTS_CHECK: un rol del MCP hereda de otro rol';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_auth_members
     WHERE roleid = c_definer AND member <> (SELECT oid FROM pg_roles WHERE rolname = current_user)
  ) THEN
    RAISE EXCEPTION 'MCP_GRANTS_CHECK: autolibre_mcp_definer tiene miembros además de %', current_user;
  END IF;

  IF (SELECT count(*) FROM pg_proc
       WHERE proname = 'mcp_close_quote_request' AND pronamespace = 'ops'::regnamespace) <> 1
     OR NOT EXISTS (
       SELECT 1 FROM pg_proc
        WHERE oid = c_wrapper AND proowner = c_definer AND prosecdef
          AND proconfig = ARRAY['search_path=pg_catalog, pg_temp']
     )
  THEN
    RAISE EXCEPTION 'MCP_GRANTS_CHECK: dueño, SECURITY DEFINER, search_path o sobrecargas del wrapper';
  END IF;

  -- Nadie más que el dueño y el grupo: ni PUBLIC ni un rol de ALTER DEFAULT PRIVILEGES.
  IF EXISTS (
    SELECT 1 FROM pg_proc p, aclexplode(p.proacl) a
     WHERE p.oid = c_wrapper AND a.grantee NOT IN (c_definer, c_writer)
  ) THEN
    RAISE EXCEPTION 'MCP_GRANTS_CHECK: otro rol puede ejecutar el wrapper';
  END IF;

  -- Los permisos directos de los dos roles, exactos: ni de menos ni de más.
  -- El USAGE de `public` se mira aparte porque le puede llegar por PUBLIC.
  SELECT coalesce(array_agg(CASE WHEN permisos.grantee = c_definer THEN 'definer ' ELSE 'writer ' END
                            || permisos.objeto || ' ' || permisos.privilege_type
                            || CASE WHEN permisos.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END), '{}')
    INTO v_real
    FROM (
      SELECT 'schema ' || n.nspname AS objeto, a.grantee, a.privilege_type, a.is_grantable
        FROM pg_namespace n, aclexplode(n.nspacl) a
       WHERE NOT (n.nspname = 'public' AND a.privilege_type = 'USAGE')
      UNION ALL
      SELECT n.nspname || '.' || c.relname, a.grantee, a.privilege_type, a.is_grantable
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
       CROSS JOIN LATERAL aclexplode(c.relacl) a
      UNION ALL
      SELECT n.nspname || '.' || c.relname || '.' || t.attname, a.grantee, a.privilege_type, a.is_grantable
        FROM pg_attribute t
        JOIN pg_class c ON c.oid = t.attrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace
       CROSS JOIN LATERAL aclexplode(t.attacl) a
      UNION ALL
      SELECT 'function ' || n.nspname || '.' || p.proname, a.grantee, a.privilege_type, a.is_grantable
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
       CROSS JOIN LATERAL aclexplode(p.proacl) a
    ) permisos
   WHERE permisos.grantee IN (c_definer, c_writer);

  IF NOT (v_real @> v_esperado AND v_esperado @> v_real) THEN
    RAISE EXCEPTION 'MCP_GRANTS_CHECK: faltan [%], sobran [%]',
      (SELECT coalesce(string_agg(x, '; '), 'ninguno') FROM unnest(v_esperado) x WHERE x <> ALL (v_real)),
      (SELECT coalesce(string_agg(x, '; '), 'ninguno') FROM unnest(v_real) x WHERE x <> ALL (v_esperado));
  END IF;

  IF NOT has_schema_privilege(c_definer, 'public', 'USAGE')
     OR NOT has_function_privilege(c_definer,
          'ops.close_quote_request(uuid,text,uuid,text,text,text,text,text)', 'EXECUTE')
  THEN
    RAISE EXCEPTION 'MCP_GRANTS_CHECK: el dueño no llega a ops.close_quote_request';
  END IF;

  -- Permisos EFECTIVOS del grupo: cubre también lo que llegue por PUBLIC.
  FOREACH v_tabla IN ARRAY ARRAY['public.quote_requests', 'public.users', 'ops.action_log'] LOOP
    IF has_any_column_privilege(c_writer, v_tabla, 'SELECT, INSERT, UPDATE, REFERENCES')
       OR has_table_privilege(c_writer, v_tabla, 'DELETE, TRUNCATE, TRIGGER')
    THEN
      RAISE EXCEPTION 'MCP_GRANTS_CHECK: autolibre_mcp_writer llega a %', v_tabla;
    END IF;
  END LOOP;
END $$;
