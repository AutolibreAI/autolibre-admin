import { createServerFn } from '@tanstack/react-start'
import {
  buildDailyPlan,
  setDailyPlanTaskSchema,
  type DailyPlan,
  type DailyPlanTaskState,
} from '~/lib/daily-plan'
import {
  dailyPlanTasksAvailable,
  listDailyPlanFacts,
  listDailyPlanStates,
  listDuplicatePartnerPhones,
  setDailyPlanTask,
  todayBuenosAires,
} from '~/server/daily-plan.repo'
import { adminMiddleware } from './middleware'

/**
 * Plan del día — el borde RPC. Publica nombre y teléfono de cada persona y de
 * cada taller: `adminMiddleware`. El plan se arma en el servidor con las reglas
 * puras de `~/lib/daily-plan`, así el SSR y el cliente ven lo mismo.
 */

export interface DailyPlanData {
  plan: DailyPlan
  /** Estado guardado de cada tarea del día (sin entrada = pendiente). */
  states: Record<string, { state: DailyPlanTaskState; by: string | null; at: string }>
  planDay: string
  tasksAvailable: boolean
  pieces: { proposals: boolean; outreach: boolean; timing: boolean; ai: boolean }
}

export const getDailyPlanFn = createServerFn({ method: 'GET' })
  .middleware([adminMiddleware])
  .handler(async (): Promise<DailyPlanData> => {
    const planDay = await todayBuenosAires()
    const [facts, dups, states, tasksAvailable] = await Promise.all([
      listDailyPlanFacts(),
      listDuplicatePartnerPhones(),
      listDailyPlanStates(planDay),
      dailyPlanTasksAvailable(),
    ])
    return { plan: buildDailyPlan(facts.orders, dups, planDay), states, planDay, tasksAvailable, pieces: facts.pieces }
  })

export const setDailyPlanTaskFn = createServerFn({ method: 'POST' })
  .middleware([adminMiddleware])
  .validator(setDailyPlanTaskSchema)
  .handler(async ({ data, context }) => ({ state: await setDailyPlanTask(data, context.user.id) }))
