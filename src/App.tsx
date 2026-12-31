import { useState, useEffect, useCallback, useRef } from 'react'
import { useAssistant, refreshAssistant } from './useAssistant'
import { Project } from './types'
import { useSettings, refreshSettings } from './useSettings'
import { categoryIcon } from './categories'
import ProjectCard from './components/ProjectCard'
import NewProjectModal from './components/NewProjectModal'
import CreateAgentModal from './components/CreateAgentModal'
import ProjectHQ from './components/ProjectHQ'
import AgentLibrary from './components/AgentLibrary'
import CEOPanel from './components/CEOPanel'
import SocialQueuePanel from './components/SocialQueuePanel'
import TrackerPanel from './components/TrackerPanel'
import TerminalDock, { TerminalInfo } from './components/TerminalDock'
import BuildView from './components/BuildView'
import SetupWizard from './components/SetupWizard'
import SettingsPanel from './components/SettingsPanel'
import AddProjectsModal from './components/AddProjectsModal'

type DashboardView = 'projects' | 'agents' | 'ceo' | 'social' | 'tracker'

export default function App() {
  const assistant = useAssistant()
  const [projects, setProjects] = useState<Project[]>([])
  const settings = useSettings()
  const [category, setCategory] = useState('All')
  const [serverDown, setServerDown] = useState(false)
  const [search, setSearch] = useState('')
  const [showArchived, setShowArchived] = useState(false)
  const [loading, setLoading] = useState(true)
  const [activeLog, setActiveLog] = useState<string | null>(null)
  const [logs, setLogs] = useState<string[]>([])
  const [toasts, setToasts] = useState<{ id: number; msg: string; type: 'success' | 'error' }[]>([])
  const [showNewProject, setShowNewProject] = useState(false)
  const [showCreateAgent, setShowCreateAgent] = useState(false)
  const [showSetup, setShowSetup] = useState(false)
  const [showSettings, setShowSettings] = useState(false)
  const [showAddExisting, setShowAddExisting] = useState(false)
  const [hqProjectId, setHqProjectId] = useState<string | null>(null)
  const [buildProjectId, setBuildProjectId] = useState<string | null>(null)
  const [dashboardView, setDashboardView] = useState<DashboardView>('projects')
  const [terminals, setTerminals] = useState<TerminalInfo[]>([])
  const [terminalOpen, setTerminalOpen] = useState(false)
  const [activeTerminal, setActiveTerminal] = useState<string | null>(null)
  const knownTerminals = useRef<Set<string> | null>(null)

  const showToast = useCallback((msg: string, type: 'success' | 'error' = 'success') => {
    const id = Date.now()
    setToasts(prev => [...prev, { id, msg, type }])
    setTimeout(() => setToasts(prev => prev.filter(t => t.id !== id)), 3500)
  }, [])

  const fetchProjects = useCallback(async () => {
    try {
      const res = await fetch('/api/projects')
      if (!res.ok) throw new Error()
      const data: Project[] = await res.json()
      setServerDown(false)
      // Opened from another device (phone over Tailscale): "localhost" would be that device,
      // so point project links at the machine the dashboard is running on instead.
      const remote = !['localhost', '127.0.0.1'].includes(window.location.hostname)
      setProjects(remote
        ? data.map(p => p.url ? { ...p, url: p.url.replace('//localhost', `//${window.location.hostname}`) } : p)
        : data)
      setLoading(false)
    } catch {
      setLoading(false)
      setServerDown(true)
    }
  }, [])

  const fetchTerminals = useCallback(async () => {
    try {
      const res = await fetch('/api/terminals')
      const all: TerminalInfo[] = await res.json()
      if (!Array.isArray(all)) return
      const data = all.filter(t => t.projectId !== '__setup__') // the setup wizard shows its own terminals
      setTerminals(data)
      // A terminal that appeared since the last poll (Claude button, new project, agent launch) opens the dock
      const known = knownTerminals.current
      const fresh = known ? data.filter(t => !known.has(t.id)) : []
      knownTerminals.current = new Set(data.map(t => t.id))
      if (fresh.length > 0) {
        setActiveTerminal(fresh[fresh.length - 1].id)
        setTerminalOpen(true)
      }
    } catch { /* ignore */ }
  }, [])

  // First run: walk the user through connecting an AI assistant
  useEffect(() => {
    fetch('/api/setup/status')
      .then(r => r.json())
      .then(s => { if (s && s.completed === false) setShowSetup(true) })
      .catch(() => {})
  }, [])

  // Poll every 2.5 seconds for status updates
  useEffect(() => {
    fetchProjects()
    fetchTerminals()
    const interval = setInterval(() => { fetchProjects(); fetchTerminals() }, 2500)
    return () => clearInterval(interval)
  }, [fetchProjects, fetchTerminals])

  // Fetch logs when log panel is open
  useEffect(() => {
    if (!activeLog) { setLogs([]); return }
    const fetchLogs = async () => {
      try {
        const res = await fetch(`/api/projects/${activeLog}/logs`)
        const data = await res.json()
        setLogs(data.logs || [])
      } catch { /* ignore */ }
    }
    fetchLogs()
    const iv = setInterval(fetchLogs, 1500)
    return () => clearInterval(iv)
  }, [activeLog])

  const handleLaunch = async (id: string) => {
    try {
      const res = await fetch(`/api/projects/${id}/launch`, { method: 'POST' })
      const data = await res.json()
      if (data.error) showToast(data.error, 'error')
      else if (data.already) showToast('Already running', 'success')
      else showToast('Starting…', 'success')
      fetchProjects()
    } catch {
      showToast('Could not start the project: the dashboard server is not answering', 'error')
    }
  }

  const handleStop = async (id: string) => {
    try {
      await fetch(`/api/projects/${id}/stop`, { method: 'POST' })
      showToast('Project stopped', 'success')
      if (activeLog === id) setActiveLog(null)
      fetchProjects()
    } catch {
      showToast('Failed to stop project', 'error')
    }
  }

  const handleClaude = async (id: string, name: string) => {
    try {
      const res = await fetch(`/api/projects/${id}/claude`, { method: 'POST' })
      const data = await res.json()
      if (data.error) showToast(data.error, 'error')
      else showToast(`Opening ${assistant.name} for ${name}...`, 'success')
      fetchTerminals()
    } catch {
      showToast(`Failed to open ${assistant.name}`, 'error')
    }
  }

  const handleVSCode = async (id: string, name: string) => {
    try {
      const res = await fetch(`/api/projects/${id}/vscode`, { method: 'POST' })
      const data = await res.json()
      if (data.error) showToast(data.error, 'error')
      else showToast(`Opening ${name} in VS Code...`, 'success')
    } catch {
      showToast('Failed to open VS Code', 'error')
    }
  }

  const handleLauncherClaude = async () => {
    try {
      const res = await fetch('/api/launcher/claude', { method: 'POST' })
      const data = await res.json()
      if (data.error) showToast(data.error, 'error')
      else showToast(`Opening ${assistant.name} for the dashboard...`, 'success')
      fetchTerminals()
    } catch {
      showToast(`Failed to open ${assistant.name}`, 'error')
    }
  }

  const handleDeploy = async (id: string, name: string) => {
    try {
      const res = await fetch(`/api/projects/${id}/deploy`, { method: 'POST' })
      const data = await res.json()
      if (data.error) showToast(data.error, 'error')
      else showToast(`Deploying ${name}...`, 'success')
      fetchTerminals()
    } catch {
      showToast('Failed to start deploy', 'error')
    }
  }

  const handleArchive = async (id: string, name: string, archived: boolean) => {
    try {
      const res = await fetch(`/api/projects/${id}/archive`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ archived }),
      })
      const data = await res.json()
      if (data.error) showToast(data.error, 'error')
      else showToast(archived ? `${name} archived` : `${name} restored`, 'success')
      fetchProjects()
    } catch {
      showToast('Failed to update project', 'error')
    }
  }

  const handleView = (url: string) => {
    window.open(url, '_blank')
  }

  const handleToggleLogs = (id: string) => {
    setActiveLog(prev => prev === id ? null : id)
  }

  // Archived projects live in their own view; everything else only sees the active ones
  const activeProjects = projects.filter(p => !p.archived)
  const archivedCount = projects.length - activeProjects.length
  const viewingArchived = showArchived && archivedCount > 0

  // The filter shows the categories actually in use, and disappears when there is only one
  const shownList = viewingArchived ? projects.filter(p => p.archived) : activeProjects
  const categories = [...new Set(shownList.map(p => p.category).filter(Boolean))].sort()
  const activeCategory = categories.includes(category) ? category : 'All'
  // A tab whose extra was switched off falls back to the project list
  const view: DashboardView = (dashboardView === 'ceo' && !settings.extras.reports) || (dashboardView === 'social' && !settings.extras.social) ? 'projects' : dashboardView
  const searching = search.trim() !== '' || activeCategory !== 'All'

  const filtered = (viewingArchived ? projects.filter(p => p.archived) : activeProjects).filter(p => {
    const matchCat = activeCategory === 'All' || p.category === activeCategory
    const matchSearch = search.trim() === '' ||
      p.name.toLowerCase().includes(search.toLowerCase()) ||
      p.description.toLowerCase().includes(search.toLowerCase()) ||
      p.stack.some(s => s.toLowerCase().includes(search.toLowerCase()))
    return matchCat && matchSearch
  })

  // Fall back to the newest terminal when the selected one has been closed
  const shownTerminal = terminals.find(t => t.id === activeTerminal) ?? terminals[terminals.length - 1]

  const liveProjects = filtered.filter(p => p.running)
  const stoppedProjects = filtered.filter(p => !p.running)
  const runningCount = activeProjects.filter(p => p.running).length

  return (
    <div className="min-h-screen bg-[#020617]">
      {/* ── Header ── */}
      {/* Top gradient bar */}
      <div className="h-0.5 w-full bg-gradient-to-r from-sky-600 via-blue-500 to-violet-600" />

      <header className="sticky top-0 z-50 border-b border-slate-800/80 bg-[#020617]/90 backdrop-blur-md">
        <div className="max-w-[1600px] mx-auto px-6 py-4 flex items-center gap-4">
          <div className="flex items-center gap-3">
            {/* Logo mark */}
            <div className="w-9 h-9 rounded-lg bg-gradient-to-br from-sky-500 to-blue-600 flex items-center justify-center font-bold text-white text-sm shadow-lg shadow-sky-500/20">
              S
            </div>
            <div>
              <h1 className="text-lg font-bold text-white leading-none">StreamlineCY</h1>
              <p className="text-xs text-sky-400/80 mt-0.5 font-medium tracking-wide uppercase">Dev Dashboard</p>
            </div>
          </div>

          {/* Stats */}
          <div className="flex items-center gap-4 ml-4">
            <div className="flex items-center gap-1.5 text-xs text-slate-400">
              <span className="w-2 h-2 rounded-full bg-slate-600"></span>
              {activeProjects.length} projects
            </div>
            {runningCount > 0 && (
              <div className="flex items-center gap-1.5 text-xs text-emerald-400">
                <span className="w-2 h-2 rounded-full bg-emerald-400 status-running"></span>
                {runningCount} running
              </div>
            )}
          </div>

          {/* New Project + Create Agent + Edit Dashboard */}
          <div className="ml-auto flex items-center gap-2">
            <button
              onClick={() => setShowNewProject(true)}
              className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium transition-all border border-emerald-800/50 bg-emerald-950/40 hover:bg-emerald-900/40 text-emerald-400 hover:text-emerald-300"
              title="Create a brand-new project folder"
            >
              + New Project
            </button>
            <button
              onClick={() => setShowAddExisting(true)}
              className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium transition-all border border-slate-700/60 bg-slate-800/40 hover:bg-slate-700/40 text-slate-300 hover:text-white"
              title="Add project folders you already have on this computer"
            >
              📂 Add Existing
            </button>
            <button
              onClick={() => setShowSettings(true)}
              className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium transition-all border border-slate-700/60 bg-slate-800/40 hover:bg-slate-700/40 text-slate-300 hover:text-white"
              title="Assistants, API keys, folders and extras"
            >
              ⚙ Settings
            </button>
          </div>

          {/* Search */}
          <div className="relative">
            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500 text-sm">🔍</span>
            <input
              type="text"
              placeholder="Search projects, stack..."
              value={search}
              onChange={e => setSearch(e.target.value)}
              className="bg-slate-800/60 border border-slate-700/60 rounded-lg pl-9 pr-4 py-2 text-sm text-slate-200 placeholder-slate-500 focus:outline-none focus:border-slate-500 w-64"
            />
          </div>
        </div>

        {/* View toggle + Category filter */}
        <div className="max-w-[1600px] mx-auto px-6 pb-3 flex items-center gap-3">
          {/* View toggle */}
          <div className="flex gap-1 border border-slate-700/60 rounded-lg p-0.5 flex-shrink-0">
            <button
              onClick={() => setDashboardView('projects')}
              className={`px-3 py-1.5 rounded-md text-xs font-medium transition-all ${
                view === 'projects' ? 'bg-slate-700 text-white' : 'text-slate-500 hover:text-slate-300'
              }`}
            >
              🚀 Projects
            </button>
            <button
              onClick={() => setDashboardView('agents')}
              className={`px-3 py-1.5 rounded-md text-xs font-medium transition-all ${
                view === 'agents' ? 'bg-slate-700 text-white' : 'text-slate-500 hover:text-slate-300'
              }`}
            >
              🤖 Agents
            </button>
            <button
              onClick={() => setDashboardView('tracker')}
              className={`px-3 py-1.5 rounded-md text-xs font-medium transition-all ${
                view === 'tracker' ? 'bg-teal-900/60 text-teal-300' : 'text-slate-500 hover:text-slate-300'
              }`}
            >
              🗺️ Features &amp; Issues
            </button>
            {settings.extras.reports && (
              <button
                onClick={() => setDashboardView('ceo')}
                className={`px-3 py-1.5 rounded-md text-xs font-medium transition-all ${
                  view === 'ceo' ? 'bg-amber-900/60 text-amber-300' : 'text-slate-500 hover:text-slate-300'
                }`}
              >
                📊 Daily Reports
              </button>
            )}
            {settings.extras.social && (
              <button
                onClick={() => setDashboardView('social')}
                className={`px-3 py-1.5 rounded-md text-xs font-medium transition-all ${
                  view === 'social' ? 'bg-pink-900/60 text-pink-300' : 'text-slate-500 hover:text-slate-300'
                }`}
              >
                📱 Social Queue
              </button>
            )}
          </div>

          {/* Category filter — only shown in projects view */}
          {view === 'projects' && categories.length > 1 && (
            <div className="flex gap-1">
              {['All', ...categories].map(cat => (
                <button
                  key={cat}
                  onClick={() => setCategory(cat)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
                    activeCategory === cat
                      ? 'bg-slate-700 text-white'
                      : 'text-slate-500 hover:text-slate-300 hover:bg-slate-800/60'
                  }`}
                >
                  {categoryIcon(cat)} {cat}
                  {cat !== 'All' && (
                    <span className="ml-1 text-slate-600">
                      {shownList.filter(p => p.category === cat).length}
                    </span>
                  )}
                </button>
              ))}
            </div>
          )}

          {/* Archived toggle — only shown in projects view, once something is archived */}
          {view === 'projects' && archivedCount > 0 && (
            <button
              onClick={() => setShowArchived(v => !v)}
              className={`ml-auto px-3 py-1.5 rounded-lg text-xs font-medium transition-all flex-shrink-0 ${
                viewingArchived ? 'bg-slate-700 text-white' : 'text-slate-500 hover:text-slate-300 hover:bg-slate-800/60'
              }`}
              title={viewingArchived ? 'Back to active projects' : 'Show archived projects'}
            >
              📦 Archived <span className="ml-1 text-slate-600">{archivedCount}</span>
            </button>
          )}
        </div>
      </header>

      {/* ── Main Content ── */}
      <main className="max-w-[1600px] mx-auto px-6 py-6">

        {serverDown && !loading && (
          <div className="mb-4 rounded-lg border border-red-800/60 bg-red-950/40 px-4 py-3 text-sm text-red-200">
            The dashboard server is not answering, so nothing on this page will work right now. Start it again
            (double-click <span className="font-mono">launch.bat</span>, or run <span className="font-mono">npm start</span> in the dashboard folder). This page reconnects by itself.
          </div>
        )}

        {/* CEO view */}
        {view === 'ceo' && (
          <CEOPanel onToast={showToast} />
        )}

        {/* Social Queue view */}
        {view === 'social' && (
          <SocialQueuePanel
            onToast={showToast}
            projects={projects.map(p => ({ id: p.id, name: p.name, emoji: p.emoji }))}
          />
        )}

        {/* Features & Issues view */}
        {view === 'tracker' && (
          <TrackerPanel
            onToast={showToast}
            projects={activeProjects.map(p => ({ id: p.id, name: p.name, emoji: p.emoji }))}
          />
        )}

        {/* Agent Library view */}
        {view === 'agents' && (
          <AgentLibrary onToast={showToast} onCreateAgent={() => setShowCreateAgent(true)} />
        )}

        {/* Projects view */}
        {view === 'projects' && (loading ? (
          <div className="flex items-center justify-center h-64 text-slate-500">
            <div className="text-center">
              <div className="text-3xl mb-3 animate-pulse">🚀</div>
              <p className="text-sm">Loading your projects…</p>
            </div>
          </div>
        ) : serverDown && projects.length === 0 ? null : projects.length === 0 ? (
          <div className="max-w-2xl mx-auto mt-10 text-center">
            <div className="text-4xl mb-4">👋</div>
            <h2 className="text-2xl font-bold text-white">Welcome. Let’s add your first project.</h2>
            <p className="text-sm text-slate-400 mt-2">
              Each project gets a card here. From its card you can start it, open it in your browser, and put {assistant.name} to work on it.
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mt-8 text-left">
              <button onClick={() => setShowAddExisting(true)} className="rounded-xl border border-sky-700/60 bg-sky-950/30 hover:bg-sky-900/40 p-5 transition-all">
                <div className="text-2xl mb-2">📂</div>
                <div className="text-base font-semibold text-white">Add a folder you already have</div>
                <p className="text-xs text-slate-400 mt-1">The dashboard finds your project folders and works out how to start them. Nothing inside them is changed.</p>
              </button>
              <button onClick={() => setShowNewProject(true)} className="rounded-xl border border-emerald-700/60 bg-emerald-950/30 hover:bg-emerald-900/40 p-5 transition-all">
                <div className="text-2xl mb-2">✨</div>
                <div className="text-base font-semibold text-white">Start a new project</div>
                <p className="text-xs text-slate-400 mt-1">Creates a new folder and opens {assistant.name} in it, ready for you to describe what to build.</p>
              </button>
            </div>
          </div>
        ) : filtered.length === 0 ? (
          <div className="flex items-center justify-center h-64 text-slate-500">
            <div className="text-center">
              <div className="text-3xl mb-3">🔍</div>
              <p className="text-sm">{searching ? 'No project matches your search.' : 'Nothing here.'}</p>
              {searching && (
                <button onClick={() => { setSearch(''); setCategory('All') }} className="text-xs text-sky-400 hover:text-sky-300 mt-2">Show all projects</button>
              )}
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-8">

            {/* ── LIVE SECTION ── */}
            {liveProjects.length > 0 && (
              <div>
                <div className="flex items-center gap-3 mb-4">
                  <div className="flex items-center gap-2">
                    <span className="w-2 h-2 rounded-full bg-emerald-400 status-running"></span>
                    <span className="text-sm font-semibold text-emerald-400 uppercase tracking-widest">
                      Live
                    </span>
                    <span className="text-xs text-emerald-600 font-medium">
                      {liveProjects.length} running
                    </span>
                  </div>
                  <div className="flex-1 h-px bg-gradient-to-r from-emerald-800/60 to-transparent" />
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4 gap-4">
                  {liveProjects.map(project => (
                    <ProjectCard
                      key={project.id}
                      project={project}
                      onLaunch={handleLaunch}
                      onStop={handleStop}
                      onClaude={handleClaude}
                      onBuild={setBuildProjectId}
                      onVSCode={handleVSCode}
                      onDeploy={handleDeploy}
                      onView={handleView}
                      onToggleLogs={handleToggleLogs}
                      onArchive={handleArchive}
                      showingLogs={activeLog === project.id}
                      onClick={() => setHqProjectId(project.id)}
                    />
                  ))}
                </div>
              </div>
            )}

            {/* ── STOPPED SECTION ── */}
            {stoppedProjects.length > 0 && (
              <div>
                {liveProjects.length > 0 && (
                  <div className="flex items-center gap-3 mb-4">
                    <div className="flex items-center gap-2">
                      <span className="w-2 h-2 rounded-full bg-slate-600"></span>
                      <span className="text-sm font-semibold text-slate-500 uppercase tracking-widest">
                        Stopped
                      </span>
                      <span className="text-xs text-slate-600 font-medium">
                        {stoppedProjects.length} projects
                      </span>
                    </div>
                    <div className="flex-1 h-px bg-slate-800" />
                  </div>
                )}
                <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4 gap-4">
                  {stoppedProjects.map(project => (
                    <ProjectCard
                      key={project.id}
                      project={project}
                      onLaunch={handleLaunch}
                      onStop={handleStop}
                      onClaude={handleClaude}
                      onBuild={setBuildProjectId}
                      onVSCode={handleVSCode}
                      onDeploy={handleDeploy}
                      onView={handleView}
                      onToggleLogs={handleToggleLogs}
                      onArchive={handleArchive}
                      showingLogs={activeLog === project.id}
                      onClick={() => setHqProjectId(project.id)}
                    />
                  ))}
                </div>
              </div>
            )}

          </div>
        ))}

        {/* ── Log Panel ── */}
        {activeLog && (
          <div className="fixed bottom-0 left-0 right-0 h-56 bg-slate-950 border-t border-slate-700/60 z-40 flex flex-col">
            <div className="flex items-center justify-between px-4 py-2 border-b border-slate-800">
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold text-slate-300">
                  {projects.find(p => p.id === activeLog)?.emoji}{' '}
                  {projects.find(p => p.id === activeLog)?.name}: what it printed while running
                </span>
                <span className="text-xs text-slate-600">live</span>
              </div>
              <button
                onClick={() => setActiveLog(null)}
                className="text-slate-500 hover:text-slate-300 text-lg leading-none px-1"
              >
                ×
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-3">
              {logs.length === 0 ? (
                <p className="log-text text-slate-600">No output yet...</p>
              ) : (
                logs.map((line, i) => (
                  <div
                    key={i}
                    className={`log-text whitespace-pre-wrap ${
                      line.toLowerCase().includes('error') ? 'text-red-400' :
                      line.toLowerCase().includes('warn') ? 'text-yellow-400' :
                      line.includes('localhost') ? 'text-emerald-400' :
                      'text-slate-400'
                    }`}
                  >
                    {line}
                  </div>
                ))
              )}
            </div>
          </div>
        )}
      </main>

      {/* ── Modals ── */}
      {showSettings && (
        <SettingsPanel
          onClose={() => setShowSettings(false)}
          onOpenSetup={() => { setShowSettings(false); setShowSetup(true) }}
          onEditDashboard={handleLauncherClaude}
          onToast={showToast}
        />
      )}
      {showSetup && <SetupWizard onClose={() => { setShowSetup(false); refreshAssistant(); refreshSettings(); fetchProjects() }} onToast={showToast} />}
      {showAddExisting && (
        <AddProjectsModal
          onClose={() => setShowAddExisting(false)}
          onAdded={count => {
            fetchProjects()
            showToast(count === 0 ? 'Nothing new to add' : `Added ${count} project${count === 1 ? '' : 's'}`, 'success')
          }}
        />
      )}
      {showNewProject && (
        <NewProjectModal
          onClose={() => setShowNewProject(false)}
          onSuccess={() => {
            fetchProjects()
            showToast(`Project created — ${assistant.name} is opening...`, 'success')
          }}
          projects={projects}
        />
      )}
      {showCreateAgent && (
        <CreateAgentModal
          onClose={() => setShowCreateAgent(false)}
          onSuccess={() => {
            fetchProjects()
            showToast(`Agent brief created — ${assistant.name} is opening...`, 'success')
          }}
          projects={projects}
        />
      )}

      {/* ── Project HQ ── */}
      {hqProjectId && (() => {
        const hqProject = projects.find(p => p.id === hqProjectId)
        if (!hqProject) return null
        return (
          <ProjectHQ
            project={hqProject}
            onClose={() => setHqProjectId(null)}
            onProjectUpdated={() => {
              fetchProjects()
              showToast('Project updated', 'success')
            }}
            onRemoved={(name) => {
              setHqProjectId(null)
              fetchProjects()
              showToast(`${name} removed from the dashboard`, 'success')
            }}
            onLaunch={handleLaunch}
            onStop={handleStop}
            onClaude={handleClaude}
            onBuild={(id) => { setHqProjectId(null); setBuildProjectId(id) }}
            onVSCode={handleVSCode}
            onDeploy={handleDeploy}
            onView={handleView}
          />
        )
      })()}

      {/* ── Build view: chat beside a live preview ── */}
      {buildProjectId && (() => {
        const buildProject = projects.find(p => p.id === buildProjectId)
        if (!buildProject) return null
        return (
          <BuildView
            project={buildProject}
            onClose={() => setBuildProjectId(null)}
            onLaunch={handleLaunch}
            onStop={handleStop}
            onTerminal={handleClaude}
            onOpenProjectPage={(id) => { setBuildProjectId(null); setHqProjectId(id) }}
            onToast={showToast}
          />
        )
      })()}

      {/* ── Terminals ── */}
      {terminalOpen && shownTerminal && (
        <TerminalDock
          terminals={terminals}
          activeId={shownTerminal.id}
          onSelect={setActiveTerminal}
          onMinimize={() => setTerminalOpen(false)}
          onChanged={fetchTerminals}
          onToast={showToast}
        />
      )}
      {!terminalOpen && terminals.length > 0 && (
        <button
          onClick={() => setTerminalOpen(true)}
          className="fixed bottom-4 left-4 z-[250] flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-medium border border-violet-800/50 bg-slate-900 hover:bg-slate-800 text-violet-300 shadow-lg"
          title="Show terminals"
        >
          <span className="w-2 h-2 rounded-full bg-emerald-400"></span>
          Terminals ({terminals.length})
        </button>
      )}

      {/* ── Toast Notifications ── */}
      <div className="fixed top-28 right-4 z-[310] flex flex-col gap-2">
        {toasts.map(t => (
          <div
            key={t.id}
            className={`px-4 py-2.5 rounded-lg text-sm font-medium shadow-lg transition-all animate-in slide-in-from-right-4 ${
              t.type === 'success'
                ? 'bg-slate-800 border border-slate-700 text-slate-200'
                : 'bg-red-900/80 border border-red-700 text-red-200'
            }`}
          >
            {t.msg}
          </div>
        ))}
      </div>
    </div>
  )
}
