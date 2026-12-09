import { useState } from 'react'
import { useRouter } from '@tanstack/react-router'
import { setQuoteSpendFn } from '~/fn/quote-spend'
import { Card, CardContent } from '~/components/ui/card'
import { cn } from '~/lib/utils'

/**
 * «¿Gastó en el taller?» (2026-12-09, migración 051): para los pedidos donde la
 * persona FUE (según ella o según el equipo). Alimenta «Fueron al taller y no
 * gastaron» de Métricas › Cobro por auto. Sin dato no es «gastó».
 */
export function QuoteSpendField({
  quoteRequestId,
  went,
  spend,
}: {
  quoteRequestId: string
  /** `outcome` o `user_outcome` = hired. */
  went: boolean
  spend: { available: boolean; noCharge: boolean | null } | null
}) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  if (!went || !spend) return null

  async function set(v: boolean | null) {
    setBusy(true)
    setError(null)
    try {
      await setQuoteSpendFn({ data: { quoteRequestId, noCharge: v } })
      await router.invalidate()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  const opt = (v: boolean | null, label: string) => (
    <button
      type="button"
      disabled={busy || !spend.available}
      aria-pressed={spend.noCharge === v}
      onClick={() => void set(v)}
      className={cn(
        'rounded-md border px-2.5 py-1 text-sm',
        spend.noCharge === v ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-card hover:bg-secondary',
      )}
    >
      {label}
    </button>
  )

  return (
    <Card className="mb-4">
      <CardContent className="space-y-2 pt-6">
        <h2 className="font-heading text-base font-semibold">¿Gastó en el taller?</h2>
        <p className="max-w-prose text-sm text-muted-foreground">
          Fue al taller. ¿Pagó algo o fue una revisión sin cargo? Lo usa Métricas › Cobro por auto.
        </p>
        {!spend.available ? (
          <p className="text-xs text-status-yellow">Falta aplicar la migración 051: no se puede guardar en esta base.</p>
        ) : null}
        <div className="flex flex-wrap gap-2">
          {opt(false, 'Gastó')}
          {opt(true, 'No gastó (revisión sin cargo)')}
          {opt(null, 'No se sabe')}
        </div>
        {error ? <p className="text-xs text-destructive">{error}</p> : null}
      </CardContent>
    </Card>
  )
}
