/** The Meals tab: saved meals, and what was eaten lately. Either one is logged again with two taps and no model. */
import { useCallback, useEffect, useState } from 'react'
import { ChevronRight, Plus, Search } from 'lucide-react'
import { createEntry, createFood, deleteFood, listFoods, updateFood } from '../lib/api'
import { useEntries, useFresh, useOutbox } from '../lib/hooks'
import { localDate, shiftDateString } from '../lib/time'
import { deriveEntryTitle, type FoodEntry, type Meal, type MealType } from '../lib/types'
import { Bar, Field, go, Group, Head, kept, n0, num, Pick, pop, push, Row, Screen } from '../ui'
import { Area, mealNow, MEALS, NumberFields, numbersOf, readNumbers, toStore } from './Entry'

type Food = { id?: number; title: string; notes: string; kcal: number; p: number; c: number; f: number }
const ofMeal = (m: Meal): Food => ({ id: m.Id, title: m.Title, notes: m.Description ?? '', kcal: m.Calories, p: m.Protein, c: m.Carbs, f: m.Fat })
const ofEntry = (e: FoodEntry): Food => ({ title: deriveEntryTitle(e), notes: e.Description, kcal: e.Calories, p: e.Protein_g, c: e.Carbs_g, f: e.Fat_g })

export function MealsTab() {
  const [foods, setFoods] = useState<Meal[] | null>(null)
  const [q, setQ] = useState('')
  const out = useOutbox()
  const load = useCallback(() => { listFoods().then(setFoods).catch(() => setFoods((f) => f ?? [])) }, [])
  useFresh(load)
  const mark = out.filter((i) => i.kind.startsWith('food')).map((i) => i.key).join()
  useEffect(load, [load, mark])
  const today = localDate()
  const entries = useEntries(shiftDateString(today, -365), today)
  const hit = (t: string) => t.toLowerCase().includes(q.trim().toLowerCase())
  const saved = (foods ?? []).map(ofMeal).filter((f) => hit(f.title))
  const names = new Set((foods ?? []).map((f) => f.Title.toLowerCase()))
  const recent: Food[] = []
  for (let i = entries.length - 1; i >= 0 && recent.length < (q ? 60 : 25); i--) {
    const f = ofEntry(entries[i])
    if (f.kcal > 0 && hit(f.title) && !names.has(f.title.toLowerCase())) { names.add(f.title.toLowerCase()); recent.push(f) }
  }
  const row = (f: Food, i: number) => <button key={f.id ?? `r${i}`} className="row" onClick={() => push(<FoodScreen food={f} />)}>
    <span className="two"><span>{f.title}</span><span className="foot">Protein {n0(f.p)}, carbs {n0(f.c)}, fat {n0(f.f)} g</span></span><span className="val strong">{n0(f.kcal)}</span><ChevronRight size={18} strokeWidth={1.75} /></button>
  return (
    <div className="screen">
      <Bar title="Meals" right={<button className="icon" aria-label="New meal" onClick={() => push(<FoodForm />)}><Plus size={24} strokeWidth={1.75} /></button>} />
      <div className="scroll"><div className="wide">
        <Group><div className="row"><Search size={20} strokeWidth={1.75} /><input aria-label="Search" placeholder="Search" type="search" style={{ textAlign: 'left' }} value={q} onChange={(e) => setQ(e.target.value)} /></div></Group>
        {saved.length > 0 && <><Head title="Saved" /><Group>{saved.map(row)}</Group></>}
        {recent.length > 0 && <><Head title="Recent" /><Group>{recent.map(row)}</Group></>}
        {foods && !saved.length && !recent.length && <p className="empty">{q ? 'Nothing found' : 'No meals'}</p>}
      </div></div>
    </div>
  )
}

function FoodScreen({ food }: { food: Food }) {
  const [amount, setAmount] = useState('1')
  const [meal, setMeal] = useState<MealType>(mealNow())
  const [at, setAt] = useState(() => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16) })
  const x = num(amount), ok = x !== null && x > 0 && x <= 20 && !!at
  const k = ok ? x : 1, r1 = (v: number) => Math.round(v * k * 10) / 10
  async function log() {
    const done = await kept(() => createEntry({ Title: k === 1 ? food.title : `${food.title} × ${k}`, Description: food.notes || food.title, Meal: meal, DateTime: toStore(at), Calories: r1(food.kcal), Protein_g: r1(food.p), Carbs_g: r1(food.c), Fat_g: r1(food.f), AI_Confidence: 'high' }))
    if (done) go('diary')
  }
  return (
    <Screen title="Meal" right={food.id !== undefined ? <button className="text" onClick={() => push(<FoodForm food={food} />)}>Edit</button> : undefined}>
      <Group>
        <div className="row stack"><span>{food.title}</span></div>
        <Row name="Calories" value={n0(food.kcal * k)} tone="strong" />
        <Row name="Protein" value={`${n0(food.p * k)} g`} tone="strong" /><Row name="Carbs" value={`${n0(food.c * k)} g`} tone="strong" /><Row name="Fat" value={`${n0(food.f * k)} g`} tone="strong" />
      </Group>
      <div style={{ height: 24 }} />
      <Group>
        <Field name="Amount" inputMode="decimal" value={amount} onFocus={(e) => e.target.select()} onChange={(e) => setAmount(e.target.value)} />
        <Pick name="Meal" value={meal} options={MEALS.map((m) => [m, m] as const)} onChange={setMeal} />
        <Field name="Time" type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} />
      </Group>
      <button className="btn main" disabled={!ok} onClick={() => void log()}>Log</button>
      {food.id === undefined && <button className="btn" onClick={async () => { if (await kept(() => createFood({ Title: food.title, Description: food.notes, Calories: food.kcal, Protein: food.p, Carbs: food.c, Fat: food.f }))) pop() }}>Save as meal</button>}
    </Screen>
  )
}

function FoodForm({ food }: { food?: Food }) {
  const [title, setTitle] = useState(food?.title ?? '')
  const [notes, setNotes] = useState(food?.notes ?? '')
  const [v, setV] = useState(() => (food ? numbersOf(food.kcal, food.p, food.c, food.f) : numbersOf()))
  const r = readNumbers(v)
  async function save() {
    const f = { Title: title.trim(), Description: notes.trim(), Calories: r.kcal, Protein: r.p, Carbs: r.c, Fat: r.f }
    const id = food?.id
    if (await kept(() => (id !== undefined ? updateFood(id, f) : createFood(f)))) pop(id !== undefined ? 2 : 1)
  }
  return (
    <Screen title={food ? 'Edit meal' : 'New meal'} left={<button className="text" onClick={() => pop()}>Cancel</button>} right={<button className="text" disabled={!r.ok || !title.trim()} onClick={() => void save()}>{food ? 'Save' : 'Add'}</button>}>
      <Group><Area name="Name" value={title} onChange={(t) => setTitle(t.replace(/\n/g, ' '))} /></Group>
      <Head title="Nutrition" /><NumberFields v={v} set={setV} />
      <div style={{ height: 24 }} /><Group><Area name="Notes" value={notes} onChange={setNotes} /></Group>
      {food?.id !== undefined && <button className="btn warn" onClick={async () => { if (confirm(`Delete ${food.title}?`) && (await kept(() => deleteFood(food.id!, food.title)))) pop(2) }}>Delete</button>}
    </Screen>
  )
}
