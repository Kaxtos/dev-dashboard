import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Project } from '../types'

// The Build view: a chat with the assistant on the left, the running project on the right.
// You ask for a change, watch the assistant make it, and see the result without leaving the page.

type Part = { type: 'text'; text: string } | { type: 'step'; label: string }
interface ChatMessage {
  id: string
  role: 'user' | 'assistant'
  parts: Part[]
  ts: string
  error?: string
}

interface Props {
  project: Project
  onClose: () => void
  onLaunch: (id: string) => void
  onStop: (id: string) => void
  onTerminal: (id: string, name: string) => void
  onOpenProjectPage: (id: string) => void
  onToast: (msg: string, type?: 'success' | 'error') => void
}

const SIZES = [
  { id: 'desktop', label: 'Desktop', icon: '🖥', width: null },
  { id: 'tablet', label: 'Tablet', icon: '▭', width: 820 },
  { id: 'phone', label: 'Phone', icon: '▯', width: 390 },
] as const
type SizeId = typeof SIZES[number]['id']

const IDEAS = [
  'Explain what this project does and how it is organised',
  'Make the home page look better on phones',
  'Find and fix anything that looks broken',
]

const BTN = 'px-2.5 py-1.5 rounded-lg text-xs font-medium border border-slate-700/60 bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white transition-colors disabled:opacity-40 disabled:cursor-not-allowed'

// Just enough formatting for an assistant's reply: code blocks, `code`, **bold**.
function inline(text: string, keyBase: string): ReactNode[] {
  return text.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/g).map((piece, i) => {
    if (piece.startsWith('`') && piece.endsWith('`') && piece.length > 2) {
      return <code key={`${keyBase}-${i}`} className="px-1 py-0.5 rounded bg-slate-900/80 text-sky-300 text-[0.85em] font-mono break-all">{piece.slice(1, -1)}</code>
    }
    if (piece.startsWith('**') && piece.endsWith('**') && piece.length > 4) {
      return <strong key={`${keyBase}-${i}`} className="text-white font-semibold">{piece.slice(2, -2)}</strong>
    }
    return piece
  })
}

function RichText({ text }: { text: string }) {
  const blocks = text.split(/```/)
  return (
    <>
      {blocks.map((block, i) => i % 2 === 1
        ? <pre key={i} className="my-2 p-2.5 rounded-lg bg-slate-950 border border-slate-800 text-xs text-slate-300 font-mono overflow-x-auto whitespace-pre">{block.replace(/^[\w+-]*\n/, '').replace(/\n$/, '')}</pre>
        : <span key={i} className="whitespace-pre-wrap break-words">{inline(block.replace(/^\n+|\n+$/g, i === 0 ? '' : '\n'), String(i))}</span>)}
    </>
  )
}

function Bubble({ message, working }: { message: ChatMessage; working?: boolean }) {
  if (message.role === 'user') {
    return (
      <div className="flex justify-end">
        <div className="max-w-[88%] rounded-2xl rounded-br-md bg-sky-600 text-white text-sm px-3.5 py-2 whitespace-pre-wrap break-words">
          {message.parts.map(p => p.type === 'text' ? p.text : '').join('')}
        </div>
      </div>
    )
  }
  return (
    <div className="flex flex-col gap-1.5 text-sm text-slate-200 leading-relaxed">
      {message.parts.map((part, i) => part.type === 'step'
        ? (
          <div key={i} className="flex items-start gap-2 text-xs text-slate-400 font-mono">
            <span className="text-emerald-400 mt-px">✓</span>
            <span className="break-all">{part.label}</span>
          </div>
        )
        : <div key={i}><RichText text={part.text} /></div>)}
      {message.error && (
        <div className="rounded-lg border border-red-800/60 bg-red-950/40 px-3 py-2 text-xs text-red-200">{message.error}</div>
      )}
      {working && (
        <div className="flex items-center gap-2 text-xs text-slate-500">
          <span className="w-1.5 h-1.5 rounded-full bg-sky-400 animate-pulse" />
          Working…
        </div>
      )}
    </div>
  )
}

export default function BuildView({ project, onClose, onLaunch, onStop, onTerminal, onOpenProjectPage, onToast }: Props) {
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [current, setCurrent] = useState<ChatMessage | null>(null)
  const [busy, setBusy] = useState(false)
  const [assistantName, setAssistantName] = useState('your assistant')
  const [fullAccess, setFullAccess] = useState(false)
  const [draft, setDraft] = useState('')
  const [confirmReset, setConfirmReset] = useState(false)
  const [chatWidth, setChatWidth] = useState(() => Math.min(460, Math.max(340, Math.round(window.innerWidth * 0.3))))
  const [dragging, setDragging] = useState(false)
  const [size, setSize] = useState<SizeId>('desktop')
  const [pagePath, setPagePath] = useState('/')
  const [pathDraft, setPathDraft] = useState('/')
  const [previewKey, setPreviewKey] = useState(0)
  const listEnd = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)

  const id = project.id

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/projects/${id}/chat`)
      const data = await res.json()
      if (data.error) return
      setMessages(data.messages || [])
      setCurrent(data.current || null)
      setBusy(!!data.busy)
      setAssistantName(data.assistant || 'your assistant')
      setFullAccess(!!data.fullAccess)
    } catch { /* the server-down banner on the dashboard covers this */ }
  }, [id])

  // Live updates while the assistant works
  useEffect(() => {
    load()
    const stream = new EventSource(`/api/projects/${id}/chat/stream`)
    let opened = false
    stream.onopen = () => { if (opened) load(); opened = true } // reconnected: catch up
    stream.onmessage = e => {
      let ev: any
      try { ev = JSON.parse(e.data) } catch { return }
      if (ev.type === 'user') {
        setMessages(list => list.some(m => m.id === ev.message.id) ? list : [...list, ev.message])
      } else if (ev.type === 'start') {
        setBusy(true)
        setCurrent(ev.message)
      } else if (ev.type === 'text') {
        setCurrent(msg => {
          if (!msg) return msg
          const parts = msg.parts.slice()
          const last = parts[parts.length - 1]
          if (last && last.type === 'text') parts[parts.length - 1] = { type: 'text', text: last.text + ev.text }
          else parts.push({ type: 'text', text: ev.text })
          return { ...msg, parts }
        })
      } else if (ev.type === 'step') {
        setCurrent(msg => msg ? { ...msg, parts: [...msg.parts, { type: 'step', label: ev.label }] } : msg)
      } else if (ev.type === 'done') {
        setCurrent(null)
        setBusy(false)
        setMessages(list => list.some(m => m.id === ev.message.id) ? list : [...list, ev.message])
        // Show the result: most dev servers refresh by themselves, a reload covers the rest
        if (ev.changed) setTimeout(() => setPreviewKey(k => k + 1), 700)
      } else if (ev.type === 'reset') {
        setMessages([]); setCurrent(null); setBusy(false)
      }
    }
    return () => stream.close()
  }, [id, load])

  useEffect(() => { listEnd.current?.scrollIntoView({ block: 'end' }) }, [messages, current])
  useEffect(() => { input.current?.focus() }, [])

  // Escape goes back to the dashboard
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !confirmReset) onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, confirmReset])

  const send = async (text: string) => {
    const message = text.trim()
    if (!message || busy) return
    setDraft('')
    setBusy(true)
    try {
      const res = await fetch(`/api/projects/${id}/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message }),
      })
      const data = await res.json()
      if (data.error) {
        onToast(data.error, 'error')
        setDraft(message)
        load()
      } else if (data.message) {
        setMessages(list => list.some(m => m.id === data.message.id) ? list : [...list, data.message])
      }
    } catch {
      onToast('The message could not be sent: the dashboard server is not answering', 'error')
      setDraft(message)
      setBusy(false)
    }
  }

  const stop = async () => {
    try { await fetch(`/api/projects/${id}/chat/stop`, { method: 'POST' }) } catch { /* ignore */ }
  }

  const reset = async () => {
    setConfirmReset(false)
    try {
      const res = await fetch(`/api/projects/${id}/chat/reset`, { method: 'POST' })
      const data = await res.json()
      if (data.error) onToast(data.error, 'error')
      else { setMessages([]); setCurrent(null) }
    } catch { onToast('Could not start a new chat', 'error') }
  }

  // Drag the divider to resize the chat
  useEffect(() => {
    if (!dragging) return
    const move = (e: MouseEvent) => setChatWidth(Math.min(Math.max(e.clientX, 300), Math.round(window.innerWidth * 0.6)))
    const up = () => setDragging(false)
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
    return () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up) }
  }, [dragging])

  const goTo = (raw: string) => {
    const clean = `/${raw.trim().replace(/^\/+/, '')}`
    setPagePath(clean); setPathDraft(clean); setPreviewKey(k => k + 1)
  }

  const base = project.url ? project.url.replace(/\/+$/, '') : null
  const previewUrl = base ? `${base}${pagePath}` : null
  const frameWidth = SIZES.find(s => s.id === size)?.width ?? null
  const starting = project.status === 'starting'
  const empty = messages.length === 0 && !current

  return (
    <div className="fixed inset-0 z-[200] bg-[#020617] flex flex-col">
      {/* ── Top bar ── */}
      <div className="flex items-center gap-3 px-4 py-2.5 border-b border-slate-800 bg-slate-900/60">
        <button onClick={onClose} className="text-xs text-slate-400 hover:text-white transition-colors whitespace-nowrap" title="Back to the dashboard (Esc)">← Dashboard</button>
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-lg leading-none">{project.emoji}</span>
          <span className="text-sm font-semibold text-white truncate">{project.name}</span>
          <span className={`flex items-center gap-1.5 text-xs whitespace-nowrap ${project.running ? 'text-emerald-400' : starting ? 'text-amber-400' : 'text-slate-500'}`}>
            <span className={`w-1.5 h-1.5 rounded-full ${project.running ? 'bg-emerald-400' : starting ? 'bg-amber-400 animate-pulse' : 'bg-slate-600'}`} />
            {project.running ? 'Running' : starting ? 'Starting…' : 'Stopped'}
          </span>
        </div>
        {project.running
          ? <button className={BTN} onClick={() => onStop(id)}>■ Stop</button>
          : <button className={`${BTN} !border-emerald-800/60 !text-emerald-300`} onClick={() => onLaunch(id)} disabled={starting}>▶ Launch</button>}

        <div className="flex-1" />

        {previewUrl && (
          <div className="hidden md:flex items-center gap-1.5">
            <form onSubmit={e => { e.preventDefault(); goTo(pathDraft) }} className="flex items-center rounded-lg border border-slate-700/60 bg-slate-950 text-xs font-mono overflow-hidden">
              <span className="pl-2.5 text-slate-500 whitespace-nowrap">{base!.replace(/^https?:\/\//, '')}</span>
              <input value={pathDraft} onChange={e => setPathDraft(e.target.value)} spellCheck={false} aria-label="Page to show in the preview" className="w-32 bg-transparent px-1 py-1.5 text-slate-200 focus:outline-none" />
            </form>
            <button className={BTN} onClick={() => setPreviewKey(k => k + 1)} title="Reload the preview">⟳</button>
            <div className="flex rounded-lg border border-slate-700/60 overflow-hidden">
              {SIZES.map(s => (
                <button key={s.id} onClick={() => setSize(s.id)} title={`${s.label} size`} className={`px-2.5 py-1.5 text-xs transition-colors ${size === s.id ? 'bg-slate-700 text-white' : 'bg-slate-800 text-slate-400 hover:text-white'}`}>{s.icon}</button>
              ))}
            </div>
            <button className={BTN} onClick={() => window.open(previewUrl, '_blank')} title="Open in a new browser tab. Use this if the preview stays blank: some sites refuse to be shown inside another page.">↗</button>
          </div>
        )}
        <button className={BTN} onClick={() => onTerminal(id, project.name)} title={`Open ${assistantName} in a terminal for this project`}>Terminal</button>
        <button className={BTN} onClick={() => onOpenProjectPage(id)} title="Agents, keys and settings for this project">Project page</button>
      </div>

      <div className="flex-1 flex min-h-0">
        {/* ── Chat ── */}
        <div className="flex flex-col min-h-0 border-r border-slate-800 bg-slate-900/30" style={{ width: chatWidth, flex: 'none' }}>
          <div className="flex items-center justify-between px-4 py-2.5 border-b border-slate-800/70">
            <span className="text-xs font-semibold text-slate-300">Chat with {assistantName}</span>
            {!empty && !busy && (confirmReset
              ? (
                <span className="flex items-center gap-2 text-xs">
                  <span className="text-slate-400">Clear this chat?</span>
                  <button onClick={reset} className="text-red-300 hover:text-red-200">Yes, clear</button>
                  <button onClick={() => setConfirmReset(false)} className="text-slate-400 hover:text-white">Keep</button>
                </span>
              )
              : <button onClick={() => setConfirmReset(true)} className="text-xs text-slate-500 hover:text-white transition-colors" title="Clear this chat and start a new one. Your files are not touched.">New chat</button>)}
          </div>

          <div className="flex-1 overflow-y-auto px-4 py-4 flex flex-col gap-4">
            {empty && (
              <div className="my-auto flex flex-col gap-3">
                <div>
                  <h3 className="text-base font-semibold text-white">What would you like to change?</h3>
                  <p className="text-xs text-slate-400 mt-1 leading-relaxed">
                    Describe it in your own words. {assistantName} makes the change in this project’s files and the preview on the right updates.
                  </p>
                </div>
                <div className="flex flex-col gap-1.5">
                  {IDEAS.map(idea => (
                    <button key={idea} onClick={() => send(idea)} className="text-left text-xs text-slate-300 px-3 py-2 rounded-lg border border-slate-800 bg-slate-800/40 hover:bg-slate-800 hover:border-slate-700 transition-colors">{idea}</button>
                  ))}
                </div>
                <p className="text-[11px] text-slate-500 leading-relaxed">
                  {fullAccess
                    ? 'Full access is on: the assistant can also run commands on this computer without asking.'
                    : 'The assistant can create and edit files in this project folder. Running commands needs “Full access” in Settings.'}
                </p>
              </div>
            )}
            {messages.map(m => <Bubble key={m.id} message={m} />)}
            {current && <Bubble message={current} working />}
            {busy && !current && (
              <div className="flex items-center gap-2 text-xs text-slate-500">
                <span className="w-1.5 h-1.5 rounded-full bg-sky-400 animate-pulse" />
                Starting {assistantName}…
              </div>
            )}
            <div ref={listEnd} />
          </div>

          <form onSubmit={e => { e.preventDefault(); send(draft) }} className="p-3 border-t border-slate-800/70">
            <div className="rounded-xl border border-slate-700 bg-slate-900 focus-within:border-sky-600 transition-colors">
              <textarea
                ref={input}
                value={draft}
                onChange={e => setDraft(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(draft) } }}
                rows={3}
                placeholder={busy ? `${assistantName} is working…` : 'Ask for a change, for example “make the header blue”'}
                className="w-full resize-none bg-transparent px-3 pt-2.5 text-sm text-slate-100 placeholder-slate-600 focus:outline-none"
              />
              <div className="flex items-center justify-between px-2 pb-2">
                <span className="text-[11px] text-slate-600 pl-1">Enter to send · Shift+Enter for a new line</span>
                {busy
                  ? <button type="button" onClick={stop} className="px-3 py-1.5 rounded-lg text-xs font-medium bg-red-900/50 hover:bg-red-900/70 text-red-200 border border-red-800/60">■ Stop</button>
                  : <button type="submit" disabled={!draft.trim()} className="px-3 py-1.5 rounded-lg text-xs font-medium bg-sky-600 hover:bg-sky-500 text-white disabled:opacity-40 disabled:cursor-not-allowed">Send</button>}
              </div>
            </div>
          </form>
        </div>

        {/* ── Divider ── */}
        <div
          onMouseDown={e => { e.preventDefault(); setDragging(true) }}
          className={`w-1.5 -ml-px cursor-col-resize transition-colors ${dragging ? 'bg-sky-600' : 'bg-transparent hover:bg-slate-700'}`}
          title="Drag to resize"
        />

        {/* ── Preview ── */}
        <div className="flex-1 min-w-0 relative bg-slate-950 flex items-stretch justify-center overflow-auto">
          {previewUrl ? (
            <div className="h-full bg-white transition-[width] duration-200" style={frameWidth ? { width: frameWidth, flex: 'none', margin: '0 auto', boxShadow: '0 0 0 1px #1e293b' } : { width: '100%' }}>
              <iframe key={previewKey} src={previewUrl} title={`${project.name} preview`} className="w-full h-full border-0 bg-white" />
            </div>
          ) : (
            <div className="m-auto max-w-sm text-center px-6">
              <div className="text-4xl mb-3">{project.portless ? '📄' : starting ? '⏳' : '▶'}</div>
              {project.portless ? (
                <>
                  <h3 className="text-sm font-semibold text-white">This project has no web page to show</h3>
                  <p className="text-xs text-slate-400 mt-1.5 leading-relaxed">You can still chat with {assistantName} about it on the left. If it does have a page, set its port under Project page → Settings.</p>
                </>
              ) : starting ? (
                <>
                  <h3 className="text-sm font-semibold text-white">Starting {project.name}…</h3>
                  <p className="text-xs text-slate-400 mt-1.5">The preview appears here as soon as it is ready.</p>
                </>
              ) : (
                <>
                  <h3 className="text-sm font-semibold text-white">{project.name} is not running</h3>
                  <p className="text-xs text-slate-400 mt-1.5 leading-relaxed">Start it to see it here while you chat.</p>
                  <button onClick={() => onLaunch(id)} className="mt-4 px-4 py-2 rounded-lg text-sm font-medium bg-emerald-600 hover:bg-emerald-500 text-white">▶ Launch {project.name}</button>
                </>
              )}
            </div>
          )}
          {/* While dragging, keep the mouse out of the preview so the drag does not get stuck */}
          {dragging && <div className="absolute inset-0 cursor-col-resize" />}
        </div>
      </div>
    </div>
  )
}
