/**
 * «Origen» de un pedido en la lista (`/leads/pedidos`): de dónde vino, en seis
 * grupos para MOSTRAR y FILTRAR. Tarjetas «[Ramiro] Origen de cada pedido (UTM +
 * etiqueta de Google Ads) en /pedido» (la parte del admin) y «Trazabilidad».
 *
 * No reescribe datos: el grupo se DERIVA al leer, en SQL (`SOURCE_GROUP_SQL` de
 * `quote-requests.repo.ts`, la única definición), de:
 *   - un pedido cargado a mano: su origen guardado (`ops.quote_request_origin`,
 *     036/047), con los valores viejos mapeados (abajo);
 *   - uno que entró solo: su canal, y en la web la atribución de la landing
 *     (`raw_submission.attribution`: `gclid`/`fbclid`/`utm_source`).
 *
 * Sin imports: lo prueban los tests con `node --test`.
 */

export const QUOTE_SOURCE_GROUPS = ['google', 'meta', 'web_organica', 'whatsapp_directo', 'app', 'otro', 'sin_dato'] as const
export type QuoteSourceGroup = (typeof QUOTE_SOURCE_GROUPS)[number]

export const QUOTE_SOURCE_GROUP_LABELS: Record<QuoteSourceGroup, string> = {
  google: 'Google',
  meta: 'Meta',
  web_organica: 'Web orgánica',
  whatsapp_directo: 'WhatsApp directo',
  app: 'App',
  otro: 'Otro',
  sin_dato: 'Sin dato',
}

export const quoteSourceGroupLabel = (v: string | null | undefined) =>
  v ? ((QUOTE_SOURCE_GROUP_LABELS as Record<string, string>)[v] ?? v) : '—'

/**
 * Cómo se agrupa cada origen GUARDADO (036 + 047). Se muestra y se filtra por
 * el grupo; el valor guardado no cambia. `instagram_organic` va a Meta (es la
 * plataforma); flyer, partner, taller y boca a boca, a «Otro».
 */
export const ORIGIN_TO_GROUP: Record<string, QuoteSourceGroup> = {
  google_ads: 'google',
  meta_ads: 'meta',
  instagram_organic: 'meta',
  web_organic: 'web_organica',
  whatsapp_direct: 'whatsapp_directo',
  app: 'app',
  flyer: 'otro',
  partner: 'otro',
  workshop: 'otro',
  word_of_mouth: 'otro',
  other: 'otro',
}

/**
 * El bot de WhatsApp de la landing manda el primer mensaje con una etiqueta
 * `(ref: GO)` / `(ref: ME)` / `(ref: WEB)`. Si el texto pegado del pedido la
 * trae, se SUGIERE ese origen en el formulario (nunca se guarda solo).
 */
export function suggestOriginFromRef(text: string | null | undefined): 'google_ads' | 'meta_ads' | 'web_organic' | null {
  const m = /\(\s*ref\s*:\s*(GO|ME|WEB)\s*\)/i.exec(text ?? '')
  if (!m) return null
  const ref = m[1]!.toUpperCase()
  return ref === 'GO' ? 'google_ads' : ref === 'ME' ? 'meta_ads' : 'web_organic'
}
