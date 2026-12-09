// ─────────────────────────────────────────────────────────────────────────────
// SERVER-ONLY MODULE
//
// Lee eventos de PostHog por su API (HogQL) para medir acciones que no quedan en
// Postgres — hoy, «Tocar Reclamar multas» como objetivo de una notificación.
//
// Configuración, sólo del servidor (nunca `VITE_`, nunca en el código):
//   POSTHOG_PERSONAL_API_KEY  clave personal con permiso de lectura de queries
//   POSTHOG_PROJECT_ID        id del proyecto (el de los tableros: 607170)
//   POSTHOG_HOST              opcional, default https://us.posthog.com
// Se leen en cada llamada, no en scope de módulo (mismo criterio que `db.ts`).
// ─────────────────────────────────────────────────────────────────────────────
import '@tanstack/react-start/server-only'
import { POSTHOG_FINES_CLAIM_EVENTS } from '~/lib/notification-effect'

export interface PosthogConfig {
  host: string
  projectId: string
  apiKey: string
}

export function readPosthogApiConfig(): PosthogConfig | null {
  const apiKey = process.env.POSTHOG_PERSONAL_API_KEY?.trim()
  const projectId = process.env.POSTHOG_PROJECT_ID?.trim()
  if (!apiKey || !projectId || !/^\d+$/.test(projectId)) return null
  const host = (process.env.POSTHOG_HOST?.trim() || 'https://us.posthog.com').replace(/\/+$/, '')
  if (!/^https:\/\//.test(host)) return null
  return { host, projectId, apiKey }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Los momentos en que cada usuario tocó «Reclamar multas», desde `since`.
 * `distinct_id` es el id de usuario de AutoLibre. Los ids van validados como
 * uuid antes de entrar al texto de la consulta (HogQL no tiene placeholders
 * para listas en esta versión de la API): nada del request llega crudo.
 */
export async function finesClaimEvents(
  config: PosthogConfig,
  userIds: ReadonlyArray<string>,
  since: Date,
): Promise<Array<{ userId: string; ts: string }>> {
  const ids = userIds.filter((id) => UUID_RE.test(id)).map((id) => id.toLowerCase())
  if (ids.length === 0) return []
  const E = POSTHOG_FINES_CLAIM_EVENTS
  const out: Array<{ userId: string; ts: string }> = []
  // Tandas de 500 ids: una consulta HogQL con miles de literales es lenta.
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500)
    const query = `
      select distinct_id, timestamp
        from events
       where timestamp >= toDateTime('${since.toISOString().slice(0, 19).replace('T', ' ')}')
         and distinct_id in (${chunk.map((id) => `'${id}'`).join(', ')})
         and (
              (event = '${E.ctaOpened}' and properties.surface in (${E.ctaSurfaces.map((s) => `'${s}'`).join(', ')}))
           or event = '${E.whatsappOpened}'
         )
       limit 100000`
    const res = await fetch(`${config.host}/api/projects/${config.projectId}/query/`, {
      method: 'POST',
      headers: { authorization: `Bearer ${config.apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({ query: { kind: 'HogQLQuery', query } }),
      signal: AbortSignal.timeout(30_000),
    })
    if (!res.ok) throw new Error(`POSTHOG_QUERY_FAILED:${res.status}`)
    const body = (await res.json()) as { results?: Array<[string, string]> }
    for (const [distinctId, ts] of body.results ?? []) {
      if (typeof distinctId === 'string' && typeof ts === 'string') out.push({ userId: distinctId.toLowerCase(), ts })
    }
  }
  return out
}
