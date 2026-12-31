import { useState } from 'react'
import ProjectPicker, { importProjects } from './ProjectPicker'

interface Props {
  onClose: () => void
  onAdded: (count: number) => void
}

export default function AddProjectsModal({ onClose, onAdded }: Props) {
  const [dirs, setDirs] = useState<string[]>([])
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const add = async () => {
    setSaving(true)
    setError(null)
    try {
      onAdded(await importProjects(dirs))
      onClose()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not add those projects')
      setSaving(false)
    }
  }

  return (
    <div className="fixed inset-0 z-[300] bg-black/75 backdrop-blur-sm flex items-center justify-center p-4" onClick={onClose}>
      <div className="w-full max-w-2xl max-h-[92vh] overflow-y-auto rounded-2xl border border-slate-700 bg-slate-900 shadow-2xl" onClick={e => e.stopPropagation()}>
        <div className="px-6 pt-6 pb-4 border-b border-slate-800 flex items-start justify-between gap-4">
          <div>
            <h2 className="text-xl font-bold text-white">Add projects you already have</h2>
            <p className="text-sm text-slate-400 mt-1">Tick the folders to show on the dashboard. Nothing inside them is changed.</p>
          </div>
          <button onClick={onClose} className="text-slate-500 hover:text-white text-2xl leading-none" aria-label="Close">×</button>
        </div>

        <div className="px-6 py-5">
          <ProjectPicker onChange={setDirs} />
          {error && <p className="text-sm text-red-400 mt-3">{error}</p>}
        </div>

        <div className="px-6 py-4 border-t border-slate-800 flex items-center justify-between gap-3">
          <button onClick={onClose} className="text-xs text-slate-400 hover:text-white">Cancel</button>
          <button
            onClick={add}
            disabled={saving || dirs.length === 0}
            className="px-4 py-2 rounded-lg text-sm font-medium bg-emerald-600 hover:bg-emerald-500 text-white disabled:opacity-40"
          >
            {saving ? 'Adding…' : dirs.length === 0 ? 'Add projects' : `Add ${dirs.length} project${dirs.length === 1 ? '' : 's'}`}
          </button>
        </div>
      </div>
    </div>
  )
}
