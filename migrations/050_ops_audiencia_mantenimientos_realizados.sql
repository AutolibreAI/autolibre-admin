-- ═══════════════════════════════════════════════════════════════════════════
-- 050 — Audiencias: condición nueva «Mantenimientos realizados» (2026-12-09).
--
-- El catálogo de condiciones vive DOS veces (`~/lib/audience` + `AUDIENCE_SQL`
-- en TS, y `ops._audience_field_expr` / `ops._audience_field_ops` acá, para el
-- motor de envíos programados de la 034). Agregar un campo es tocar los dos
-- lados: esta migración hace CREATE OR REPLACE de las dos funciones de la 033
-- con la MISMA firma y el campo `maintenanceDone` sumado; el resto del cuerpo
-- es copia textual de la 033.
--
-- `maintenanceDone` = ocurrencias de `maintenance_occurrences` no archivadas
-- con `performed_at` cargado (las que la persona marcó como hechas).
-- ═══════════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION ops._audience_field_expr(p_field text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path = pg_catalog, ops
AS $fn$
BEGIN
  RETURN CASE p_field
    -- ── Uso de la app ──
    WHEN 'vehicles' THEN
      $e$(select count(*) from vehicles v where v.user_id = u.id and not v.archived)$e$
    -- El corte `OK` de `scanners.repo.ts`, escrito con el alias `d`.
    WHEN 'scansOk' THEN
      $e$(select count(*) from driving_sessions d
               where d.user_id = u.id
                 and d.status::text = 'completed'
                 and coalesce(d.total_readings, 0) > 0)$e$
    WHEN 'scansTotal' THEN
      $e$(select count(*) from driving_sessions d where d.user_id = u.id)$e$
    -- Con al menos un mensaje, como `usageAdoption` (`chats.md`).
    WHEN 'chats' THEN
      $e$(select count(*) from conversations c
             where c.user_id = u.id
               and exists (select 1 from conversation_messages m where m.conversation_id = c.id))$e$
    WHEN 'maintenanceUpcoming' THEN
      $e$(select count(*) from maintenance_occurrences m
                           where m.user_id = u.id and not m.archived and m.performed_at is null)$e$
    -- 050: los hechos (con fecha de realizado), mismo corte que `maintenanceDone` de Métricas.
    WHEN 'maintenanceDone' THEN
      $e$(select count(*) from maintenance_occurrences m
                       where m.user_id = u.id and not m.archived and m.performed_at is not null)$e$

    -- ── Documentos ──
    WHEN 'insurances' THEN
      $e$(select count(*) from insurances i where i.user_id = u.id and not i.archived)$e$
    WHEN 'inspections' THEN
      $e$(select count(*) from vehicle_inspections i where i.user_id = u.id and not i.archived)$e$
    WHEN 'registrationCards' THEN
      $e$(select count(*) from registration_cards r where r.user_id = u.id and not r.archived)$e$
    WHEN 'driverLicenses' THEN
      $e$(select count(*) from driver_licenses l where l.user_id = u.id and not l.archived)$e$

    -- ── Vencimientos: el MÁS PRÓXIMO ──
    WHEN 'vtvExpiry' THEN
      $e$(select min(i.expiration_date) from vehicle_inspections i
                 where i.user_id = u.id and not i.archived)$e$
    WHEN 'insuranceExpiry' THEN
      $e$(select min(i.expiration_date) from insurances i
                       where i.user_id = u.id and not i.archived)$e$
    WHEN 'licenseExpiry' THEN
      $e$(select min(l.expiration_date) from driver_licenses l
                     where l.user_id = u.id and not l.archived)$e$
    WHEN 'registrationExpiry' THEN
      $e$(select min(r.expiration_date) from registration_cards r
                          where r.user_id = u.id and not r.archived)$e$

    -- ── Multas: el `status = 'pending'` de `fines.repo.ts` ──
    WHEN 'pendingFines' THEN
      $e$(select count(*) from fines f where f.user_id = u.id and f.status::text = 'pending')$e$

    -- ── Vehículos: `vehicleFlag()`, "ALGUNO" y nunca "TODOS" ──
    WHEN 'vehicleWithoutInsurance' THEN
      $e$exists (select 1 from vehicles v2
                    where v2.user_id = u.id and not v2.archived
                      and not exists (select 1 from insurances i2
                  where i2.vehicle_id = v2.id and not i2.archived))$e$
    -- El "es OCR" de `documents.md`: `file_id` cargado y `source = 'manual'`.
    WHEN 'vehicleWithoutVtv' THEN
      $e$exists (select 1 from vehicles v2
                    where v2.user_id = u.id and not v2.archived
                      and not exists (select 1 from vehicle_inspections vi2
                  where vi2.vehicle_id = v2.id and not vi2.archived
                    and vi2.file_id is not null and vi2.source::text = 'manual'))$e$
    WHEN 'vehicleWithoutRegistration' THEN
      $e$exists (select 1 from vehicles v2
                    where v2.user_id = u.id and not v2.archived
                      and not exists (select 1 from registration_cards r2
                  where r2.vehicle_id = v2.id and not r2.archived))$e$
    WHEN 'vehicleWithPendingFines' THEN
      $e$exists (select 1 from vehicles v2
                    where v2.user_id = u.id and not v2.archived
                      and exists (select 1 from fines f2
              where f2.vehicle_id = v2.id and f2.status::text = 'pending'))$e$
    -- `OK` de `scanners.repo.ts`, LITERAL, con su alias `ds` cableado.
    WHEN 'vehicleNeverScanned' THEN
      $e$exists (select 1 from vehicles v2
                    where v2.user_id = u.id and not v2.archived
                      and not exists (select 1 from driving_sessions ds where ds.vehicle_id = v2.id and ds.status::text = 'completed' and coalesce(ds.total_readings, 0) > 0))$e$
    WHEN 'vehicleWithoutOdometer' THEN
      $e$exists (select 1 from vehicles v2
                    where v2.user_id = u.id and not v2.archived
                      and coalesce(v2.odometer_value, 0) = 0)$e$

    -- ── Actividad ──
    WHEN 'signup' THEN
      $e$u.created_at$e$
    -- `lastSignalSql('u.id')` de `~/lib/activity`, sin piso: `null` = "se
    -- registró y no hizo nada". Si `USER_ACTIVITY_SIGNALS` suma una señal, se
    -- suma acá también — y el probe de paridad lo agarra si no.
    WHEN 'lastActivity' THEN
      $e$greatest((select max(t.created_at) from vehicles t where t.user_id = u.id), (select max(t.created_at) from conversations t where t.user_id = u.id), (select max(t.created_at) from driving_sessions t where t.user_id = u.id))$e$
    WHEN 'lastScan' THEN
      $e$(select max(d.created_at) from driving_sessions d where d.user_id = u.id)$e$
    WHEN 'lastChat' THEN
      $e$(select max(c.created_at) from conversations c where c.user_id = u.id)$e$

    -- ── Cuenta y entrega ──
    WHEN 'pushTokens' THEN
      $e$(select count(*) from expo_push_tokens t where t.user_id = u.id)$e$
    WHEN 'announcementsReceived' THEN
      $e$(select count(*) from notifications n
                             where n.user_id = u.id and n.source_type::text = 'broadcast')$e$
    WHEN 'isAdmin' THEN
      $e$(u.role::text = 'admin')$e$
    -- `INTERNAL_PREDICATE` de `ops.repo.ts`, el mismo de `ops.v_ai_usage`.
    WHEN 'isInternal' THEN
      $e$coalesce(
  split_part(lower(u.email), '@', 2) IN (SELECT d.domain FROM ops.excluded_email_domains d),
  false
)$e$
    WHEN 'isLegacyNative' THEN
      $e$(u.auth_provider::text = 'native')$e$
  END;
END;
$fn$;

CREATE OR REPLACE FUNCTION ops._audience_field_ops(p_field text)
RETURNS text[]
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog, ops
AS $fn$
  SELECT CASE
    -- `signup` tiene `ops` propios: `users.created_at` es NOT NULL, "nunca" no existe.
    WHEN p_field = 'signup' THEN
      ARRAY['moreThan', 'lessThan']
    -- kind = count
    WHEN p_field IN ('vehicles', 'scansOk', 'scansTotal', 'chats', 'maintenanceUpcoming', 'maintenanceDone',
                     'insurances', 'inspections', 'registrationCards', 'driverLicenses',
                     'pendingFines', 'pushTokens', 'announcementsReceived') THEN
      ARRAY['eq', 'gte', 'lte']
    -- kind = days
    WHEN p_field IN ('lastActivity', 'lastScan', 'lastChat') THEN
      ARRAY['moreThan', 'lessThan', 'never', 'ever']
    -- kind = expiry
    WHEN p_field IN ('vtvExpiry', 'insuranceExpiry', 'licenseExpiry', 'registrationExpiry') THEN
      ARRAY['expired', 'withinDays', 'valid', 'missing']
    -- kind = flag
    WHEN p_field IN ('vehicleWithoutInsurance', 'vehicleWithoutVtv', 'vehicleWithoutRegistration',
                     'vehicleWithPendingFines', 'vehicleNeverScanned', 'vehicleWithoutOdometer',
                     'isAdmin', 'isInternal', 'isLegacyNative') THEN
      ARRAY['yes', 'no']
  END;
$fn$;
