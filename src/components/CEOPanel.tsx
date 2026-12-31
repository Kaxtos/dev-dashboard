import { useState, useEffect, useCallback } from 'react'

interface CeoTask {
  id: string
  reportId: string
  agentId: string
  agentName: string
  projectId: string
  projectName: string
  instruction: string
  deliverable: string
  priority: 'high' | 'medium' | 'low'
  dueBy: string
  status: 'proposed' | 'pending' | 'in-progress' | 'done' | 'error' | 'cancelled'
  createdAt: string
  completedAt?: string
  meetingType: 'morning' | 'afternoon' | 'meeting'
  notes?: string
  // Tasks created from meeting minutes
  source?: 'meeting'
  meetingName?: string
  minutesFile?: string
  ownerText?: string
  outputFile?: string | null
  error?: string | null
}

interface ProjectStatus {
  id: string
  name: string
  status: 'green' | 'yellow' | 'red'
  statusNote: string
  revenueTrack: 'on-track' | 'at-risk' | 'not-started'
  securityScore: number
  growthScore: number
}

interface CeoReport {
  id: string
  type: 'morning' | 'afternoon'
  date: string
  time: string
  createdAt: string
  healthScore: number | null
  summary: string
  projects: ProjectStatus[]
  risks: string[]
  growthDirectives: string[]
  revenueActions: string[]
  markdown: string
}

interface CeoSchedule {
  morningDone: boolean
  afternoonDone: boolean
  lastReport: CeoReport | null
  schedule: { morning: string; afternoon: string }
}

const PRIORITY_COLORS: Record<string, string> = {
  high: 'text-red-400 border-red-800/50 bg-red-950/30',
  medium: 'text-amber-400 border-amber-800/50 bg-amber-950/30',
  low: 'text-slate-400 border-slate-700/50 bg-slate-800/30',
}

const STATUS_COLORS: Record<string, string> = {
  green: 'text-emerald-400',
  yellow: 'text-amber-400',
  red: 'text-red-400',
}

const STATUS_DOT: Record<string, string> = {
  green: 'bg-emerald-400',
  yellow: 'bg-amber-400',
  red: 'bg-red-400',
}

const TASK_STATUS_STYLES: Record<string, string> = {
  proposed: 'text-amber-400 bg-amber-950/30 border-amber-800/50',
  pending: 'text-slate-400 bg-slate-800/60 border-slate-700/50',
  'in-progress': 'text-sky-400 bg-sky-950/40 border-sky-800/50',
  done: 'text-emerald-400 bg-emerald-950/30 border-emerald-800/50',
  error: 'text-red-400 bg-red-950/30 border-red-800/50',
  cancelled: 'text-slate-600 bg-slate-900/30 border-slate-800/30',
}

const AGENT_EMOJIS: Record<string, string> = {
  'ceo': '👔',
  'industry-researcher': '🔭',
  'blog-writer': '✍️',
  'social-media-manager': '📱',
  'ad-copy-writer': '📢',
  'email-campaign-writer': '📧',
  'seo-strategist': '📈',
  'image-prompt-engineer': '🎨',
  'video-script-writer': '🎬',
  'presentation-builder': '🖼️',
  'brand-voice-keeper': '🎯',
  'code-reviewer': '🔍',
  'docs-writer': '📄',
  'test-architect': '🧪',
  'bug-detective': '🐛',
  'proposal-writer': '📋',
  'meeting-analyst': '🎙️',
  'competitive-intel': '🕵️',
  'product-manager': '🗺️',
}

interface CEOPanelProps {
  onToast: (msg: string, type?: 'success' | 'error') => void
}

export default function CEOPanel({ onToast }: CEOPanelProps) {
  const [schedule, setSchedule] = useState<CeoSchedule | null>(null)
  const [reports, setReports] = useState<CeoReport[]>([])
  const [tasks, setTasks] = useState<CeoTask[]>([])
  const [activeTab, setActiveTab] = useState<'briefing' | 'tasks' | 'reports'>('briefing')
  const [expandedReport, setExpandedReport] = useState<string | null>(null)
  const [running, setRunning] = useState(false)
  const [taskFilter, setTaskFilter] = useState<'all' | 'proposed' | 'pending' | 'in-progress' | 'done' | 'error'>('all')

  const fetchAll = useCallback(async () => {
    try {
      const [schedRes, reportsRes, tasksRes] = await Promise.all([
        fetch('/api/ceo/schedule'),
        fetch('/api/ceo/reports?limit=10'),
        fetch('/api/ceo/tasks'),
      ])
      if (schedRes.ok) setSchedule(await schedRes.json())
      if (reportsRes.ok) {
        const data = await reportsRes.json()
        setReports(data.reports || [])
      }
      if (tasksRes.ok) setTasks(await tasksRes.json())
    } catch { /* ignore */ }
  }, [])

  useEffect(() => {
    fetchAll()
    const iv = setInterval(fetchAll, 10000)
    return () => clearInterval(iv)
  }, [fetchAll])

  const runMeeting = async (type: 'morning' | 'afternoon') => {
    setRunning(true)
    onToast(`Writing the ${type} report. This takes a minute or two…`, 'success')
    try {
      const res = await fetch('/api/ceo/run-meeting', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type }),
      })
      const data = await res.json()
      if (!res.ok || !data.ok) {
        onToast(data.error || 'Meeting failed', 'error')
      } else {
        onToast(`The ${type} report is ready`, 'success')
        setActiveTab('briefing')
        fetchAll()
      }
    } catch {
      onToast('Failed to reach server', 'error')
    } finally {
      setRunning(false)
    }
  }

  const updateTask = async (taskId: string, status: CeoTask['status']) => {
    try {
      const res = await fetch(`/api/ceo/tasks/${taskId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status }),
      })
      if (res.ok) {
        setTasks(prev => prev.map(t => t.id === taskId ? { ...t, status } : t))
        if (status === 'done') onToast('Task marked done', 'success')
      }
    } catch { /* ignore */ }
  }

  const latestReport = reports[0] || null
  const todayMorning = reports.find(r => r.type === 'morning' && r.date === new Date().toISOString().slice(0, 10))
  const todayAfternoon = reports.find(r => r.type === 'afternoon' && r.date === new Date().toISOString().slice(0, 10))

  const pendingCount = tasks.filter(t => t.status === 'pending').length
  const inProgressCount = tasks.filter(t => t.status === 'in-progress').length
  const filteredTasks = taskFilter === 'all'
    ? tasks.filter(t => t.status !== 'cancelled')
    : tasks.filter(t => t.status === taskFilter)

  const healthScore = latestReport?.healthScore ?? null
  const healthColor = healthScore === null ? 'text-slate-500'
    : healthScore >= 8 ? 'text-emerald-400'
    : healthScore >= 6 ? 'text-amber-400'
    : 'text-red-400'

  return (
    <div className="space-y-6">

      {/* ── CEO Header ── */}
      <div className="bg-gradient-to-br from-amber-950/40 to-slate-900/80 border border-amber-800/30 rounded-2xl p-6">
        <div className="flex items-start justify-between gap-6">
          <div className="flex items-center gap-4">
            <div className="w-14 h-14 rounded-xl bg-gradient-to-br from-amber-500 to-orange-600 flex items-center justify-center text-2xl shadow-lg shadow-amber-500/20 flex-shrink-0">
              👔
            </div>
            <div>
              <h2 className="text-xl font-bold text-white">Daily reports</h2>
              <p className="text-sm text-amber-400/80 mt-0.5">An AI manager reviews all your projects and suggests what to do next</p>
              {latestReport && (
                <p className="text-xs text-slate-500 mt-1">
                  Last report: {latestReport.type === 'morning' ? 'Morning' : 'Afternoon'} · {latestReport.date} {latestReport.time}
                </p>
              )}
            </div>
          </div>

          {/* Health score */}
          <div className="text-right flex-shrink-0">
            <div className={`text-4xl font-black ${healthColor}`}>
              {healthScore !== null ? `${healthScore}/10` : '—'}
            </div>
            <div className="text-xs text-slate-500 mt-1">Overall health</div>
          </div>
        </div>

        {/* Summary */}
        {latestReport?.summary && (
          <p className="mt-4 text-sm text-slate-300 border-t border-amber-800/20 pt-4 leading-relaxed">
            {latestReport.summary}
          </p>
        )}

        {/* Meeting schedule + trigger buttons */}
        <div className="mt-5 flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2 text-xs text-slate-500">
            <span>Scheduled:</span>
            <span className={`px-2 py-0.5 rounded border text-xs ${schedule?.morningDone ? 'border-emerald-800/50 bg-emerald-950/30 text-emerald-400' : 'border-slate-700/50 bg-slate-800/30 text-slate-500'}`}>
              {schedule?.morningDone ? '✓' : '○'} 09:00 Morning
            </span>
            <span className={`px-2 py-0.5 rounded border text-xs ${schedule?.afternoonDone ? 'border-emerald-800/50 bg-emerald-950/30 text-emerald-400' : 'border-slate-700/50 bg-slate-800/30 text-slate-500'}`}>
              {schedule?.afternoonDone ? '✓' : '○'} 14:00 Afternoon
            </span>
          </div>

          <div className="ml-auto flex gap-2">
            <button
              onClick={() => runMeeting('morning')}
              disabled={running}
              className="px-4 py-2 rounded-lg text-xs font-semibold border border-sky-800/50 bg-sky-950/40 hover:bg-sky-900/40 text-sky-300 disabled:opacity-40 transition-all"
            >
              {running ? 'Writing…' : '☀️ Write morning report now'}
            </button>
            <button
              onClick={() => runMeeting('afternoon')}
              disabled={running}
              className="px-4 py-2 rounded-lg text-xs font-semibold border border-violet-800/50 bg-violet-950/40 hover:bg-violet-900/40 text-violet-300 disabled:opacity-40 transition-all"
            >
              {running ? 'Writing…' : '🌆 Write afternoon report now'}
            </button>
          </div>
        </div>
      </div>

      {/* ── Stats Row ── */}
      <div className="grid grid-cols-4 gap-4">
        {[
          { label: 'Pending Tasks', value: pendingCount, color: 'text-amber-400', sub: 'suggested in reports' },
          { label: 'In Progress', value: inProgressCount, color: 'text-sky-400', sub: 'being worked on' },
          { label: 'Done Today', value: tasks.filter(t => t.status === 'done' && t.completedAt?.slice(0, 10) === new Date().toISOString().slice(0, 10)).length, color: 'text-emerald-400', sub: 'completed' },
          { label: 'Reports', value: reports.length, color: 'text-violet-400', sub: 'total generated' },
        ].map(s => (
          <div key={s.label} className="bg-slate-900/60 border border-slate-800/60 rounded-xl p-4">
            <div className={`text-2xl font-black ${s.color}`}>{s.value}</div>
            <div className="text-xs text-white font-medium mt-1">{s.label}</div>
            <div className="text-xs text-slate-600 mt-0.5">{s.sub}</div>
          </div>
        ))}
      </div>

      {/* ── Tabs ── */}
      <div className="flex gap-1 border border-slate-700/60 rounded-lg p-0.5 w-fit">
        {([
          { key: 'briefing', label: '📋 Latest Report' },
          { key: 'tasks', label: `📌 Task Board ${pendingCount > 0 ? `(${pendingCount})` : ''}` },
          { key: 'reports', label: '📊 Report History' },
        ] as const).map(tab => (
          <button
            key={tab.key}
            onClick={() => setActiveTab(tab.key)}
            className={`px-4 py-2 rounded-md text-xs font-medium transition-all ${
              activeTab === tab.key ? 'bg-slate-700 text-white' : 'text-slate-500 hover:text-slate-300'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* ── BRIEFING TAB ── */}
      {activeTab === 'briefing' && (
        <div className="space-y-5">
          {!latestReport ? (
            <div className="bg-slate-900/60 border border-slate-800/60 rounded-xl p-12 text-center">
              <div className="text-4xl mb-3">👔</div>
              <p className="text-slate-400 text-sm">No report yet. Press one of the buttons above to write the first one.</p>
              <p className="text-slate-600 text-xs mt-1">Reports are also written by themselves at 09:00 and 14:00 while the dashboard is running.</p>
            </div>
          ) : (
            <>
              {/* Today's meetings */}
              <div className="grid grid-cols-2 gap-4">
                {[todayMorning, todayAfternoon].map((r, i) => r ? (
                  <div key={r.id} className="bg-slate-900/60 border border-slate-800/60 rounded-xl p-4">
                    <div className="flex items-center gap-2 mb-3">
                      <span className="text-lg">{i === 0 ? '☀️' : '🌆'}</span>
                      <span className="text-sm font-semibold text-white">{i === 0 ? 'Morning Stand-Up' : 'Afternoon Review'}</span>
                      <span className="text-xs text-slate-500 ml-auto">{r.time}</span>
                    </div>
                    <p className="text-xs text-slate-400 leading-relaxed">{r.summary || 'No summary available.'}</p>
                  </div>
                ) : (
                  <div key={i} className="bg-slate-900/30 border border-slate-800/30 rounded-xl p-4 flex items-center justify-center">
                    <p className="text-xs text-slate-600">{i === 0 ? 'Morning meeting not run yet' : 'Afternoon review not run yet'}</p>
                  </div>
                ))}
              </div>

              {/* Project KPI grid */}
              {latestReport.projects.length > 0 && (
                <div>
                  <h3 className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-3">Project Status</h3>
                  <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
                    {latestReport.projects.map(p => (
                      <div key={p.id} className="bg-slate-900/60 border border-slate-800/60 rounded-xl p-4">
                        <div className="flex items-center gap-2 mb-2">
                          <span className={`w-2 h-2 rounded-full flex-shrink-0 ${STATUS_DOT[p.status] || 'bg-slate-500'}`} />
                          <span className="text-sm font-semibold text-white truncate">{p.name}</span>
                          <span className={`ml-auto text-xs font-semibold ${STATUS_COLORS[p.status] || 'text-slate-400'}`}>
                            {p.status.toUpperCase()}
                          </span>
                        </div>
                        <p className="text-xs text-slate-500 mb-3">{p.statusNote}</p>
                        <div className="grid grid-cols-3 gap-2 text-center">
                          <div>
                            <div className={`text-sm font-bold ${p.revenueTrack === 'on-track' ? 'text-emerald-400' : p.revenueTrack === 'at-risk' ? 'text-amber-400' : 'text-red-400'}`}>
                              {p.revenueTrack === 'on-track' ? '✓' : p.revenueTrack === 'at-risk' ? '!' : '✗'}
                            </div>
                            <div className="text-[10px] text-slate-600 mt-0.5">Revenue</div>
                          </div>
                          <div>
                            <div className={`text-sm font-bold ${p.securityScore >= 8 ? 'text-emerald-400' : p.securityScore >= 5 ? 'text-amber-400' : 'text-red-400'}`}>
                              {p.securityScore}/10
                            </div>
                            <div className="text-[10px] text-slate-600 mt-0.5">Security</div>
                          </div>
                          <div>
                            <div className={`text-sm font-bold ${p.growthScore >= 7 ? 'text-emerald-400' : p.growthScore >= 4 ? 'text-amber-400' : 'text-red-400'}`}>
                              {p.growthScore}/10
                            </div>
                            <div className="text-[10px] text-slate-600 mt-0.5">Growth</div>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Risks / Growth / Revenue */}
              <div className="grid grid-cols-3 gap-4">
                {[
                  { title: '🔴 Risks', items: latestReport.risks, color: 'border-red-800/30 bg-red-950/20' },
                  { title: '🚀 Growth Directives', items: latestReport.growthDirectives, color: 'border-emerald-800/30 bg-emerald-950/20' },
                  { title: '💰 Revenue Actions', items: latestReport.revenueActions, color: 'border-amber-800/30 bg-amber-950/20' },
                ].map(section => (
                  <div key={section.title} className={`border rounded-xl p-4 ${section.color}`}>
                    <h4 className="text-xs font-semibold text-white mb-3">{section.title}</h4>
                    {section.items.length === 0 ? (
                      <p className="text-xs text-slate-600">None flagged</p>
                    ) : (
                      <ul className="space-y-1.5">
                        {section.items.map((item, i) => (
                          <li key={i} className="text-xs text-slate-300 flex gap-2">
                            <span className="text-slate-600 flex-shrink-0">·</span>
                            <span>{item}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      )}

      {/* ── TASKS TAB ── */}
      {activeTab === 'tasks' && (
        <div className="space-y-4">
          {/* Filter */}
          <div className="flex gap-1 border border-slate-700/60 rounded-lg p-0.5 w-fit">
            {(['all', 'proposed', 'pending', 'in-progress', 'done', 'error'] as const).map(f => (
              <button
                key={f}
                onClick={() => setTaskFilter(f)}
                className={`px-3 py-1.5 rounded-md text-xs font-medium transition-all capitalize ${
                  taskFilter === f ? 'bg-slate-700 text-white' : 'text-slate-500 hover:text-slate-300'
                }`}
              >
                {f}
                <span className="ml-1.5 text-slate-600">
                  {f === 'all' ? tasks.filter(t => t.status !== 'cancelled').length : tasks.filter(t => t.status === f).length}
                </span>
              </button>
            ))}
          </div>

          {filteredTasks.length === 0 ? (
            <div className="bg-slate-900/60 border border-slate-800/60 rounded-xl p-10 text-center">
              <p className="text-slate-500 text-sm">No tasks in this category.</p>
              <p className="text-slate-600 text-xs mt-1">Write a report to get suggested tasks.</p>
            </div>
          ) : (
            <div className="space-y-2">
              {filteredTasks.map(task => (
                <div
                  key={task.id}
                  className={`bg-slate-900/60 border border-slate-800/60 rounded-xl p-4 transition-opacity ${
                    task.status === 'done' ? 'opacity-50' : ''
                  }`}
                >
                  <div className="flex items-start gap-3">
                    {/* Agent emoji */}
                    <div className="w-8 h-8 rounded-lg bg-slate-800 flex items-center justify-center text-base flex-shrink-0 mt-0.5">
                      {AGENT_EMOJIS[task.agentId] || '🤖'}
                    </div>

                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap mb-1">
                        <span className="text-sm font-semibold text-white">{task.agentName}</span>
                        <span className="text-slate-600 text-xs">→</span>
                        <span className="text-xs text-slate-400">{task.projectName}</span>
                        <span className={`text-[10px] font-semibold px-1.5 py-0.5 rounded border ${PRIORITY_COLORS[task.priority]}`}>
                          {task.priority.toUpperCase()}
                        </span>
                        <span className="text-[10px] text-slate-600 ml-auto">
                          {task.meetingType === 'morning' ? '☀️' : task.meetingType === 'meeting' ? '🗓️' : '🌆'} Due: {task.dueBy}
                        </span>
                      </div>

                      <p className="text-xs text-slate-300 leading-relaxed">{task.instruction}</p>
                      <p className="text-xs text-slate-600 mt-1">Deliverable: {task.deliverable}</p>
                      {task.source === 'meeting' && (
                        <p className="text-[10px] text-slate-600 mt-1">
                          From meeting “{task.meetingName}”{task.ownerText && task.ownerText !== task.agentName ? ` · owner in minutes: ${task.ownerText}` : ''}
                          {task.status === 'proposed' ? ' · waiting for your approval on Telegram' : ''}
                        </p>
                      )}
                      {task.outputFile && <p className="text-[10px] text-emerald-500 mt-1">📄 {task.outputFile}</p>}
                      {task.error && <p className="text-[10px] text-red-400 mt-1">⚠ {task.error}</p>}
                      {task.notes && <p className="text-[10px] text-amber-500/80 mt-1">{task.notes}</p>}
                    </div>

                    {/* Status controls */}
                    <div className="flex flex-col gap-1 flex-shrink-0">
                      <select
                        value={task.status}
                        onChange={e => updateTask(task.id, e.target.value as CeoTask['status'])}
                        className={`text-xs rounded px-2 py-1 border cursor-pointer ${TASK_STATUS_STYLES[task.status]} bg-transparent`}
                      >
                        <option value="proposed">Proposed</option>
                        <option value="pending">Pending</option>
                        <option value="in-progress">In Progress</option>
                        <option value="error">Error</option>
                        <option value="done">Done</option>
                        <option value="cancelled">Cancelled</option>
                      </select>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ── REPORTS TAB ── */}
      {activeTab === 'reports' && (
        <div className="space-y-3">
          {reports.length === 0 ? (
            <div className="bg-slate-900/60 border border-slate-800/60 rounded-xl p-10 text-center">
              <p className="text-slate-500 text-sm">No reports yet.</p>
            </div>
          ) : (
            reports.map(r => (
              <div key={r.id} className="bg-slate-900/60 border border-slate-800/60 rounded-xl overflow-hidden">
                <button
                  onClick={() => setExpandedReport(expandedReport === r.id ? null : r.id)}
                  className="w-full px-5 py-4 flex items-center gap-3 hover:bg-slate-800/30 transition-colors text-left"
                >
                  <span className="text-lg">{r.type === 'morning' ? '☀️' : '🌆'}</span>
                  <div className="flex-1">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold text-white">
                        {r.type === 'morning' ? 'Morning Stand-Up' : 'Afternoon Review'}
                      </span>
                      <span className="text-xs text-slate-500">{r.date} · {r.time}</span>
                      {r.healthScore !== null && (
                        <span className={`text-xs font-bold ml-auto ${
                          r.healthScore >= 8 ? 'text-emerald-400' : r.healthScore >= 6 ? 'text-amber-400' : 'text-red-400'
                        }`}>
                          {r.healthScore}/10
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-slate-500 mt-0.5 truncate">{r.summary}</p>
                  </div>
                  <span className="text-slate-600 text-xs">{expandedReport === r.id ? '▲' : '▼'}</span>
                </button>

                {expandedReport === r.id && r.markdown && (
                  <div className="px-5 pb-5 border-t border-slate-800/60">
                    <pre className="mt-4 text-xs text-slate-300 whitespace-pre-wrap font-mono leading-relaxed max-h-96 overflow-y-auto custom-scrollbar">
                      {r.markdown}
                    </pre>
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      )}
    </div>
  )
}
