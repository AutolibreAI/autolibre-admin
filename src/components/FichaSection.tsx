import { ChevronRight } from 'lucide-react'
import type { ReactNode } from 'react'

/**
 * Un bloque desplegable de una ficha (2026-12-09, ficha del pedido).
 *
 * `<details>` nativo y no un estado de React: funciona sin JS, se abre con
 * teclado y, sobre todo, los hijos quedan MONTADOS aunque esté plegado. Eso
 * importa acá: varias tarjetas guardan su aviso de error en su propio estado
 * (`QuoteRequestActions`, el despacho) y un desplegable que desmonta perdería
 * el mensaje que explica por qué no se guardó algo.
 */
export function FichaSection({
  title,
  hint,
  defaultOpen = false,
  children,
}: {
  title: string
  hint?: string
  defaultOpen?: boolean
  children: ReactNode
}) {
  return (
    <details open={defaultOpen || undefined} className="group mb-4 rounded-lg border border-border bg-canvas/40">
      <summary className="flex cursor-pointer select-none items-center gap-2 rounded-lg px-4 py-3 outline-none hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
        <ChevronRight className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-90" aria-hidden />
        <span className="font-heading text-sm font-semibold">{title}</span>
        {hint ? <span className="text-xs text-muted-foreground">{hint}</span> : null}
      </summary>
      <div className="px-3 pb-1 [&>*:last-child]:mb-3">{children}</div>
    </details>
  )
}
