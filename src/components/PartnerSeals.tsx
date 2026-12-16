import { Link } from '@tanstack/react-router'
import { BadgeCheck, ShieldCheck } from 'lucide-react'
import { Card, CardContent, CardHeader, CardTitle } from '~/components/ui/card'
import { formatDateTimeBuenosAires } from '~/lib/format'
import { sealOriginLabel, type PartnerSealsResult } from '~/lib/partner-seals'

/**
 * Sellos del partner, en la ficha. Sólo lectura.
 *
 * Aliado es `partners.tier = 'founding'`: se cambia en la tarjeta Perfil. Los
 * demás salen de `partner_seals` (0178 del backend) y sólo se consiguen con un
 * código: el backend no tiene cómo otorgarlos ni quitarlos desde el panel.
 * → `.claude/rules/partner-seals.md`
 */
export function PartnerSealsCard({ tier, result }: { tier: string; result: PartnerSealsResult | null }) {
  return (
    <Card className="mb-4 shadow-none">
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base">
          <ShieldCheck className="size-4 text-muted-foreground" aria-hidden />
          Sellos
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="font-medium">Aliado</span>
          {tier === 'founding' ? (
            <span className="inline-flex items-center gap-1 rounded-md border border-status-green/30 bg-status-green-bg px-2 py-0.5 text-xs text-status-green">
              <BadgeCheck className="size-3.5" aria-hidden />
              Tiene el sello
            </span>
          ) : (
            <span className="rounded-md border border-border bg-secondary px-2 py-0.5 text-xs text-muted-foreground">
              No es Aliado
            </span>
          )}
          <span className="text-xs text-muted-foreground">Se cambia en Perfil.</span>
        </div>

        {result === null ? (
          <p role="alert" className="text-sm text-destructive">
            No se pudieron leer los sellos de este taller. Recargá la ficha.
          </p>
        ) : !result.available ? (
          <p className="text-sm text-muted-foreground">
            Falta desplegar la migración 0178 del backend (<code>seals</code>, <code>seal_codes</code>,{' '}
            <code>partner_seals</code>) en esta base. Hasta entonces no se puede saber qué otros sellos tiene.
          </p>
        ) : result.seals.length === 0 ? (
          <p className="text-sm text-muted-foreground">No tiene otros sellos.</p>
        ) : (
          <ul className="divide-y divide-border rounded-md border border-border">
            {result.seals.map((s) => (
              <li key={s.sealId} className="px-3 py-2 text-sm">
                <p className="flex items-center gap-1.5 font-medium">
                  <BadgeCheck className="size-3.5 text-status-green" aria-hidden />
                  {s.name}
                </p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  Desde el {formatDateTimeBuenosAires(s.grantedAt)} (Buenos Aires) · {sealOriginLabel(s.origin)}
                  {s.code ? (
                    <>
                      {' '}
                      · <span className="font-mono text-foreground">{s.code}</span>
                    </>
                  ) : null}
                </p>
              </li>
            ))}
          </ul>
        )}

        <p className="text-xs text-muted-foreground">
          El taller consigue un sello cargando un código.{' '}
          <Link to="/partners/sellos" className="font-medium text-brand hover:underline">
            Ver los códigos →
          </Link>
        </p>
      </CardContent>
    </Card>
  )
}
