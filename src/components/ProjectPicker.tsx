import { useCallback, useEffect, useState } from 'react'

export interface FoundProject {
  dir: string
  folder: string
  name: string
  description: string
  stack: string[]
  startCmd: string | null
  defaultPort: number | null
  emoji: string
  added: boolean
}

interface Props {
  onChange: (dirs: string[]) => void
}

// Lists the project folders inside a folder, with tick boxes. Used by "Add existing" and by
// the last step of the setup guide. Looking never changes anything on disk.
export default function ProjectPicker({ onChange }: Props) {
  const [folder, setFolder] = useState('')
  const [found, setFound] = useState<FoundProject[] | null>(null)
  const [exists, setExists] = useState(true)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [selected, setSelected] = useState<Set<string>>(new Set())

  const choose = useCallback((next: Set<string>) => {
    setSelected(next)
    onChange([...next])
  }, [onChange])

  const scan = useCallback(async (dir?: string) => {
    setLoading(true)
    setError(null)
    try {
      const res = await fetch(`/api/projects/scan${dir ? `?dir=${encodeURIComponent(dir)}` : ''}`)
      const data = await res.json()
      if (!res.ok || data.error) throw new Error(data.error || 'Could not look in that folder')
      const list: FoundProject[] = data.found || []
      setFolder(data.root)
      setExists(data.exists !== false)
      setFound(list)
      // Start with everything new ticked: adding is the common case, and it is easy to untick
      choose(new Set(list.filter(p => !p.added).map(p => p.dir)))
    } catch (e) {
      setFound([])
      choose(new Set())
      setError(e instanceof Error ? e.message : 'Could not look in that folder')
    } finally {
      setLoading(false)
    }
  }, [choose])

  useEffect(() => { scan() }, [scan])

  const toggle = (dir: string) => {
    const next = new Set(selected)
    if (next.has(dir)) next.delete(dir)
    else next.add(dir)
    choose(next)
  }

  const fresh = (found || []).filter(p => !p.added)
  const allTicked = fresh.length > 0 && fresh.every(p => selected.has(p.dir))

  return (
    <div className="flex flex-col gap-3">
      <div>
        <label className="block text-xs font-medium text-slate-400 mb-1.5">Folder to look in</label>
        <form className="flex gap-2" onSubmit={e => { e.preventDefault(); if (folder.trim()) scan(folder.trim()) }}>
          <input
            type="text"
            value={folder}
            onChange={e => setFolder(e.target.value)}
            spellCheck={false}
            placeholder="The folder where you keep your projects"
            className="flex-1 bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-sm text-slate-200 font-mono focus:outline-none focus:border-sky-500"
          />
          <button type="submit" disabled={loading || !folder.trim()} className="px-3 py-2 rounded-lg text-xs font-medium border border-slate-600 text-slate-200 hover:bg-slate-700 disabled:opacity-50">
            {loading ? 'Looking…' : 'Look here'}
          </button>
        </form>
        <p className="text-xs text-slate-500 mt-1.5">Keep projects somewhere else? Paste that folder here and press Look here. You can add from several folders, one after another.</p>
      </div>

      {error && <p className="text-sm text-red-400">{error}</p>}

      {!loading && !error && found && found.length === 0 && (
        <div className="rounded-lg border border-slate-800 bg-slate-800/30 px-4 py-6 text-center">
          <p className="text-sm text-slate-300">{exists ? 'No projects found in this folder.' : 'This folder does not exist yet.'}</p>
          <p className="text-xs text-slate-500 mt-1">Type the folder that holds your project folders above, for example your Desktop or a “code” folder.</p>
        </div>
      )}

      {found && found.length > 0 && (
        <>
          <div className="flex items-center justify-between text-xs">
            <span className="text-slate-400">
              Found {found.length} project{found.length === 1 ? '' : 's'}
              {found.length - fresh.length > 0 && `, ${found.length - fresh.length} already on the dashboard`}
            </span>
            {fresh.length > 1 && (
              <button type="button" onClick={() => choose(allTicked ? new Set() : new Set(fresh.map(p => p.dir)))} className="text-sky-400 hover:text-sky-300">
                {allTicked ? 'Untick all' : 'Tick all'}
              </button>
            )}
          </div>
          <div className="flex flex-col gap-1.5 max-h-[42vh] overflow-y-auto pr-1">
            {found.map(p => (
              <label
                key={p.dir}
                className={`flex items-start gap-3 rounded-lg border px-3 py-2.5 ${
                  p.added ? 'border-slate-800 opacity-50' : selected.has(p.dir) ? 'border-sky-700 bg-sky-950/30 cursor-pointer' : 'border-slate-700 hover:border-slate-600 cursor-pointer'
                }`}
              >
                <input type="checkbox" className="mt-1" checked={p.added || selected.has(p.dir)} disabled={p.added} onChange={() => toggle(p.dir)} />
                <span className="text-lg leading-none mt-0.5">{p.emoji}</span>
                <span className="flex-1 min-w-0">
                  <span className="flex items-center gap-2 flex-wrap">
                    <span className="text-sm font-medium text-slate-100">{p.name}</span>
                    {p.stack.map(s => <span key={s} className="text-[11px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-400 border border-slate-700">{s}</span>)}
                    {p.added && <span className="text-[11px] text-emerald-400">already added</span>}
                  </span>
                  <span className="block text-xs text-slate-500 font-mono truncate mt-0.5">{p.dir}</span>
                  <span className="block text-xs text-slate-500 mt-0.5">
                    {p.startCmd
                      ? <>Starts with <span className="font-mono text-slate-400">{p.startCmd}</span>{p.defaultPort ? <> on port <span className="text-slate-400">{p.defaultPort}</span></> : null}</>
                      : 'No start command found. You can add one later, and still open it with your assistant.'}
                  </span>
                </span>
              </label>
            ))}
          </div>
        </>
      )}
    </div>
  )
}

// Adds the chosen folders to the dashboard. Returns how many were added.
export async function importProjects(dirs: string[]): Promise<number> {
  const res = await fetch('/api/projects/import', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ dirs }),
  })
  const data = await res.json()
  if (!res.ok || data.error) throw new Error(data.error || 'Could not add those projects')
  return (data.added || []).length
}
