import { useState, useRef, useEffect } from 'react'
import { useAssistant } from '../useAssistant'

interface ProjectInfo {
  id: string
  name: string
  emoji: string
  color: string
}

interface AgentTemplate {
  id: string
  name: string
  emoji: string
  category: string
  color: string
  description: string
  tags: string[]
  slashCommand: string
  assignedProjects?: string[]
}

interface Props {
  template: AgentTemplate
  installed: boolean
  installing: boolean
  onInstall: () => void
  onUninstall: () => void
  onLaunch: () => void
  projects: ProjectInfo[]
  assignedProjectIds: string[]
  onAssignmentChange: (agentId: string, projectIds: string[]) => void
}

export default function AgentCard({ template, installed, installing, onInstall, onUninstall, onLaunch, projects, assignedProjectIds, onAssignmentChange }: Props) {
  const { name, emoji, color, description, tags, slashCommand } = template
  const assistant = useAssistant()
  // Claude Code and Grok call a skill as /name, Codex as $name
  const invoke = assistant.id === 'codex' ? `$${template.id}` : slashCommand
  const [showAssign, setShowAssign] = useState(false)
  const popoverRef = useRef<HTMLDivElement>(null)

  // derive a dark bg from the color
  const r = parseInt(color.slice(1, 3), 16)
  const g = parseInt(color.slice(3, 5), 16)
  const b = parseInt(color.slice(5, 7), 16)
  const bg = '#' + [r, g, b].map(c => Math.floor(c * 0.12).toString(16).padStart(2, '0')).join('')

  // Close popover on outside click
  useEffect(() => {
    if (!showAssign) return
    const handler = (e: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        setShowAssign(false)
      }
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [showAssign])

  const toggleProject = (projectId: string) => {
    const current = new Set(assignedProjectIds)
    if (current.has(projectId)) {
      current.delete(projectId)
    } else {
      current.add(projectId)
    }
    onAssignmentChange(template.id, Array.from(current))
  }

  const assignedProjects = projects.filter(p => assignedProjectIds.includes(p.id))

  return (
    <div className="relative rounded-xl border border-slate-700/50 bg-slate-900/60 overflow-hidden flex flex-col">
      {/* Colored top stripe */}
      <div className="h-1 w-full" style={{ background: installed ? `linear-gradient(90deg, ${color}, ${color}88)` : '#1e293b' }} />

      <div className="p-4 flex flex-col flex-1 gap-3">
        {/* Header */}
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-lg flex items-center justify-center text-xl flex-shrink-0" style={{ background: bg }}>
              {emoji}
            </div>
            <div>
              <h3 className="font-semibold text-sm text-white leading-tight">{name}</h3>
              <span
                className="text-xs px-1.5 py-0.5 rounded mt-0.5 inline-block"
                style={{ background: `${color}20`, color }}
              >
                {template.category}
              </span>
            </div>
          </div>
          <div className="flex items-center gap-1.5 flex-shrink-0 mt-1">
            {/* Assign button */}
            <div className="relative" ref={popoverRef}>
              <button
                onClick={() => setShowAssign(!showAssign)}
                className="text-xs px-1.5 py-0.5 rounded border border-slate-700/50 bg-slate-800/60 hover:bg-slate-700/60 text-slate-500 hover:text-slate-300 transition-all"
                title="Choose which projects this agent works on"
              >
                {String.fromCodePoint(0x1F4CE)}
              </button>

              {/* Assignment popover */}
              {showAssign && (
                <div className="absolute right-0 top-full mt-1 z-50 w-64 bg-[#1e293b] border border-[#334155] rounded-xl shadow-2xl overflow-hidden">
                  <div className="px-3 py-2 border-b border-slate-700/50">
                    <p className="text-xs font-medium text-slate-300">Assign to Projects</p>
                  </div>
                  <div className="max-h-60 overflow-y-auto p-1.5">
                    {projects.length === 0 ? (
                      <p className="text-xs text-slate-500 px-2 py-3 text-center">No projects found</p>
                    ) : (
                      projects.map(proj => {
                        const isChecked = assignedProjectIds.includes(proj.id)
                        return (
                          <label
                            key={proj.id}
                            className="flex items-center gap-2.5 px-2 py-1.5 rounded-lg hover:bg-slate-700/40 cursor-pointer transition-all"
                          >
                            <input
                              type="checkbox"
                              checked={isChecked}
                              onChange={() => toggleProject(proj.id)}
                              className="rounded border-slate-600 bg-slate-800 text-blue-500 focus:ring-blue-500/30 focus:ring-offset-0 w-3.5 h-3.5"
                            />
                            <span className="text-sm flex-shrink-0">{proj.emoji}</span>
                            <span className="text-xs text-slate-300 truncate">{proj.name}</span>
                            <span
                              className="ml-auto w-2 h-2 rounded-full flex-shrink-0"
                              style={{ background: proj.color }}
                            />
                          </label>
                        )
                      })
                    )}
                  </div>
                </div>
              )}
            </div>

            {installed && (
              <span className="text-xs px-2 py-0.5 rounded-full bg-emerald-900/40 text-emerald-400 border border-emerald-800/50 flex-shrink-0">
                {String.fromCharCode(10003)} Installed
              </span>
            )}
          </div>
        </div>

        {/* Description */}
        <p className="text-xs text-slate-400 leading-relaxed line-clamp-2 flex-1">{description}</p>

        {/* Tags + slash command */}
        <div className="flex flex-wrap gap-1">
          {tags.slice(0, 3).map(tag => (
            <span key={tag} className="text-xs px-2 py-0.5 rounded-md bg-slate-800 text-slate-500 border border-slate-700/50">
              {tag}
            </span>
          ))}
        </div>

        {/* How to use it */}
        <p className="text-[11px] text-slate-500">
          {installed
            ? <>Type <span className="font-mono text-slate-300">{invoke}</span> in a {assistant.name} session, or press Launch.</>
            : <>Install it, then call it with <span className="font-mono text-slate-400">{invoke}</span>.</>}
        </p>

        {/* Assigned project pills */}
        {assignedProjects.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {assignedProjects.slice(0, 4).map(proj => (
              <span
                key={proj.id}
                className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded-md border"
                style={{
                  background: `${proj.color}15`,
                  borderColor: `${proj.color}40`,
                  color: proj.color,
                }}
                title={proj.name}
              >
                <span>{proj.emoji}</span>
                <span className="truncate max-w-[60px]">{proj.name}</span>
              </span>
            ))}
            {assignedProjects.length > 4 && (
              <span className="text-[10px] text-slate-500 px-1 py-0.5">
                +{assignedProjects.length - 4} more
              </span>
            )}
          </div>
        )}

        {/* Actions */}
        <div className="flex gap-2 pt-1 border-t border-slate-800">
          {!installed ? (
            <button
              onClick={onInstall}
              disabled={installing}
              className="flex-1 flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium transition-all border"
              style={{
                borderColor: `${color}60`,
                background: `${color}15`,
                color: installing ? '#64748b' : color,
                cursor: installing ? 'not-allowed' : 'pointer',
              }}
            >
              {installing ? '...' : String.fromCharCode(8595) + ' Install'}
            </button>
          ) : (
            <>
              <button
                onClick={onLaunch}
                className="flex-1 flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium transition-all border border-emerald-800/50 bg-emerald-950/40 hover:bg-emerald-900/40 text-emerald-400 hover:text-emerald-300"
              >
                {String.fromCharCode(9654)} Launch
              </button>
              <button
                onClick={onUninstall}
                className="flex items-center justify-center px-2.5 py-2 rounded-lg text-xs transition-all border border-slate-700/50 bg-slate-800/60 hover:bg-red-900/30 hover:border-red-800/50 text-slate-600 hover:text-red-400"
                title="Uninstall this agent"
              >
                {String.fromCodePoint(0x1F5D1)}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
