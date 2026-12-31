import { useEffect, useState } from 'react'
import { useAssistant } from '../useAssistant'
import { Project } from '../types'
import { useProjectsRoot, joinPath } from '../useProjectsRoot'
import { PROJECT_CATEGORIES as PRESET_CATEGORIES } from '../categories'

const PRESET_COLORS = [
  '#10b981', '#3b82f6', '#8b5cf6', '#f43f5e',
  '#f59e0b', '#6366f1', '#f97316', '#14b8a6',
  '#ec4899', '#eab308', '#06b6d4', '#0ea5e9',
]

const PRESET_EMOJIS = [
  '🚀', '💡', '🛠️', '🤖', '📦', '💰',
  '🏠', '🎓', '⚖️', '🔨', '🐱', '🧸',
  '🏘️', '📋', '💊', '🏛️', '📊', '🌐',
  '🔐', '⚡', '🎯', '💎', '🌿', '🛋️',
]


function slugify(name: string) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '')
}

function getNextAvailablePort(projects: Project[]): number {
  const used = new Set(projects.map(p => p.defaultPort).filter(Boolean) as number[])
  let port = 5200
  while (used.has(port)) port++
  return port
}

interface Props {
  onClose: () => void
  onSuccess: () => void
  projects: Project[]
}

export default function NewProjectModal({ onClose, onSuccess, projects }: Props) {
  const assistant = useAssistant()
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [categorySelect, setCategorySelect] = useState('Web App')
  const [customCategory, setCustomCategory] = useState('')
  const [stack, setStack] = useState<string[]>([])
  const [stackInput, setStackInput] = useState('')
  const DESKTOP = useProjectsRoot()
  const [dir, setDir] = useState('')
  const [dirManual, setDirManual] = useState(false)
  // Fill in the folder once the projects root has loaded (unless the user typed their own).
  useEffect(() => {
    if (DESKTOP && !dirManual) setDir(joinPath(DESKTOP, slugify(name)))
  }, [DESKTOP])
  const [defaultPort, setDefaultPort] = useState(() => String(getNextAvailablePort(projects)))
  const [startCmd, setStartCmd] = useState('npm run dev')
  const [deployCmd, setDeployCmd] = useState('')
  const [portless, setPortless] = useState(false)
  const [emoji, setEmoji] = useState('🚀')
  const [color, setColor] = useState('#6366f1')
  const [notes, setNotes] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [portError, setPortError] = useState<{ msg: string; suggested: number } | null>(null)

  const isCustomCategory = categorySelect === '__custom__'
  const category = isCustomCategory ? customCategory.trim() : categorySelect

  const handleNameChange = (val: string) => {
    setName(val)
    if (!dirManual) {
      setDir(joinPath(DESKTOP, slugify(val)))
    }
  }

  const addStackItem = () => {
    const item = stackInput.trim()
    if (item && !stack.includes(item)) setStack(prev => [...prev, item])
    setStackInput('')
  }

  const handleStackKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault()
      addStackItem()
    }
  }

  const handleSubmit = async () => {
    setError(null)
    setPortError(null)
    if (!name.trim()) { setError('Project name is required'); return }
    if (!description.trim()) { setError('Description is required'); return }
    if (!dir.trim()) { setError('Directory is required'); return }
    if (!category) { setError('Category is required'); return }
    if (!portless && !startCmd.trim()) { setError('Start command is required'); return }

    setLoading(true)
    try {
      const res = await fetch('/api/projects/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: name.trim(),
          description: description.trim(),
          emoji,
          color,
          stack,
          dir: dir.trim(),
          defaultPort: portless ? null : parseInt(defaultPort) || 5200,
          category,
          startCmd: portless ? 'echo portless' : startCmd.trim(),
          deployCmd: deployCmd.trim() || null,
          portless,
          notes: notes.trim() || null,
        }),
      })
      const data = await res.json()
      if (res.status === 409 && data.error === 'port_conflict') {
        setPortError({ msg: `Port ${data.port} is already used by another project.`, suggested: data.suggested })
        setLoading(false)
        return
      }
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
      <div className="relative z-10 w-full max-w-3xl bg-slate-900 border border-slate-700/60 rounded-xl shadow-2xl max-h-[90vh] overflow-y-auto">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-800">
          <div>
            <h2 className="text-base font-semibold text-white">Start a New Project</h2>
            <p className="text-xs text-slate-500 mt-0.5">Creates directory, writes {assistant.instructionFile}, and opens {assistant.name}</p>
          </div>
          <button onClick={onClose} className="text-slate-500 hover:text-white text-xl leading-none px-1">×</button>
        </div>

        {/* Error banner */}
        {error && (
          <div className="mx-6 mt-4 px-4 py-2.5 rounded-lg bg-red-900/40 border border-red-700/50 text-red-300 text-xs">
            {error}
          </div>
        )}

        {/* Form body — two columns */}
        <div className="p-6 grid grid-cols-2 gap-6">
          {/* LEFT COLUMN */}
          <div className="flex flex-col gap-4">
            {/* Name */}
            <div>
              <label className="block text-xs font-medium text-slate-400 mb-1.5">
                Project Name <span className="text-red-400">*</span>
              </label>
              <input
                type="text"
                value={name}
                onChange={e => handleNameChange(e.target.value)}
                placeholder="My Awesome App"
                className="w-full bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-sm text-slate-200 placeholder-slate-600 focus:outline-none focus:border-slate-500"
              />
            </div>

            {/* Description */}
            <div>
              <label className="block text-xs font-medium text-slate-400 mb-1.5">
                Description <span className="text-red-400">*</span>
              </label>
              <textarea
                value={description}
                onChange={e => setDescription(e.target.value)}
                placeholder="What does this project do?"
                rows={3}
                className="w-full bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-sm text-slate-200 placeholder-slate-600 focus:outline-none focus:border-slate-500 resize-none"
              />
            </div>

            {/* Category */}
            <div>
              <label className="block text-xs font-medium text-slate-400 mb-1.5">
                Category <span className="text-red-400">*</span>
              </label>
              <select
                value={categorySelect}
                onChange={e => setCategorySelect(e.target.value)}
                className="w-full bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-sm text-slate-200 focus:outline-none focus:border-slate-500"
              >
                {PRESET_CATEGORIES.map(c => <option key={c} value={c}>{c}</option>)}
                <option value="__custom__">+ Custom category...</option>
              </select>
              {isCustomCategory && (
                <input
                  type="text"
                  value={customCategory}
                  onChange={e => setCustomCategory(e.target.value)}
                  placeholder="e.g. Marketing, Internal Tools, Ops..."
                  autoFocus
                  className="mt-2 w-full bg-slate-800 border border-slate-600 rounded-lg px-3 py-2 text-sm text-slate-200 placeholder-slate-600 focus:outline-none focus:border-slate-500"
                />
              )}
            </div>

            {/* Tech Stack */}
            <div>
              <label className="block text-xs font-medium text-slate-400 mb-1.5">Tech Stack</label>
              <div className="flex gap-2 mb-2">
                <input
                  type="text"
                  value={stackInput}
                  onChange={e => setStackInput(e.target.value)}
                  onKeyDown={handleStackKeyDown}
                  placeholder="React, TypeScript… press Enter"
                  className="flex-1 bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-sm text-slate-200 placeholder-slate-600 focus:outline-none focus:border-slate-500"
                />
                <button
                  type="button"
                  onClick={addStackItem}
                  className="px-3 py-2 rounded-lg bg-slate-700 hover:bg-slate-600 text-slate-300 text-sm"
                >+</button>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {stack.map(item => (
                  <span
                    key={item}
                    className="flex items-center gap-1 text-xs px-2 py-0.5 rounded-md bg-slate-800 text-slate-300 border border-slate-700"
                  >
                    {item}
                    <button
                      type="button"
                      onClick={() => setStack(s => s.filter(x => x !== item))}
                      className="text-slate-500 hover:text-red-400 ml-0.5 leading-none"
                    >×</button>
                  </span>
                ))}
              </div>
            </div>

            {/* Emoji picker */}
            <div>
              <label className="block text-xs font-medium text-slate-400 mb-1.5">Icon</label>
              <div className="flex flex-wrap gap-1.5">
                {PRESET_EMOJIS.map(e => (
                  <button
                    key={e}
                    type="button"
                    onClick={() => setEmoji(e)}
                    className={`w-8 h-8 rounded-lg flex items-center justify-center text-base transition-all ${
                      emoji === e
                        ? 'bg-slate-600 ring-2 ring-slate-400'
                        : 'bg-slate-800 hover:bg-slate-700'
                    }`}
                  >
                    {e}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* RIGHT COLUMN */}
          <div className="flex flex-col gap-4">
            {/* Directory */}
            <div>
              <label className="block text-xs font-medium text-slate-400 mb-1.5">
                Directory <span className="text-red-400">*</span>
              </label>
              <input
                type="text"
                value={dir}
                onChange={e => { setDir(e.target.value); setDirManual(true) }}
                placeholder="C:\Users\you\Projects\my-app"
                className="w-full bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-sm text-slate-200 placeholder-slate-600 focus:outline-none focus:border-slate-500 font-mono text-xs"
              />
              {!dirManual && name && (
                <p className="text-xs text-slate-600 mt-1">Auto-generated from project name</p>
              )}
            </div>

            {/* Port + Portless toggle */}
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="text-xs font-medium text-slate-400">Default Port</label>
                <label className="flex items-center gap-1.5 text-xs text-slate-500 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={portless}
                    onChange={e => setPortless(e.target.checked)}
                    className="rounded"
                  />
                  No port (bot/service)
                </label>
              </div>
              <input
                type="number"
                value={portless ? '' : defaultPort}
                onChange={e => { setDefaultPort(e.target.value); setPortError(null) }}
                disabled={portless}
                placeholder="5200"
                className="w-full bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-sm text-slate-200 placeholder-slate-600 focus:outline-none focus:border-slate-500 disabled:opacity-40"
              />
              {portError && (
                <div className="mt-1.5 text-xs text-amber-400 flex items-center gap-2">
                  <span>{portError.msg}</span>
                  <button
                    type="button"
                    onClick={() => { setDefaultPort(String(portError.suggested)); setPortError(null) }}
                    className="underline hover:text-amber-300 whitespace-nowrap"
                  >
                    Use {portError.suggested}
                  </button>
                </div>
              )}
            </div>

            {/* Start Command */}
            <div>
              <label className="block text-xs font-medium text-slate-400 mb-1.5">
                Start Command {!portless && <span className="text-red-400">*</span>}
              </label>
              <input
                type="text"
                value={startCmd}
                onChange={e => setStartCmd(e.target.value)}
                disabled={portless}
                placeholder="npm run dev"
                className="w-full bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-sm text-slate-200 placeholder-slate-600 focus:outline-none focus:border-slate-500 font-mono disabled:opacity-40"
              />
            </div>

            {/* Deploy Command */}
            <div>
              <label className="block text-xs font-medium text-slate-400 mb-1.5">
                Deploy Command <span className="text-slate-600">(optional)</span>
              </label>
              <input
                type="text"
                value={deployCmd}
                onChange={e => setDeployCmd(e.target.value)}
                placeholder="firebase deploy"
                className="w-full bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-sm text-slate-200 placeholder-slate-600 focus:outline-none focus:border-slate-500 font-mono"
              />
            </div>

            {/* Accent Color */}
            <div>
              <label className="block text-xs font-medium text-slate-400 mb-1.5">Accent Color</label>
              <div className="flex flex-wrap gap-2 items-center">
                {PRESET_COLORS.map(c => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setColor(c)}
                    className={`w-6 h-6 rounded-full border-2 transition-all ${
                      color === c ? 'border-white scale-110' : 'border-transparent hover:border-slate-500'
                    }`}
                    style={{ background: c }}
                  />
                ))}
                <input
                  type="color"
                  value={color}
                  onChange={e => setColor(e.target.value)}
                  className="w-6 h-6 rounded-full cursor-pointer bg-transparent border-0"
                  title="Custom color"
                />
              </div>
            </div>

            {/* Preview card */}
            <div className="p-3 rounded-lg bg-slate-800/60 border border-slate-700/50 flex items-center gap-3">
              <div
                className="w-9 h-9 rounded-lg flex items-center justify-center text-lg flex-shrink-0"
                style={{ background: color + '22' }}
              >
                {emoji}
              </div>
              <div>
                <p className="text-sm font-medium text-white">{name || 'Project Name'}</p>
                <span
                  className="text-xs px-1.5 py-0.5 rounded mt-0.5 inline-block"
                  style={{ background: color + '20', color }}
                >
                  {category}
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Notes for Claude — full width */}
        <div className="px-6 pb-4">
          <label className="block text-xs font-medium text-slate-400 mb-1.5">
            Instructions for {assistant.name} <span className="text-slate-600">(optional — appended to {assistant.instructionFile})</span>
          </label>
          <textarea
            value={notes}
            onChange={e => setNotes(e.target.value)}
            placeholder="e.g. Use Supabase for auth, Stripe for payments. Start with the landing page first..."
            rows={3}
            className="w-full bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-sm text-slate-200 placeholder-slate-600 focus:outline-none focus:border-slate-500 resize-none"
          />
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
            className="flex items-center gap-2 px-5 py-2 rounded-lg text-sm font-medium transition-all bg-emerald-600 hover:bg-emerald-500 text-white disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {loading ? (
              <><span className="inline-block animate-spin">↻</span> Creating...</>
            ) : (
              <>✦ Create Project + Open {assistant.short}</>
            )}
          </button>
        </div>
      </div>
    </div>
  )
}
