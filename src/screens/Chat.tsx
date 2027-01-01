/** The Chat tab: say or show what was eaten. A message is kept on the phone until it is answered. */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowUp, Camera, ImagePlus, X } from 'lucide-react'
import { CameraCapture } from '../components/CameraCapture'
import { Markdown } from '../components/Markdown'
import { CHAT_EVENT, listChat, readResult, sendChat, type ChatBody } from '../lib/api'
import { useFresh, useOutbox, useUp } from '../lib/hooks'
import { filesToAttachments, MAX_IMAGES_PER_SEND } from '../lib/images'
import { drop, isSending, retry, type Item } from '../lib/outbox'
import { localDate } from '../lib/time'
import { deriveEntryTitle, type ChatHistoryRow, type FoodEntry, type Meal, type NocoAttachmentMeta, type ToolResult } from '../lib/types'
import { Bar, Group, n0, push } from '../ui'
import { clock, EntryScreen, list, Photos } from './Entry'
import { OPEN_CAMERA_EVENT } from '../components/NativeBridges'

const merge = (a: ChatHistoryRow[], b: ChatHistoryRow[]) => [...new Map([...a, ...b].map((r) => [r.Id, r])).values()].sort((x, y) => x.Id - y.Id)
const DRAFT = 'ct.draft'

export function ChatTab() {
  const [rows, setRows] = useState<ChatHistoryRow[]>([])
  const [more, setMore] = useState(false)
  const [text, setText] = useState(() => localStorage.getItem(DRAFT) ?? '')
  const [pics, setPics] = useState<string[]>([])
  const [camera, setCamera] = useState(false)
  const waiting = useOutbox().filter((i) => i.kind === 'chat')
  const up = useUp()
  const area = useRef<HTMLTextAreaElement>(null), file = useRef<HTMLInputElement>(null), box = useRef<HTMLDivElement>(null)
  const stick = useRef(true), keep = useRef<number | null>(null)

  useFresh(useCallback(() => { listChat().then((r) => { setRows((old) => { if (!old.length) setMore(r.more); return merge(old, r.list) }) }).catch(() => {}) }, []))
  useEffect(() => {
    const got = (e: Event) => setRows((old) => merge(old, (e as CustomEvent<ChatHistoryRow[]>).detail))
    const cam = () => setCamera(true)
    window.addEventListener(CHAT_EVENT, got)
    window.addEventListener(OPEN_CAMERA_EVENT, cam)
    return () => { window.removeEventListener(CHAT_EVENT, got); window.removeEventListener(OPEN_CAMERA_EVENT, cam) }
  }, [])
  useEffect(() => { localStorage.setItem(DRAFT, text); const t = area.current; if (t) { t.style.height = 'auto'; t.style.height = `${Math.min(140, t.scrollHeight + 2)}px` } }, [text])
  // Stay at the newest message, unless the person has scrolled up; keep the place when older ones come in above.
  useLayoutEffect(() => {
    const b = box.current
    if (!b) return
    if (keep.current !== null) { b.scrollTop = b.scrollHeight - keep.current; keep.current = null } else if (stick.current) b.scrollTop = b.scrollHeight
  }, [rows, waiting.length])
  useEffect(() => {
    const b = box.current
    if (!b) return
    const o = new ResizeObserver(() => { if (stick.current) b.scrollTop = b.scrollHeight })
    o.observe(b); o.observe(b.firstElementChild!)
    return () => o.disconnect()
  }, [])

  async function older() {
    const r = await listChat(rows[0]?.Id).catch(() => null)
    if (!r) return
    keep.current = box.current!.scrollHeight - box.current!.scrollTop
    setRows((old) => merge(r.list, old)); setMore(r.more)
  }
  async function addFiles(files: FileList | File[]) {
    try {
      const got = await filesToAttachments(files)
      setPics((p) => [...p, ...got.map((g) => g.dataUrl)].slice(0, MAX_IMAGES_PER_SEND))
    } catch { alert('That photo could not be read.') }
  }
  async function send() {
    const t = text.trim()
    if (!t && !pics.length) return
    const was = { text, pics }
    stick.current = true
    setText(''); setPics([])
    try { await sendChat(t, pics) } catch { setText(was.text); setPics(was.pics); alert('The phone could not save that.') }
  }
  let day = ''
  return (
    <div className="screen">
      <Bar title="Chat" />
      <div className="scroll" ref={box} onScroll={(e) => { const b = e.currentTarget; stick.current = b.scrollHeight - b.scrollTop - b.clientHeight < 80 }}><div className="wide">
        {more && <button className="btn" style={{ marginTop: 0 }} onClick={() => void older()}>Earlier messages</button>}
        {!rows.length && !waiting.length && up && <p className="empty">What did you eat?</p>}
        {rows.map((r) => {
          const d = r.CreatedAt ? localDate(new Date(r.CreatedAt)) : day
          const head = r.Role === 'user' && d !== day ? (day = d) : ''
          return <div key={r.Id}>{head && <p className="foot" style={{ textAlign: 'center', marginTop: 24 }}>{head === localDate() ? 'Today' : new Date(`${head}T12:00:00`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}</p>}<Message r={r} /></div>
        })}
        {waiting.map((i) => <Waiting key={i.key} i={i} />)}
      </div></div>
      <div className="composer"><div className="wide">
        {pics.length > 0 && <div className="pics">{pics.map((p, i) => <button key={i} aria-label="Remove photo" onClick={() => setPics(pics.filter((_, j) => j !== i))}><img src={p} alt="" /><i><X size={14} /></i></button>)}</div>}
        <div className="line">
          <button className="icon" aria-label="Take photo" disabled={pics.length >= MAX_IMAGES_PER_SEND} onClick={() => setCamera(true)}><Camera size={22} strokeWidth={1.75} /></button>
          <button className="icon" aria-label="Add photo" disabled={pics.length >= MAX_IMAGES_PER_SEND} onClick={() => file.current?.click()}><ImagePlus size={22} strokeWidth={1.75} /></button>
          <input ref={file} type="file" accept="image/*" multiple hidden onChange={(e) => { if (e.target.files?.length) void addFiles([...e.target.files]); e.target.value = '' }} />
          <textarea ref={area} rows={1} aria-label="Message" placeholder="Message" value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && matchMedia('(pointer: fine)').matches) { e.preventDefault(); void send() } }} />
          <button className="icon send" aria-label="Send" disabled={!text.trim() && !pics.length} onMouseDown={(e) => e.preventDefault()} onClick={() => void send()}><ArrowUp size={24} strokeWidth={2} /></button>
        </div>
      </div></div>
      {camera && <CameraCapture maxShots={MAX_IMAGES_PER_SEND - pics.length} onClose={() => setCamera(false)} onUse={(f) => { setCamera(false); void addFiles(f) }} />}
    </div>
  )
}

function Message({ r }: { r: ChatHistoryRow }) {
  if (r.Role === 'user') return <div className="msg me"><Photos items={r.Attachments} />{r.Content && <div className="bubble" style={{ marginTop: list<NocoAttachmentMeta>(r.Attachments).length ? 8 : 0 }}>{r.Content}</div>}</div>
  if (r.Role === 'tool') return <Card q={readResult(r)} />
  return r.Content ? <div className="msg said"><Markdown text={r.Content} /></div> : null
}

const DONE: Record<string, string> = { logged: 'Logged', updated: 'Changed', deleted: 'Deleted', food_saved: 'Saved as meal' }
function Card({ q }: { q: ToolResult | null }) {
  if (!q) return null
  if (!q.ok) return null // the answer under it says so in words
  if (q.water) return <div className="msg"><Group><div className="row"><span className="two"><span className={q.action === 'water_deleted' ? 'struck' : ''}>Water</span><span className="foot">{q.action === 'water_deleted' ? 'Deleted' : 'Logged'} · {clock(q.water.Date)}</span></span><span className={`val strong ${q.action === 'water_deleted' ? 'struck' : ''}`}>{q.water.oz} oz</span></div></Group></div>
  const many = q.entries ?? q.before_many
  const a = String(q.action).replace('_many', '')
  if (!DONE[a]) return null
  const items = (many ?? [a === 'deleted' ? q.before : q.entry]).filter(Boolean) as FoodEntry[]
  if (!items.length) return null
  return <div className="msg"><Group>{items.map((e, i) => {
    const was = a === 'updated' ? (q.before ?? q.before_entries?.[i]) : undefined
    const inner = <><span className="two"><span className={a === 'deleted' ? 'struck' : ''}>{deriveEntryTitle(e)}</span><span className="foot">{DONE[a]}{a !== 'food_saved' && <> · {e.Meal} · {clock(e.DateTime)}</>}</span>
      <span className="foot">Protein {n0(e.Protein_g ?? (e as unknown as Meal).Protein ?? 0)}, carbs {n0(e.Carbs_g ?? (e as unknown as Meal).Carbs ?? 0)}, fat {n0(e.Fat_g ?? (e as unknown as Meal).Fat ?? 0)} g</span></span>
      <span className="val strong">{was && Math.round(was.Calories) !== Math.round(e.Calories) && <span className="struck" style={{ marginRight: 8 }}>{n0(was.Calories)}</span>}<span className={a === 'deleted' ? 'struck' : ''}>{n0(e.Calories)}</span></span></>
    return a === 'logged' || a === 'updated' ? <button key={i} className="row" onClick={() => push(<EntryScreen id={e.Id!} seen={e} />)}>{inner}</button> : <div key={i} className="row">{inner}</div>
  })}</Group></div>
}

function Waiting({ i }: { i: Item }) {
  const parts = (i.body as ChatBody).message.content
  const text = parts.filter((p) => p.type === 'text').map((p) => p.text).join('\n')
  const pics = parts.flatMap((p) => (p.image_url ? [p.image_url.url] : []))
  const up = useUp()
  return <div className="msg me">
    {pics.length > 0 && <div className="pics">{pics.map((p, n) => <button key={n} tabIndex={-1}><img src={p} alt="" /></button>)}</div>}
    {text && <div className="bubble" style={{ marginTop: pics.length ? 8 : 0 }}>{text}</div>}
    {i.error ? <span style={{ display: 'flex' }}><span className="foot bad" style={{ alignSelf: 'center' }}>Not sent</span><button className="text" onClick={() => void retry(i.key)}>Retry</button><button className="text" style={{ paddingRight: 0 }} onClick={() => void drop(i.key)}>Remove</button></span>
      : isSending(i.key) && up ? <span className="msg said dots" role="status" style={{ alignSelf: 'flex-start' }}>Working</span>
      : <span className="foot" style={{ marginTop: 4 }}>Waiting to send</span>}
  </div>
}
