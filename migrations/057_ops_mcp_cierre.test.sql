-- ═══════════════════════════════════════════════════════════════════════════
-- Pruebas de la migración 057 — cierre de pedidos desde el MCP.
--
-- Empieza en BEGIN y termina en ROLLBACK. Necesita 007, 011 y 016 aplicadas, y
-- las columnas de la 0169 y la 0172 del backend. Sin la 057, aborta.
--
-- Correrla en un Postgres REAL y con un rol SIN superusuario y con CREATEROLE
-- (como `doadmin`): un superusuario tapa justo los errores de permisos.
--
-- NO usa tablas ni funciones temporales, a diferencia de las otras suites: el
-- wrapper rechaza cualquier sesión que las tenga. Todo vive en el schema
-- `test_057`, que se va con el ROLLBACK.
--
-- Lo que esta suite NO puede probar, porque es una sola sesión: dos
-- confirmaciones simultáneas, y la reversión entera cuando falla la
-- verificación final. Van en el ensayo con dos conexiones.
-- ═══════════════════════════════════════════════════════════════════════════

BEGIN;

CREATE SCHEMA test_057;

CREATE TABLE test_057.result (caso text, ok boolean, detalle text);

CREATE FUNCTION test_057.ok(p_caso text, p_ok boolean, p_detalle text DEFAULT NULL)
RETURNS void LANGUAGE sql AS $$
  INSERT INTO test_057.result VALUES (p_caso, coalesce(p_ok, false), p_detalle);
$$;

-- Ejecuta `p_sql` como `p_rol`. Devuelve 'OK' o 'SQLSTATE mensaje'.
CREATE FUNCTION test_057.como(p_rol text, p_sql text)
RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE format('SET LOCAL ROLE %I', p_rol);
  EXECUTE p_sql;
  RESET ROLE;
  RETURN 'OK';
EXCEPTION WHEN OTHERS THEN
  RESET ROLE;
  RETURN SQLSTATE || ' ' || SQLERRM;
END;
$$;

-- Llama al wrapper como `autolibre_mcp_writer`. Devuelve el jsonb, o {"error": …}.
CREATE FUNCTION test_057.cerrar(
  p_id uuid, p_motivo text, p_outcome text, p_actor uuid, p_op uuid, p_estado jsonb,
  p_nota text DEFAULT NULL, p_sin_atribuir boolean DEFAULT false
)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE v jsonb;
BEGIN
  SET LOCAL ROLE autolibre_mcp_writer;
  v := ops.mcp_close_quote_request(p_id, p_motivo, p_outcome, p_actor, p_op, p_estado, p_nota, p_sin_atribuir);
  RESET ROLE;
  RETURN v;
EXCEPTION WHEN OTHERS THEN
  RESET ROLE;
  RETURN jsonb_build_object('error', SQLERRM, 'sqlstate', SQLSTATE);
END;
$$;

-- El estado como lo arma el MCP: mismas claves, leído de la tabla.
CREATE FUNCTION test_057.estado(p_id uuid)
RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object(
    'v', 1, 'status', q.status, 'outcome', q.outcome,
    'user_outcome', q.user_outcome, 'user_outcome_source', q.user_outcome_source,
    'user_outcome_performed_on', q.user_outcome_performed_on,
    'user_outcome_not_hired_reason', q.user_outcome_not_hired_reason,
    'selected_proposal_id', q.selected_proposal_id, 'proposals_count', q.proposals_count,
    'contacted', q.contacted_at IS NOT NULL, 'answered', q.answered_at IS NOT NULL)
    FROM public.quote_requests q WHERE q.id = p_id;
$$;

CREATE FUNCTION test_057.logs(p_id uuid)
RETURNS bigint LANGUAGE sql AS $$
  SELECT count(*) FROM ops.action_log
   WHERE target_table = 'public.quote_requests' AND target_id = p_id AND action = 'quote_request.close';
$$;

-- `SET ROLE` a los roles del MCP: el rol de migración tiene ADMIN, no SET.
GRANT autolibre_mcp_writer TO CURRENT_USER;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'autolibre_mcp_ro') THEN
    CREATE ROLE autolibre_mcp_ro NOLOGIN;
    GRANT USAGE ON SCHEMA ops TO autolibre_mcp_ro;
  END IF;
END $$;
GRANT autolibre_mcp_ro TO CURRENT_USER;

-- Un login sumado DESPUÉS de la migración, y un rol cualquiera con USAGE de ops.
CREATE ROLE test_057_login LOGIN;
GRANT autolibre_mcp_writer TO test_057_login;
GRANT test_057_login TO CURRENT_USER;
CREATE ROLE test_057_otro NOLOGIN;
GRANT USAGE ON SCHEMA ops TO test_057_otro;
GRANT test_057_otro TO CURRENT_USER;

-- ── Datos ───────────────────────────────────────────────────────────────────

CREATE TABLE test_057.fix AS
SELECT gen_random_uuid() AS admin_id,
       gen_random_uuid() AS admin_b_id,
       gen_random_uuid() AS user_id,
       gen_random_uuid() AS native_id;

INSERT INTO public.users (id, email, role, auth_provider, external_auth_id)
SELECT admin_id, 'test-057-a-' || admin_id || '@example.invalid', 'admin'::user_role, 'clerk'::auth_provider, 'test-057-' || admin_id FROM test_057.fix
UNION ALL
SELECT admin_b_id, 'test-057-b-' || admin_b_id || '@example.invalid', 'admin'::user_role, 'clerk'::auth_provider, 'test-057-' || admin_b_id FROM test_057.fix
UNION ALL
SELECT user_id, 'test-057-u-' || user_id || '@example.invalid', 'user'::user_role, 'clerk'::auth_provider, 'test-057-' || user_id FROM test_057.fix;

INSERT INTO public.users (id, email, role, auth_provider, external_auth_id)
SELECT native_id, 'test-057-n-' || native_id || '@example.invalid', 'admin', 'native', 'test-057-' || native_id FROM test_057.fix;

CREATE TABLE test_057.pedido (clave text PRIMARY KEY, id uuid NOT NULL DEFAULT gen_random_uuid());
INSERT INTO test_057.pedido (clave) VALUES
  ('sin_talleres'), ('no_contesta'), ('duplicado'), ('rechazos'), ('cambiado'),
  ('hired'), ('not_hired'), ('pending'), ('temporal'), ('login');

INSERT INTO public.quote_requests (id, channel, contact_name, contact_phone, plate, description, raw_submission)
SELECT id, 'whatsapp', 'Persona Prueba', '5491100000000', 'AB123CD', 'Test 057 ' || clave, '{}'::jsonb
  FROM test_057.pedido WHERE clave NOT IN ('hired', 'not_hired', 'pending');

INSERT INTO public.quote_requests (id, channel, contact_name, contact_phone, plate, description, raw_submission,
                                   status, contacted_at, answered_at, proposals_count,
                                   user_outcome, user_outcome_at, user_outcome_source,
                                   user_outcome_performed_on, user_outcome_not_hired_reason)
SELECT id, 'app', 'Persona Prueba', '5491100000000', 'AB123CD', 'Test 057 ' || clave, '{}'::jsonb,
       'answered', now() - interval '2 days', now() - interval '1 day', 2,
       clave::quote_request_user_outcome, now(),
       'operator',
       CASE WHEN clave = 'hired' THEN current_date - 1 END,
       CASE WHEN clave = 'not_hired' THEN 'no_budget'::quote_request_not_hired_reason END
  FROM test_057.pedido WHERE clave IN ('hired', 'not_hired', 'pending');

-- ═══════════════════════════════════════════════════════════════════════════
-- Forma y permisos
-- ═══════════════════════════════════════════════════════════════════════════

DO $$
DECLARE
  c_firma constant text := 'ops.mcp_close_quote_request(uuid,text,text,uuid,uuid,jsonb,text,boolean)';
  v_llamada text := 'SELECT ops.mcp_close_quote_request(gen_random_uuid(), ''duplicate'', NULL, gen_random_uuid(), gen_random_uuid(), ''{}'')';
  v_id  uuid := (SELECT id FROM test_057.pedido WHERE clave = 'rechazos');
  v_adm uuid := (SELECT admin_id FROM test_057.fix);
  v     text;
BEGIN
  PERFORM test_057.ok('01 una sola función, DEFINER, del dueño mínimo, search_path fijo',
    (SELECT count(*) = 1 AND bool_and(p.prosecdef)
        AND bool_and(pg_get_userbyid(p.proowner) = 'autolibre_mcp_definer')
        AND bool_and(p.proconfig = ARRAY['search_path=pg_catalog, pg_temp'])
       FROM pg_proc p WHERE p.pronamespace = 'ops'::regnamespace AND p.proname = 'mcp_close_quote_request'));

  PERFORM test_057.ok('02 EXECUTE: ni PUBLIC ni _ro, sí el grupo',
    NOT has_function_privilege('public', c_firma, 'EXECUTE')
    AND NOT has_function_privilege('autolibre_mcp_ro', c_firma, 'EXECUTE')
    AND has_function_privilege('autolibre_mcp_writer', c_firma, 'EXECUTE'));

  v := test_057.como('autolibre_mcp_ro', v_llamada);
  PERFORM test_057.ok('03 _ro ejecuta el wrapper: permiso denegado', v LIKE '42501 %mcp_close_quote_request%', v);

  v := test_057.como('test_057_otro', v_llamada);
  PERFORM test_057.ok('04 otro rol (PUBLIC): permiso denegado', v LIKE '42501 %mcp_close_quote_request%', v);

  v := test_057.como('autolibre_mcp_writer', 'SELECT 1 FROM public.quote_requests');
  PERFORM test_057.ok('05 writer no lee quote_requests', v LIKE '42501 %', v);
  v := test_057.como('autolibre_mcp_writer', 'UPDATE public.quote_requests SET internal_notes = ''x''');
  PERFORM test_057.ok('06 writer no escribe quote_requests', v LIKE '42501 %', v);
  v := test_057.como('autolibre_mcp_writer', 'SELECT id FROM public.users');
  PERFORM test_057.ok('07 writer no lee users', v LIKE '42501 %', v);
  v := test_057.como('autolibre_mcp_writer',
    'INSERT INTO ops.action_log (actor_id, action, target_table, target_id) VALUES (gen_random_uuid(), ''x'', ''x'', gen_random_uuid())');
  PERFORM test_057.ok('08 writer no escribe action_log', v LIKE '42501 %', v);
  v := test_057.como('autolibre_mcp_writer',
    format('SELECT ops.close_quote_request(%L::uuid, ''duplicate'', %L::uuid)', v_id, v_adm));
  PERFORM test_057.ok('09 writer no cierra directo con ops.close_quote_request', v LIKE '42501 %', v);
  PERFORM test_057.ok('10 writer no es miembro del dueño',
    NOT pg_has_role('autolibre_mcp_writer', 'autolibre_mcp_definer', 'MEMBER'));

  PERFORM test_057.ok('11 los dos roles: NOLOGIN, sin atributos y sin heredar de nadie',
    (SELECT count(*) = 2 AND NOT bool_or(rolcanlogin OR rolsuper OR rolcreaterole OR rolcreatedb OR rolbypassrls)
       FROM pg_roles WHERE rolname IN ('autolibre_mcp_definer', 'autolibre_mcp_writer'))
    AND NOT EXISTS (SELECT 1 FROM pg_auth_members
                     WHERE member IN ('autolibre_mcp_definer'::regrole, 'autolibre_mcp_writer'::regrole)));

  PERFORM test_057.ok('12 el dueño no tiene permisos de más',
    NOT has_schema_privilege('autolibre_mcp_definer', 'ops', 'CREATE')
    AND NOT has_schema_privilege('autolibre_mcp_definer', 'public', 'CREATE')
    AND NOT has_table_privilege('autolibre_mcp_definer', 'public.quote_requests', 'INSERT, UPDATE, DELETE, TRUNCATE')
    AND NOT has_column_privilege('autolibre_mcp_definer', 'public.quote_requests', 'contact_phone', 'UPDATE')
    AND NOT has_column_privilege('autolibre_mcp_definer', 'public.quote_requests', 'user_outcome', 'UPDATE')
    AND NOT has_table_privilege('autolibre_mcp_definer', 'public.users', 'SELECT, INSERT, UPDATE, DELETE')
    AND NOT has_column_privilege('autolibre_mcp_definer', 'public.users', 'email', 'SELECT')
    AND NOT has_table_privilege('autolibre_mcp_definer', 'ops.action_log', 'SELECT, UPDATE, DELETE, TRUNCATE'));

  v := test_057.como('test_057_login', 'SELECT 1 FROM public.quote_requests');
  PERFORM test_057.ok('13 un login sumado después tampoco llega a las tablas', v LIKE '42501 %', v);
END $$;

-- ═══════════════════════════════════════════════════════════════════════════
-- Rechazos: ninguno escribe
-- ═══════════════════════════════════════════════════════════════════════════

DO $$
DECLARE
  f     test_057.fix%ROWTYPE;
  v_id  uuid := (SELECT id FROM test_057.pedido WHERE clave = 'rechazos');
  v_op  uuid := gen_random_uuid();
  v_est jsonb := test_057.estado(v_id);
  v     jsonb;
  r     record;
BEGIN
  SELECT * INTO f FROM test_057.fix;

  FOR r IN SELECT * FROM (VALUES
    ('20 actor nulo',        NULL::uuid),
    ('21 actor inexistente', gen_random_uuid()),
    ('22 actor no admin',    f.user_id),
    ('23 admin no Clerk',    f.native_id)
  ) AS x(caso, actor) LOOP
    v := test_057.cerrar(v_id, 'duplicate', NULL, r.actor, v_op, v_est);
    PERFORM test_057.ok(r.caso, v->>'error' = 'MCP_ACTOR_NOT_ADMIN' AND v->>'sqlstate' = 'P0001', v::text);
  END LOOP;

  FOR r IN SELECT * FROM (VALUES
    ('30 motivo resolved',                     'resolved',           NULL),
    ('31 motivo cancelled_by_user',            'cancelled_by_user',  NULL),
    ('32 motivo inexistente',                  'cualquiera',         NULL),
    ('33 motivo nulo',                         NULL,                 NULL),
    ('34 no_user_response sin resultado',      'no_user_response',   NULL),
    ('35 no_user_response con hired',          'no_user_response',   'hired'),
    ('36 duplicate con resultado',             'duplicate',          'no_response'),
    ('37 no_workshops_found con resultado',    'no_workshops_found', 'not_hired')
  ) AS x(caso, motivo, outcome) LOOP
    v := test_057.cerrar(v_id, r.motivo, r.outcome, f.admin_id, v_op, v_est);
    PERFORM test_057.ok(r.caso, v->>'error' = 'MCP_CLOSE_NOT_ALLOWED', v::text);
  END LOOP;

  v := test_057.cerrar(NULL, 'duplicate', NULL, f.admin_id, v_op, v_est);
  PERFORM test_057.ok('38 pedido nulo', v->>'error' = 'MCP_CLOSE_NOT_ALLOWED', v::text);
  v := test_057.cerrar(v_id, 'duplicate', NULL, f.admin_id, NULL, v_est);
  PERFORM test_057.ok('39 operación nula', v->>'error' = 'MCP_CLOSE_NOT_ALLOWED', v::text);
  v := test_057.cerrar(v_id, 'duplicate', NULL, f.admin_id, v_op, NULL);
  PERFORM test_057.ok('40 estado esperado nulo', v->>'error' = 'MCP_CLOSE_NOT_ALLOWED', v::text);
  v := test_057.cerrar(v_id, 'duplicate', NULL, f.admin_id, v_op, v_est, 'una nota');
  PERFORM test_057.ok('41 nota interna (fase 4)', v->>'error' = 'MCP_CLOSE_NOT_ALLOWED', v::text);
  v := test_057.cerrar(v_id, 'duplicate', NULL, f.admin_id, v_op, v_est, NULL, true);
  PERFORM test_057.ok('42 sin atribuir (fase 4)', v->>'error' = 'MCP_CLOSE_NOT_ALLOWED', v::text);

  v := test_057.cerrar(gen_random_uuid(), 'duplicate', NULL, f.admin_id, v_op, v_est);
  PERFORM test_057.ok('43 pedido inexistente', v->>'error' LIKE 'QUOTE_REQUEST_NOT_FOUND: %', v::text);

  PERFORM test_057.ok('44 ningún rechazo tocó el pedido ni la auditoría',
    test_057.estado(v_id) = v_est AND test_057.logs(v_id) = 0);
END $$;

-- ═══════════════════════════════════════════════════════════════════════════
-- Estado cambiado
-- ═══════════════════════════════════════════════════════════════════════════

DO $$
DECLARE
  v_adm uuid := (SELECT admin_id FROM test_057.fix);
  v_id  uuid := (SELECT id FROM test_057.pedido WHERE clave = 'cambiado');
  v_est jsonb := test_057.estado(v_id);
  v     jsonb;
BEGIN
  PERFORM ops.mark_quote_request_contacted(v_id, v_adm);

  v := test_057.cerrar(v_id, 'duplicate', NULL, v_adm, gen_random_uuid(), v_est);
  PERFORM test_057.ok('50 cambió después de la vista previa', v->>'error' = 'MCP_STATE_CHANGED', v::text);

  v := test_057.cerrar(v_id, 'duplicate', NULL, v_adm, gen_random_uuid(), test_057.estado(v_id) - 'answered');
  PERFORM test_057.ok('51 falta una clave del estado', v->>'error' = 'MCP_STATE_CHANGED', v::text);

  v := test_057.cerrar(v_id, 'duplicate', NULL, v_adm, gen_random_uuid(), test_057.estado(v_id) || '{"v": 2}');
  PERFORM test_057.ok('52 otra versión del estado', v->>'error' = 'MCP_STATE_CHANGED', v::text);

  PERFORM test_057.ok('53 sigue abierto y sin auditoría de cierre',
    test_057.estado(v_id)->>'status' = 'contacted' AND test_057.logs(v_id) = 0);
END $$;

-- ═══════════════════════════════════════════════════════════════════════════
-- Lo que la persona declaró
-- ═══════════════════════════════════════════════════════════════════════════

DO $$
DECLARE
  v_adm uuid := (SELECT admin_id FROM test_057.fix);
  v_id  uuid;
  v_est jsonb;
  v     jsonb;
  r     record;
BEGIN
  SELECT id INTO v_id FROM test_057.pedido WHERE clave = 'hired';
  v_est := test_057.estado(v_id);
  FOR r IN SELECT * FROM (VALUES
    ('60 hired + no_workshops_found', 'no_workshops_found', NULL),
    ('61 hired + duplicate',          'duplicate',          NULL),
    ('62 hired + no_user_response',   'no_user_response',   'no_response')
  ) AS x(caso, motivo, outcome) LOOP
    v := test_057.cerrar(v_id, r.motivo, r.outcome, v_adm, gen_random_uuid(), v_est);
    PERFORM test_057.ok(r.caso, v->>'error' = 'MCP_HIRED_REQUIRES_RESOLUTION', v::text);
  END LOOP;
  PERFORM test_057.ok('63 hired sigue igual', test_057.estado(v_id) = v_est AND test_057.logs(v_id) = 0,
    v_est->>'user_outcome_performed_on');

  SELECT id INTO v_id FROM test_057.pedido WHERE clave = 'not_hired';
  v_est := test_057.estado(v_id);
  v := test_057.cerrar(v_id, 'no_user_response', 'no_response', v_adm, gen_random_uuid(), v_est);
  PERFORM test_057.ok('64 not_hired + no_user_response: bloqueado', v->>'error' = 'MCP_DECLARATION_CONFLICT', v::text);
  PERFORM test_057.ok('65 not_hired sigue igual', test_057.estado(v_id) = v_est AND test_057.logs(v_id) = 0);
  v := test_057.cerrar(v_id, 'duplicate', NULL, v_adm, gen_random_uuid(), v_est);
  PERFORM test_057.ok('66 not_hired + duplicate: cierra', v->>'status' = 'closed', v::text);

  SELECT id INTO v_id FROM test_057.pedido WHERE clave = 'pending';
  v := test_057.cerrar(v_id, 'no_user_response', 'no_response', v_adm, gen_random_uuid(), test_057.estado(v_id));
  PERFORM test_057.ok('67 pending + no_user_response: cierra', v->>'status' = 'closed', v::text);
  PERFORM test_057.ok('68 pending: no se toca lo que declaró',
    (SELECT user_outcome::text = 'pending' AND outcome::text = 'no_response' FROM public.quote_requests WHERE id = v_id));
END $$;

-- ═══════════════════════════════════════════════════════════════════════════
-- Cierres correctos, repetición y ya cerrado
-- ═══════════════════════════════════════════════════════════════════════════

DO $$
DECLARE
  f      test_057.fix%ROWTYPE;
  v_id   uuid;
  v_op   uuid;
  v_est  jsonb;
  v      jsonb;
  v_rep  jsonb;
  v_q    public.quote_requests%ROWTYPE;
  v_log  ops.action_log%ROWTYPE;
  r      record;
BEGIN
  SELECT * INTO f FROM test_057.fix;

  FOR r IN SELECT * FROM (VALUES
    ('70 no_workshops_found', 'sin_talleres', 'no_workshops_found', NULL),
    ('71 no_user_response',   'no_contesta',  'no_user_response',   'no_response'),
    ('72 duplicate',          'duplicado',    'duplicate',          NULL)
  ) AS x(caso, clave, motivo, outcome) LOOP
    SELECT id INTO v_id FROM test_057.pedido WHERE clave = r.clave;
    v_op  := gen_random_uuid();
    v_est := test_057.estado(v_id);
    v := test_057.cerrar(v_id, r.motivo, r.outcome, f.admin_id, v_op, v_est);
    SELECT * INTO v_q FROM public.quote_requests WHERE id = v_id;
    SELECT * INTO v_log FROM ops.action_log
     WHERE target_id = v_id AND action = 'quote_request.close';

    PERFORM test_057.ok(r.caso || ': cerrado con motivo y resultado',
      v->>'status' = 'closed' AND v_q.status::text = 'closed' AND v_q.closed_at IS NOT NULL
      AND v_q.close_reason_code::text = r.motivo AND v_q.outcome::text IS NOT DISTINCT FROM r.outcome, v::text);
    PERFORM test_057.ok(r.caso || ': UNA fila de auditoría, con el admin y la operación',
      test_057.logs(v_id) = 1 AND v_log.actor_id = f.admin_id AND v_log.note = 'mcp:' || v_op
      AND v_log.before->>'status' = 'received' AND v_log.after->>'status' = 'closed', v_log.note);
    PERFORM test_057.ok(r.caso || ': devuelve sólo seis campos, sin datos de la persona',
      (SELECT array_agg(k ORDER BY k COLLATE "C") FROM jsonb_object_keys(v) k)
        = ARRAY['close_reason_code', 'closed_at', 'outcome', 'public_number', 'quote_request_id', 'status']
      AND (v->>'public_number')::int = v_q.public_number AND v->>'quote_request_id' = v_id::text);

    v_rep := test_057.cerrar(v_id, r.motivo, r.outcome, f.admin_id, v_op, v_est);
    PERFORM test_057.ok(r.caso || ': repetida = already_applied, mismos datos, sin segunda fila',
      v_rep = v || '{"status": "already_applied"}' AND test_057.logs(v_id) = 1, v_rep::text);
  END LOOP;

  v := test_057.cerrar(v_id, 'duplicate', NULL, f.admin_id, gen_random_uuid(), test_057.estado(v_id));
  PERFORM test_057.ok('80 ya cerrado, otra operación', v->>'error' = 'MCP_ALREADY_CLOSED', v::text);
  v := test_057.cerrar(v_id, 'duplicate', NULL, f.admin_b_id, v_op, v_est);
  PERFORM test_057.ok('81 la operación de otro admin no es una repetición', v->>'error' = 'MCP_ALREADY_CLOSED', v::text);
  PERFORM test_057.ok('82 sigue habiendo una sola fila', test_057.logs(v_id) = 1);
END $$;

-- El login sumado después cierra, y el actor es el admin, no el rol.
DO $$
DECLARE
  v_adm uuid := (SELECT admin_id FROM test_057.fix);
  v_id  uuid := (SELECT id FROM test_057.pedido WHERE clave = 'login');
  v     text;
BEGIN
  v := test_057.como('test_057_login', format(
    'SELECT ops.mcp_close_quote_request(%L::uuid, ''duplicate'', NULL, %L::uuid, gen_random_uuid(), %L::jsonb)',
    v_id, v_adm, test_057.estado(v_id)));
  PERFORM test_057.ok('83 un login sumado después puede cerrar, sin volver a migrar',
    v = 'OK' AND (SELECT count(*) = 1 AND bool_and(actor_id = v_adm) FROM ops.action_log
                   WHERE target_id = v_id AND action = 'quote_request.close'), v);
END $$;

-- ═══════════════════════════════════════════════════════════════════════════
-- Tabla temporal plantada. Va al final: deja la sesión con un schema temporal.
-- ═══════════════════════════════════════════════════════════════════════════

CREATE TEMP TABLE users ON COMMIT DROP AS
SELECT user_id AS id, 'admin'::text AS role, 'clerk'::text AS auth_provider FROM test_057.fix;
GRANT SELECT ON pg_temp.users TO PUBLIC;

DO $$
DECLARE
  f     test_057.fix%ROWTYPE;
  v_id  uuid := (SELECT id FROM test_057.pedido WHERE clave = 'temporal');
  v_est jsonb := test_057.estado(v_id);
  v     jsonb;
BEGIN
  SELECT * INTO f FROM test_057.fix;
  v := test_057.cerrar(v_id, 'duplicate', NULL, f.user_id, gen_random_uuid(), v_est);
  PERFORM test_057.ok('90 temporal `users` que hace admin a cualquiera', v->>'error' = 'MCP_UNSAFE_SESSION', v::text);
  v := test_057.cerrar(v_id, 'duplicate', NULL, f.admin_id, gen_random_uuid(), v_est);
  PERFORM test_057.ok('91 con temporales, tampoco un admin de verdad', v->>'error' = 'MCP_UNSAFE_SESSION', v::text);
  PERFORM test_057.ok('92 el pedido no cambió', test_057.estado(v_id) = v_est AND test_057.logs(v_id) = 0);
END $$;

SELECT caso,
       CASE WHEN ok THEN 'PASA' ELSE 'FALLA' END AS estado,
       detalle
  FROM test_057.result
 ORDER BY caso;

SELECT count(*) FILTER (WHERE ok)     AS pasaron,
       count(*) FILTER (WHERE NOT ok) AS fallaron,
       count(*)                        AS total
  FROM test_057.result;

ROLLBACK;
