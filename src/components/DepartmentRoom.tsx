import { useState } from 'react'

interface AgentTemplate {
  id: string
  name: string
  emoji: string
  category: string
  color: string
  description: string
  slashCommand: string
}

interface FileEntry {
  name: string
  ext: string
  size: number
  modified: number
  path: string
}

interface Props {
  category: string
  icon: string
  color: string
  agents: AgentTemplate[]
  installed: Set<string>
  files: FileEntry[]
  running: boolean
  onLaunchAgent: (id: string, name: string) => void
  onInstallAgent: (id: string) => void
  onViewFile: (file: FileEntry) => void
  onRunAgent: (agentId: string, task: string) => void
}

function timeAgo(ms: number) {
  const diff = Date.now() - ms
  const mins = Math.floor(diff / 60000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins}m ago`
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return `${hrs}h ago`
  return `${Math.floor(hrs / 24)}d ago`
}

export default function DepartmentRoom({
  category, icon, color, agents, installed, files, running,
  onLaunchAgent, onInstallAgent, onViewFile, onRunAgent,
}: Props) {
  const installedAgents = agents.filter(a => installed.has(a.id))
  const notInstalledAgents = agents.filter(a => !installed.has(a.id))
  const [expandedRunId, setExpandedRunId] = useState<string | null>(null)
  const [runTaskInputs, setRunTaskInputs] = useState<Record<string, string>>({})

  // derive bg from color
  const r = parseInt(color.slice(1, 3), 16)
  const g = parseInt(color.slice(3, 5), 16)
  const b = parseInt(color.slice(5, 7), 16)
  const bg = '#' + [r, g, b].map(c => Math.floor(c * 0.10).toString(16).padStart(2, '0')).join('')

  return (
    <div
      className={`rounded-2xl border overflow-hidden flex flex-col transition-all ${
        running ? 'shadow-lg' : ''
      }`}
      style={{
        borderColor: running ? `${color}50` : `${color}25`,
        background: bg,
        boxShadow: running ? `0 0 20px ${color}20` : undefined,
      }}
    >
      {/* Top stripe */}
      <div
        className="h-1 w-full"
        style={{ background: `linear-gradient(90deg, ${color}, ${color}60)` }}
      />

      {/* Room header */}
      <div className="px-4 py-3 flex items-center justify-between border-b" style={{ borderColor: `${color}20` }}>
        <div className="flex items-center gap-2">
          <span className="text-lg">{icon}</span>
          <span className="font-semibold text-sm text-white">{category} Room</span>
        </div>
        {running && (
          <span className="flex items-center gap-1 text-xs" style={{ color }}>
            <span className="w-1.5 h-1.5 rounded-full animate-pulse" style={{ background: color }} />
            active
          </span>
        )}
      </div>

      <div className="p-4 flex flex-col gap-4 flex-1">
        {/* Installed agents */}
        {installedAgents.length > 0 ? (
          <div className="flex flex-col gap-1">
            {installedAgents.map(agent => (
              <div key={agent.id}>
                <div className="flex items-center gap-2 group">
                  <span className="text-sm w-5 flex-shrink-0">{agent.emoji}</span>
                  <span className="text-xs text-slate-300 flex-1 truncate">{agent.name}</span>
                  <div className="opacity-0 group-hover:opacity-100 flex gap-1 transition-all flex-shrink-0">
                    <button
                      onClick={() => onLaunchAgent(agent.id, agent.name)}
                      className="text-xs px-2 py-0.5 rounded border transition-all"
                      style={{ borderColor: `${color}40`, color, background: `${color}15` }}
                    >
                      Launch
                    </button>
                    <button
                      onClick={() => setExpandedRunId(prev => prev === agent.id ? null : agent.id)}
                      className="text-xs px-2 py-0.5 rounded border border-emerald-800/50 bg-emerald-950/40 text-emerald-400 hover:bg-emerald-900/40 transition-all"
                    >
                      ▶ Run
                    </button>
                  </div>
                </div>
                {/* Inline run form */}
                {expandedRunId === agent.id && (
                  <div className="mt-1.5 ml-7 flex gap-1.5">
                    <input
                      type="text"
                      value={runTaskInputs[agent.id] || ''}
                      onChange={e => setRunTaskInputs(p => ({ ...p, [agent.id]: e.target.value }))}
                      onKeyDown={e => {
                        if (e.key === 'Enter' && runTaskInputs[agent.id]?.trim()) {
                          onRunAgent(agent.id, runTaskInputs[agent.id].trim())
                          setRunTaskInputs(p => ({ ...p, [agent.id]: '' }))
                          setExpandedRunId(null)
                        }
                        if (e.key === 'Escape') setExpandedRunId(null)
                      }}
                      placeholder={`What should ${agent.name} do?`}
                      autoFocus
                      className="flex-1 bg-slate-800/80 border border-slate-700 rounded px-2 py-1 text-xs text-slate-200 placeholder-slate-600 focus:outline-none focus:border-emerald-700"
                    />
                    <button
                      onClick={() => {
                        if (runTaskInputs[agent.id]?.trim()) {
                          onRunAgent(agent.id, runTaskInputs[agent.id].trim())
                          setRunTaskInputs(p => ({ ...p, [agent.id]: '' }))
                          setExpandedRunId(null)
                        }
                      }}
                      className="text-xs px-2 py-1 rounded bg-emerald-900/60 text-emerald-400 border border-emerald-800/50 hover:bg-emerald-900/80 transition-all"
                    >
                      Go →
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        ) : (
          <p className="text-xs text-slate-600 italic">No agents installed</p>
        )}

        {/* Not installed agents (dimmed) */}
        {notInstalledAgents.length > 0 && (
          <div className="flex flex-col gap-1">
            <p className="text-xs text-slate-700 uppercase tracking-wider mb-1">Available</p>
            {notInstalledAgents.map(agent => (
              <div key={agent.id} className="flex items-center gap-2 group opacity-40 hover:opacity-70 transition-opacity">
                <span className="text-sm w-5 flex-shrink-0">{agent.emoji}</span>
                <span className="text-xs text-slate-500 flex-1 truncate">{agent.name}</span>
                <button
                  onClick={() => onInstallAgent(agent.id)}
                  className="opacity-0 group-hover:opacity-100 text-xs px-2 py-0.5 rounded transition-all border border-slate-700 text-slate-400 flex-shrink-0"
                >
                  Install
                </button>
              </div>
            ))}
          </div>
        )}

        {/* Files */}
        {files.length > 0 && (
          <div className="border-t flex flex-col gap-1.5 pt-3" style={{ borderColor: `${color}20` }}>
            <p className="text-xs text-slate-600 uppercase tracking-wider">
              📄 Recent Outputs ({files.length})
            </p>
            {files.slice(0, 4).map(file => (
              <button
                key={file.path}
                onClick={() => onViewFile(file)}
                className="flex items-center gap-2 text-left group hover:bg-slate-800/40 px-2 py-1 rounded-lg transition-all"
              >
                <span className="text-xs text-slate-400 truncate flex-1">{file.name}</span>
                <span className="text-xs text-slate-700 flex-shrink-0">{timeAgo(file.modified)}</span>
                <span className="text-xs text-slate-700 group-hover:text-slate-400 flex-shrink-0">↗</span>
              </button>
            ))}
            {files.length > 4 && (
              <p className="text-xs text-slate-700 pl-2">+ {files.length - 4} more files</p>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
