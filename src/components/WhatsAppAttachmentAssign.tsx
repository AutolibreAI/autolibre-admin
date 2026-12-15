import { Link } from '@tanstack/react-router'
import { Link2, Loader2, X } from 'lucide-react'
import { useState } from 'react'
import { assignWhatsAppAttachmentFn, listWhatsAppConversationQuoteRequestsFn, unassignWhatsAppAttachmentFn } from '~/fn/whatsapp-inbox'
import { cn } from '~/lib/utils'
import {
  adjustPhotoCount,
  ATTACHMENT_ASSIGN_COPY as COPY,
  candidateAction,
  candidateDescription,
  PROBLEM_PHOTOS_LIMIT,
  readableAssignmentError,
  type QuoteRequestCandidate,
  type WhatsAppAttachment,
} from '~/lib/whatsapp-inbox'
import { Button } from '~/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '~/components/ui/popover'

/**
 * Asignar una foto de WhatsApp a un pedido (AUT-170, contrato §4–§6).
 * → `.claude/plans/whatsapp-inbox.md`
 *
 * - Los pedidos a los que YA está vinculada se ven siempre, como links a la
 *   ficha (los cerrados, marcados).
 * - Elegir / quitar aparece SÓLO con `assignable: true`. Ese flag lo decide el
 *   backend (línea de clientes ∧ guardada ∧ foto jpeg/png/webp) y vale `false`
 *   por default en el schema: contra un backend sin los endpoints nuevos, esta
 *   UI no aparece y nunca los llama.
 * - La lista se pide al abrir (no al montar el hilo: serían N pedidos por
 *   adjunto que nadie miró). Los cerrados se pueden asignar igual (decisión de
 *   producto del refinamiento) y van marcados.
 * - Asignar y quitar son idempotentes del lado del backend: un doble click o
 *   un reintento no duplica. La respuesta trae el adjunto actualizado, que
 *   reemplaza al del hilo sin esperar al sondeo (`onChange`).
 */
export function WhatsAppAttachmentAssign({
  conversationId,
  attachment: a,
  onChange,
}: {
  conversationId: string
  attachment: WhatsAppAttachment
  onChange: (a: WhatsAppAttachment) => void
}) {
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  if (a.assignments.length === 0 && !a.assignable) return null

  const unassignChip = async (quoteRequestId: string) => {
    setBusy(quoteRequestId)
    setError(null)
    try {
      const r = await unassignWhatsAppAttachmentFn({ data: { conversationId, attachmentId: a.id, quoteRequestId } })
      onChange(r.attachment)
    } catch (cause) {
      setError(readableAssignmentError(cause instanceof Error ? cause.message : String(cause)))
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="mt-1 space-y-1">
      <div className="flex flex-wrap items-center gap-1.5">
        {a.assignments.map((x) => (
          <span
            key={x.quoteRequestId}
            className="inline-flex items-center gap-1 rounded-full border border-border bg-surface px-2 py-0.5 text-[11px]"
          >
            <span className="text-muted-foreground">{COPY.assignedTo}</span>
            <Link to="/leads/pedidos/$quoteRequestId" params={{ quoteRequestId: x.quoteRequestId }} className="font-medium text-brand hover:underline">
              {x.publicCode}
            </Link>
            {x.closed ? <span className="text-muted-foreground">({COPY.closed.toLowerCase()})</span> : null}
            {a.assignable ? (
              <button
                type="button"
                onClick={() => void unassignChip(x.quoteRequestId)}
                disabled={busy !== null}
                className="text-muted-foreground hover:text-foreground disabled:opacity-50"
                aria-label={`${COPY.unassign} de ${x.publicCode}`}
                title={`${COPY.unassign} de ${x.publicCode}`}
              >
                {busy === x.quoteRequestId ? <Loader2 className="size-3 animate-spin" aria-hidden /> : <X className="size-3" aria-hidden />}
              </button>
            ) : null}
          </span>
        ))}
        {a.assignable ? <CandidatePicker conversationId={conversationId} attachment={a} onChange={onChange} /> : null}
      </div>
      {error ? <p className="text-[11px] text-status-red">{error}</p> : null}
    </div>
  )
}

function CandidatePicker({
  conversationId,
  attachment: a,
  onChange,
}: {
  conversationId: string
  attachment: WhatsAppAttachment
  onChange: (a: WhatsAppAttachment) => void
}) {
  const [open, setOpen] = useState(false)
  const [items, setItems] = useState<Array<QuoteRequestCandidate> | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)

  const load = async () => {
    setLoadError(null)
    try {
      const r = await listWhatsAppConversationQuoteRequestsFn({ data: { conversationId } })
      setItems(r.items)
    } catch (cause) {
      setLoadError(readableAssignmentError(cause instanceof Error ? cause.message : String(cause)))
    }
  }

  const act = async (c: QuoteRequestCandidate, action: 'assign' | 'unassign') => {
    setBusy(c.id)
    setActionError(null)
    try {
      const input = { conversationId, attachmentId: a.id, quoteRequestId: c.id }
      const r = action === 'assign' ? await assignWhatsAppAttachmentFn({ data: input }) : await unassignWhatsAppAttachmentFn({ data: input })
      onChange(r.attachment)
      setItems((prev) => prev?.map((x) => (x.id === c.id ? adjustPhotoCount(x, action) : x)) ?? prev)
    } catch (cause) {
      setActionError(readableAssignmentError(cause instanceof Error ? cause.message : String(cause)))
      // El conteo pudo haber cambiado por otro admin o por el bot: se relee.
      void load()
    } finally {
      setBusy(null)
    }
  }

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        setActionError(null)
        // Se relee en cada apertura: el bot u otro admin pudieron sumar fotos.
        if (next) void load()
      }}
    >
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" size="sm" className="h-6 gap-1 px-2 text-[11px] shadow-none">
          <Link2 className="size-3" aria-hidden />
          {COPY.trigger}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-80" align="start">
        <p className="border-b border-border px-3 py-2 text-xs font-medium">{COPY.title}</p>
        <div className="max-h-72 overflow-y-auto p-1">
          {loadError ? (
            <p className="px-2 py-1.5 text-xs text-status-red">{loadError}</p>
          ) : items === null ? (
            <p className="flex items-center gap-1.5 px-2 py-1.5 text-xs text-muted-foreground">
              <Loader2 className="size-3.5 animate-spin" aria-hidden /> {COPY.loading}
            </p>
          ) : items.length === 0 ? (
            <p className="px-2 py-1.5 text-xs text-muted-foreground">{COPY.empty}</p>
          ) : (
            <ul>
              {items.map((c) => {
                const action = candidateAction(c, a)
                return (
                  <li key={c.id} className="flex items-start justify-between gap-2 rounded-sm px-2 py-1.5 hover:bg-secondary">
                    <div className="min-w-0 text-xs">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-medium">{c.publicCode}</span>
                        {c.closed ? (
                          <span className="rounded-full border border-border bg-surface-2 px-1.5 text-[10px] text-muted-foreground">{COPY.closed}</span>
                        ) : (
                          <span className="text-[10px] text-muted-foreground">{c.status}</span>
                        )}
                      </div>
                      <p className="truncate text-muted-foreground">{candidateDescription(c)}</p>
                      <p className={cn('text-[10px] tabular-nums', c.problemPhotoCount >= PROBLEM_PHOTOS_LIMIT ? 'text-status-yellow' : 'text-muted-foreground')}>
                        {c.problemPhotoCount}/{PROBLEM_PHOTOS_LIMIT} {COPY.photos}
                      </p>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant={action === 'unassign' ? 'ghost' : 'outline'}
                      className="h-6 shrink-0 px-2 text-[11px] shadow-none"
                      disabled={action === 'full' || busy !== null}
                      onClick={() => action !== 'full' && void act(c, action)}
                    >
                      {busy === c.id ? <Loader2 className="size-3 animate-spin" aria-hidden /> : COPY[action]}
                    </Button>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
        {actionError ? <p className="border-t border-border px-3 py-2 text-[11px] text-status-red">{actionError}</p> : null}
      </PopoverContent>
    </Popover>
  )
}
