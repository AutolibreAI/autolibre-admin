import { useRef, useState } from 'react'
import { createFileRoute, useRouter } from '@tanstack/react-router'
import { Download, FileUp, Send } from 'lucide-react'
import { enqueueCsvBatchesFn, listNotificationBatchesFn, resolveBatchUsersFn } from '~/fn/notification-batch'
import { NotificationBatchList } from '~/components/NotificationBatches'
import { PageHeader, SsrTag } from '~/components/PageHeader'
import { Button } from '~/components/ui/button'
import { Input } from '~/components/ui/input'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '~/components/ui/table'
import { downloadCsvFile } from '~/lib/csv'
import { formatInt } from '~/lib/format'
import {
  BATCH_BODY_MAX,
  BATCH_MAX_ITEMS,
  BATCH_ROW_ISSUE_LABELS,
  BATCH_TITLE_MAX,
  batchTargetFromRows,
  brevoRows,
  formatSendAt,
  groupBatches,
  parseBatchCsv,
  previewBatchRows,
  readableBatchError,
  scheduleSummary,
  type BatchPreviewRow,
  type EnqueueCsvBatchesInput,
  type EnqueueCsvBatchesResult,
  type ResolvedUser,
} from '~/lib/notification-batch'
import { EFFECT_ACTIONS, EFFECT_ACTION_LABELS, type EffectAction } from '~/lib/notification-effect'
import { cn } from '~/lib/utils'

/**
 * Notificaciones › Envío desde CSV (2026-12-14, migración 055): un push
 * personalizado por persona. Columnas `user_id` (o `email`), `titulo`,
 * `cuerpo` y `objetivo` opcional. Se valida todo antes de confirmar (largos,
 * usuario existente, dispositivo, repetidos) y se encola con el mismo SP que
 * Sin Fotomultas; lo entrega el cron del backend (hasta 15 min).
 *
 * Con `fecha_envio` y `hora` (migración 058) la fila queda programada, y con un
 * link de WhatsApp el aviso lo abre al tocarlo: un lote por instante de envío.
 *
 * Reemplaza mandar las push de multas una por una con «Nueva notificación»
 * (que manda el MISMO texto a todos).
 *
 * `ssr: 'data-only'`: detrás de auth; la lista de lotes viaja del servidor y lo
 * demás pasa en el navegador (el archivo no se sube: se lee acá y viajan filas).
 */
export const Route = createFileRoute('/_authed/notificaciones/csv')({
  ssr: 'data-only',
  loader: () => listNotificationBatchesFn(),
  head: () => ({ meta: [{ title: 'Envío desde CSV — Notificaciones' }] }),
  component: CsvBatchPage,
})

function CsvBatchPage() {
  const data = Route.useLoaderData()
  return (
    <>
      <PageHeader
        title="Envío desde CSV"
        subtitle="Un push con su propio título y cuerpo para cada persona"
        actions={<SsrTag>ssr: data-only</SsrTag>}
      />
      {!data.available ? (
        <p className="mb-4 rounded-lg border border-status-yellow/30 bg-status-yellow-bg px-4 py-2 text-sm text-status-yellow">
          Falta aplicar la migración 055 (<code className="font-mono">ops.notification_batch</code>): todavía no se puede
          mandar en lote desde esta base.
        </p>
      ) : (
        <CsvComposer />
      )}
      <h2 className="mb-2 mt-8 font-heading text-base font-semibold">Envíos en lote</h2>
      <NotificationBatchList batches={data.batches} />
    </>
  )
}

function CsvComposer() {
  const router = useRouter()
  const fileRef = useRef<HTMLInputElement>(null)
  const [fileName, setFileName] = useState<string | null>(null)
  const [rows, setRows] = useState<Array<BatchPreviewRow> | null>(null)
  const [parseError, setParseError] = useState<string | null>(null)
  const [label, setLabel] = useState('')
  const [target, setTarget] = useState<EffectAction | ''>('')
  const [batches, setBatches] = useState<EnqueueCsvBatchesInput['batches'] | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<EnqueueCsvBatchesResult | null>(null)
  const inFlight = useRef(false)

  async function load(file: File) {
    setParseError(null)
    setError(null)
    setDone(null)
    setConfirming(false)
    setRows(null)
    setFileName(file.name)
    const text = await file.text()
    const parsed = parseBatchCsv(text)
    if (parsed.missing.length > 0) {
      setParseError(`Faltan columnas: ${parsed.missing.join(', ')}.`)
      return
    }
    if (parsed.rows.length === 0) {
      setParseError('El archivo no tiene filas.')
      return
    }
    if (parsed.rows.length > BATCH_MAX_ITEMS) {
      setParseError(`Hasta ${formatInt(BATCH_MAX_ITEMS)} filas por envío; el archivo tiene ${formatInt(parsed.rows.length)}.`)
      return
    }
    setBusy(true)
    try {
      const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
      const ids = [...new Set(parsed.rows.flatMap((r) => (r.userId && uuid.test(r.userId) ? [r.userId.toLowerCase()] : [])))]
      const emails = [...new Set(parsed.rows.flatMap((r) => (!r.userId && r.email ? [r.email] : [])))]
      const users: Array<ResolvedUser> = await resolveBatchUsersFn({ data: { ids, emails } })
      const byId = new Map(users.map((u) => [u.id.toLowerCase(), u]))
      const byEmail = new Map(users.flatMap((u) => (u.email ? [[u.email.toLowerCase(), u] as const] : [])))
      const preview = previewBatchRows(parsed.rows, { byId, byEmail })
      setRows(preview)
      const fromRows = batchTargetFromRows(preview)
      setTarget(fromRows.target ?? '')
      if (fromRows.conflict) setParseError('Las filas traen objetivos distintos: un envío tiene uno solo. Elegilo abajo.')
      setLabel(file.name.replace(/\.csv$/i, ''))
      // Los ids de los lotes nacen con la vista previa: reintentar no repite el push.
      setBatches(groupBatches(preview, () => crypto.randomUUID()))
    } catch (cause) {
      setParseError(readableBatchError(cause))
    } finally {
      setBusy(false)
    }
  }

  const okRows = rows?.filter((r) => r.ok) ?? []
  const withToken = okRows.filter((r) => r.hasToken).length
  const immediate = okRows.filter((r) => r.sendAt === null)
  const immediateWithToken = immediate.filter((r) => r.hasToken).length
  const immediateWithoutToken = immediate.length - immediateWithToken
  const schedule = batches ? scheduleSummary(batches) : null
  const withoutToken = okRows.length - withToken
  const bad = (rows?.length ?? 0) - okRows.length

  async function send() {
    if (inFlight.current || !batches) return
    inFlight.current = true
    setBusy(true)
    setError(null)
    try {
      const result = await enqueueCsvBatchesFn({
        data: { label: label.trim(), targetAction: target === '' ? null : target, batches },
      })
      setDone(result)
      setConfirming(false)
      setBatches(null)
      await router.invalidate()
    } catch (cause) {
      setError(readableBatchError(cause))
      setConfirming(false)
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  return (
    <div className="space-y-4 rounded-lg border border-border bg-card p-4">
      <div className="flex flex-wrap items-center gap-3">
        <input
          ref={fileRef}
          type="file"
          accept=".csv,text/csv"
          className="hidden"
          onChange={(e) => {
            const f = e.currentTarget.files?.[0]
            if (f) void load(f)
            e.currentTarget.value = ''
          }}
        />
        <Button type="button" size="sm" variant="outline" className="gap-1.5" disabled={busy} onClick={() => fileRef.current?.click()}>
          <FileUp className="size-3.5" aria-hidden />
          {fileName ? 'Elegir otro CSV' : 'Elegir CSV'}
        </Button>
        <span className="text-sm text-muted-foreground">
          {fileName ?? `Columnas: user_id (o email), titulo (≤ ${BATCH_TITLE_MAX}), cuerpo (≤ ${BATCH_BODY_MAX}), objetivo (opcional). Opcionales: fecha_envio (DD/MM/AAAA), hora (HH:MM, hora argentina) y un link de WhatsApp en objetivo o link.`}
        </span>
      </div>
      {parseError ? <p className="text-sm text-status-yellow">{parseError}</p> : null}

      {rows ? (
        <>
          <p className="text-sm">
            <strong>{formatInt(okRows.length)}</strong> listas para mandar ({formatInt(withToken)} con dispositivo,{' '}
            {formatInt(withoutToken)} sin dispositivo) · <span className={cn(bad > 0 && 'text-status-red')}>{formatInt(bad)} con problemas</span>{' '}
            (no se mandan).
          </p>

          <div className="max-h-[28rem] overflow-auto rounded-md border border-border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-14">Línea</TableHead>
                  <TableHead>Persona</TableHead>
                  <TableHead>Título · cuerpo</TableHead>
                  <TableHead>Estado</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((r) => (
                  <TableRow key={r.line} className={cn(!r.ok && 'bg-status-red-bg/40')}>
                    <TableCell className="tabular-nums text-muted-foreground">{r.line}</TableCell>
                    <TableCell className="text-sm">
                      {r.user ? (r.user.email ?? r.user.id) : (r.email ?? r.userId ?? '—')}
                      {r.user?.name ? <div className="text-xs text-muted-foreground">{r.user.name}</div> : null}
                    </TableCell>
                    <TableCell className="max-w-md">
                      <div className="text-sm font-medium">
                        {r.title || '—'}{' '}
                        <span className="text-[11px] font-normal text-muted-foreground">
                          {[...r.title].length}/{BATCH_TITLE_MAX}
                        </span>
                      </div>
                      <div className="text-xs">
                        {r.body || '—'}{' '}
                        <span className="text-[11px] text-muted-foreground">
                          {[...r.body].length}/{BATCH_BODY_MAX}
                        </span>
                      </div>
                    </TableCell>
                    <TableCell className="text-xs">
                      {r.ok ? (
                        r.sendAt ? (
                          <>
                            <span className="text-status-green">Sale el {formatSendAt(r.sendAt)}</span>
                            {r.hasToken ? null : (
                              <div className="text-status-yellow">
                                Sin dispositivo hoy: si para esa fecha tiene la app, le llega
                              </div>
                            )}
                          </>
                        ) : r.hasToken ? (
                          <span className="text-status-green">Con dispositivo</span>
                        ) : (
                          <span className="text-status-yellow">Sin dispositivo: no le llega el push</span>
                        )
                      ) : (
                        <span className="text-status-red">{r.issues.map((i) => BATCH_ROW_ISSUE_LABELS[i]).join(' · ')}</span>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="space-y-1 text-xs text-muted-foreground">
              Nombre del envío (se ve en Envíos)
              <Input value={label} maxLength={120} onChange={(e) => setLabel(e.target.value)} className="text-sm text-foreground" />
            </label>
            <label className="space-y-1 text-xs text-muted-foreground">
              Objetivo (lo mide «Efecto por envío»)
              <select
                value={target}
                onChange={(e) => setTarget(e.target.value as EffectAction | '')}
                className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm text-foreground"
              >
                <option value="">Sin objetivo</option>
                {EFFECT_ACTIONS.map((a) => (
                  <option key={a} value={a}>
                    {EFFECT_ACTION_LABELS[a]}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {confirming ? (
            <div className="rounded-md border border-status-yellow/30 bg-status-yellow-bg p-3 text-xs text-status-yellow">
              {immediate.length > 0 ? (
                <>
                  Se encolan {formatInt(immediateWithToken)} push personalizados («{label.trim()}»). Salen en el próximo tick del
                  backend (hasta 15 minutos).{' '}
                  {immediateWithoutToken > 0 ? `${formatInt(immediateWithoutToken)} sin dispositivo quedan marcados «sin token». ` : ''}
                </>
              ) : null}
              {schedule
                ? `Se programan ${formatInt(schedule.pushes)} push en ${formatInt(schedule.dates)} fechas, del ${schedule.from} al ${schedule.to}, hora argentina. `
                : ''}
              No se puede deshacer.
              <div className="mt-2 flex gap-2">
                <Button type="button" size="sm" disabled={busy} onClick={() => void send()}>
                  {busy ? 'Encolando…' : 'Sí, mandar'}
                </Button>
                <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setConfirming(false)}>
                  Volver
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                className="gap-1.5"
                disabled={busy || okRows.length === 0 || label.trim() === '' || done !== null}
                onClick={() => setConfirming(true)}
              >
                <Send className="size-3.5" aria-hidden />
                Mandar a {formatInt(okRows.length)}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="gap-1.5"
                disabled={withoutToken === 0}
                onClick={() => {
                  const { header, rows: out } = brevoRows(
                    okRows
                      .filter((r) => !r.hasToken)
                      .map((r) => ({ name: r.user?.name ?? null, email: r.user?.email ?? null, title: r.title, body: r.body })),
                  )
                  downloadCsvFile(`sin-token-${new Date().toISOString().slice(0, 10)}.csv`, header, out)
                }}
              >
                <Download className="size-3.5" aria-hidden />
                Sin dispositivo: CSV para Brevo ({formatInt(withoutToken)})
              </Button>
            </div>
          )}
          {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
          {done ? (
            <p role="status" className="text-sm text-status-green">
              {done.created ? 'Encolado' : 'Ese envío ya estaba encolado'}
              {/* Lo programado se encola con o sin dispositivo: ahí ese desglose no aplica. */}
              {immediate.length === okRows.length
                ? `: ${formatInt(done.queued)} con dispositivo · ${formatInt(done.noToken)} sin token`
                : ''}
              . El progreso está abajo.
            </p>
          ) : null}
        </>
      ) : null}
    </div>
  )
}
