import '@tanstack/react-start/server-only'

import { sql, sqlOne } from './db'
import { activeUserIdsSince } from './activity-feed.repo'
import { REFERRAL_ACTIVE_WINDOW_DAYS } from '~/lib/partner-referrals'
import type { PartnerReferralsResult, ReferralRedemptionsResult, ReferralUnit } from '~/lib/partner-referrals'

/**
 * Taller de cabecera (Partners › Taller de cabecera). Lee las dos funciones de
 * la migración 027; acá sólo se arma el conjunto de usuarios activos (la
 * definición de Métricas vive en TS, `activeUserIdsSince`) y se mapea.
 *
 * Guard antes de llamar, con `to_regclass`/`to_regprocedure` y no un
 * try/catch: un catch que se traga errores de SQL termina tragándose los
 * reales. Sin la 027 o sin las tablas del backend, la pantalla dice qué falta.
 */
async function availability(): Promise<string | null> {
  const row = await sqlOne<{ missing: Array<string> | null }>(
    `select array_remove(array[
       case when to_regprocedure('ops.partner_referral_summary(uuid[])') is null
            then 'la migración 027 de ops (ops.partner_referral_summary)' end,
       case when to_regclass('public.partner_referral_codes') is null
            then 'partner_referral_codes (backend 0126)' end,
       case when to_regclass('public.preferred_partners') is null
            then 'preferred_partners (backend 0126)' end,
       case when to_regclass('public.partner_claim_codes') is null
            then 'partner_claim_codes (backend 0144)' end
     ], null) as missing`,
  )
  const missing = row?.missing ?? []
  return missing.length > 0 ? missing.join(', ') : null
}

interface SummaryRow {
  referral_code_id: string
  code: string
  code_label: string | null
  code_status: string
  code_created_on: string
  partner_id: string
  partner_name: string
  partner_status: string
  partner_tier: string
  partner_claimed: boolean
  links_total: number
  links_removed: number
  users_current: number
  vehicles_current: number
  active_current: number | null
  first_link_on: string | null
  last_link_on: string | null
}

const PG_UNIT: Record<ReferralUnit, 'week' | 'month'> = { semana: 'week', mes: 'month' }

export async function partnerReferrals(unit: ReferralUnit): Promise<PartnerReferralsResult> {
  const missing = await availability()
  if (missing) return { available: false, missing }

  const since = new Date(Date.now() - REFERRAL_ACTIVE_WINDOW_DAYS * 24 * 60 * 60 * 1000)
  const activeIds = await activeUserIdsSince(since)

  // Las fechas salen como texto: un `date` de pg llega a medianoche LOCAL y
  // `toISOString()` lo correría un día (`ai-costs.md`).
  const codes = await sql<SummaryRow>(
    `select s.referral_code_id, s.code, s.code_label, s.code_status,
            to_char(s.code_created_on, 'YYYY-MM-DD') as code_created_on,
            s.partner_id, s.partner_name, s.partner_status, s.partner_tier, s.partner_claimed,
            s.links_total, s.links_removed, s.users_current, s.vehicles_current, s.active_current,
            to_char(s.first_link_on, 'YYYY-MM-DD') as first_link_on,
            to_char(s.last_link_on, 'YYYY-MM-DD') as last_link_on
       from ops.partner_referral_summary($1::uuid[]) s`,
    [activeIds],
  )
  const series = await sql<{ bucket: string; partner_id: string; links: number; removals: number }>(
    `select bucket, partner_id, links, removals from ops.partner_referral_links_series($1)`,
    [PG_UNIT[unit]],
  )

  return {
    available: true,
    unit,
    activeWindowDays: REFERRAL_ACTIVE_WINDOW_DAYS,
    codes: codes.map((r) => ({
      codeId: r.referral_code_id,
      code: r.code,
      label: r.code_label,
      codeStatus: r.code_status,
      codeCreatedOn: r.code_created_on,
      partnerId: r.partner_id,
      partnerName: r.partner_name,
      partnerStatus: r.partner_status,
      partnerTier: r.partner_tier,
      partnerClaimed: r.partner_claimed,
      linksTotal: Number(r.links_total),
      linksRemoved: Number(r.links_removed),
      usersCurrent: Number(r.users_current),
      vehiclesCurrent: Number(r.vehicles_current),
      activeCurrent: r.active_current === null ? null : Number(r.active_current),
      firstLinkOn: r.first_link_on,
      lastLinkOn: r.last_link_on,
    })),
    series: series.map((r) => ({
      bucket: r.bucket,
      partnerId: r.partner_id,
      links: Number(r.links),
      removals: Number(r.removals),
    })),
  }
}

// ── Quién canjeó cada código (2026-12-09) ──────────────────────────────────

let testsSeen = false
async function redemptionTestsAvailable(): Promise<boolean> {
  if (testsSeen) return true
  const row = await sqlOne<{ ok: boolean }>(`select to_regclass('ops.referral_redemption_test') is not null as ok`)
  testsSeen = row?.ok === true
  return testsSeen
}

interface RedemptionRow {
  id: string
  code_id: string
  code: string
  partner_id: string
  partner_name: string
  user_id: string | null
  user_label: string | null
  user_email: string | null
  redeemed_at: Date | string
  removed_at: Date | string | null
  is_admin: boolean
  is_member: boolean
  is_test: boolean
  test_note: string | null
  vehicles_active: number | string
  orders_after: number | string
  hired: boolean
}

/**
 * Los códigos y sus canjes, con lo que hizo cada persona después. No necesita
 * la 027 de ops: lee directo de las tablas del backend. Guards por pieza:
 * `partner_members` (0141), propuestas (0120–0122) y la 049.
 */
export async function listReferralRedemptions(partnerId: string | null): Promise<ReferralRedemptionsResult> {
  const base = await sqlOne<{ codes: boolean; prefs: boolean; members: boolean; proposals: boolean; selected: boolean }>(
    `select to_regclass('public.partner_referral_codes') is not null as codes,
            to_regclass('public.preferred_partners') is not null as prefs,
            to_regclass('public.partner_members') is not null as members,
            to_regclass('public.quote_request_proposals') is not null as proposals,
            exists (select 1 from information_schema.columns where table_schema = 'public'
                     and table_name = 'quote_requests' and column_name = 'selected_proposal_id') as selected`,
  )
  if (!base?.codes || !base.prefs) {
    return {
      available: false,
      missing: 'partner_referral_codes / preferred_partners (backend 0126)',
      testsAvailable: false,
      codes: [],
      redemptions: [],
    }
  }
  const tests = await redemptionTestsAvailable()
  const member = base.members
    ? `exists (select 1 from partner_members m where m.user_id = pp.user_id and m.partner_id = c.partner_id and m.revoked_at is null)`
    : `false`
  const testCols = tests
    ? `t.preferred_partner_id is not null as is_test, t.note as test_note`
    : `false as is_test, null::text as test_note`
  const testJoin = tests ? `left join ops.referral_redemption_test t on t.preferred_partner_id = pp.id` : ''
  const hired =
    base.proposals && base.selected
      ? `exists (select 1 from quote_requests q join quote_request_proposals pr on pr.id = q.selected_proposal_id
                  where q.user_id = pp.user_id and q.created_at >= pp.created_at and pr.partner_id = c.partner_id
                    and (q.outcome::text = 'hired' or q.user_outcome::text = 'hired'))`
      : `false`
  const params: Array<unknown> = [partnerId]

  const [codes, rows] = await Promise.all([
    sql<{ id: string; code: string; label: string | null; status: string; created_on: string; partner_id: string; partner_name: string }>(
      `select c.id, c.code, c.label, c.status::text as status,
              to_char(c.created_at at time zone 'America/Argentina/Buenos_Aires', 'YYYY-MM-DD') as created_on,
              c.partner_id, p.name as partner_name
         from partner_referral_codes c join partners p on p.id = c.partner_id
        where ($1::uuid is null or c.partner_id = $1::uuid)
        order by p.name, c.code`,
      params,
    ),
    sql<RedemptionRow>(
      `select pp.id, c.id as code_id, c.code, c.partner_id, p.name as partner_name,
              u.id as user_id, coalesce(nullif(btrim(u.name), ''), u.email) as user_label, u.email as user_email,
              pp.created_at as redeemed_at, pp.removed_at,
              coalesce(u.role::text = 'admin', false) as is_admin,
              ${member} as is_member,
              ${testCols},
              (select count(*) from vehicles v where v.user_id = pp.user_id and not v.archived) as vehicles_active,
              (select count(*) from quote_requests q where q.user_id = pp.user_id and q.created_at >= pp.created_at
                  and q.close_reason_code is distinct from 'duplicate') as orders_after,
              ${hired} as hired
         from preferred_partners pp
         join partner_referral_codes c on c.id = pp.referral_code_id
         join partners p on p.id = c.partner_id
         left join users u on u.id = pp.user_id
         ${testJoin}
        where ($1::uuid is null or c.partner_id = $1::uuid)
        order by pp.created_at desc`,
      params,
    ),
  ])
  const iso = (v: Date | string) => (v instanceof Date ? v.toISOString() : String(v))
  return {
    available: true,
    missing: null,
    testsAvailable: tests,
    codes: codes.map((c) => ({
      codeId: c.id,
      code: c.code,
      label: c.label,
      status: c.status,
      createdOn: c.created_on,
      partnerId: c.partner_id,
      partnerName: c.partner_name,
    })),
    redemptions: rows.map((r) => ({
      id: r.id,
      codeId: r.code_id,
      code: r.code,
      partnerId: r.partner_id,
      partnerName: r.partner_name,
      userId: r.user_id,
      userLabel: r.user_label,
      userEmail: r.user_email,
      redeemedAt: iso(r.redeemed_at),
      removedAt: r.removed_at === null ? null : iso(r.removed_at),
      isAdmin: r.is_admin,
      isMember: r.is_member,
      isTest: r.is_test,
      testNote: r.test_note,
      vehiclesActive: Number(r.vehicles_active),
      ordersAfter: Number(r.orders_after),
      hiredWithPartner: r.hired,
    })),
  }
}

export async function setRedemptionTest(
  input: { preferredPartnerId: string; test: boolean; note?: string },
  actorId: string,
): Promise<boolean> {
  if (!(await redemptionTestsAvailable())) throw new Error('REDEMPTION_TESTS_UNAVAILABLE')
  const row = await sqlOne<{ ok: boolean }>(
    `select ops.set_referral_redemption_test(p_preferred_partner_id => $1, p_test => $2, p_actor_id => $3, p_note => $4) as ok`,
    [input.preferredPartnerId, input.test, actorId, input.note ?? null],
  )
  return row?.ok === true
}
