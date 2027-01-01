/**
 * What the chat can do without asking a model: log food whose calories are in the words, log a food it already knows,
 * say the day's total, undo. Anything it is not sure of returns null and goes to the model (chat.ts).
 * Pure functions; the tests are in quick.test.ts.
 */
export type MealName = 'Breakfast' | 'Lunch' | 'Dinner' | 'Snack' | 'Drink'
export interface QuickItem { title: string; kcal: number; p: number; c: number; f: number }
export interface When { meal: MealName | null; time: string | null; dayShift: number }
export type Quick =
  | { kind: 'log'; items: QuickItem[]; when: When }
  | { kind: 'known'; name: string; qty: number; when: When }
  | { kind: 'water'; oz: number; when: When }
  | { kind: 'water-total' }
  | { kind: 'total' }
  | { kind: 'undo' }

const KCAL = /(\d[\d,]*(?:\.\d+)?)\s*(?:k?cals?|calories?|kcals?)\b\.?/gi
const ASKS = /\?|^no\b|\b(?:not|don'?t|didn'?t|instead|change|fix|edit|move|update|delete|remove|wrong|actually|total|left|remaining|target|goal|budget|burn(?:ed|t)?|should|could|would|can (?:you|i|we)|what|how|why|when|which|if|per|each|every|plan|planning|tomorrow|week|ago|last|same|save|saved|remember|ran|runs?|running|jog(?:ged|ging)?|walk(?:ed|s|ing)?|hik(?:ed?|ing)|bik(?:ed?|ing)|cycl(?:ed|ing)|sw[ai]m|swimming|lift(?:ed|ing)?|work(?:ed)? ?outs?|exercis(?:ed?|ing)|gym|steps|miles|limit|set|skip(?:ped)?|fast(?:ed|ing)?|deficit|maintenance|weigh(?:t|ed)?|(?:mon|tues|wednes|thurs|fri|satur|sun)day)\b/i
const MEALS: Record<string, MealName> = { breakfast: 'Breakfast', lunch: 'Lunch', dinner: 'Dinner', supper: 'Dinner', snack: 'Snack', drink: 'Drink' }

const tidy = (s: string) => s.replace(/\s+/g, ' ').trim()
const LEAD = /^(?:please\s+)?(?:(?:i\s+)?(?:just\s+)?(?:had|ate|drank|log|logged|add|added|track)|also|and|plus|then|with)\b[:,]?\s*/i
export function cleanName(s: string): string {
  let t = tidy(s.replace(/^\s*of\s+/i, '').replace(/[()[\]{}"“”]/g, ' ').replace(/\b(?:about|around|approx(?:imately)?|roughly|~)\s*$/i, ''))
  for (let i = 0; i < 4; i++) t = tidy(t.replace(LEAD, '').replace(/^[\s,;:.~=\-–]+|[\s,;:.~=\-–]+$/g, '').replace(/\b(?:is|was|at|for|about|around|with|and|of|has)$/i, ''))
  return t
}
export const nameKey = (s: string) => cleanName(s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

/** Takes the meal, the time and "yesterday" out of the words. */
export function takeWhen(text: string): { rest: string; when: When } {
  const when: When = { meal: null, time: null, dayShift: 0 }
  let rest = text
  rest = rest.replace(/\b(?:for|as|at)?\s*(?:my\s+|an?\s+)?(breakfast|lunch|dinner|supper|snack)\b\s*[:\-–]?/i, (_m, w: string) => { when.meal = MEALS[w.toLowerCase()]; return ' ' })
  rest = rest.replace(/\b(?:at|@)?\s*(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\b\.?/i, (m, h: string, mi: string | undefined, ap: string) => {
    const hour = Number(h)
    if (hour < 1 || hour > 12 || Number(mi ?? 0) > 59) return m
    when.time = `${String((hour % 12) + (ap.toLowerCase() === 'p' ? 12 : 0)).padStart(2, '0')}:${mi ?? '00'}`
    return ' '
  })
  rest = rest.replace(/\byesterday\b/i, () => { when.dayShift = -1; return ' ' }).replace(/\btoday\b/i, ' ')
  return { rest: tidy(rest), when }
}

function macros(s: string): { rest: string; p: number; c: number; f: number } {
  const out = { p: 0, c: 0, f: 0 }
  const names: [keyof typeof out, string][] = [['p', 'protein|prot|p'], ['c', 'carbohydrates|carbs?|c'], ['f', 'fats?|f']]
  let rest = s
  for (const [k, n] of names) {
    // A lone letter counts only against its number: "30c" is carbs, "1 c rice" is a cup.
    rest = rest.replace(new RegExp(`\\b(\\d+(?:\\.\\d+)?)(?:\\s*(?:g|grams?)?\\s*(?:of\\s+)?(?:${n.replace(/\|.$/, '')})|(?:g\\s?)?${k})\\b`, 'i'), (_m, v: string) => { out[k] = Number(v); return ' ' })
    if (!out[k]) rest = rest.replace(new RegExp(`\\b(?:${n})\\s*:?\\s*(\\d+(?:\\.\\d+)?)\\s*(?:g|grams?)?\\b`, 'i'), (_m, v: string) => { out[k] = Number(v); return ' ' })
  }
  return { rest, ...out }
}

const UNDO = /^(?:undo(?: (?:that|it|the last(?: one)?|last))?|(?:delete|remove) (?:that|the last (?:one|entry)))[.!]?$/i
const TOTAL = /^(?:today'?s? )?(?:total|calories|macros|totals)(?: so far)?(?: today)?\??$|^(?:how (?:many|much)|what(?:'?s| is)(?: my)?) (?:calories|total|macros)(?: (?:have i|did i|i'?ve|i) (?:had|eaten|eat|have))?(?: so far)?(?: today)?(?: so far)?\??$/i

const WATER = /^(?:(?:i\s+)?(?:just\s+)?(?:had|drank|drink|log|logged|add|added)\s+)?(?:another\s+|about\s+|an?\s+)?(\d+(?:\.\d+)?)[\s-]*(fl\.?\s*oz|oz|ounces?|ml|milliliters?|l|liters?|litres?|cups?)\.?\s*(?:(?:glass|bottle|cup)\s+)?(?:of\s+)?water[.!]?$/i
const WATER_TOTAL = /^(?:(?:how much|what about) )?water(?: (?:today|so far|have i (?:had|drunk)|did i (?:drink|have)))*\??$/i
export function readWater(text: string): Quick | null {
  const t = tidy(text)
  if (WATER_TOTAL.test(t)) return { kind: 'water-total' }
  const { rest, when } = takeWhen(t)
  const m = rest.match(WATER)
  if (!m) return null
  const u = m[2].toLowerCase(), oz = Number(m[1]) * (u.startsWith('m') ? 1 / 29.5735 : u.startsWith('l') ? 33.814 : u.startsWith('c') ? 8 : 1)
  return oz > 0 && oz <= 200 ? { kind: 'water', oz: Math.round(oz * 10) / 10, when } : null
}

export function readQuick(text: string): Quick | null {
  const t = tidy(text.replace(/’/g, "'")).slice(0, 2000)
  if (!t) return null
  if (UNDO.test(t)) return { kind: 'undo' }
  if (TOTAL.test(t)) return { kind: 'total' }
  const w = readWater(t)
  if (w) return w
  const body = text.replace(/’/g, "'")
  if (ASKS.test(body)) return null

  const n = [...body.matchAll(KCAL)].length
  if (n === 0) {
    const { rest, when } = takeWhen(t)
    const q = rest.replace(LEAD, '').match(/^(?:(\d+(?:\.\d+)?)\s*(?:x|servings? of)\s+|(?:an?|one)\s+)?(.+?)(?:\s+x\s*(\d+))?$/i)
    const name = q ? cleanName(q[2]) : ''
    const qty = Number(q?.[1] ?? q?.[3] ?? 1)
    return name && name.length <= 80 && qty > 0 && qty <= 10 ? { kind: 'known', name, qty, when } : null
  }
  // A range ("200-300 calories") is a question of judgment.
  if (/\d\s*(?:-|–|to)\s*\d[\d,]*\s*(?:k?cals?|calories?)/i.test(body)) return null

  const { rest, when } = takeWhen(body.replace(/\n+/g, ' ; '))
  if (/\b(?:breakfast|lunch|dinner|supper|snack)\b/i.test(rest)) return null // two meals in one message
  const chunks: string[] = []
  if (n === 1) {
    // Words on both sides of the number ("eggs 140 cal, toast"): one food or two is not plain.
    const sides = rest.split(new RegExp(KCAL.source, 'i')).filter((_s, i) => i !== 1).map((x) => cleanName(macros(x).rest))
    if (sides[0] && sides[1]) return null
    chunks.push(rest)
  } else {
    let held = ''
    for (const raw of rest.split(/;|,(?!\d{3}\b)|\band\b|\bplus\b|\+/i)) {
      const c = tidy(raw)
      if (!c) continue
      const has = new RegExp(KCAL.source, 'i').test(c)
      if (!has && !cleanName(macros(c).rest) && chunks.length) { chunks[chunks.length - 1] += ` ${c}`; continue }
      if (!has) { held = held ? `${held}, ${c}` : c; continue }
      chunks.push(held ? `${held} and ${c}` : c)
      held = ''
    }
    if (held) return null // a food with no number
  }
  const items: QuickItem[] = []
  for (const c of chunks) {
    const ks = [...c.matchAll(KCAL)]
    if (ks.length !== 1) return null
    const m = macros(c.replace(KCAL, ' '))
    const title = cleanName(m.rest)
    const kcal = Number(ks[0][1].replace(/,/g, ''))
    if (!/[a-z]{2}/i.test(title) || title.length > 120 || !(kcal > 0 && kcal <= 5000)) return null
    items.push({ title: title[0].toUpperCase() + title.slice(1), kcal, p: m.p, c: m.c, f: m.f })
  }
  return items.length ? { kind: 'log', items, when } : null
}

const USUAL: Record<MealName, string> = { Breakfast: '08:00', Lunch: '12:30', Dinner: '18:30', Snack: '15:00', Drink: '15:00' }
export function mealAt(time: string): MealName {
  const h = Number(time.slice(0, 2)) + Number(time.slice(3, 5)) / 60
  return h >= 4 && h < 10.5 ? 'Breakfast' : h >= 10.5 && h < 14 ? 'Lunch' : h >= 17 && h < 21 ? 'Dinner' : 'Snack'
}
/** The clock time and meal for an entry, from what was said and the phone's own time ("HH:MM"). */
export function settle(when: When, nowTime: string): { time: string; meal: MealName; dayShift: number } {
  return { ...clock(when, nowTime), dayShift: when.dayShift || (nowTime < '05:00' && when.time && when.time >= '15:00' ? -1 : 0) } // at half past midnight, "at 11:30pm" was last night
}
function clock(when: When, nowTime: string): { time: string; meal: MealName } {
  if (when.time) return { time: when.time, meal: when.meal ?? mealAt(when.time) }
  if (when.dayShift) { const meal = when.meal ?? mealAt(nowTime); return { time: when.meal ? USUAL[meal] : nowTime, meal } }
  if (!when.meal || mealAt(nowTime) === when.meal) return { time: nowTime, meal: when.meal ?? mealAt(nowTime) }
  return { time: USUAL[when.meal] < nowTime ? USUAL[when.meal] : nowTime, meal: when.meal }
}
