import { useEffect, useRef, useState } from 'react'
import { useAssistant } from '../useAssistant'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'

export interface TerminalInfo {
  id: string
  title: string
  dir: string
  projectId: string | null
  exited: boolean
  exitCode: number | null
  createdAt: string
}

interface Props {
  terminals: TerminalInfo[]
  activeId: string
  onSelect: (id: string) => void
  onMinimize: () => void
  onChanged: () => void
  onToast: (msg: string, type?: 'success' | 'error') => void
}

const IS_TOUCH = typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches
const IS_SMALL = typeof window !== 'undefined' && window.matchMedia('(max-width: 640px)').matches

// Keys a phone keyboard doesn't have. Arrows are sent per the terminal's cursor-key mode.
const EXTRA_KEYS: { label: string; seq?: string; arrow?: 'A' | 'B' | 'C' | 'D' }[] = [
  { label: 'Esc', seq: '\x1b' },
  { label: 'Tab', seq: '\t' },
  { label: '⇧Tab', seq: '\x1b[Z' },
  { label: '^C', seq: '\x03' },
  { label: '←', arrow: 'D' },
  { label: '↓', arrow: 'B' },
  { label: '↑', arrow: 'A' },
  { label: '→', arrow: 'C' },
  { label: '⏎', seq: '\r' },
]

// Height of the area not covered by the on-screen keyboard
function useVisualViewport() {
  const read = () => ({
    height: window.visualViewport?.height ?? window.innerHeight,
    top: window.visualViewport?.offsetTop ?? 0,
  })
  const [vv, setVv] = useState(read)
  useEffect(() => {
    const update = () => setVv(read())
    const target = window.visualViewport ?? window
    target.addEventListener('resize', update)
    target.addEventListener('scroll', update)
    return () => {
      target.removeEventListener('resize', update)
      target.removeEventListener('scroll', update)
    }
  }, [])
  return vv
}

export function TerminalView({ id }: { id: string }) {
  const hostRef = useRef<HTMLDivElement>(null)
  const termRef = useRef<Terminal | null>(null)
  const sendRef = useRef<(data: string) => void>(() => {})
  const ctrlRef = useRef(false)
  const [ctrl, setCtrl] = useState(false)
  const [status, setStatus] = useState<'connecting' | 'connected' | 'reconnecting' | 'exited'>('connecting')

  const armCtrl = (on: boolean) => { ctrlRef.current = on; setCtrl(on) }

  useEffect(() => {
    const host = hostRef.current!
    const term = new Terminal({
      cursorBlink: true,
      fontSize: IS_SMALL ? 12 : 13,
      fontFamily: "'Cascadia Code', 'Fira Code', 'JetBrains Mono', Consolas, monospace",
      scrollback: 5000,
      theme: { background: '#0c0c0c' },
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(host)
    termRef.current = term

    let ws: WebSocket | null = null
    let disposed = false
    let exited = false
    let retryTimer: number | undefined
    let resizeTimer: number | undefined
    let retryDelay = 1000

    const send = (msg: object) => {
      if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg))
    }
    const syncSize = () => {
      try { fit.fit() } catch { /* host not laid out yet */ }
      send({ type: 'resize', cols: term.cols, rows: term.rows })
    }

    const connect = () => {
      const proto = location.protocol === 'https:' ? 'wss' : 'ws'
      ws = new WebSocket(`${proto}://${location.host}/api/terminals/${id}/ws`)
      ws.onopen = () => {
        retryDelay = 1000
        setStatus('connected')
        term.reset() // the server replays its scrollback on every connect
        syncSize()
      }
      ws.onmessage = ev => {
        const msg = JSON.parse(ev.data)
        if (msg.type === 'output') term.write(msg.data)
        else if (msg.type === 'exit') { exited = true; setStatus('exited') }
      }
      ws.onclose = () => {
        if (disposed || exited) return
        setStatus('reconnecting')
        retryTimer = window.setTimeout(connect, retryDelay)
        retryDelay = Math.min(retryDelay * 2, 5000)
      }
    }
    connect()

    sendRef.current = data => send({ type: 'input', data })
    const dataSub = term.onData(data => {
      // Sticky Ctrl from the key bar: turn the next typed letter into its control code
      if (ctrlRef.current && data.length === 1) {
        const code = data.toUpperCase().charCodeAt(0)
        if (code >= 64 && code <= 95) data = String.fromCharCode(code - 64)
        armCtrl(false)
      }
      send({ type: 'input', data })
    })

    const observer = new ResizeObserver(() => {
      clearTimeout(resizeTimer)
      resizeTimer = window.setTimeout(syncSize, 80)
    })
    observer.observe(host)
    if (!IS_TOUCH) term.focus()

    return () => {
      disposed = true
      clearTimeout(retryTimer)
      clearTimeout(resizeTimer)
      observer.disconnect()
      dataSub.dispose()
      ws?.close()
      term.dispose()
      termRef.current = null
    }
  }, [id])

  const pressKey = (key: typeof EXTRA_KEYS[number]) => {
    if (key.seq) return sendRef.current(key.seq)
    const appMode = termRef.current?.modes.applicationCursorKeysMode
    sendRef.current(`${appMode ? '\x1bO' : '\x1b['}${key.arrow}`)
  }

  return (
    <div className="flex-1 min-h-0 flex flex-col" style={{ background: '#0c0c0c' }}>
      {status !== 'connected' && (
        <div className={`px-3 py-1 text-[11px] border-b border-slate-800 ${status === 'exited' ? 'text-slate-500' : 'text-amber-400'}`}>
          {status === 'exited' ? 'Shell exited — close this tab when you are done reading.' :
           status === 'reconnecting' ? 'Connection lost — reconnecting… the session is still running on the server.' :
           'Connecting…'}
        </div>
      )}
      <div ref={hostRef} className="flex-1 min-h-0 px-2 pt-2 overflow-hidden" />
      {IS_TOUCH && (
        <div className="flex gap-1 px-2 py-1.5 border-t border-slate-800 overflow-x-auto flex-shrink-0">
          <button
            // pointerdown + preventDefault keeps focus (and the on-screen keyboard) on the terminal
            onPointerDown={e => { e.preventDefault(); armCtrl(!ctrlRef.current) }}
            className={`px-3 py-1.5 rounded-md text-xs font-medium flex-shrink-0 border ${ctrl ? 'bg-sky-600 border-sky-500 text-white' : 'bg-slate-800 border-slate-700 text-slate-300'}`}
          >
            Ctrl
          </button>
          {EXTRA_KEYS.map(key => (
            <button
              key={key.label}
              onPointerDown={e => { e.preventDefault(); pressKey(key) }}
              className="px-3 py-1.5 rounded-md text-xs font-medium flex-shrink-0 border bg-slate-800 border-slate-700 text-slate-300 active:bg-slate-600"
            >
              {key.label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

export default function TerminalDock({ terminals, activeId, onSelect, onMinimize, onChanged, onToast }: Props) {
  const assistant = useAssistant()
  const [maximized, setMaximized] = useState(IS_SMALL)
  const vv = useVisualViewport()
  const active = terminals.find(t => t.id === activeId)
  const full = maximized || IS_SMALL

  const closeTerminal = async (t: TerminalInfo) => {
    if (!t.exited && !window.confirm(`Close "${t.title}"? Anything running in it will be stopped.`)) return
    try {
      await fetch(`/api/terminals/${t.id}`, { method: 'DELETE' })
    } catch {
      onToast('Failed to close terminal', 'error')
    }
    onChanged()
  }

  const openShell = async () => {
    try {
      const res = await fetch(`/api/terminals/${activeId}/shell`, { method: 'POST' })
      const data = await res.json()
      if (data.error) onToast(data.error, 'error')
    } catch {
      onToast('Failed to open shell', 'error')
    }
    onChanged()
  }

  const openDesktopWindow = async () => {
    try {
      await fetch(`/api/terminals/${activeId}/native`, { method: 'POST' })
      onToast(`Opening ${assistant.name} in a desktop window on the server...`, 'success')
    } catch {
      onToast('Failed to open desktop window', 'error')
    }
  }

  const headerBtn = 'px-2 py-1 rounded-md text-xs text-slate-400 hover:text-slate-200 hover:bg-slate-800 flex-shrink-0'

  return (
    <div
      className="fixed left-0 right-0 z-[300] flex flex-col bg-slate-950 border-t border-slate-700/60 shadow-2xl"
      style={full ? { top: vv.top, height: vv.height } : { bottom: 0, height: '60vh' }}
    >
      {/* ── Tabs + actions ── */}
      <div className="flex items-center gap-1 px-2 py-1.5 border-b border-slate-800 flex-shrink-0" style={{ background: '#1a1a2e' }}>
        <div className="flex items-center gap-1 flex-1 min-w-0 overflow-x-auto">
          {terminals.map(t => (
            <div
              key={t.id}
              onClick={() => onSelect(t.id)}
              title={t.dir}
              className={`flex items-center gap-1.5 pl-2.5 pr-1 py-1 rounded-md text-xs cursor-pointer flex-shrink-0 ${
                t.id === activeId ? 'bg-slate-700 text-white' : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800'
              }`}
            >
              <span className={`w-1.5 h-1.5 rounded-full ${t.exited ? 'bg-slate-600' : 'bg-emerald-400'}`} />
              <span className="max-w-[160px] truncate">{t.title}</span>
              <button
                onClick={e => { e.stopPropagation(); closeTerminal(t) }}
                className="px-1 text-slate-500 hover:text-red-400 text-sm leading-none"
                title="Close terminal"
              >
                ×
              </button>
            </div>
          ))}
        </div>
        <button onClick={openShell} className={headerBtn} title="Open a plain shell in this folder">+ Shell</button>
        {!IS_SMALL && (
          <>
            <button onClick={openDesktopWindow} className={headerBtn} title={`Open ${assistant.name} in a cmd window on the machine running the dashboard`}>↗ Window</button>
            <button onClick={() => setMaximized(m => !m)} className={headerBtn} title={maximized ? 'Restore' : 'Maximize'}>{maximized ? '▾' : '▴'}</button>
          </>
        )}
        <button onClick={onMinimize} className={headerBtn} title="Hide — terminals keep running">—</button>
      </div>

      {active && <TerminalView key={active.id} id={active.id} />}
    </div>
  )
}
