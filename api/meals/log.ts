import type { VercelRequest, VercelResponse } from '@vercel/node'
import {
  createRecord,
  listRecords,
  tableIds,
  updateRecord,
  type NocoAttachmentMeta,
} from '../_lib/nocodb.js'
import { parseClientNow } from '../_lib/time.js'

/**
 * POST /api/meals/log
 *   Body: { meal_id: number, meal_type?: string, at_time?: string,
 *           clientNow?: string }
 *
 * Mirrors the AI tool `log_saved_meal({ meal_id })` no-modifier path
 * so the in-app Meals-list swipe-right "Log" action can submit a meal
 * without going through the chat / LLM path. Atomic: copies the
 * meal's Title / Description / macros / Photos onto a new FoodEntry
 * and bumps the meal's UsageCount.
 *
 * No modifier handling here — this is the simple as-is log flow only.
 * The chat path (`log_saved_meal` tool) keeps the modifier semantics.
 */
export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'method not allowed' })
    return
  }

  try {
    const body = (req.body ?? {}) as Record<string, unknown>
    const mealId = Number(body.meal_id)
    if (!Number.isFinite(mealId)) {
      res.status(400).json({ error: 'meal_id required' })
      return
    }
    const clientNow = typeof body.clientNow === 'string' ? body.clientNow : undefined
    const atTime = typeof body.at_time === 'string' ? body.at_time : clientNow
    const reqMealType = typeof body.meal_type === 'string' ? body.meal_type : undefined

    const mealsTable = tableIds.meals()
    const mealRow = await listRecords<Record<string, unknown>>(mealsTable, {
      where: `(Id,eq,${mealId})`,
      limit: 1,
    })
    const meal = mealRow.list[0]
    if (!meal) {
      res.status(404).json({ error: `meal ${mealId} not found` })
      return
    }

    // Infer Meal type from the user's local hour if not supplied. Same
    // heuristic as save_food_entry / log_saved_meal.
    function inferMeal(now: string | undefined): string {
      const parsed = parseClientNow(now)
      const h = parsed
        ? Number(parsed.localTime.split(':')[0])
        : new Date().getUTCHours()
      if (h >= 4 && h < 10) return 'Breakfast'
      if (h >= 10 && h < 14) return 'Lunch'
      if (h >= 17 && h < 21) return 'Dinner'
      return 'Snack'
    }
    const validMeals = ['Breakfast', 'Lunch', 'Dinner', 'Snack', 'Drink']

    const fields: Record<string, unknown> = {
      Title: meal.Title ?? 'Untitled',
      Description: meal.Description ?? '',
      Calories: Number(meal.Calories ?? 0),
      Protein_g: Number(meal.Protein ?? 0),
      Carbs_g: Number(meal.Carbs ?? 0),
      Fat_g: Number(meal.Fat ?? 0),
      AI_Confidence: 'medium',
      Meal: reqMealType && validMeals.includes(reqMealType) ? reqMealType : inferMeal(atTime),
      DateTime: normalizeDateTime(atTime, clientNow),
    }
    // Forward the meal's saved photos onto the new entry so the
    // logged row visually matches the saved-meal card.
    const mealPhotos = parseAttachmentList(meal.Photos)
    if (mealPhotos.length) fields.Photos = mealPhotos

    const entryTable = tableIds.foodEntries()
    const created = (await createRecord(entryTable, fields)) as { Id: number }

    // Bump UsageCount best-effort.
    try {
      await updateRecord(mealsTable, mealId, {
        UsageCount: Number(meal.UsageCount ?? 0) + 1,
      })
    } catch {
      // ignore — entry insert is the important part.
    }

    res.status(201).json({ entry: { Id: created.Id, ...fields }, meal })
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
  }
}

// Local mini-dupe of normalizeDateTime / parseAttachmentList from
// api/_lib/tools.ts. tools.ts isn't an executable module — it exposes
// the AI tool definitions/executor — so the simple-log endpoint
// duplicates the small bit of logic it needs to stay decoupled.

function normalizeDateTime(v: string | undefined, clientNowIso?: string): string {
  let raw: string
  if (typeof v === 'string' && v.trim()) {
    raw = v.trim()
  } else if (clientNowIso) {
    raw = clientNowIso
  } else {
    raw = new Date().toISOString()
  }
  let s = raw.replace(' ', 'T')
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) s = `${s}T00:00:00`
  let instant: Date
  if (/(Z|[+-]\d{2}:?\d{2})$/.test(s)) {
    instant = new Date(s)
  } else {
    const offsetMin = parseClientNow(clientNowIso)?.offsetMinutes ?? 0
    const sign = offsetMin >= 0 ? '+' : '-'
    const abs = Math.abs(offsetMin)
    const oh = String(Math.floor(abs / 60)).padStart(2, '0')
    const om = String(abs % 60).padStart(2, '0')
    instant = new Date(`${s}${sign}${oh}:${om}`)
  }
  if (isNaN(instant.getTime())) {
    return s.replace('T', ' ').replace(/\.\d+/, '').replace(/Z$/, '').replace(/[+-]\d{2}:?\d{2}$/, '')
  }
  const pad = (n: number) => String(n).padStart(2, '0')
  return (
    `${instant.getUTCFullYear()}-${pad(instant.getUTCMonth() + 1)}-${pad(instant.getUTCDate())}` +
    ` ${pad(instant.getUTCHours())}:${pad(instant.getUTCMinutes())}:${pad(instant.getUTCSeconds())}`
  )
}

function parseAttachmentList(raw: unknown): NocoAttachmentMeta[] {
  if (!raw) return []
  if (Array.isArray(raw)) return raw as NocoAttachmentMeta[]
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw)
      return Array.isArray(parsed) ? (parsed as NocoAttachmentMeta[]) : []
    } catch {
      return []
    }
  }
  return []
}
