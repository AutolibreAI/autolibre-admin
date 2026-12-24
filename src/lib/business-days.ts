/**
 * Días hábiles en Argentina: sin sábados, domingos ni feriados nacionales, en
 * hora de Buenos Aires. Trabaja con días `YYYY-MM-DD` (nunca con `Date` local),
 * así que da lo mismo en el servidor y en el navegador.
 *
 * ── La lista de feriados se edita acá ───────────────────────────────────────
 *
 * 2026: tomada de https://www.argentina.gob.ar/feriados el 24/12/2026, completa
 * (inamovibles, trasladables ya corridos y turísticos). NO entran los días no
 * laborables religiosos ni los feriados locales: el 10/11/2026 lo fue sólo en
 * CABA y Córdoba, y el 11/11/2026 sólo en la Provincia de Buenos Aires.
 *
 * 2027: argentina.gob.ar todavía no lo publicó, así que están SÓLO los de fecha
 * fija. Faltan Carnaval, Viernes Santo, los trasladables (Güemes, San Martín,
 * Diversidad Cultural, Soberanía) y los turísticos: agregarlos cuando salgan.
 *
 * Sin imports: lo prueba `node --test` (`tests/business-days.test.ts`).
 */
export const NATIONAL_HOLIDAYS: Readonly<Record<string, string>> = {
  '2026-01-01': 'Año Nuevo',
  '2026-02-16': 'Carnaval',
  '2026-02-17': 'Carnaval',
  '2026-03-23': 'Turístico',
  '2026-03-24': 'Día de la Memoria',
  '2026-04-02': 'Malvinas',
  '2026-04-03': 'Viernes Santo',
  '2026-05-01': 'Día del Trabajador',
  '2026-05-25': 'Revolución de Mayo',
  '2026-06-15': 'Güemes (trasladado del 17/6)',
  '2026-06-20': 'Belgrano',
  '2026-07-09': 'Independencia',
  '2026-07-10': 'Turístico',
  '2026-08-17': 'San Martín',
  '2026-10-12': 'Día de la Raza',
  '2026-11-09': 'Visita del Papa León XIV',
  '2026-11-23': 'Soberanía Nacional (trasladado del 20/11)',
  '2026-12-07': 'Turístico',
  '2026-12-08': 'Inmaculada Concepción',
  '2026-12-25': 'Navidad',

  '2027-01-01': 'Año Nuevo',
  '2027-03-24': 'Día de la Memoria',
  '2027-04-02': 'Malvinas',
  '2027-05-01': 'Día del Trabajador',
  '2027-05-25': 'Revolución de Mayo',
  '2027-06-20': 'Belgrano',
  '2027-07-09': 'Independencia',
  '2027-12-08': 'Inmaculada Concepción',
  '2027-12-25': 'Navidad',
}

const DAY_MS = 86_400_000
const toUtc = (day: string) => Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10))
const fromUtc = (ms: number) => new Date(ms).toISOString().slice(0, 10)

export function isBusinessDay(day: string): boolean {
  const weekday = new Date(toUtc(day)).getUTCDay()
  return weekday !== 0 && weekday !== 6 && !(day in NATIONAL_HOLIDAYS)
}

/**
 * Cuántos días hábiles pasaron desde `from` hasta `today`. El día de arranque no
 * cuenta y el de hoy sí: de un viernes al lunes siguiente pasó 1, sea cual sea la
 * hora. `0` si `today` no es posterior.
 */
export function businessDaysSince(from: string, today: string): number {
  let count = 0
  for (let ms = toUtc(from) + DAY_MS, end = toUtc(today); ms <= end; ms += DAY_MS) {
    if (isBusinessDay(fromUtc(ms))) count++
  }
  return count
}

/** El día en que se cumplen `n` días hábiles desde `from` (`n = 0` es el mismo día). */
export function addBusinessDays(from: string, n: number): string {
  let ms = toUtc(from)
  for (let left = n; left > 0; ) {
    ms += DAY_MS
    if (isBusinessDay(fromUtc(ms))) left--
  }
  return fromUtc(ms)
}
