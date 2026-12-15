import { AlertTriangle, ExternalLink, FileText, ImageOff, Loader2, Paperclip } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { getWhatsAppAttachmentUrlFn } from '~/fn/whatsapp-inbox'
import { cn } from '~/lib/utils'
import {
  attachmentKindLabel,
  attachmentRenderMode,
  attachmentStatusLabel,
  attachmentUrlExpiryMs,
  attachmentUrlNeedsResign,
  formatAttachmentSize,
  readableAttachmentUrlError,
  type WhatsAppAttachment,
} from '~/lib/whatsapp-inbox'

/**
 * Un adjunto entrante de WhatsApp en el hilo (AUT-170). → `.claude/plans/whatsapp-inbox.md`
 *
 * El archivo se ve por una URL firmada de ~15 min (`getWhatsAppAttachmentUrlFn`
 * → `GET /admin/files/:fileId/url`). Se pide al montarse —nunca en el SSR: la
 * firma empezaría a correr antes de que nadie mire—, se re-firma un minuto
 * antes de vencer, y también si el navegador no pudo cargarla (una URL vencida
 * de un hilo que quedó abierto).
 *
 * Todo el copy sale de `~/lib/whatsapp-inbox` (provisional, centralizado).
 */

interface CachedUrl {
  url: string
  expiryMs: number
}

/** Compartido entre burbujas y re-montajes: el mismo archivo no se firma dos veces. */
const urlCache = new Map<string, CachedUrl>()
/** Tras un error de carga, no volver a firmar antes de esto (evita un bucle con un archivo roto). */
const RETRY_AFTER_ERROR_MS = 5_000

function useSignedUrl(fileId: string | null) {
  const [state, setState] = useState<{ url: string | null; error: string | null }>(() => {
    const cached = fileId ? urlCache.get(fileId) : undefined
    return { url: cached && !attachmentUrlNeedsResign(cached.expiryMs, Date.now()) ? cached.url : null, error: null }
  })
  const lastForcedAt = useRef(0)
  const [generation, setGeneration] = useState(0)

  useEffect(() => {
    if (!fileId) return
    let cancelled = false
    let timer: number | undefined

    const schedule = (entry: CachedUrl) => {
      const wait = Math.max(entry.expiryMs - 60_000 - Date.now(), 1_000)
      timer = window.setTimeout(() => {
        urlCache.delete(fileId)
        setGeneration((g) => g + 1)
      }, wait)
    }

    const cached = urlCache.get(fileId)
    if (cached && !attachmentUrlNeedsResign(cached.expiryMs, Date.now())) {
      setState({ url: cached.url, error: null })
      schedule(cached)
    } else {
      const fetchedAt = Date.now()
      getWhatsAppAttachmentUrlFn({ data: { fileId } })
        .then((r) => {
          if (cancelled) return
          const entry = { url: r.url, expiryMs: attachmentUrlExpiryMs(r.expiresAt, fetchedAt) }
          urlCache.set(fileId, entry)
          setState({ url: entry.url, error: null })
          schedule(entry)
        })
        .catch((cause: unknown) => {
          if (cancelled) return
          setState({ url: null, error: readableAttachmentUrlError(cause instanceof Error ? cause.message : String(cause)) })
        })
    }
    return () => {
      cancelled = true
      if (timer !== undefined) window.clearTimeout(timer)
    }
  }, [fileId, generation])

  /** El navegador no pudo cargar la URL: se re-firma (como mucho cada 5 s). */
  const onLoadError = useCallback(() => {
    if (!fileId || Date.now() - lastForcedAt.current < RETRY_AFTER_ERROR_MS) {
      setState((s) => ({ ...s, error: s.error ?? 'No se pudo cargar el adjunto.' }))
      return
    }
    lastForcedAt.current = Date.now()
    urlCache.delete(fileId)
    setGeneration((g) => g + 1)
  }, [fileId])

  return { ...state, onLoadError }
}

export function WhatsAppAttachment({ attachment: a, footer }: { attachment: WhatsAppAttachment; footer?: ReactNode }) {
  const mode = attachmentRenderMode(a)
  return (
    <div className="mt-1.5 first:mt-0">
      {mode === 'status' ? <AttachmentStatus attachment={a} /> : <StoredAttachment attachment={a} mode={mode} />}
      {footer}
    </div>
  )
}

function AttachmentStatus({ attachment: a }: { attachment: WhatsAppAttachment }) {
  const label = attachmentStatusLabel(a.status) ?? 'Sin archivo'
  const icon =
    a.status === 'pending' ? (
      <Loader2 className="size-3.5 animate-spin" aria-hidden />
    ) : a.status === 'failed' || a.status === 'too_large' ? (
      <AlertTriangle className="size-3.5 text-status-yellow" aria-hidden />
    ) : (
      <Paperclip className="size-3.5" aria-hidden />
    )
  return (
    <p className="flex items-center gap-1.5 rounded-md border border-border bg-surface-2 px-2 py-1 text-xs text-muted-foreground">
      {icon}
      <span className="font-medium text-foreground">{attachmentKindLabel(a.kind)}</span>
      <span>· {label}</span>
    </p>
  )
}

function StoredAttachment({ attachment: a, mode }: { attachment: WhatsAppAttachment; mode: Exclude<ReturnType<typeof attachmentRenderMode>, 'status'> }) {
  const { url, error, onLoadError } = useSignedUrl(a.fileId)
  const kindLabel = attachmentKindLabel(a.kind)

  if (error && !url) {
    return (
      <p className="flex items-center gap-1.5 text-xs text-status-yellow">
        <ImageOff className="size-3.5" aria-hidden /> {kindLabel}: {error}
      </p>
    )
  }
  if (!url) {
    return (
      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Loader2 className="size-3.5 animate-spin" aria-hidden /> {kindLabel}
      </p>
    )
  }

  switch (mode) {
    case 'image':
    case 'sticker':
      return (
        <a href={url} target="_blank" rel="noreferrer" className="block w-fit" title={`Abrir ${kindLabel.toLowerCase()} en otra pestaña`}>
          <img
            src={url}
            alt={`${kindLabel} adjunta`}
            loading="lazy"
            onError={onLoadError}
            className={cn('rounded-md border border-border bg-surface-2 object-contain', mode === 'sticker' ? 'max-h-32' : 'max-h-60 max-w-full')}
          />
        </a>
      )
    case 'audio':
      return <audio controls preload="none" src={url} onError={onLoadError} className="max-w-full" aria-label={kindLabel} />
    case 'video':
      return <video controls preload="metadata" src={url} onError={onLoadError} className="max-h-60 max-w-full rounded-md border border-border" aria-label={kindLabel} />
    case 'document':
    case 'file': {
      const size = formatAttachmentSize(a.sizeBytes)
      return (
        <a
          href={url}
          target="_blank"
          rel="noreferrer"
          className="flex w-fit items-center gap-1.5 rounded-md border border-border bg-surface-2 px-2 py-1 text-xs hover:bg-surface"
        >
          <FileText className="size-3.5" aria-hidden />
          <span className="font-medium">{kindLabel}</span>
          {a.mimeType ? <span className="text-muted-foreground">· {a.mimeType}</span> : null}
          {size ? <span className="text-muted-foreground">· {size}</span> : null}
          <ExternalLink className="size-3" aria-hidden />
        </a>
      )
    }
  }
}
