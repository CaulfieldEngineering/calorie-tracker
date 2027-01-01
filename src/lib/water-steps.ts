/** The day's water in words: three steps on the way to 100 oz. Used by the screens and by the server's chat. Pure. */
export const ML_PER_OZ = 29.5735295625
export const WATER_STEPS = [{ oz: 32, hour: 12, by: 'noon' }, { oz: 64, hour: 17, by: '5 PM' }, { oz: 100, hour: 22, by: '10 PM' }] as const
export const WATER_DAY = WATER_STEPS[WATER_STEPS.length - 1].oz
export const ozOf = (ml: number) => ml / ML_PER_OZ
/** What is next at this local time ("HH:MM"). */
export function waterWords(total: number, time: string): string {
  const oz = Math.round(total), h = Number(time.slice(0, 2)) + Number(time.slice(3, 5)) / 60
  if (oz >= WATER_DAY) return `${WATER_DAY} oz reached`
  const late = [...WATER_STEPS].reverse().find((s) => s.hour <= h && s.oz > oz)
  const next = WATER_STEPS.find((s) => s.hour > h && s.oz > oz)
  if (!next) return `${WATER_DAY - oz} oz short of ${WATER_DAY}`
  return `${late ? `${late.oz - oz} oz behind, ` : ''}${next.oz - oz} oz to go by ${next.by}`
}
