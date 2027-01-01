import { useCallback, useEffect, useRef, useState } from 'react'
import { TerminalView } from './TerminalDock'
import ProjectPicker, { importProjects } from './ProjectPicker'

type ToolId = 'claude' | 'codex' | 'grok'

interface ToolStatus {
  id: ToolId
  name: string
  account: string
  installed: boolean
  version: string | null
  signedIn: boolean
}

interface SetupStatus {
  completed: boolean
  tools: Record<ToolId, ToolStatus>
  hasNpm: boolean
  defaultCli: ToolId
  projectsRoot: string
  projectsRootLocked: boolean
}

interface ActiveTerminal {
  id: string
  tool: ToolId
  action: 'install' | 'login'
  again?: boolean
}

interface Props {
  onClose: () => void
  onToast: (msg: string, type?: 'success' | 'error') => void
}

const TOOL_ORDER: ToolId[] = ['claude', 'codex', 'grok']
const TOOL_BLURB: Record<ToolId, string> = {
  claude: 'Anthropic’s coding assistant. Uses your Claude subscription.',
  codex: 'OpenAI’s coding assistant. Uses your ChatGPT subscription.',
  grok: 'xAI’s coding assistant (Grok Build). Uses your Grok subscription.',
}

export default function SetupWizard({ onClose, onToast }: Props) {
  const [status, setStatus] = useState<SetupStatus | null>(null)
  const [loadError, setLoadError] = useState(false)
  const [step, setStep] = useState<1 | 2 | 3>(1)
  const [pickedDirs, setPickedDirs] = useState<string[]>([])
  const [terminal, setTerminal] = useState<ActiveTerminal | null>(null)
  const [tests, setTests] = useState<Partial<Record<ToolId, 'running' | 'ok' | string>>>({})
  const [expired, setExpired] = useState<Partial<Record<ToolId, boolean>>>({})
  const [defaultCli, setDefaultCli] = useState<ToolId>('claude')
  const [projectsRoot, setProjectsRoot] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const terminalRef = useRef<ActiveTerminal | null>(null)
  terminalRef.current = terminal

  const closeTerminal = useCallback(async () => {
    const t = terminalRef.current
    if (!t) return
    setTerminal(null)
    try { await fetch(`/api/terminals/${t.id}`, { method: 'DELETE' }) } catch { /* already gone */ }
  }, [])

  const refresh = useCallback(async () => {
    try {
      const res = await fetch('/api/setup/status')
      if (!res.ok) throw new Error()
      const data: SetupStatus = await res.json()
      setStatus(data)
      setLoadError(false)
      return data
    } catch {
      setLoadError(true)
      return null
    }
  }, [])

  // First load: take the saved choices as the starting point
  useEffect(() => {
    refresh().then(data => {
      if (!data) return
      setProjectsRoot(data.projectsRoot)
      const preferred = data.tools[data.defaultCli].signedIn ? data.defaultCli : TOOL_ORDER.find(id => data.tools[id].signedIn)
      if (preferred) setDefaultCli(preferred)
    })
  }, [refresh])

  // While an install or sign-in is running, watch for it to finish and then tidy up
  useEffect(() => {
    if (!terminal) return
    const timer = setInterval(async () => {
      const data = await refresh()
      const current = terminalRef.current
      if (!data || !current) return
      const tool = data.tools[current.tool]
      // A repeat sign-in (expired login) already reads as signed in, so that one is closed by hand
      if (current.action === 'install' ? tool.installed : (tool.signedIn && !current.again)) {
        onToast(current.action === 'install' ? `${tool.name} installed` : `Signed in to ${tool.name}`, 'success')
        closeTerminal()
      }
    }, 4000)
    return () => clearInterval(timer)
  }, [terminal, refresh, closeTerminal, onToast])

  // Don't leave a setup shell running behind a closed wizard
  useEffect(() => () => {
    const t = terminalRef.current
    if (t) fetch(`/api/terminals/${t.id}`, { method: 'DELETE' }).catch(() => {})
  }, [])

  const openTerminal = async (tool: ToolId, action: 'install' | 'login', again = false) => {
    await closeTerminal()
    setError(null)
    try {
      const res = await fetch('/api/setup/terminal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tool, action }),
      })
      const data = await res.json()
      if (!res.ok || data.error) throw new Error(data.error || 'Could not start a terminal')
      setTerminal({ id: data.id, tool, action, again })
      if (again) setTests(t => ({ ...t, [tool]: undefined }))
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not start a terminal')
    }
  }

  const runTest = async (tool: ToolId) => {
    setTests(t => ({ ...t, [tool]: 'running' }))
    try {
      const res = await fetch('/api/setup/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tool }),
      })
      const data = await res.json()
      setTests(t => ({ ...t, [tool]: data.ok ? 'ok' : (data.error || 'The test failed') }))
      setExpired(x => ({ ...x, [tool]: !data.ok && !!data.needsLogin }))
    } catch {
      setTests(t => ({ ...t, [tool]: 'Could not reach the dashboard server' }))
    }
  }

  const finish = async () => {
    setSaving(true)
    setError(null)
    try {
      const res = await fetch('/api/setup/complete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ defaultCli, ...(status?.projectsRootLocked ? {} : { projectsRoot: projectsRoot.trim() }) }),
      })
      const data = await res.json()
      if (!res.ok || data.error) throw new Error(data.error || 'Could not save your settings')
      await closeTerminal()
      setStep(3)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save your settings')
    } finally {
      setSaving(false)
    }
  }

  // Last step: put the chosen folders on the dashboard, then close
  const addAndClose = async () => {
    setSaving(true)
    setError(null)
    try {
      const count = pickedDirs.length > 0 ? await importProjects(pickedDirs) : 0
      onToast(count > 0 ? `Setup complete. Added ${count} project${count === 1 ? '' : 's'}.` : 'Setup complete', 'success')
      onClose()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not add those projects')
      setSaving(false)
    }
  }

  const connected = status ? TOOL_ORDER.filter(id => status.tools[id].signedIn && !expired[id]) : []

  const goToSettings = () => {
    if (!connected.includes(defaultCli) && connected.length > 0) setDefaultCli(connected[0])
    setError(null)
    setStep(2)
  }

  const renderTool = (id: ToolId) => {
    const tool = status!.tools[id]
    const busy = terminal?.tool === id
    const test = tests[id]
    return (
      <div key={id} className={`rounded-xl border p-4 flex flex-col gap-3 ${tool.signedIn && !expired[id] ? 'border-emerald-800/60 bg-emerald-950/20' : 'border-slate-700/70 bg-slate-800/40'}`}>
        <div className="flex items-start justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-white">{tool.name}</h3>
            <p className="text-xs text-slate-400 mt-0.5">{TOOL_BLURB[id]}</p>
          </div>
          <span className={`text-[11px] px-2 py-0.5 rounded-full border whitespace-nowrap ${
            expired[id] ? 'border-amber-700 text-amber-300 bg-amber-950/40'
              : tool.signedIn ? 'border-emerald-700 text-emerald-300 bg-emerald-950/60'
              : tool.installed ? 'border-amber-700 text-amber-300 bg-amber-950/40'
              : 'border-slate-600 text-slate-400 bg-slate-800'
          }`}>
            {expired[id] ? 'Sign-in expired' : tool.signedIn ? '✓ Connected' : tool.installed ? 'Not signed in' : 'Not installed'}
          </span>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {!tool.installed && (
            <button
              onClick={() => openTerminal(id, 'install')}
              disabled={busy || !status!.hasNpm}
              className="px-3 py-1.5 rounded-lg text-xs font-medium bg-sky-600 hover:bg-sky-500 text-white disabled:opacity-50"
            >
              {busy ? 'Installing…' : 'Install'}
            </button>
          )}
          {tool.installed && !tool.signedIn && (
            <button
              onClick={() => openTerminal(id, 'login')}
              disabled={busy}
              className="px-3 py-1.5 rounded-lg text-xs font-medium bg-sky-600 hover:bg-sky-500 text-white disabled:opacity-50"
            >
              {busy ? 'Waiting for sign-in…' : `Sign in with your ${tool.account}`}
            </button>
          )}
          {tool.signedIn && (
            <button
              onClick={() => runTest(id)}
              disabled={test === 'running'}
              className="px-3 py-1.5 rounded-lg text-xs font-medium border border-slate-600 text-slate-200 hover:bg-slate-700 disabled:opacity-50"
            >
              {test === 'running' ? 'Testing…' : 'Send a test message'}
            </button>
          )}
          {tool.version && <span className="text-[11px] text-slate-500">v{tool.version}</span>}
        </div>

        {!tool.installed && !status!.hasNpm && (
          <p className="text-xs text-amber-400">npm was not found. Install Node.js first, then restart the dashboard.</p>
        )}
        {test === 'ok' && <p className="text-xs text-emerald-400">It replied. {tool.name} is working.</p>}
        {test && test !== 'ok' && test !== 'running' && (
          <div className="flex flex-col items-start gap-2">
            <p className="text-xs text-red-400 break-words">Test failed: {test}</p>
            {expired[id] && (
              <button onClick={() => openTerminal(id, 'login', true)} disabled={busy} className="px-3 py-1.5 rounded-lg text-xs font-medium bg-sky-600 hover:bg-sky-500 text-white disabled:opacity-50">
                Sign in again
              </button>
            )}
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="fixed inset-0 z-[400] bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-3xl max-h-[92vh] overflow-y-auto rounded-2xl border border-slate-700 bg-slate-900 shadow-2xl">
        <div className="px-6 pt-6 pb-4 border-b border-slate-800">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h2 className="text-xl font-bold text-white">Set up your dashboard</h2>
              <p className="text-sm text-slate-400 mt-1">
                {step === 1
                  ? 'Connect the AI assistant you already pay for. You can connect one or more.'
                  : step === 2 ? 'Two quick choices.'
                  : 'Last step: pick the projects to show on your dashboard. Nothing inside them is changed.'}
              </p>
            </div>
            <span className="text-xs text-slate-500 whitespace-nowrap mt-1">Step {step} of 3</span>
          </div>
        </div>

        <div className="px-6 py-5 flex flex-col gap-4">
          {!status && !loadError && <p className="text-sm text-slate-400">Checking what is installed on this computer…</p>}
          {loadError && !status && (
            <p className="text-sm text-red-400">
              Could not reach the dashboard server. Make sure it is running, then{' '}
              <button onClick={() => refresh()} className="underline">try again</button>.
            </p>
          )}

          {status && step === 1 && (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">{TOOL_ORDER.map(renderTool)}</div>

              {terminal && (
                <div className="rounded-xl border border-slate-700 overflow-hidden">
                  <div className="flex items-center justify-between gap-3 px-3 py-2 bg-slate-800/80 border-b border-slate-700">
                    <p className="text-xs text-slate-300">
                      {terminal.action === 'install'
                        ? `Installing ${status.tools[terminal.tool].name}. This closes by itself when it finishes.`
                        : terminal.again
                          ? 'Follow the steps below. Your browser will open so you can approve the sign-in. When it says you are signed in, press Close and send a test message.'
                          : 'Follow the steps below. Your browser will open so you can approve the sign-in. This closes by itself once you are signed in.'}
                    </p>
                    <button onClick={closeTerminal} className="text-xs text-slate-400 hover:text-white whitespace-nowrap">Close</button>
                  </div>
                  <div className="h-72 flex flex-col">
                    <TerminalView id={terminal.id} />
                  </div>
                </div>
              )}

              <p className="text-xs text-slate-500">
                Signing in happens inside each assistant’s own program. The dashboard never sees your password or account details.
              </p>
            </>
          )}

          {status && step === 2 && (
            <>
              <div>
                <h3 className="text-sm font-semibold text-white mb-2">Which assistant should the dashboard use by default?</h3>
                <div className="flex flex-col gap-2">
                  {TOOL_ORDER.map(id => {
                    const tool = { ...status.tools[id], signedIn: connected.includes(id) }
                    return (
                      <label key={id} className={`flex items-center gap-3 rounded-lg border px-3 py-2.5 ${
                        !tool.signedIn ? 'border-slate-800 opacity-50' : defaultCli === id ? 'border-sky-600 bg-sky-950/30' : 'border-slate-700 hover:border-slate-600 cursor-pointer'
                      }`}>
                        <input type="radio" name="defaultCli" checked={defaultCli === id} disabled={!tool.signedIn} onChange={() => setDefaultCli(id)} />
                        <span className="text-sm text-slate-200">{tool.name}</span>
                        {!tool.signedIn && <span className="text-xs text-slate-500">not connected</span>}
                      </label>
                    )
                  })}
                </div>
                <p className="text-xs text-slate-500 mt-2">Used when you open a project terminal and for agent meetings. You can change it later in Settings.</p>
              </div>

              <div>
                <h3 className="text-sm font-semibold text-white mb-2">Where should new projects be created?</h3>
                <input
                  type="text"
                  value={projectsRoot}
                  onChange={e => setProjectsRoot(e.target.value)}
                  disabled={status.projectsRootLocked}
                  spellCheck={false}
                  className="w-full bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-sm text-slate-200 font-mono focus:outline-none focus:border-sky-500 disabled:opacity-60"
                />
                <p className="text-xs text-slate-500 mt-2">
                  {status.projectsRootLocked
                    ? 'Set by the DASHBOARD_PROJECTS_DIR environment variable.'
                    : 'The folder is created if it does not exist. Existing projects elsewhere can still be added.'}
                </p>
              </div>
            </>
          )}

          {status && step === 3 && <ProjectPicker onChange={setPickedDirs} />}

          {error && <p className="text-sm text-red-400">{error}</p>}
        </div>

        <div className="px-6 py-4 border-t border-slate-800 flex items-center justify-between gap-3">
          {step === 1 ? (
            <>
              <button onClick={onClose} className="text-xs text-slate-400 hover:text-white">Not now</button>
              <div className="flex items-center gap-3">
                {status && connected.length === 0 && <span className="text-xs text-slate-500">Connect at least one assistant to continue</span>}
                <button
                  onClick={goToSettings}
                  disabled={connected.length === 0}
                  className="px-4 py-2 rounded-lg text-sm font-medium bg-sky-600 hover:bg-sky-500 text-white disabled:opacity-40"
                >
                  Continue
                </button>
              </div>
            </>
          ) : step === 2 ? (
            <>
              <button onClick={() => { setError(null); setStep(1) }} className="text-xs text-slate-400 hover:text-white">← Back</button>
              <button
                onClick={finish}
                disabled={saving}
                className="px-4 py-2 rounded-lg text-sm font-medium bg-sky-600 hover:bg-sky-500 text-white disabled:opacity-50"
              >
                {saving ? 'Saving…' : 'Continue'}
              </button>
            </>
          ) : (
            <>
              <button onClick={() => { onToast('Setup complete', 'success'); onClose() }} className="text-xs text-slate-400 hover:text-white">Skip, I will add projects later</button>
              <button
                onClick={addAndClose}
                disabled={saving}
                className="px-4 py-2 rounded-lg text-sm font-medium bg-emerald-600 hover:bg-emerald-500 text-white disabled:opacity-50"
              >
                {saving ? 'Adding…' : pickedDirs.length > 0 ? `Add ${pickedDirs.length} project${pickedDirs.length === 1 ? '' : 's'} and finish` : 'Finish'}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
