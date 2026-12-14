import { useState } from 'react'
import { Link, useRouter } from '@tanstack/react-router'
import { Download } from 'lucide-react'
import { listDeadTokenUsersFn, setWeeklyCapFn } from '~/fn/notification-cap'
import { Button } from '~/components/ui/button'
import { Input } from '~/components/ui/input'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '~/components/ui/table'
import { downloadCsvFile } from '~/lib/csv'
import { formatInt } from '~/lib/format'
import { WEEKLY_CAP_MAX, WEEKLY_CAP_MIN, readableCapError, type SentHistory } from '~/lib/notification-cap'
import { cn } from '~/lib/utils'

/**
 * El tope semanal global (056), lo que salió de verdad y la lista de tokens
 * muertos. Viven en Notificaciones › Calendario, al lado de la proyección.
 */

export function WeeklyCapControl({ cap, available }: { cap: number; available: boolean }) {
  const router = useRouter()
  const [value, setValue] = useState(String(cap))
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const n = Number(value)
  const valid = Number.isInteger(n) && n >= WEEKLY_CAP_MIN && n <= WEEKLY_CAP_MAX

  async function save() {
    if (!valid || busy) return
    setBusy(true)
    setMsg(null)
    try {
      const r = await setWeeklyCapFn({ data: { cap: n } })
      setMsg({ ok: true, text: `Guardado: ${r.cap} por semana. Rige desde el próximo tick del motor (cada 15 min).` })
      await router.invalidate()
    } catch (e) {
      setMsg({ ok: false, text: readableCapError(e instanceof Error ? e.message : String(e)) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="max-w-md space-y-1.5">
      <h2 className="font-heading text-sm font-semibold">Tope de avisos por persona</h2>
      <p className="text-xs text-muted-foreground">
        Los envíos programados del panel no le mandan a quien ya recibió esta cantidad en los últimos 7 días, sumando todo
        (también los recordatorios de vencimiento del backend y los envíos sueltos, que el panel no frena).
      </p>
      {available ? (
        <div className="flex items-center gap-2">
          <Input
            type="number"
            min={WEEKLY_CAP_MIN}
            max={WEEKLY_CAP_MAX}
            value={value}
            onChange={(e) => setValue(e.currentTarget.value)}
            className="h-8 w-20"
            aria-label="Avisos por semana"
          />
          <span className="text-sm text-muted-foreground">por semana</span>
          <Button size="sm" onClick={save} disabled={!valid || busy || n === cap}>
            {busy ? 'Guardando…' : 'Guardar'}
          </Button>
        </div>
      ) : (
        <p className="text-xs text-status-yellow">Falta aplicar la migración 056: hoy el motor no tiene tope global.</p>
      )}
      {msg ? <p className={cn('text-xs', msg.ok ? 'text-status-green' : 'text-status-red')}>{msg.text}</p> : null}
    </div>
  )
}

export function DeadTokensDownload() {
  const [state, setState] = useState<{ busy: boolean; count: number | null; error: string | null }>({
    busy: false,
    count: null,
    error: null,
  })

  async function download() {
    setState({ busy: true, count: null, error: null })
    try {
      const rows = await listDeadTokenUsersFn()
      downloadCsvFile(
        'sin-dispositivo-vivo.csv',
        ['user_id', 'nombre', 'email', 'ultimo_fallo'],
        rows.map((r) => [r.userId, r.name ?? '', r.email ?? '', r.lastFailedAt]),
      )
      setState({ busy: false, count: rows.length, error: null })
    } catch (e) {
      setState({ busy: false, count: null, error: e instanceof Error ? e.message : String(e) })
    }
  }

  return (
    <div className="max-w-sm space-y-1.5">
      <h2 className="font-heading text-sm font-semibold">Sin dispositivo vivo</h2>
      <p className="text-xs text-muted-foreground">
        Tienen token, pero su último push falló con «device is not registered» y no volvieron a registrar el teléfono. El
        motor no les manda (con la 056) hasta que el backend los dé de baja. Para escribirles por mail:
      </p>
      <Button size="sm" variant="outline" onClick={download} disabled={state.busy}>
        <Download className="size-4" aria-hidden /> {state.busy ? 'Armando…' : 'Bajar CSV (nombre y mail)'}
      </Button>
      {state.count !== null ? <p className="text-xs text-muted-foreground">{formatInt(state.count)} personas.</p> : null}
      {state.error ? <p className="text-xs text-status-red">{state.error}</p> : null}
    </div>
  )
}

export function SentHistorySection({ history: h }: { history: SentHistory }) {
  const max = Math.max(1, ...h.days.map((d) => d.total))
  const total = h.days.reduce((n, d) => n + d.total, 0)
  return (
    <section className="mb-6">
      <h2 className="mb-1 font-heading text-sm font-semibold">Lo que salió de verdad (últimos 30 días)</h2>
      <p className="mb-3 text-xs text-muted-foreground">
        {formatInt(total)} avisos del {h.from} al {h.to}: notificaciones creadas (cualquier origen) más lo encolado sin
        procesar{h.available.dispatch ? '' : ' (sin la cola del backend en esta base)'}. En ámbar, la parte del día de
        personas que ya pasaban el tope de {h.cap} en su semana (lunes a domingo).
      </p>

      <div className="mb-4 flex h-32 items-end gap-0.5 rounded-lg border border-border bg-card p-2" role="img" aria-label="Avisos por día">
        {h.days.map((d) => (
          <div key={d.day} className="flex h-full flex-1 flex-col justify-end" title={`${d.day}: ${d.total} avisos a ${d.people} personas · ${d.overCapPeople} por encima del tope`}>
            <div className="w-full rounded-t-sm bg-action/70" style={{ height: `${(d.total / max) * 100}%` }}>
              {d.people > 0 && d.overCapPeople > 0 ? (
                <div className="w-full rounded-t-sm bg-status-yellow" style={{ height: `${(d.overCapPeople / d.people) * 100}%` }} />
              ) : null}
            </div>
          </div>
        ))}
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <div>
          <h3 className="mb-1 text-xs font-semibold text-muted-foreground">
            Pasaron el tope en alguna semana ({formatInt(h.overCapTotal)})
          </h3>
          {h.overCap.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nadie pasó el tope.</p>
          ) : (
            <div className="max-h-72 overflow-y-auto rounded-lg border border-border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Persona</TableHead>
                    <TableHead>Semana del</TableHead>
                    <TableHead className="text-right">Avisos</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {h.overCap.map((p) => (
                    <TableRow key={p.userId}>
                      <TableCell>
                        <Link to="/usuarios/$userId" params={{ userId: p.userId }} className="text-brand hover:underline">
                          {p.email ?? p.userId}
                        </Link>
                      </TableCell>
                      <TableCell className="tabular-nums">{p.week}</TableCell>
                      <TableCell className="text-right tabular-nums text-status-yellow">{p.count}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </div>
        <div>
          <h3 className="mb-1 text-xs font-semibold text-muted-foreground">
            Salteados por el tope ({formatInt(h.skipsTotal)})
          </h3>
          {!h.available.cap ? (
            <p className="text-sm text-status-yellow">Sin la migración 056 el motor no saltea a nadie.</p>
          ) : h.skips.length === 0 ? (
            <p className="text-sm text-muted-foreground">Ninguna regla salteó a nadie en estos 30 días.</p>
          ) : (
            <div className="max-h-72 overflow-y-auto rounded-lg border border-border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Día</TableHead>
                    <TableHead>Regla</TableHead>
                    <TableHead className="text-right">Personas</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {h.skips.map((s) => (
                    <TableRow key={`${s.day}-${s.rule}`}>
                      <TableCell className="tabular-nums">{s.day}</TableCell>
                      <TableCell>{s.rule}</TableCell>
                      <TableCell className="text-right tabular-nums">{formatInt(s.people)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </div>
      </div>
    </section>
  )
}
