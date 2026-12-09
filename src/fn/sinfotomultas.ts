import { createServerFn } from '@tanstack/react-start'
import { setSfmStateSchema } from '~/lib/sinfotomultas'
import { setSinfotomultasLead, sinfotomultasSegment } from '~/server/sinfotomultas.repo'
import { adminMiddleware } from './middleware'

/**
 * Sin Fotomultas — segmento «cotizó y no contrató». Lista mail, patente y deuda
 * de personas: `adminMiddleware`. El link del CSV nunca sale del servidor.
 */
export const getSinfotomultasSegmentFn = createServerFn({ method: 'GET' })
  .middleware([adminMiddleware])
  .handler(async () => sinfotomultasSegment())

export const setSinfotomultasLeadFn = createServerFn({ method: 'POST' })
  .middleware([adminMiddleware])
  .validator(setSfmStateSchema)
  .handler(async ({ data, context }) => ({ state: await setSinfotomultasLead(data, context.user.id) }))
