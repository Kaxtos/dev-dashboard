import { useState, useEffect, useCallback, useMemo } from 'react'

type ItemType = 'feature' | 'bug'
type ItemStatus = 'backlog' | 'planned' | 'in-progress' | 'review' | 'shipped' | 'wontfix'
type Priority = 'high' | 'medium' | 'low'

interface TrackerItem {
  id: string
  number: number
  projectId: string
  type: ItemType
  title: string
  description: string
  priority: Priority
  status: ItemStatus
  createdAt: string
  updatedAt: string
  startedAt: string | null
  shippedAt: string | null
  history: { status: ItemStatus; at: string }[]
  source?: 'claude' | 'agent'
}

const SOURCE_META: Record<NonNullable<TrackerItem['source']>, { label: string; title: string }> = {
  claude: { label: '⚡ auto', title: 'Logged automatically by a Claude Code session' },
  agent:  { label: '🤖 agent', title: 'Logged automatically from a dispatched agent task' },
}

interface ProjectRef {
  id: string
  name: string
  emoji: string
}

interface Props {
  onToast: (msg: string, type?: 'success' | 'error') => void
  projects: ProjectRef[]
}

const COLUMNS: { status: ItemStatus; label: string; accent: string }[] = [
  { status: 'backlog',     label: 'Backlog',     accent: 'text-slate-400' },
  { status: 'planned',     label: 'Planned',     accent: 'text-amber-400' },
  { status: 'in-progress', label: 'In Progress', accent: 'text-sky-400' },
  { status: 'review',      label: 'In Review',   accent: 'text-violet-400' },
  { status: 'shipped',     label: 'Shipped',     accent: 'text-emerald-400' },
]
const WONTFIX_COLUMN = { status: 'wontfix' as ItemStatus, label: "Won't Do", accent: 'text-slate-600' }

const STATUS_LABELS: Record<ItemStatus, string> = {
  backlog: 'Backlog', planned: 'Planned', 'in-progress': 'In Progress',
  review: 'In Review', shipped: 'Shipped', wontfix: "Won't Do",
}

const TYPE_META: Record<ItemType, { label: string; icon: string; style: string }> = {
  feature: { label: 'Feature', icon: '✨', style: 'text-violet-300 border-violet-800/50 bg-violet-950/40' },
  bug:     { label: 'Bug',     icon: '🐛', style: 'text-red-300 border-red-800/50 bg-red-950/40' },
}

const PRIORITY_STYLES: Record<Priority, string> = {
  high: 'text-red-400 border-red-800/50 bg-red-950/30',
  medium: 'text-amber-400 border-amber-800/50 bg-amber-950/30',
  low: 'text-slate-400 border-slate-700/50 bg-slate-800/30',
}
const PRIORITY_RANK: Record<Priority, number> = { high: 0, medium: 1, low: 2 }

const SHIPPED_PREVIEW = 15
const DAY = 24 * 60 * 60 * 1000

function age(iso: string | null): string {
  if (!iso) return ''
  const days = Math.floor((Date.now() - new Date(iso).getTime()) / DAY)
  if (days <= 0) return 'today'
  if (days === 1) return '1 day ago'
  if (days < 60) return `${days} days ago`
  return `${Math.floor(days / 30)} months ago`
}

interface Draft {
  id: string | null
  projectId: string
  type: ItemType
  title: string
  description: string
  priority: Priority
  status: ItemStatus
}

const inputClass = 'w-full bg-slate-800/60 border border-slate-700/60 rounded-lg px-3 py-2 text-sm text-slate-200 placeholder-slate-500 focus:outline-none focus:border-slate-500'
const selectClass = 'bg-slate-800/60 border border-slate-700/60 rounded-lg px-3 py-2 text-xs text-slate-200 focus:outline-none focus:border-slate-500'

export default function TrackerPanel({ onToast, projects }: Props) {
  const [items, setItems] = useState<TrackerItem[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [projectFilter, setProjectFilter] = useState('all')
  const [typeFilter, setTypeFilter] = useState<'all' | ItemType>('all')
  const [showWontfix, setShowWontfix] = useState(false)
  const [showAllShipped, setShowAllShipped] = useState(false)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [saving, setSaving] = useState(false)
  const [dragId, setDragId] = useState<string | null>(null)
  const [dropTarget, setDropTarget] = useState<ItemStatus | null>(null)

  const fetchItems = useCallback(async () => {
    try {
      const res = await fetch('/api/tracker')
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Could not load the tracker')
      setItems(data.items || [])
      setLoadError(null)
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : 'Could not load the tracker')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    fetchItems()
    const iv = setInterval(fetchItems, 10000)
    return () => clearInterval(iv)
  }, [fetchItems])

  const projectById = useMemo(() => new Map(projects.map(p => [p.id, p])), [projects])

  const moveItem = async (id: string, status: ItemStatus) => {
    const before = items.find(i => i.id === id)
    if (!before || before.status === status) return
    setItems(prev => prev.map(i => i.id === id ? { ...i, status } : i))
    try {
      const res = await fetch(`/api/tracker/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Update failed')
      setItems(prev => prev.map(i => i.id === id ? data : i))
      if (status === 'shipped') onToast(`#${before.number} shipped`, 'success')
    } catch (e) {
      setItems(prev => prev.map(i => i.id === id ? before : i))
      onToast(e instanceof Error ? e.message : 'Update failed', 'error')
    }
  }

  const saveDraft = async () => {
    if (!draft) return
    if (!draft.title.trim()) { onToast('Give it a title first', 'error'); return }
    if (!draft.projectId) { onToast('Pick a project first', 'error'); return }
    setSaving(true)
    try {
      const { id, ...body } = draft
      const res = await fetch(id ? `/api/tracker/${id}` : '/api/tracker', {
        method: id ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Save failed')
      setItems(prev => id ? prev.map(i => i.id === id ? data : i) : [data, ...prev])
      onToast(id ? `#${data.number} updated` : `#${data.number} added`, 'success')
      setDraft(null)
    } catch (e) {
      onToast(e instanceof Error ? e.message : 'Save failed', 'error')
    } finally {
      setSaving(false)
    }
  }

  const deleteItem = async (item: TrackerItem) => {
    try {
      const res = await fetch(`/api/tracker/${item.id}`, { method: 'DELETE' })
      if (!res.ok) throw new Error((await res.json()).error || 'Delete failed')
      setItems(prev => prev.filter(i => i.id !== item.id))
      onToast(`#${item.number} deleted`, 'success')
      setDraft(null)
    } catch (e) {
      onToast(e instanceof Error ? e.message : 'Delete failed', 'error')
    }
  }

  const openNew = (status: ItemStatus = 'backlog') => setDraft({
    id: null,
    projectId: projectFilter !== 'all' ? projectFilter : '',
    type: typeFilter !== 'all' ? typeFilter : 'feature',
    title: '', description: '', priority: 'medium', status,
  })

  const openEdit = (item: TrackerItem) => setDraft({
    id: item.id, projectId: item.projectId, type: item.type, title: item.title,
    description: item.description, priority: item.priority, status: item.status,
  })

  // ── Derived data ──
  const visible = items.filter(i =>
    (projectFilter === 'all' || i.projectId === projectFilter) &&
    (typeFilter === 'all' || i.type === typeFilter))

  const isOpen = (i: TrackerItem) => i.status !== 'shipped' && i.status !== 'wontfix'
  const weekAgo = Date.now() - 7 * DAY
  const stats = [
    { label: 'Open Features', value: visible.filter(i => i.type === 'feature' && isOpen(i)).length, color: 'text-violet-400', sub: 'not shipped yet' },
    { label: 'Open Bugs', value: visible.filter(i => i.type === 'bug' && isOpen(i)).length, color: 'text-red-400', sub: 'not fixed yet' },
    { label: 'In Progress', value: visible.filter(i => i.status === 'in-progress' || i.status === 'review').length, color: 'text-sky-400', sub: 'being built or reviewed' },
    { label: 'Shipped This Week', value: visible.filter(i => i.status === 'shipped' && i.shippedAt && new Date(i.shippedAt).getTime() >= weekAgo).length, color: 'text-emerald-400', sub: 'last 7 days' },
  ]

  // Per-project progress: shipped out of everything still in scope (won't-do items don't count)
  const progress = useMemo(() => {
    const rows = new Map<string, { total: number; shipped: number; active: number; features: number; bugs: number }>()
    for (const i of items) {
      if (i.status === 'wontfix') continue
      const row = rows.get(i.projectId) || { total: 0, shipped: 0, active: 0, features: 0, bugs: 0 }
      row.total += 1
      if (i.status === 'shipped') row.shipped += 1
      else {
        if (i.status === 'in-progress' || i.status === 'review') row.active += 1
        if (i.type === 'feature') row.features += 1
        else row.bugs += 1
      }
      rows.set(i.projectId, row)
    }
    return [...rows.entries()]
      .map(([projectId, row]) => ({ projectId, ...row }))
      .sort((a, b) => (b.total - b.shipped) - (a.total - a.shipped))
  }, [items])

  const columns = showWontfix ? [...COLUMNS, WONTFIX_COLUMN] : COLUMNS
  const columnItems = (status: ItemStatus) => {
    const list = visible.filter(i => i.status === status)
    if (status === 'shipped') {
      return list.sort((a, b) => (b.shippedAt || '').localeCompare(a.shippedAt || ''))
    }
    return list.sort((a, b) =>
      PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] || a.createdAt.localeCompare(b.createdAt))
  }
  const wontfixCount = visible.filter(i => i.status === 'wontfix').length

  return (
    <div className="space-y-6">

      {/* ── Header ── */}
      <div className="bg-gradient-to-br from-teal-950/40 to-slate-900/80 border border-teal-800/30 rounded-2xl p-6">
        <div className="flex items-center justify-between gap-6">
          <div className="flex items-center gap-4">
            <div className="w-14 h-14 rounded-xl bg-gradient-to-br from-teal-500 to-emerald-600 flex items-center justify-center text-2xl shadow-lg shadow-teal-500/20 flex-shrink-0">
              🗺️
            </div>
            <div>
              <h2 className="text-xl font-bold text-white">Features &amp; Issues</h2>
              <p className="text-sm text-teal-400/80 mt-0.5">What's planned, what's being built, and what has shipped · logged automatically by Claude sessions and agent tasks</p>
            </div>
          </div>
          <button
            onClick={() => openNew()}
            className="px-4 py-2 rounded-lg text-xs font-semibold border border-teal-800/50 bg-teal-950/40 hover:bg-teal-900/40 text-teal-300 transition-all flex-shrink-0"
          >
            + New Item
          </button>
        </div>
      </div>

      {/* ── Stats ── */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {stats.map(s => (
          <div key={s.label} className="bg-slate-900/60 border border-slate-800/60 rounded-xl p-4">
            <div className={`text-2xl font-black ${s.color}`}>{s.value}</div>
            <div className="text-xs text-white font-medium mt-1">{s.label}</div>
            <div className="text-xs text-slate-600 mt-0.5">{s.sub}</div>
          </div>
        ))}
      </div>

      {/* ── Progress by project ── */}
      {progress.length > 0 && (
        <div className="bg-slate-900/60 border border-slate-800/60 rounded-xl p-4">
          <div className="text-xs font-semibold text-slate-400 uppercase tracking-widest mb-3">Progress by project</div>
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-x-6 gap-y-3">
            {progress.map(row => {
              const project = projectById.get(row.projectId)
              const pct = Math.round((row.shipped / row.total) * 100)
              const selected = projectFilter === row.projectId
              return (
                <button
                  key={row.projectId}
                  onClick={() => setProjectFilter(selected ? 'all' : row.projectId)}
                  className={`text-left rounded-lg px-3 py-2 border transition-all ${
                    selected ? 'border-teal-700/60 bg-teal-950/30' : 'border-transparent hover:bg-slate-800/40'
                  }`}
                  title={selected ? 'Show all projects' : 'Show only this project'}
                >
                  <div className="flex items-center gap-2 text-xs">
                    <span className="text-slate-200 font-medium truncate">{project?.emoji || '📁'} {project?.name || row.projectId}</span>
                    <span className="ml-auto text-slate-500 flex-shrink-0">{row.shipped}/{row.total} shipped · {pct}%</span>
                  </div>
                  <div className="mt-1.5 h-1.5 rounded-full bg-slate-800 overflow-hidden">
                    <div className="h-full bg-emerald-500 rounded-full" style={{ width: `${pct}%` }} />
                  </div>
                  <div className="mt-1.5 text-[11px] text-slate-500">
                    {row.features} open {row.features === 1 ? 'feature' : 'features'} · {row.bugs} open {row.bugs === 1 ? 'bug' : 'bugs'}
                    {row.active > 0 && <span className="text-sky-400"> · {row.active} in progress</span>}
                  </div>
                </button>
              )
            })}
          </div>
        </div>
      )}

      {/* ── Filters ── */}
      <div className="flex flex-wrap items-center gap-3">
        <select value={projectFilter} onChange={e => setProjectFilter(e.target.value)} className={selectClass}>
          <option value="all">All projects</option>
          {projects.map(p => <option key={p.id} value={p.id}>{p.emoji} {p.name}</option>)}
        </select>
        <div className="flex gap-1 border border-slate-700/60 rounded-lg p-0.5">
          {(['all', 'feature', 'bug'] as const).map(t => (
            <button
              key={t}
              onClick={() => setTypeFilter(t)}
              className={`px-3 py-1.5 rounded-md text-xs font-medium transition-all ${
                typeFilter === t ? 'bg-slate-700 text-white' : 'text-slate-500 hover:text-slate-300'
              }`}
            >
              {t === 'all' ? 'All' : `${TYPE_META[t].icon} ${TYPE_META[t].label}s`}
            </button>
          ))}
        </div>
        {wontfixCount > 0 && (
          <button
            onClick={() => setShowWontfix(v => !v)}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
              showWontfix ? 'bg-slate-700 text-white' : 'text-slate-500 hover:text-slate-300 hover:bg-slate-800/60'
            }`}
          >
            Won't do <span className="ml-1 text-slate-600">{wontfixCount}</span>
          </button>
        )}
        <span className="ml-auto text-xs text-slate-600">Drag a card to another column to change its status</span>
      </div>

      {/* ── Board ── */}
      {loading ? (
        <div className="text-center text-sm text-slate-500 py-16">Loading tracker...</div>
      ) : loadError ? (
        <div className="bg-red-950/30 border border-red-800/50 rounded-xl p-6 text-center">
          <p className="text-sm text-red-300">{loadError}</p>
          <p className="text-xs text-slate-500 mt-1">If you just updated the dashboard, restart the launcher server so the tracker API is available.</p>
        </div>
      ) : items.length === 0 ? (
        <div className="bg-slate-900/60 border border-slate-800/60 rounded-xl p-12 text-center">
          <div className="text-4xl mb-3">🗺️</div>
          <p className="text-slate-400 text-sm">Nothing tracked yet.</p>
          <p className="text-slate-600 text-xs mt-1">Claude sessions opened from the dashboard and dispatched agent tasks add their work here by themselves. You can also add items by hand.</p>
          <button
            onClick={() => openNew()}
            className="mt-4 px-4 py-2 rounded-lg text-xs font-semibold border border-teal-800/50 bg-teal-950/40 hover:bg-teal-900/40 text-teal-300 transition-all"
          >
            + New Item
          </button>
        </div>
      ) : (
        <div className="flex gap-3 overflow-x-auto pb-2">
          {columns.map(col => {
            const all = columnItems(col.status)
            const capped = col.status === 'shipped' && !showAllShipped && all.length > SHIPPED_PREVIEW
            const list = capped ? all.slice(0, SHIPPED_PREVIEW) : all
            return (
              <div
                key={col.status}
                onDragOver={e => { e.preventDefault(); setDropTarget(col.status) }}
                onDragLeave={() => setDropTarget(t => t === col.status ? null : t)}
                onDrop={e => {
                  e.preventDefault()
                  const id = e.dataTransfer.getData('text/plain') || dragId
                  setDropTarget(null)
                  setDragId(null)
                  if (id) moveItem(id, col.status)
                }}
                className={`flex-1 min-w-[230px] rounded-xl border p-3 transition-colors ${
                  dropTarget === col.status && dragId ? 'border-teal-600/70 bg-teal-950/20' : 'border-slate-800/60 bg-slate-900/40'
                }`}
              >
                <div className="flex items-center gap-2 mb-3 px-1">
                  <span className={`text-xs font-semibold uppercase tracking-widest ${col.accent}`}>{col.label}</span>
                  <span className="text-xs text-slate-600">{all.length}</span>
                  {col.status !== 'shipped' && col.status !== 'wontfix' && (
                    <button
                      onClick={() => openNew(col.status)}
                      className="ml-auto text-slate-600 hover:text-slate-300 text-sm leading-none px-1"
                      title={`Add to ${col.label}`}
                    >
                      +
                    </button>
                  )}
                </div>
                <div className="space-y-2">
                  {list.length === 0 && (
                    <div className="text-xs text-slate-700 text-center py-6 border border-dashed border-slate-800 rounded-lg">Empty</div>
                  )}
                  {list.map(item => {
                    const project = projectById.get(item.projectId)
                    const type = TYPE_META[item.type]
                    return (
                      <div
                        key={item.id}
                        draggable
                        onDragStart={e => { e.dataTransfer.setData('text/plain', item.id); e.dataTransfer.effectAllowed = 'move'; setDragId(item.id) }}
                        onDragEnd={() => { setDragId(null); setDropTarget(null) }}
                        onClick={() => openEdit(item)}
                        className={`bg-slate-900 border border-slate-800 hover:border-slate-600 rounded-lg p-3 cursor-pointer transition-all ${
                          dragId === item.id ? 'opacity-40' : ''
                        }`}
                      >
                        <div className="flex items-center gap-1.5 text-[11px]">
                          <span className={`px-1.5 py-0.5 rounded border ${type.style}`}>{type.icon} {type.label}</span>
                          <span className={`px-1.5 py-0.5 rounded border ${PRIORITY_STYLES[item.priority]}`}>{item.priority}</span>
                          {item.source && SOURCE_META[item.source] && (
                            <span className="px-1.5 py-0.5 rounded border text-teal-300 border-teal-800/50 bg-teal-950/40" title={SOURCE_META[item.source].title}>
                              {SOURCE_META[item.source].label}
                            </span>
                          )}
                          <span className="ml-auto text-slate-600">#{item.number}</span>
                        </div>
                        <p className={`mt-2 text-sm leading-snug break-words ${item.status === 'wontfix' ? 'text-slate-500 line-through' : 'text-slate-200'}`}>
                          {item.title}
                        </p>
                        <div className="mt-2 flex items-center gap-2 text-[11px] text-slate-500">
                          <span className="truncate">{project?.emoji || '📁'} {project?.name || item.projectId}</span>
                          <span className="ml-auto flex-shrink-0">
                            {item.status === 'shipped' ? `shipped ${age(item.shippedAt)}` : `opened ${age(item.createdAt)}`}
                          </span>
                        </div>
                      </div>
                    )
                  })}
                  {capped && (
                    <button onClick={() => setShowAllShipped(true)} className="w-full text-xs text-slate-500 hover:text-slate-300 py-2">
                      Show all {all.length} shipped
                    </button>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      )}

      {/* ── New / edit modal ── */}
      {draft && (
        <div className="fixed inset-0 z-[300] bg-black/70 flex items-center justify-center p-4" onClick={() => !saving && setDraft(null)}>
          <div className="w-full max-w-lg bg-slate-900 border border-slate-700 rounded-2xl p-6 space-y-4" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-white">
                {draft.id ? `Edit #${items.find(i => i.id === draft.id)?.number ?? ''}` : 'New item'}
              </h3>
              <button onClick={() => setDraft(null)} className="text-slate-500 hover:text-slate-300 text-lg leading-none px-1">×</button>
            </div>

            <div className="flex gap-1 border border-slate-700/60 rounded-lg p-0.5 w-fit">
              {(['feature', 'bug'] as const).map(t => (
                <button
                  key={t}
                  onClick={() => setDraft({ ...draft, type: t })}
                  className={`px-3 py-1.5 rounded-md text-xs font-medium transition-all ${
                    draft.type === t ? 'bg-slate-700 text-white' : 'text-slate-500 hover:text-slate-300'
                  }`}
                >
                  {TYPE_META[t].icon} {TYPE_META[t].label}
                </button>
              ))}
            </div>

            <input
              autoFocus
              type="text"
              maxLength={200}
              placeholder={draft.type === 'bug' ? 'What is broken?' : 'What should it do?'}
              value={draft.title}
              onChange={e => setDraft({ ...draft, title: e.target.value })}
              onKeyDown={e => { if (e.key === 'Enter') saveDraft() }}
              className={inputClass}
            />
            <textarea
              rows={4}
              placeholder="Details, steps to reproduce, acceptance criteria... (optional)"
              value={draft.description}
              onChange={e => setDraft({ ...draft, description: e.target.value })}
              className={`${inputClass} resize-y`}
            />

            <div className="grid grid-cols-3 gap-3">
              <label className="text-[11px] text-slate-500 space-y-1">
                <span>Project</span>
                <select value={draft.projectId} onChange={e => setDraft({ ...draft, projectId: e.target.value })} className={`${selectClass} w-full`}>
                  <option value="">Choose...</option>
                  {projects.map(p => <option key={p.id} value={p.id}>{p.emoji} {p.name}</option>)}
                </select>
              </label>
              <label className="text-[11px] text-slate-500 space-y-1">
                <span>Priority</span>
                <select value={draft.priority} onChange={e => setDraft({ ...draft, priority: e.target.value as Priority })} className={`${selectClass} w-full`}>
                  <option value="high">High</option>
                  <option value="medium">Medium</option>
                  <option value="low">Low</option>
                </select>
              </label>
              <label className="text-[11px] text-slate-500 space-y-1">
                <span>Status</span>
                <select value={draft.status} onChange={e => setDraft({ ...draft, status: e.target.value as ItemStatus })} className={`${selectClass} w-full`}>
                  {(Object.keys(STATUS_LABELS) as ItemStatus[]).map(s => <option key={s} value={s}>{STATUS_LABELS[s]}</option>)}
                </select>
              </label>
            </div>

            <div className="flex items-center gap-2 pt-2">
              {draft.id && (
                <button
                  onClick={() => { const item = items.find(i => i.id === draft.id); if (item) deleteItem(item) }}
                  disabled={saving}
                  className="px-3 py-2 rounded-lg text-xs font-medium border border-red-900/50 text-red-400 hover:bg-red-950/40 disabled:opacity-40 transition-all"
                >
                  Delete
                </button>
              )}
              <button onClick={() => setDraft(null)} disabled={saving} className="ml-auto px-4 py-2 rounded-lg text-xs font-medium text-slate-400 hover:text-slate-200 disabled:opacity-40">
                Cancel
              </button>
              <button
                onClick={saveDraft}
                disabled={saving}
                className="px-4 py-2 rounded-lg text-xs font-semibold border border-teal-800/50 bg-teal-950/40 hover:bg-teal-900/40 text-teal-300 disabled:opacity-40 transition-all"
              >
                {saving ? 'Saving...' : draft.id ? 'Save changes' : 'Add item'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
