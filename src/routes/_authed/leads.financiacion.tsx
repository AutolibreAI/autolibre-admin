import { useState } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { getFinancingInquirySensitiveFn, listFinancingInquiriesFn } from '~/fn/inquiries'
import { InquiriesUnavailable, InquiryCode, InquiryPhone } from '~/components/InquiryCells'
import { PageHeader, SsrTag } from '~/components/PageHeader'
import { Button } from '~/components/ui/button'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '~/components/ui/table'
import { formatArs, formatInt } from '~/lib/format'
import {
  FINANCING_REASON_LABELS,
  SEX_LABELS,
  inquiryCode,
  inquiryLabel,
  type FinancingInquiry,
  type FinancingInquirySensitive,
} from '~/lib/inquiries'

/**
 * Financiación — las consultas que llegan de la web (`inquiries`, FN-n).
 *
 * Reemplaza el `select … from inquiries where kind = 'financing'` que nadie
 * corría: las consultas entraban y no se veían en ningún lado. Sólo lectura; la
 * tabla no tiene estado de seguimiento y no se inventa uno.
 *
 * CUIT y sexo no vienen con el listado: se piden de a una consulta con «Ver CUIT».
 */
export const Route = createFileRoute('/_authed/leads/financiacion')({
  /** SSR completo (heredado): una lista de trabajo corta, como `/leads/seguros`. */
  loader: ({ abortController }) => listFinancingInquiriesFn({ signal: abortController.signal }),
  head: () => ({ meta: [{ title: 'Leads · Financiación — AutoLibre' }] }),
  component: Financiacion,
})

function Financiacion() {
  const result = Route.useLoaderData()
  return (
    <>
      <PageHeader
        title="Financiación"
        subtitle={
          result.available
            ? `${formatInt(result.rows.length)} ${result.rows.length === 1 ? 'consulta' : 'consultas'} de la web`
            : 'Consultas de la web'
        }
        actions={<SsrTag>ssr: full</SsrTag>}
      />
      {!result.available ? (
        <InquiriesUnavailable />
      ) : result.rows.length === 0 ? (
        <p className="rounded-lg border border-border bg-card p-6 text-sm text-muted-foreground">
          Todavía no entró ninguna consulta de financiación por la web.
        </p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-border bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Consulta</TableHead>
                <TableHead>Nombre</TableHead>
                <TableHead>Teléfono</TableHead>
                <TableHead>Mail</TableHead>
                <TableHead className="text-right">Monto</TableHead>
                <TableHead>Motivo</TableHead>
                <TableHead>Datos sensibles</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {result.rows.map((r) => (
                <Row key={r.id} row={r} />
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      <p className="mt-3 text-xs text-muted-foreground">Horas de Buenos Aires. Sólo lectura.</p>
    </>
  )
}

function Row({ row: r }: { row: FinancingInquiry }) {
  return (
    <TableRow>
      <TableCell>
        <InquiryCode kind="financing" publicNumber={r.publicNumber} createdAt={r.createdAt} />
      </TableCell>
      <TableCell>{r.contactName}</TableCell>
      <TableCell>
        <InquiryPhone
          phone={r.contactPhone}
          greeting={`Hola ${r.contactName}, te escribimos de AutoLibre por tu consulta de financiación ${inquiryCode('financing', r.publicNumber)}.`}
        />
      </TableCell>
      <TableCell className="text-sm">{r.contactEmail ?? <span className="text-muted-foreground">—</span>}</TableCell>
      <TableCell className="text-right tabular-nums">
        {r.amount === null ? <span className="text-muted-foreground">no lo dijo</span> : formatArs(r.amount)}
      </TableCell>
      <TableCell>{inquiryLabel(FINANCING_REASON_LABELS, r.reason)}</TableCell>
      <TableCell>
        <Sensitive id={r.id} />
      </TableCell>
    </TableRow>
  )
}

/** El CUIT y el sexo se piden recién al apretar, y «Ocultar» los saca de la pantalla y de la memoria. */
function Sensitive({ id }: { id: string }) {
  const [data, setData] = useState<FinancingInquirySensitive | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)

  async function show() {
    setBusy(true)
    setError(false)
    try {
      const d = await getFinancingInquirySensitiveFn({ data: { id } })
      if (d) setData(d)
      else setError(true)
    } catch {
      setError(true)
    } finally {
      setBusy(false)
    }
  }

  if (data)
    return (
      <div className="text-xs">
        <div>
          CUIT: <span className="font-mono tabular-nums">{data.cuit ?? '—'}</span>
        </div>
        <div>Sexo: {inquiryLabel(SEX_LABELS, data.sex)}</div>
        <button type="button" onClick={() => setData(null)} className="text-muted-foreground underline">
          Ocultar
        </button>
      </div>
    )
  return (
    <>
      <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void show()} className="h-7 text-xs">
        {busy ? 'Buscando…' : 'Ver CUIT y sexo'}
      </Button>
      {error ? <p className="mt-1 text-xs text-status-red">No se pudo leer. Probá de nuevo.</p> : null}
    </>
  )
}
