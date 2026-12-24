import { useRef, useState, type ReactNode } from 'react'
import { useRouter } from '@tanstack/react-router'
import { attributePartnerFeeFn } from '~/fn/partner-fees'
import { readablePartnerFeeError, type FeeJob } from '~/lib/partner-fees'
import type { PartnerOption } from '~/lib/partners'
import { Button } from '~/components/ui/button'
import { Textarea } from '~/components/ui/textarea'
import { cn } from '~/lib/utils'

/**
 * Asignarle el proveedor a un trabajo confirmado (`attributePartnerFeeFn`, 038).
 * Lo comparten Liquidaciones y «Contratados»: un solo formulario y un solo
 * camino de escritura.
 */

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-xs text-muted-foreground">{label}</span>
      {children}
    </label>
  )
}

export function NativeSelect({
  value,
  onChange,
  children,
  className,
}: {
  value: string
  onChange: (v: string) => void
  children: ReactNode
  className?: string
}) {
  return (
    <select
      className={cn('h-9 rounded-md border border-input bg-surface px-2 text-sm', className)}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    >
      {children}
    </select>
  )
}

export function useWrite() {
  const router = useRouter()
  const inFlight = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const run = async (fn: () => Promise<unknown>): Promise<boolean> => {
    if (inFlight.current) return false
    inFlight.current = true
    setBusy(true)
    setError(null)
    try {
      await fn()
      await router.invalidate()
      return true
    } catch (e) {
      setError(readablePartnerFeeError(e instanceof Error ? e.message : String(e)))
      await router.invalidate()
      return false
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }
  return { busy, error, run }
}

export function ErrorLine({ error }: { error: string | null }) {
  return error ? <p className="text-sm text-destructive">{error}</p> : null
}

// ── Atribuir un trabajo a un proveedor ────────────────────────────────────

export function AttributeForm({
  job,
  options,
  onDone,
}: {
  job: Pick<FeeJob, 'quoteRequestId' | 'proposals' | 'attribution'>
  options: ReadonlyArray<PartnerOption>
  onDone?: () => void
}) {
  const fromProposals = job.proposals.filter((p) => p.partnerId !== null)
  const proposalIds = new Set(fromProposals.map((p) => p.partnerId))
  const [partnerId, setPartnerId] = useState(job.attribution?.partnerId ?? '')
  const [note, setNote] = useState(job.attribution?.note ?? '')
  const { busy, error, run } = useWrite()

  const save = (pid: string | null) =>
    run(() => attributePartnerFeeFn({ data: { quoteRequestId: job.quoteRequestId, partnerId: pid, note } })).then(
      (ok) => ok && onDone?.(),
    )

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-end gap-2">
        <Field label="Proveedor que hizo el trabajo">
          <NativeSelect value={partnerId} onChange={setPartnerId} className="min-w-64">
            <option value="">Elegí…</option>
            {fromProposals.length > 0 && (
              <optgroup label="Propuestas de este pedido">
                {fromProposals.map((p) => (
                  <option key={p.partnerId!} value={p.partnerId!}>
                    {p.name}
                    {p.withdrawn ? ' (retirada)' : ''}
                  </option>
                ))}
              </optgroup>
            )}
            <optgroup label="Todo el directorio (activos)">
              {options
                .filter((o) => !proposalIds.has(o.id))
                .map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
            </optgroup>
          </NativeSelect>
        </Field>
        <Button size="sm" className="h-9" disabled={busy || !partnerId} onClick={() => save(partnerId)}>
          {job.attribution ? 'Cambiar' : 'Asignar proveedor'}
        </Button>
        {job.attribution && (
          <Button size="sm" variant="ghost" className="h-9" disabled={busy} onClick={() => save(null)}>
            Quitar
          </Button>
        )}
      </div>
      <Textarea
        value={note}
        onChange={(e) => setNote(e.target.value)}
        maxLength={1000}
        rows={2}
        placeholder="De dónde sale (p. ej. «la nota del cierre dice que fue a …»). Opcional."
      />
      <p className="text-xs text-muted-foreground">
        Se guarda en el panel (`ops`), no en el pedido: el backend todavía no deja elegir la propuesta en un pedido cerrado.
      </p>
      <ErrorLine error={error} />
    </div>
  )
}
