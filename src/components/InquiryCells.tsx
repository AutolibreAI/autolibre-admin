import { MessageCircle } from 'lucide-react'
import { formatDateTimeBuenosAires } from '~/lib/format'
import { inquiryCode, type InquiryKind } from '~/lib/inquiries'
import { toWhatsAppAR } from '~/lib/whatsapp-ar'

/** Lo que comparten los listados de Financiación y Seguros: código, fecha y contacto. */

export function InquiryCode({ kind, publicNumber, createdAt }: { kind: InquiryKind; publicNumber: number; createdAt: string }) {
  return (
    <>
      <div className="font-mono font-semibold tracking-wide">{inquiryCode(kind, publicNumber)}</div>
      <div className="whitespace-nowrap text-xs tabular-nums text-muted-foreground">
        {formatDateTimeBuenosAires(createdAt)}
      </div>
    </>
  )
}

/** Sin un número que se pueda normalizar no hay link: no se adivina la característica. */
export function InquiryPhone({ phone, greeting }: { phone: string; greeting: string }) {
  const wa = toWhatsAppAR(phone)
  return (
    <>
      <div className="font-mono text-xs tabular-nums">{phone}</div>
      {wa.ok ? (
        <a
          href={`https://wa.me/${wa.digits}?text=${encodeURIComponent(greeting)}`}
          target="_blank"
          rel="noreferrer"
          className="mt-0.5 inline-flex items-center gap-1 text-xs text-brand hover:underline"
        >
          <MessageCircle className="size-3.5" aria-hidden />
          WhatsApp
        </a>
      ) : null}
    </>
  )
}

export function InquiriesUnavailable() {
  return (
    <p className="rounded-lg border border-status-yellow/30 bg-status-yellow-bg p-4 text-sm text-status-yellow">
      Esta base no tiene las consultas de la web (<code className="font-mono">public.inquiries</code>, del backend).
    </p>
  )
}
