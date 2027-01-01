/** The day's water: one bar to 100 oz with its three steps, and a screen to add a glass. */
import { useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { addWater, deleteWater, type WaterRow } from '../lib/api'
import { useWater } from '../lib/hooks'
import { localDate } from '../lib/time'
import { WATER_DAY, WATER_STEPS, waterWords } from '../lib/water-steps'
import { Field, Group, Head, kept, n0, num, push, Row, Screen, Swipe } from '../ui'
import { clock } from './Entry'

const total = (rows: WaterRow[]) => rows.reduce((a, r) => a + r.oz, 0)
const oz = (v: number) => `${Math.round(v * 10) / 10} oz`

function WaterBar({ rows, day }: { rows: WaterRow[]; day: string }) {
  const t = total(rows), now = new Date()
  return <>
    <div className="sum"><span><b className="mid" data-testid="water-total">{n0(t)}</b> <span className="foot">of {WATER_DAY} oz</span></span>
      {day === localDate() && <span className="foot">{waterWords(t, `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`)}</span>}</div>
    <div className="steps" role="img" aria-label={`${n0(t)} of ${WATER_DAY} ounces`}>
      <i style={{ width: `${Math.min(100, (t / WATER_DAY) * 100)}%` }} />
      {WATER_STEPS.slice(0, -1).map((s) => <u key={s.oz} style={{ left: `${(s.oz / WATER_DAY) * 100}%` }} />)}
    </div>
    <div className="stepnames foot" aria-hidden>{WATER_STEPS.map((s) => <span key={s.oz} style={{ right: `${100 - (s.oz / WATER_DAY) * 100}%` }}>{s.oz} by {s.by}</span>)}</div>
  </>
}
export function Water({ day }: { day: string }) {
  const rows = useWater(day)
  return <><Head title="Water" /><button className="water" aria-label="Water" onClick={() => push(<WaterScreen day={day} />)}><span><WaterBar rows={rows} day={day} /></span><ChevronRight size={18} strokeWidth={1.75} data-export-exclude /></button></>
}

function WaterScreen({ day }: { day: string }) {
  const rows = useWater(day)
  const [t, setT] = useState('')
  const v = num(t), ok = v !== null && v > 0 && v <= 200
  const add = (amount: number) => kept(() => addWater(amount, day === localDate() ? new Date() : new Date(`${day}T12:00:00`)))
  return <Screen title="Water">
    <WaterBar rows={rows} day={day} />
    <div className="amounts">{[8, 12, 16, 20].map((a) => <button key={a} className="btn" onClick={() => void add(a)}>{a} oz</button>)}</div>
    <Group><Field name="Other amount" unit="oz" inputMode="decimal" value={t} placeholder="0" onChange={(e) => setT(e.target.value)} /></Group>
    <button className="btn main" style={{ marginTop: 12 }} disabled={!ok} onClick={async () => { if (await add(v!)) setT('') }}>Add</button>
    {rows.length > 0 && <><Head title="Readings" /><Group>{[...rows].reverse().map((r) => {
      const row = <Row name={<span className="two"><span>{clock(r.Date)}</span><span className="foot">{r.HKUUID ? r.Source : r.Id < 0 ? 'Waiting to send' : 'Added here'}</span></span>} value={oz(r.oz)} tone="strong" />
      return r.HKUUID ? <div key={r.Id}>{row}</div> : <Swipe key={r.Id} onDelete={() => { if (confirm(`Delete ${oz(r.oz)} of water?`)) void kept(() => deleteWater(r.Id)) }}>{row}</Swipe>
    })}</Group></>}
  </Screen>
}
