import { useState, useEffect, useCallback } from 'react'
import { useAssistant } from '../useAssistant'
import AgentCard from './AgentCard'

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

interface ProjectInfo {
  id: string
  name: string
  emoji: string
  color: string
}

const CATEGORY_ORDER = ['Leadership', 'Marketing', 'Content Creation', 'Development', 'Business', 'Operations']

const CATEGORY_ICONS: Record<string, string> = {
  Leadership: '\u{1F454}',
  Marketing: '\u{1F4E2}',
  'Content Creation': '\u{1F3A8}',
  Development: '\u2699\uFE0F',
  Business: '\u{1F4BC}',
  Operations: '\u{1F3ED}',
}

interface Props {
  onToast: (msg: string, type?: 'success' | 'error') => void
  onCreateAgent: () => void
}

export default function AgentLibrary({ onToast, onCreateAgent }: Props) {
  const assistant = useAssistant()
  const [templates, setTemplates] = useState<AgentTemplate[]>([])
  const [installed, setInstalled] = useState<Set<string>>(new Set())
  const [installing, setInstalling] = useState<Set<string>>(new Set())
  const [loading, setLoading] = useState(true)
  const [searchQuery, setSearchQuery] = useState('')
  const [selectedCategory, setSelectedCategory] = useState<string>('All')
  const [projects, setProjects] = useState<ProjectInfo[]>([])
  const [assignments, setAssignments] = useState<Record<string, string[]>>({})
  const [projectFilter, setProjectFilter] = useState<string>('all')

  const fetchInstalled = useCallback(async () => {
    try {
      const res = await fetch('/api/agents/installed')
      const data = await res.json()
      setInstalled(new Set(data.installed || []))
    } catch { /* ignore */ }
  }, [])

  useEffect(() => {
    Promise.all([
      fetch('/api/agents/templates').then(r => r.json()),
      fetch('/api/agents/installed').then(r => r.json()),
      fetch('/api/projects').then(r => r.json()),
      fetch('/api/agents/assignments').then(r => r.json()),
    ]).then(([tpls, inst, projs, assigns]) => {
      setTemplates(tpls)
      setInstalled(new Set(inst.installed || []))
      setProjects(projs.map((p: ProjectInfo) => ({ id: p.id, name: p.name, emoji: p.emoji, color: p.color })))
      setAssignments(assigns || {})
    }).catch(() => {}).finally(() => setLoading(false))
  }, [])

  const handleInstall = async (id: string) => {
    setInstalling(prev => new Set([...prev, id]))
    try {
      const send = (replace: boolean) => fetch('/api/agents/install', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, replace }),
      })
      let res = await send(false)
      let data = await res.json()
      // The user already has their own skill with this name: ask before replacing it
      if (res.status === 409 && data.error === 'skill_exists') {
        if (window.confirm(`${data.message}\n\nReplace it with the dashboard's agent? Your version is kept beside it as a .backup file.`)) {
          res = await send(true)
          data = await res.json()
        } else {
          setInstalling(prev => { const s = new Set(prev); s.delete(id); return s })
          return
        }
      }
      if (res.ok) {
        await fetchInstalled()
        onToast(`Agent installed \u2014 use ${data.invoke || data.slashCommand} in any ${assistant.name} session`, 'success')
      } else {
        onToast(data.message || data.error || 'Install failed', 'error')
      }
    } catch {
      onToast('Network error', 'error')
    }
    setInstalling(prev => { const s = new Set(prev); s.delete(id); return s })
  }

  const handleUninstall = async (id: string, name: string) => {
    try {
      let res = await fetch(`/api/agents/uninstall/${id}`, { method: 'DELETE' })
      // Not the dashboard's own copy (edited, or the user's own skill): ask before deleting it
      if (res.status === 409) {
        const data = await res.json()
        if (!window.confirm(`${data.message}\n\nDelete it anyway? This cannot be undone.`)) return
        res = await fetch(`/api/agents/uninstall/${id}?force=1`, { method: 'DELETE' })
      }
      if (res.ok) {
        await fetchInstalled()
        onToast(`${name} uninstalled`, 'success')
      } else {
        onToast('Uninstall failed', 'error')
      }
    } catch {
      onToast('Uninstall failed', 'error')
    }
  }

  const handleLaunch = async (id: string, name: string) => {
    try {
      const res = await fetch(`/api/agents/launch/${id}`, { method: 'POST' })
      if (res.ok) onToast(`Opening ${assistant.name} for ${name}...`, 'success')
      else onToast('Agent not installed', 'error')
    } catch {
      onToast('Launch failed', 'error')
    }
  }

  const handleAssignmentChange = async (agentId: string, projectIds: string[]) => {
    // Optimistic update
    setAssignments(prev => {
      const next = { ...prev }
      if (projectIds.length === 0) {
        delete next[agentId]
      } else {
        next[agentId] = projectIds
      }
      return next
    })
    try {
      await fetch(`/api/agents/${agentId}/assignments`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectIds }),
      })
    } catch {
      onToast('Failed to save assignment', 'error')
    }
  }

  const filteredTemplates = templates.filter(t => {
    const matchCat = selectedCategory === 'All' || t.category === selectedCategory
    const q = searchQuery.toLowerCase()
    const matchSearch = !q || t.name.toLowerCase().includes(q) || t.description.toLowerCase().includes(q) || t.tags.some(tag => tag.toLowerCase().includes(q))
    const matchProject = projectFilter === 'all' || (assignments[t.id] || []).includes(projectFilter)
    return matchCat && matchSearch && matchProject
  })

  const groupedByCategory = CATEGORY_ORDER.reduce<Record<string, AgentTemplate[]>>((acc, cat) => {
    acc[cat] = filteredTemplates.filter(t => t.category === cat)
    return acc
  }, {})
  // Also include any categories not in CATEGORY_ORDER (future-proof)
  filteredTemplates.forEach(t => {
    if (!groupedByCategory[t.category]) groupedByCategory[t.category] = []
    if (!groupedByCategory[t.category].includes(t)) groupedByCategory[t.category].push(t)
  })

  const installedCount = templates.filter(t => installed.has(t.id)).length

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64 text-slate-500">
        <div className="text-center">
          <div className="text-3xl mb-3 animate-pulse">{String.fromCodePoint(0x1F916)}</div>
          <p className="text-sm">Loading agent library...</p>
        </div>
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-6">
      {/* Info banner */}
      <div className="flex items-start gap-3 px-4 py-3 rounded-xl bg-slate-800/40 border border-slate-700/40">
        <span className="text-lg flex-shrink-0 mt-0.5">{String.fromCodePoint(0x1F916)}</span>
        <div className="flex-1 min-w-0">
          <p className="text-sm text-slate-300 font-medium">Ready-made agents</p>
          <p className="text-xs text-slate-500 mt-0.5">
            An agent is a specialist with its own instructions, for example a code reviewer or a blog writer. Press Install on the ones you want. After that, type its name in any {assistant.name} session (for example <span className="font-mono text-slate-400">{assistant.id === 'codex' ? '$code-reviewer' : '/code-reviewer'}</span>), or give it a task from a project page.
          </p>
        </div>
        {installedCount > 0 && (
          <span className="text-xs text-emerald-400 bg-emerald-900/30 border border-emerald-800/40 px-2 py-1 rounded-full flex-shrink-0">
            {installedCount} installed
          </span>
        )}
        <button
          onClick={onCreateAgent}
          className="flex-shrink-0 px-3 py-1.5 rounded-lg text-xs font-medium border border-sky-800/50 bg-sky-950/40 hover:bg-sky-900/40 text-sky-400 hover:text-sky-300"
          title="Describe a new agent and have your assistant build it"
        >
          + Make your own
        </button>
      </div>

      {/* Filters */}
      <div className="flex items-center gap-3 flex-wrap">
        {/* Search */}
        <div className="relative flex-1 min-w-48">
          <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500 text-sm">{String.fromCodePoint(0x1F50D)}</span>
          <input
            type="text"
            placeholder="Search agents..."
            value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
            className="w-full bg-slate-800/60 border border-slate-700/60 rounded-lg pl-9 pr-4 py-2 text-sm text-slate-200 placeholder-slate-500 focus:outline-none focus:border-slate-500"
          />
        </div>

        {/* Project filter dropdown */}
        <div className="relative">
          <select
            value={projectFilter}
            onChange={e => setProjectFilter(e.target.value)}
            className="appearance-none bg-slate-800/60 border border-slate-700/60 rounded-lg px-3 py-2 pr-8 text-xs text-slate-300 focus:outline-none focus:border-slate-500 cursor-pointer"
          >
            <option value="all">All Projects</option>
            {projects.map(p => (
              <option key={p.id} value={p.id}>{p.emoji} {p.name}</option>
            ))}
          </select>
          <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500 text-[10px] pointer-events-none">{String.fromCharCode(9660)}</span>
        </div>

        {/* Category tabs */}
        <div className="flex gap-1 flex-wrap">
          {['All', ...CATEGORY_ORDER].map(cat => (
            <button
              key={cat}
              onClick={() => setSelectedCategory(cat)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
                selectedCategory === cat
                  ? 'bg-slate-700 text-white'
                  : 'text-slate-500 hover:text-slate-300 hover:bg-slate-800/60'
              }`}
            >
              {cat !== 'All' ? `${CATEGORY_ICONS[cat] || ''} ` : ''}{cat}
              {cat !== 'All' && (
                <span className="ml-1 text-slate-600">
                  {templates.filter(t => t.category === cat).length}
                </span>
              )}
            </button>
          ))}
        </div>
      </div>

      {/* Agent grids by category */}
      {CATEGORY_ORDER.map(cat => {
        const agents = groupedByCategory[cat]
        if (!agents || agents.length === 0) return null
        return (
          <div key={cat}>
            <div className="flex items-center gap-3 mb-4">
              <div className="flex items-center gap-2">
                <span className="text-base">{CATEGORY_ICONS[cat]}</span>
                <span className="text-sm font-semibold text-slate-300 uppercase tracking-widest">{cat}</span>
                <span className="text-xs text-slate-600 font-medium">
                  {agents.length} agents {String.fromCharCode(183)} {agents.filter(a => installed.has(a.id)).length} installed
                </span>
              </div>
              <div className="flex-1 h-px bg-slate-800" />
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
              {agents.map(tpl => (
                <AgentCard
                  key={tpl.id}
                  template={tpl}
                  installed={installed.has(tpl.id)}
                  installing={installing.has(tpl.id)}
                  onInstall={() => handleInstall(tpl.id)}
                  onUninstall={() => handleUninstall(tpl.id, tpl.name)}
                  onLaunch={() => handleLaunch(tpl.id, tpl.name)}
                  projects={projects}
                  assignedProjectIds={assignments[tpl.id] || []}
                  onAssignmentChange={handleAssignmentChange}
                />
              ))}
            </div>
          </div>
        )
      })}

      {/* Handle categories not in CATEGORY_ORDER */}
      {Object.entries(groupedByCategory)
        .filter(([cat]) => !CATEGORY_ORDER.includes(cat))
        .map(([cat, agents]) => {
          if (!agents || agents.length === 0) return null
          return (
            <div key={cat}>
              <div className="flex items-center gap-3 mb-4">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-semibold text-slate-300 uppercase tracking-widest">{cat}</span>
                  <span className="text-xs text-slate-600 font-medium">
                    {agents.length} agents {String.fromCharCode(183)} {agents.filter(a => installed.has(a.id)).length} installed
                  </span>
                </div>
                <div className="flex-1 h-px bg-slate-800" />
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                {agents.map(tpl => (
                  <AgentCard
                    key={tpl.id}
                    template={tpl}
                    installed={installed.has(tpl.id)}
                    installing={installing.has(tpl.id)}
                    onInstall={() => handleInstall(tpl.id)}
                    onUninstall={() => handleUninstall(tpl.id, tpl.name)}
                    onLaunch={() => handleLaunch(tpl.id, tpl.name)}
                    projects={projects}
                    assignedProjectIds={assignments[tpl.id] || []}
                    onAssignmentChange={handleAssignmentChange}
                  />
                ))}
              </div>
            </div>
          )
        })}

      {filteredTemplates.length === 0 && (
        <div className="flex items-center justify-center h-40 text-slate-600">
          <div className="text-center">
            <div className="text-3xl mb-2">{String.fromCodePoint(0x1F50D)}</div>
            <p className="text-sm">No agents found</p>
          </div>
        </div>
      )}
    </div>
  )
}
