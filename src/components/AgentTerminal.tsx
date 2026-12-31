import { useRef, useEffect, useState } from 'react'

export interface TerminalEntry {
  timestamp: string
  type: 'info' | 'tool' | 'result' | 'text' | 'error' | 'success' | 'system' | 'server'
  agent?: string
  agentEmoji?: string
  content: string
}

interface Props {
  entries: TerminalEntry[]
  devLogs: string[]
  projectName: string
  projectEmoji: string
  isRunning: boolean
  activeAgent?: string | null
}

export default function AgentTerminal({ entries, devLogs, projectName, projectEmoji, isRunning }: Props) {
  const [activeTab, setActiveTab] = useState<'agents' | 'server'>('agents')
  const scrollRef = useRef<HTMLDivElement>(null)
  const [userScrolled, setUserScrolled] = useState(false)

  // Auto-scroll to bottom unless user has scrolled up
  useEffect(() => {
    if (!userScrolled && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight
    }
  }, [entries, devLogs, activeTab, userScrolled])

  const handleScroll = () => {
    if (!scrollRef.current) return
    const { scrollTop, scrollHeight, clientHeight } = scrollRef.current
    const atBottom = scrollHeight - scrollTop - clientHeight < 40
    setUserScrolled(!atBottom)
  }

  const scrollToBottom = () => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight
      setUserScrolled(false)
    }
  }

  const getLineColor = (entry: TerminalEntry) => {
    switch (entry.type) {
      case 'error': return 'text-red-400'
      case 'success': return 'text-emerald-400'
      case 'tool': return 'text-amber-400'
      case 'result': return 'text-slate-600'
      case 'system': return 'text-sky-400'
      case 'server': return 'text-violet-400'
      case 'info': return 'text-slate-500'
      default: return 'text-slate-300'
    }
  }

  const getDevLogColor = (line: string) => {
    const lower = line.toLowerCase()
    if (lower.includes('error')) return 'text-red-400'
    if (lower.includes('warn')) return 'text-yellow-400'
    if (lower.includes('localhost') || lower.includes('ready') || lower.includes('compiled')) return 'text-emerald-400'
    if (lower.includes('vite') || lower.includes('hmr')) return 'text-violet-400'
    return 'text-slate-500'
  }

  const agentCount = new Set(entries.filter(e => e.agent).map(e => e.agent)).size
  const errorCount = entries.filter(e => e.type === 'error').length

  return (
    <div className="flex flex-col h-full rounded-xl overflow-hidden border border-slate-700/60" style={{ background: '#0c0c0c' }}>

      {/* ── Terminal Title Bar ── */}
      <div className="flex items-center justify-between px-3 py-2 border-b border-slate-800/80" style={{ background: '#1a1a2e' }}>
        <div className="flex items-center gap-2">
          {/* macOS-style dots */}
          <div className="flex items-center gap-1.5">
            <div className="w-2.5 h-2.5 rounded-full bg-red-500/80" />
            <div className="w-2.5 h-2.5 rounded-full bg-yellow-500/80" />
            <div className="w-2.5 h-2.5 rounded-full bg-green-500/80" />
          </div>
          <span className="text-xs text-slate-500 ml-2 font-mono">
            {projectEmoji} {projectName} — Terminal
          </span>
        </div>

        <div className="flex items-center gap-2">
          {isRunning && (
            <span className="flex items-center gap-1.5 text-xs text-emerald-500">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
              live
            </span>
          )}
          {errorCount > 0 && (
            <span className="text-xs text-red-400 font-mono">{errorCount} err</span>
          )}
        </div>
      </div>

      {/* ── Tab Bar ── */}
      <div className="flex items-center border-b border-slate-800/60" style={{ background: '#111122' }}>
        <button
          onClick={() => setActiveTab('agents')}
          className={`flex items-center gap-1.5 px-4 py-2 text-xs font-medium transition-all border-b-2 -mb-px ${
            activeTab === 'agents'
              ? 'border-sky-500 text-sky-400'
              : 'border-transparent text-slate-600 hover:text-slate-400'
          }`}
        >
          <span className="text-[10px]">{'>'}_</span> Agent Logs
          {agentCount > 0 && (
            <span className="px-1.5 py-0.5 rounded text-[10px] bg-sky-900/40 text-sky-400">{entries.length}</span>
          )}
        </button>
        <button
          onClick={() => setActiveTab('server')}
          className={`flex items-center gap-1.5 px-4 py-2 text-xs font-medium transition-all border-b-2 -mb-px ${
            activeTab === 'server'
              ? 'border-violet-500 text-violet-400'
              : 'border-transparent text-slate-600 hover:text-slate-400'
          }`}
        >
          <span className="text-[10px]">$</span> Dev Server
          {devLogs.length > 0 && (
            <span className="px-1.5 py-0.5 rounded text-[10px] bg-violet-900/40 text-violet-400">{devLogs.length}</span>
          )}
        </button>
      </div>

      {/* ── Terminal Content ── */}
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className="flex-1 overflow-y-auto p-3 font-mono text-xs leading-relaxed"
        style={{ minHeight: 0 }}
      >
        {activeTab === 'agents' ? (
          entries.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-full text-slate-700 gap-2">
              <div className="text-2xl opacity-50">{'>'}_ </div>
              <p className="text-xs">No agent activity yet</p>
              <p className="text-[10px] text-slate-800">Run an agent to see logs here</p>
            </div>
          ) : (
            entries.map((entry, i) => (
              <div key={i} className="flex gap-0 hover:bg-white/[0.02] -mx-3 px-3 py-px">
                {/* Timestamp */}
                <span className="text-slate-700 w-[70px] flex-shrink-0 select-none text-[10px] leading-relaxed">
                  {entry.timestamp}
                </span>
                {/* Agent badge */}
                {entry.agent && (
                  <span className="text-slate-600 w-[100px] flex-shrink-0 truncate text-[10px] leading-relaxed">
                    {entry.agentEmoji || '>'} {entry.agent}
                  </span>
                )}
                {!entry.agent && <span className="w-[100px] flex-shrink-0" />}
                {/* Content */}
                <span className={`${getLineColor(entry)} flex-1 break-all`}>
                  {entry.type === 'tool' && <span className="text-slate-700 mr-1">{'>'} </span>}
                  {entry.type === 'result' && <span className="text-slate-800 mr-1">  {'↳'} </span>}
                  {entry.type === 'error' && <span className="mr-1">{'!'}</span>}
                  {entry.type === 'success' && <span className="mr-1">{'✓'}</span>}
                  {entry.type === 'system' && <span className="mr-1">::</span>}
                  {entry.content}
                </span>
              </div>
            ))
          )
        ) : (
          devLogs.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-full text-slate-700 gap-2">
              <div className="text-2xl opacity-50">$</div>
              <p className="text-xs">Dev server not running</p>
              <p className="text-[10px] text-slate-800">Launch the project to see server output</p>
            </div>
          ) : (
            devLogs.map((line, i) => (
              <div key={i} className={`${getDevLogColor(line)} hover:bg-white/[0.02] -mx-3 px-3 py-px break-all`}>
                {line}
              </div>
            ))
          )
        )}
      </div>

      {/* ── Bottom Bar ── */}
      <div className="flex items-center justify-between px-3 py-1.5 border-t border-slate-800/60 text-[10px]" style={{ background: '#111122' }}>
        <div className="flex items-center gap-3 text-slate-700">
          <span>{activeTab === 'agents' ? `${entries.length} events` : `${devLogs.length} lines`}</span>
          {activeTab === 'agents' && agentCount > 0 && (
            <span>{agentCount} agent{agentCount !== 1 ? 's' : ''}</span>
          )}
        </div>
        {userScrolled && (
          <button
            onClick={scrollToBottom}
            className="text-sky-500 hover:text-sky-400 transition-colors flex items-center gap-1"
          >
            ↓ scroll to bottom
          </button>
        )}
      </div>
    </div>
  )
}
