import { useState } from 'react'
import { useAssistant } from '../useAssistant'
import { Project } from '../types'
import { useProjectsRoot, joinPath } from '../useProjectsRoot'

const AGENT_TYPES = [
  'Claude Code agent',
  'Telegram bot',
  'API automation',
  'Custom script',
  'Other',
]


function slugify(name: string) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '') || 'my-agent'
}

interface Props {
  onClose: () => void
  onSuccess: () => void
  projects: Project[]
}

export default function CreateAgentModal({ onClose, onSuccess, projects }: Props) {
  const assistant = useAssistant()
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [type, setType] = useState('Claude Code agent')
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [instructions, setInstructions] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const toggleProject = (id: string) => {
    setSelectedIds(prev =>
      prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]
    )
  }

  const firstSelectedProject = projects.find(p => p.id === selectedIds[0])
  const DESKTOP = useProjectsRoot()
  const targetDir = firstSelectedProject?.dir ?? joinPath(DESKTOP, slugify(name))
  const briefFile = selectedIds.length > 0 ? 'AGENT_BRIEF.md' : 'CLAUDE.md'

  const grouped = projects.reduce<Record<string, Project[]>>((acc, p) => {
    (acc[p.category || 'Other'] = acc[p.category || 'Other'] || []).push(p)
    return acc
  }, {})

  const handleSubmit = async () => {
    setError(null)
    if (!name.trim()) { setError('Agent name is required'); return }
    if (!description.trim()) { setError('Purpose/description is required'); return }

    setLoading(true)
    try {
      const res = await fetch('/api/agents/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: name.trim(),
          description: description.trim(),
          type,
          projectIds: selectedIds,
          instructions: instructions.trim() || null,
        }),
      })
      const data = await res.json()
      if (!res.ok) {
        setError(data.message || data.error || 'Something went wrong')
        setLoading(false)
        return
      }
      onSuccess()
      onClose()
    } catch {
      setError('Network error — is the server running?')
      setLoading(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      {/* Backdrop */}
      <div className="absolute inset-0 bg-black/70 backdrop-blur-sm" onClick={onClose} />

      {/* Modal */}
      <div className="relative z-10 w-full max-w-2xl bg-slate-900 border border-slate-700/60 rounded-xl shadow-2xl max-h-[90vh] overflow-y-auto">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-800">
          <div>
            <h2 className="text-base font-semibold text-white">Create an Agent</h2>
            <p className="text-xs text-slate-500 mt-0.5">Writes an agent brief and opens {assistant.name} to build it</p>
          </div>
          <button onClick={onClose} className="text-slate-500 hover:text-white text-xl leading-none px-1">×</button>
        </div>

        {/* Error banner */}
        {error && (
          <div className="mx-6 mt-4 px-4 py-2.5 rounded-lg bg-red-900/40 border border-red-700/50 text-red-300 text-xs">
            {error}
          </div>
        )}

        <div className="p-6 flex flex-col gap-5">
          {/* Agent Name */}
          <div>
            <label className="block text-xs font-medium text-slate-400 mb-1.5">
              Agent Name <span className="text-red-400">*</span>
            </label>
            <input
              type="text"
              value={name}
              onChange={e => setName(e.target.value)}
              placeholder="My AI Agent"
              className="w-full bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-sm text-slate-200 placeholder-slate-600 focus:outline-none focus:border-slate-500"
            />
          </div>

          {/* Purpose */}
          <div>
            <label className="block text-xs font-medium text-slate-400 mb-1.5">
              Purpose / Description <span className="text-red-400">*</span>
            </label>
            <textarea
              value={description}
              onChange={e => setDescription(e.target.value)}
              placeholder="What should this agent do?"
              rows={3}
              className="w-full bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-sm text-slate-200 placeholder-slate-600 focus:outline-none focus:border-slate-500 resize-none"
            />
          </div>

          {/* Agent Type */}
          <div>
            <label className="block text-xs font-medium text-slate-400 mb-1.5">Agent Type</label>
            <select
              value={type}
              onChange={e => setType(e.target.value)}
              className="w-full bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-sm text-slate-200 focus:outline-none focus:border-slate-500"
            >
              {AGENT_TYPES.map(t => <option key={t} value={t}>{t}</option>)}
            </select>
          </div>

          {/* Project selector */}
          <div>
            <label className="block text-xs font-medium text-slate-400 mb-1.5">
              Associate with existing project(s) <span className="text-slate-600">(optional)</span>
            </label>
            <div className="border border-slate-700 rounded-lg overflow-hidden max-h-52 overflow-y-auto">
              {Object.entries(grouped).map(([cat, projs]) => (
                <div key={cat}>
                  <div className="px-3 py-1.5 bg-slate-800/80 text-xs font-semibold text-slate-500 uppercase tracking-wider sticky top-0">
                    {cat}
                  </div>
                  {projs.map(p => (
                    <label
                      key={p.id}
                      className="flex items-center gap-3 px-3 py-2.5 hover:bg-slate-800/60 cursor-pointer transition-colors border-t border-slate-800/50"
                    >
                      <input
                        type="checkbox"
                        checked={selectedIds.includes(p.id)}
                        onChange={() => toggleProject(p.id)}
                        className="rounded"
                      />
                      <span className="text-base">{p.emoji}</span>
                      <span className="text-sm text-slate-200">{p.name}</span>
                      <span className="text-xs text-slate-600 ml-auto">{p.category}</span>
                    </label>
                  ))}
                </div>
              ))}
            </div>

            {/* Target preview */}
            <div className="mt-2 px-3 py-2 rounded-lg bg-slate-800/40 border border-slate-700/40 text-xs text-slate-500">
              {selectedIds.length > 0 ? (
                <>
                  <span className="text-slate-400">Brief will be written to </span>
                  <span className="font-mono text-slate-300">{targetDir}\{briefFile}</span>
                </>
              ) : (
                <>
                  <span className="text-slate-400">New directory: </span>
                  <span className="font-mono text-slate-300">{DESKTOP}\{slugify(name)}</span>
                  <span className="text-slate-600"> — portless card added to dashboard</span>
                </>
              )}
            </div>
          </div>

          {/* Additional Instructions */}
          <div>
            <label className="block text-xs font-medium text-slate-400 mb-1.5">
              Additional Instructions <span className="text-slate-600">(optional)</span>
            </label>
            <textarea
              value={instructions}
              onChange={e => setInstructions(e.target.value)}
              placeholder="e.g. Use existing scraper module. Focus on Playwright automation..."
              rows={3}
              className="w-full bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-sm text-slate-200 placeholder-slate-600 focus:outline-none focus:border-slate-500 resize-none"
            />
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-3 px-6 py-4 border-t border-slate-800">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-lg text-sm text-slate-400 hover:text-white hover:bg-slate-800 transition-all"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleSubmit}
            disabled={loading}
            className="flex items-center gap-2 px-5 py-2 rounded-lg text-sm font-medium transition-all bg-sky-600 hover:bg-sky-500 text-white disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {loading ? (
              <><span className="inline-block animate-spin">↻</span> Creating...</>
            ) : (
              <>🤖 Create Agent + Open {assistant.short}</>
            )}
          </button>
        </div>
      </div>
    </div>
  )
}
