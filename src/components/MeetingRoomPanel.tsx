import { useState, useEffect, useRef } from 'react'
import { useAssistant } from '../useAssistant'

interface AgentTemplate {
  id: string
  name: string
  emoji: string
  category: string
  color: string
  description: string
}

interface MeetingRun {
  id: string
  runAt: string
  agents: string[]
  status?: 'running' | 'done' | 'error' | 'cancelled' | 'terminal'
  jobId?: string | null
  outputFile?: string | null
  error?: string
}

interface Meeting {
  id: string
  name: string
  agentIds: string[]
  agenda?: string | null
  scheduleLabel: string
  schedule: string | null
  createdAt: string
  runs: MeetingRun[]
}

interface FileEntry {
  name: string
  ext: string
  size: number
  modified: number
  path: string
}

interface Props {
  projectId: string
  installedAgents: AgentTemplate[]
  files: FileEntry[]
  onToast: (msg: string, type?: 'success' | 'error') => void
  onRefreshFiles: () => void
}

const SCHEDULE_PRESETS = [
  { label: 'On demand only', value: null },
  { label: 'Daily at 09:00', value: '0 9 * * *' },
  { label: 'Weekly (Mon 09:00)', value: '0 9 * * 1' },
]

interface LiveMessage {
  speaker: string
  emoji: string
  content: string
}

interface LiveMeeting {
  meetingId: string
  name: string
  jobId: string
  state: 'running' | 'done' | 'error' | 'cancelled'
  messages: LiveMessage[]
  outputFile: string | null
  error?: string
}

function timeAgo(iso: string) {
  const diff = Date.now() - new Date(iso).getTime()
  const mins = Math.floor(diff / 60000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins}m ago`
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return `${hrs}h ago`
  return `${Math.floor(hrs / 24)}d ago`
}

export default function MeetingRoomPanel({ projectId, installedAgents, files, onToast, onRefreshFiles }: Props) {
  const assistant = useAssistant()
  const [meetings, setMeetings] = useState<Meeting[]>([])
  const [loading, setLoading] = useState(true)
  const [showCreate, setShowCreate] = useState(false)
  const [running, setRunning] = useState<Set<string>>(new Set())
  const [expandedRuns, setExpandedRuns] = useState<Set<string>>(new Set())

  // Create form state
  const [formName, setFormName] = useState('')
  const [formAgenda, setFormAgenda] = useState('')
  const [formAgents, setFormAgents] = useState<string[]>([])
  const [formSchedule, setFormSchedule] = useState<string | null>(null)
  const [formScheduleLabel, setFormScheduleLabel] = useState('On demand only')
  const [creating, setCreating] = useState(false)

  // File viewer state
  const [viewingFile, setViewingFile] = useState<{ name: string; content: string; ext: string } | null>(null)
  const [fileLoading, setFileLoading] = useState(false)

  // Live discussion state
  const [live, setLive] = useState<LiveMeeting | null>(null)
  const liveEndRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    liveEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [live?.messages.length])

  // Subscribe to the meeting job stream while a discussion is running
  useEffect(() => {
    if (!live || live.state !== 'running') return
    const es = new EventSource(`/api/agents/jobs/${live.jobId}/stream`)
    es.onmessage = (e) => {
      const ev = JSON.parse(e.data)
      if (ev.type === 'text' && ev.content) {
        setLive(prev => prev ? { ...prev, messages: [...prev.messages, { speaker: ev.speaker || 'Agent', emoji: ev.emoji || '🤖', content: ev.content }] } : prev)
      } else if (ev.type === 'done') {
        setLive(prev => prev ? { ...prev, state: 'done', outputFile: ev.outputFile ?? prev.outputFile } : prev)
        es.close()
        fetchMeetings()
        onRefreshFiles()
      } else if (ev.type === 'error') {
        setLive(prev => prev ? { ...prev, state: 'error', error: ev.message } : prev)
        es.close()
        fetchMeetings()
      } else if (ev.type === 'cancelled') {
        setLive(prev => prev ? { ...prev, state: 'cancelled' } : prev)
        es.close()
        fetchMeetings()
      }
    }
    es.onerror = () => { es.close() }
    return () => es.close()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live?.jobId, live?.state])

  const stopLive = async () => {
    if (!live) return
    await fetch(`/api/agents/jobs/${live.jobId}/cancel`, { method: 'POST' })
  }

  const openRunTranscript = (meeting: Meeting, run: MeetingRun) => {
    if (!run.jobId) return
    // Replays the job's events (server keeps them in memory until restart), then keeps streaming if still running
    setLive({ meetingId: meeting.id, name: meeting.name, jobId: run.jobId, state: run.status === 'running' ? 'running' : (run.status as LiveMeeting['state']) || 'done', messages: [], outputFile: run.outputFile || null })
    if (run.status !== 'running') {
      const es = new EventSource(`/api/agents/jobs/${run.jobId}/stream`)
      es.onmessage = (e) => {
        const ev = JSON.parse(e.data)
        if (ev.type === 'text' && ev.content) {
          setLive(prev => prev ? { ...prev, messages: [...prev.messages, { speaker: ev.speaker || 'Agent', emoji: ev.emoji || '🤖', content: ev.content }] } : prev)
        }
      }
      es.onerror = () => es.close()
    }
  }

  const fetchMeetings = async () => {
    try {
      const res = await fetch(`/api/projects/${projectId}/meetings`)
      const data = await res.json()
      setMeetings(data.meetings || [])
    } catch { /* ignore */ }
    setLoading(false)
  }

  useEffect(() => { fetchMeetings() }, [projectId])

  const handleCreate = async () => {
    if (!formName.trim() || formAgents.length === 0) return
    setCreating(true)
    try {
      const res = await fetch(`/api/projects/${projectId}/meetings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: formName.trim(), agenda: formAgenda.trim() || null, agentIds: formAgents, scheduleLabel: formScheduleLabel, schedule: formSchedule }),
      })
      if (res.ok) {
        await fetchMeetings()
        setShowCreate(false)
        setFormName('')
        setFormAgenda('')
        setFormAgents([])
        onToast('Meeting scheduled', 'success')
      }
    } catch { onToast('Failed to create meeting', 'error') }
    setCreating(false)
  }

  const handleDelete = async (mid: string) => {
    await fetch(`/api/projects/${projectId}/meetings/${mid}`, { method: 'DELETE' })
    await fetchMeetings()
    onToast('Meeting deleted', 'success')
  }

  const handleRun = async (meeting: Meeting) => {
    setRunning(prev => new Set([...prev, meeting.id]))
    try {
      const res = await fetch(`/api/projects/${projectId}/meetings/${meeting.id}/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      })
      if (res.ok) {
        const data = await res.json()
        await fetchMeetings()
        if (data.mode === 'autonomous' && data.jobId) {
          setLive({ meetingId: meeting.id, name: meeting.name, jobId: data.jobId, state: 'running', messages: [], outputFile: null })
          onToast(`Meeting "${meeting.name}" is in session`, 'success')
        } else {
          onRefreshFiles()
          onToast(`No API key configured — ${assistant.name} is opening to run the meeting instead`, 'success')
        }
      } else {
        onToast('Failed to run meeting', 'error')
      }
    } catch { onToast('Network error', 'error') }
    setRunning(prev => { const s = new Set(prev); s.delete(meeting.id); return s })
  }

  const viewFile = async (filename: string) => {
    setFileLoading(true)
    try {
      const res = await fetch(`/api/projects/${projectId}/files/content?path=${encodeURIComponent(filename)}`)
      if (res.ok) {
        const data = await res.json()
        setViewingFile({ name: data.name, content: data.content, ext: data.ext })
      } else {
        onToast('File not found', 'error')
      }
    } catch { onToast('Failed to load file', 'error') }
    setFileLoading(false)
  }

  const getAgentInfo = (id: string) => installedAgents.find(a => a.id === id)

  return (
    <div className="flex flex-col gap-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-base font-semibold text-white">🗓️ Meeting Room</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Agents discuss the agenda on their own, then the chair writes minutes into the project folder
          </p>
        </div>
        <button
          onClick={() => setShowCreate(true)}
          className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium border border-sky-800/50 bg-sky-950/40 hover:bg-sky-900/40 text-sky-400 transition-all"
        >
          + Schedule Meeting
        </button>
      </div>

      {/* Create form */}
      {showCreate && (
        <div className="rounded-xl border border-slate-700/60 bg-slate-800/40 p-5 flex flex-col gap-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-medium text-white">New Meeting</h3>
            <button onClick={() => setShowCreate(false)} className="text-slate-500 hover:text-white text-lg leading-none">×</button>
          </div>

          <div>
            <label className="text-xs text-slate-400 mb-1.5 block">Meeting Name</label>
            <input
              type="text"
              value={formName}
              onChange={e => setFormName(e.target.value)}
              placeholder="e.g. Daily Marketing Standup"
              className="w-full bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-sm text-slate-200 placeholder-slate-600 focus:outline-none focus:border-slate-500"
            />
          </div>

          <div>
            <label className="text-xs text-slate-400 mb-1.5 block">Agenda <span className="text-slate-600">(optional — what should they discuss?)</span></label>
            <textarea
              value={formAgenda}
              onChange={e => setFormAgenda(e.target.value)}
              rows={2}
              placeholder="e.g. Review last week's blog performance and decide the next 3 topics"
              className="w-full bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-sm text-slate-200 placeholder-slate-600 focus:outline-none focus:border-slate-500 resize-none"
            />
          </div>

          <div>
            <label className="text-xs text-slate-400 mb-1.5 block">Participants (installed agents)</label>
            {installedAgents.length === 0 ? (
              <p className="text-xs text-slate-600">No agents installed. Install agents from the Agent Library first.</p>
            ) : (
              <div className="flex flex-wrap gap-2">
                {installedAgents.map(agent => (
                  <button
                    key={agent.id}
                    onClick={() => setFormAgents(prev => prev.includes(agent.id) ? prev.filter(id => id !== agent.id) : [...prev, agent.id])}
                    className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-all border ${
                      formAgents.includes(agent.id)
                        ? 'border-sky-600 bg-sky-900/40 text-sky-300'
                        : 'border-slate-700/60 bg-slate-800/60 text-slate-400 hover:text-slate-300'
                    }`}
                  >
                    {agent.emoji} {agent.name}
                    {formAgents.includes(agent.id) && <span className="text-sky-400">✓</span>}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div>
            <label className="text-xs text-slate-400 mb-1.5 block">Schedule</label>
            <div className="flex gap-2 flex-wrap">
              {SCHEDULE_PRESETS.map(preset => (
                <button
                  key={preset.label}
                  onClick={() => { setFormSchedule(preset.value); setFormScheduleLabel(preset.label) }}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-all border ${
                    formScheduleLabel === preset.label
                      ? 'border-sky-600 bg-sky-900/40 text-sky-300'
                      : 'border-slate-700/60 bg-slate-800/60 text-slate-400 hover:text-slate-300'
                  }`}
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex gap-2">
            <button
              onClick={handleCreate}
              disabled={creating || !formName.trim() || formAgents.length === 0}
              className="flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-medium bg-sky-600 hover:bg-sky-500 text-white transition-all disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {creating ? 'Scheduling...' : '+ Schedule Meeting'}
            </button>
            <button onClick={() => setShowCreate(false)} className="px-4 py-2 rounded-lg text-xs text-slate-500 hover:text-slate-300 transition-colors">
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Meetings list */}
      {loading ? (
        <p className="text-xs text-slate-600 text-center py-8">Loading meetings...</p>
      ) : meetings.length === 0 ? (
        <div className="text-center py-12 text-slate-600">
          <div className="text-4xl mb-3">🗓️</div>
          <p className="text-sm">No meetings scheduled yet</p>
          <p className="text-xs mt-1">Schedule a meeting to coordinate multiple agents on a task</p>
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          {meetings.map(meeting => (
            <div key={meeting.id} className="rounded-xl border border-slate-700/40 bg-slate-800/30 overflow-hidden">
              <div className="px-5 py-4 flex items-start justify-between gap-4">
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <h3 className="text-sm font-medium text-white">{meeting.name}</h3>
                    <span className="text-xs text-slate-500 bg-slate-800 px-2 py-0.5 rounded-full">
                      ⏰ {meeting.scheduleLabel}
                    </span>
                  </div>
                  {meeting.agenda && (
                    <p className="text-xs text-slate-500 mt-1 line-clamp-2">{meeting.agenda}</p>
                  )}
                  <div className="flex flex-wrap gap-1.5 mt-2">
                    {meeting.agentIds.map(id => {
                      const agent = getAgentInfo(id)
                      return agent ? (
                        <span key={id} className="text-xs px-2 py-0.5 rounded-full bg-slate-800 text-slate-400 border border-slate-700/50">
                          {agent.emoji} {agent.name}
                        </span>
                      ) : (
                        <span key={id} className="text-xs px-2 py-0.5 rounded-full bg-slate-800 text-slate-600 border border-slate-700/30">
                          {id}
                        </span>
                      )
                    })}
                  </div>
                </div>
                <div className="flex items-center gap-2 flex-shrink-0">
                  <button
                    onClick={() => handleRun(meeting)}
                    disabled={running.has(meeting.id)}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-emerald-900/40 hover:bg-emerald-900/60 text-emerald-400 border border-emerald-800/50 transition-all disabled:opacity-50"
                  >
                    {running.has(meeting.id) ? '...' : '▶ Run Now'}
                  </button>
                  <button
                    onClick={() => handleDelete(meeting.id)}
                    className="text-slate-700 hover:text-red-400 transition-colors px-1"
                    title="Delete meeting"
                  >
                    🗑
                  </button>
                </div>
              </div>

              {/* Past runs */}
              {meeting.runs.length > 0 && (
                <div className="border-t border-slate-700/40">
                  <button
                    onClick={() => setExpandedRuns(prev => {
                      const s = new Set(prev)
                      s.has(meeting.id) ? s.delete(meeting.id) : s.add(meeting.id)
                      return s
                    })}
                    className="w-full flex items-center justify-between px-5 py-2.5 text-xs text-slate-500 hover:text-slate-400 hover:bg-slate-800/30 transition-all"
                  >
                    <span>📋 {meeting.runs.length} past run{meeting.runs.length > 1 ? 's' : ''}</span>
                    <span>{expandedRuns.has(meeting.id) ? '▲' : '▼'}</span>
                  </button>

                  {expandedRuns.has(meeting.id) && (
                    <div className="px-5 pb-4 flex flex-col gap-2">
                      {meeting.runs.slice(0, 5).map(run => {
                        // find files created around this run time (±5 min)
                        const runTime = new Date(run.runAt).getTime()
                        const relatedFiles = files.filter(f =>
                          Math.abs(f.modified - runTime) < 5 * 60 * 1000 ||
                          f.name.includes(run.runAt.slice(0, 10))
                        )
                        const statusBadge = run.status === 'running' ? <span className="text-amber-400">● in session</span>
                          : run.status === 'error' ? <span className="text-red-400" title={run.error}>✗ failed</span>
                          : run.status === 'cancelled' ? <span className="text-slate-500">⊘ stopped</span>
                          : run.status === 'terminal' ? <span className="text-slate-500">terminal</span>
                          : null
                        return (
                          <div key={run.id} className="flex items-start gap-3 text-xs">
                            <span className="text-slate-600 flex-shrink-0 mt-0.5">{timeAgo(run.runAt)}</span>
                            <div className="flex-1 flex flex-wrap gap-2 items-center">
                              {statusBadge}
                              {run.jobId && (
                                <button onClick={() => openRunTranscript(meeting, run)} className="text-slate-400 hover:text-slate-200 hover:underline">
                                  💬 transcript
                                </button>
                              )}
                              {run.outputFile && (
                                <button onClick={() => viewFile(run.outputFile!)} className="flex items-center gap-1 text-emerald-400 hover:text-emerald-300 hover:underline">
                                  📝 {run.outputFile} ↗
                                </button>
                              )}
                              {run.outputFile && (
                                <button
                                  onClick={async () => {
                                    const res = await fetch(`/api/projects/${projectId}/meetings/${meeting.id}/import-tasks`, {
                                      method: 'POST', headers: { 'Content-Type': 'application/json' },
                                      body: JSON.stringify({ outputFile: run.outputFile }),
                                    })
                                    const data = await res.json().catch(() => ({}))
                                    if (res.status === 409) alert(`Tasks were already created from these minutes (batch ${data.status}). See the task board under Daily Reports (switch it on in Settings, under Extras).`)
                                    else if (!res.ok) alert(`Could not create tasks: ${data.error || res.status}`)
                                    else alert(`${data.taskIds?.length ?? 0} task(s) proposed. Approve them on Telegram, then they run one at a time.`)
                                    fetchMeetings()
                                  }}
                                  className="flex items-center gap-1 text-amber-400 hover:text-amber-300 hover:underline"
                                  title="Turn the Action Items table into tasks (needs your approval before agents run)"
                                >
                                  📌 minutes → tasks
                                </button>
                              )}
                              {relatedFiles.filter(f => f.name !== run.outputFile).length > 0 ? relatedFiles.filter(f => f.name !== run.outputFile).map(f => (
                                <button
                                  key={f.path}
                                  onClick={() => viewFile(f.path)}
                                  className="flex items-center gap-1 text-sky-400 hover:text-sky-300 hover:underline"
                                >
                                  📄 {f.name} ↗
                                </button>
                              )) : (!run.outputFile && !run.jobId) ? (
                                <span className="text-slate-600">No output files detected</span>
                              ) : null}
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Live discussion modal */}
      {live && (
        <div className="fixed inset-0 z-[190] bg-black/60 flex items-center justify-center p-6">
          <div className="bg-slate-900 border border-slate-700 rounded-2xl w-full max-w-3xl h-[85vh] flex flex-col shadow-2xl">
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-800">
              <div className="flex items-center gap-3 min-w-0">
                <span className="text-sm font-medium text-white truncate">🗓️ {live.name}</span>
                {live.state === 'running' && (
                  <span className="flex items-center gap-1.5 text-xs text-amber-400">
                    <span className="w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse" /> in session
                  </span>
                )}
                {live.state === 'done' && <span className="text-xs text-emerald-400">✓ finished</span>}
                {live.state === 'error' && <span className="text-xs text-red-400">✗ {live.error || 'failed'}</span>}
                {live.state === 'cancelled' && <span className="text-xs text-slate-500">⊘ stopped</span>}
              </div>
              <div className="flex items-center gap-2 flex-shrink-0">
                {live.state === 'running' && (
                  <button onClick={stopLive} className="text-xs text-red-400 hover:text-red-300 px-2 py-1 rounded border border-red-900/60 hover:border-red-700 transition-all">
                    Stop
                  </button>
                )}
                {live.outputFile && (
                  <button onClick={() => viewFile(live.outputFile!)} className="text-xs text-emerald-400 hover:text-emerald-300 px-2 py-1 rounded border border-emerald-900/60 hover:border-emerald-700 transition-all">
                    📝 Minutes
                  </button>
                )}
                <button onClick={() => setLive(null)} className="text-slate-500 hover:text-white text-xl leading-none px-1">×</button>
              </div>
            </div>
            <div className="flex-1 overflow-y-auto p-5 flex flex-col gap-4">
              {live.messages.length === 0 && (
                <p className="text-xs text-slate-600 text-center py-8">
                  {live.state === 'running' ? 'Participants are joining…' : 'No transcript available (server was restarted since this run).'}
                </p>
              )}
              {live.messages.map((m, i) => (
                <div key={i} className="flex gap-3">
                  <div className="text-xl flex-shrink-0 w-8 text-center">{m.emoji}</div>
                  <div className="flex-1 min-w-0">
                    <div className="text-xs font-medium text-slate-300 mb-1">{m.speaker}</div>
                    <div className="text-sm text-slate-200 whitespace-pre-wrap leading-relaxed bg-slate-800/50 border border-slate-700/40 rounded-xl px-4 py-3">
                      {m.content}
                    </div>
                  </div>
                </div>
              ))}
              {live.state === 'running' && live.messages.length > 0 && (
                <div className="text-xs text-slate-600 pl-11">next participant is thinking…</div>
              )}
              <div ref={liveEndRef} />
            </div>
          </div>
        </div>
      )}

      {/* File viewer modal */}
      {(viewingFile || fileLoading) && (
        <div className="fixed inset-0 z-[200] bg-black/60 flex items-center justify-center p-6">
          <div className="bg-slate-900 border border-slate-700 rounded-2xl w-full max-w-3xl max-h-[80vh] flex flex-col shadow-2xl">
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-800">
              <span className="text-sm font-medium text-white">{viewingFile?.name || 'Loading...'}</span>
              <div className="flex items-center gap-2">
                {viewingFile && (
                  <button
                    onClick={() => { navigator.clipboard?.writeText(viewingFile.content); }}
                    className="text-xs text-slate-500 hover:text-slate-300 px-2 py-1 rounded border border-slate-700 hover:border-slate-600 transition-all"
                  >
                    Copy
                  </button>
                )}
                <button onClick={() => setViewingFile(null)} className="text-slate-500 hover:text-white text-xl leading-none px-1">×</button>
              </div>
            </div>
            <div className="flex-1 overflow-y-auto p-5">
              {fileLoading ? (
                <p className="text-slate-600 text-sm">Loading...</p>
              ) : viewingFile ? (
                <pre className="text-xs text-slate-300 whitespace-pre-wrap font-mono leading-relaxed">
                  {viewingFile.content}
                </pre>
              ) : null}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
