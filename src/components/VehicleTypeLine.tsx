import { AlertTriangle } from 'lucide-react'
import { Badge } from '~/components/ui/badge'
import { cn } from '~/lib/utils'
import { VEHICLE_KIND_LABELS, inferVehicleBody, normalizeDeclaredKinds, vehicleTypeCheck } from '~/lib/vehicle-body'

/**
 * Los tipos de vehículo que declaró un taller en su alta, y el aviso si no
 * coinciden con el del pedido. AVISA, no excluye. → `~/lib/vehicle-body`
 *
 * `known = false`: no hay datos del taller (se pausó entre medio, o no se
 * pudieron leer): no se dice nada, para no confundir con «sin confirmar».
 */
export function VehicleTypeLine({
  declared,
  requestVehicle,
  known = true,
}: {
  declared: ReadonlyArray<string> | null
  requestVehicle: { catalogType: string | null; label: string | null } | null
  known?: boolean
}) {
  if (!known) return null
  const kinds = normalizeDeclaredKinds(declared)
  const body = requestVehicle ? inferVehicleBody(requestVehicle.catalogType, requestVehicle.label) : null
  const check = vehicleTypeCheck(kinds, body)
  return (
    <div className="flex flex-wrap items-center gap-1 pt-0.5 text-xs">
      {kinds.map((k) => (
        <Badge key={k} variant="outline" className="border-border text-muted-foreground">
          {VEHICLE_KIND_LABELS[k]}
        </Badge>
      ))}
      {check.text ? (
        <span
          className={cn(
            'inline-flex items-center gap-1',
            check.tone === 'strong' ? 'font-medium text-status-red' : check.tone === 'warn' ? 'text-status-yellow' : 'text-muted-foreground',
          )}
        >
          {check.tone === 'strong' || check.tone === 'warn' ? <AlertTriangle className="size-3" aria-hidden /> : null}
          {check.text}
        </span>
      ) : null}
    </div>
  )
}
