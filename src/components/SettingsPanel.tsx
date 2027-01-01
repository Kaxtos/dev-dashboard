import { ReactNode, useCallback, useEffect, useState } from 'react'
import { refreshAssistant } from '../useAssistant'
import { refreshSettings } from '../useSettings'

type ToolId = 'claude' | 'codex' | 'grok'
const TOOL_NAMES: Record<ToolId, string> = { claude: 'Claude Code', codex: 'Codex', grok: 'Grok' }
type KeyId = 'google' | 'groq' | 'anthropic' | 'telegram'
type ExtraId = 'reports' | 'social' | 'telegram'
type Tier = 'light' | 'medium' | 'heavy'

interface Config {
  defaultCli: ToolId
  anthropicMode: 'cli' | 'api'
  projectsRoot: string
  projectsRootLocked: boolean
  hasAnthropicKey: boolean
  hasGoogleKey: boolean
  hasGroqKey: boolean
  hasTelegramToken: boolean
  anthropicMasked: string | null
  googleMasked: string | null
  groqMasked: string | null
  telegramMasked: string | null
  telegramOwnerId: string | null
  telegramPairCode: string | null
  extras: Record<ExtraId, boolean>
  skipPermissions: boolean
  shareProjectsOnNetwork: boolean
  remoteAccess: boolean
  codexModels: Record<Tier, string>
  claudeModels: Record<ClaudeTier, string>
  claudeModelDefaults: Record<ClaudeTier, string>
  ports: { ui: number; api: number }
  savedPorts: { ui: number; api: number }
  portsLocked: { ui: boolean; api: boolean }
  configFile: string
  dataDir: string
}

interface ToolStatus { name: string; installed: boolean; version: string | null; signedIn: boolean }

interface Props {
  onClose: () => void
  onOpenSetup: () => void
  onEditDashboard: () => void
  onToast: (msg: string, type?: 'success' | 'error') => void
}

const KEYS: { id: KeyId; field: string; label: string; has: keyof Config; masked: keyof Config; placeholder: string; where: string; what: string }[] = [
  { id: 'google', field: 'googleApiKey', label: 'Google AI', has: 'hasGoogleKey', masked: 'googleMasked', placeholder: 'AIzaSy…', where: 'aistudio.google.com → Get API key', what: 'Free. Lets lighter agents run without using your assistant’s allowance, and powers the image agents.' },
  { id: 'groq', field: 'groqApiKey', label: 'Groq', has: 'hasGroqKey', masked: 'groqMasked', placeholder: 'gsk_…', where: 'console.groq.com → API Keys', what: 'Free. A fast option for the lightest agents.' },
  { id: 'anthropic', field: 'anthropicApiKey', label: 'Anthropic', has: 'hasAnthropicKey', masked: 'anthropicMasked', placeholder: 'sk-ant-…', where: 'console.anthropic.com → API Keys', what: 'Paid per use. A few agents (social posts, ads, email campaigns, images) cannot run on a sign-in and need an API key. Also for paying per use instead of using your Claude sign-in.' },
]

const EXTRAS: { id: ExtraId; label: string; what: string }[] = [
  { id: 'reports', label: 'Daily reports', what: 'Twice a day (09:00 and 14:00) an AI manager reviews all your projects, writes a short report and suggests tasks. This uses your assistant’s allowance every day.' },
  { id: 'social', label: 'Social queue', what: 'Draft, schedule and publish social media posts. Each network’s keys go in that project’s “Keys (.env)” tab.' },
  { id: 'telegram', label: 'Telegram remote', what: 'Start projects and run agents from your phone through your own Telegram bot.' },
]

const TIERS: { id: Tier; label: string }[] = [
  { id: 'light', label: 'Light agents' },
  { id: 'medium', label: 'Medium agents' },
  { id: 'heavy', label: 'Heavy agents' },
]

type ClaudeTier = Tier | 'review'
const CLAUDE_TIERS: { id: ClaudeTier; label: string }[] = [
  ...TIERS,
  { id: 'review', label: 'Code review and bug agents' },
]

const INPUT = 'bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-sm text-slate-200 placeholder-slate-600 focus:outline-none focus:border-sky-500 disabled:opacity-60'
const BUTTON = 'px-3 py-2 rounded-lg text-xs font-medium border border-slate-600 text-slate-200 hover:bg-slate-700 disabled:opacity-40'
const PRIMARY = 'px-3 py-2 rounded-lg text-xs font-medium bg-sky-600 hover:bg-sky-500 text-white disabled:opacity-40'

function Section({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="rounded-xl border border-slate-800 bg-slate-800/20 p-5">
      <h3 className="text-sm font-semibold text-white">{title}</h3>
      {hint && <p className="text-xs text-slate-400 mt-1">{hint}</p>}
      <div className="mt-4 flex flex-col gap-3">{children}</div>
    </section>
  )
}

function Switch({ on, onChange, label, what, warn }: { on: boolean; onChange: (next: boolean) => void; label: string; what: string; warn?: boolean }) {
  return (
    <label className="flex items-start gap-3 cursor-pointer">
      <button
        type="button"
        role="switch"
        aria-checked={on}
        onClick={() => onChange(!on)}
        className={`mt-0.5 relative w-9 h-5 rounded-full flex-shrink-0 transition-colors ${on ? (warn ? 'bg-amber-500' : 'bg-emerald-500') : 'bg-slate-600'}`}
      >
        <span className={`absolute top-0.5 w-4 h-4 rounded-full bg-white transition-all ${on ? 'left-[18px]' : 'left-0.5'}`} />
      </button>
      <span>
        <span className="block text-sm text-slate-200">{label}</span>
        <span className="block text-xs text-slate-500 mt-0.5">{what}</span>
      </span>
    </label>
  )
}

export default function SettingsPanel({ onClose, onOpenSetup, onEditDashboard, onToast }: Props) {
  const [config, setConfig] = useState<Config | null>(null)
  const [tools, setTools] = useState<Record<ToolId, ToolStatus> | null>(null)
  const [loadError, setLoadError] = useState(false)
  const [folder, setFolder] = useState('')
  const [keyInputs, setKeyInputs] = useState<Record<KeyId, string>>({ google: '', groq: '', anthropic: '', telegram: '' })
  const [keyTests, setKeyTests] = useState<Partial<Record<KeyId, 'running' | 'ok' | string>>>({})
  const [models, setModels] = useState<Record<Tier, string>>({ light: '', medium: '', heavy: '' })
  const [claudeModels, setClaudeModels] = useState<Record<ClaudeTier, string>>({ light: '', medium: '', heavy: '', review: '' })
  const [ports, setPorts] = useState({ ui: '', api: '' })
  const [showAdvanced, setShowAdvanced] = useState(false)

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/config')
      if (!res.ok) throw new Error()
      const data: Config = await res.json()
      setConfig(data)
      setLoadError(false)
      return data
    } catch {
      setLoadError(true)
      return null
    }
  }, [])

  useEffect(() => {
    load().then(data => {
      if (!data) return
      setFolder(data.projectsRoot)
      setModels(data.codexModels)
      if (data.claudeModels) setClaudeModels(data.claudeModels)
      setPorts({ ui: String(data.savedPorts.ui), api: String(data.savedPorts.api) })
    })
    // Checking the assistants runs their own programs, so it takes a few seconds
    fetch('/api/setup/status').then(r => r.json()).then(s => setTools(s.tools)).catch(() => {})
  }, [load])

  // Save one change, then show what the server now holds
  const save = async (patch: Record<string, unknown>, done: string) => {
    try {
      const res = await fetch('/api/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch) })
      const data = await res.json()
      if (!res.ok || data.error) throw new Error(data.error || 'Could not save')
      await load()
      refreshAssistant()
      refreshSettings()
      onToast(done, 'success')
      return true
    } catch (e) {
      onToast(e instanceof Error ? e.message : 'Could not save', 'error')
      return false
    }
  }

  const testKey = async (id: KeyId) => {
    setKeyTests(t => ({ ...t, [id]: 'running' }))
    try {
      const res = await fetch('/api/config/test-key', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ provider: id, key: keyInputs[id] }) })
      const data = await res.json()
      setKeyTests(t => ({ ...t, [id]: data.ok ? 'ok' : (data.error || 'The test failed') }))
    } catch {
      setKeyTests(t => ({ ...t, [id]: 'Could not reach the dashboard server' }))
    }
  }

  const saveKey = async (id: KeyId, field: string, value: string) => {
    if (await save({ [field]: value }, value ? 'Key saved' : 'Key removed')) {
      setKeyInputs(k => ({ ...k, [id]: '' }))
      setKeyTests(t => ({ ...t, [id]: undefined }))
    }
  }

  const keyRow = (k: { id: KeyId; field: string; label: string; placeholder: string; where: string; what: string }, saved: boolean, masked: string | null) => {
    const test = keyTests[k.id]
    return (
      <div key={k.id}>
        <div className="flex items-center justify-between gap-2">
          <span className="text-sm text-slate-200">{k.label}</span>
          <span className={`text-[11px] ${saved ? 'text-emerald-400' : 'text-slate-500'}`}>{saved ? `Saved (${masked})` : 'Not set'}</span>
        </div>
        <p className="text-xs text-slate-500 mt-0.5">{k.what}</p>
        <div className="flex gap-2 mt-2 flex-wrap">
          <input
            type="password"
            autoComplete="off"
            value={keyInputs[k.id]}
            onChange={e => setKeyInputs(v => ({ ...v, [k.id]: e.target.value }))}
            placeholder={saved ? 'Paste a new key to replace it' : k.placeholder}
            className={`${INPUT} flex-1 min-w-[12rem] font-mono`}
          />
          <button className={PRIMARY} disabled={!keyInputs[k.id].trim()} onClick={() => saveKey(k.id, k.field, keyInputs[k.id].trim())}>Save</button>
          <button className={BUTTON} disabled={test === 'running' || (!saved && !keyInputs[k.id].trim())} onClick={() => testKey(k.id)}>{test === 'running' ? 'Testing…' : 'Test'}</button>
          {saved && <button className={BUTTON} onClick={() => saveKey(k.id, k.field, '')}>Remove</button>}
        </div>
        <p className="text-xs mt-1.5">
          {test === 'ok' ? <span className="text-emerald-400">This key works.</span>
            : test && test !== 'running' ? <span className="text-red-400">{test}</span>
            : <span className="text-slate-600">Get one at {k.where}</span>}
        </p>
      </div>
    )
  }

  return (
    <div className="fixed inset-0 z-[300] bg-[#020617] overflow-y-auto">
      <div className="sticky top-0 z-10 bg-[#020617]/95 border-b border-slate-800 backdrop-blur-md">
        <div className="max-w-3xl mx-auto px-6 py-4 flex items-center gap-4">
          <button onClick={onClose} className="text-xs text-slate-500 hover:text-slate-300">← Dashboard</button>
          <h2 className="text-lg font-bold text-white">Settings</h2>
          <span className="ml-auto text-xs text-slate-600">Changes are saved as you make them</span>
        </div>
      </div>

      <div className="max-w-3xl mx-auto px-6 py-6 flex flex-col gap-4">
        {loadError && !config && (
          <p className="text-sm text-red-400">
            Could not reach the dashboard server. Make sure the window you started it from is still open, then{' '}
            <button onClick={() => load()} className="underline">try again</button>.
          </p>
        )}
        {!config && !loadError && <p className="text-sm text-slate-400">Loading your settings…</p>}

        {config && (
          <>
            <Section title="AI assistants" hint="The dashboard works through the assistant you are already signed in to. It never sees your password.">
              {(Object.keys(TOOL_NAMES) as ToolId[]).map(id => {
                const tool = tools?.[id]
                const usable = !!tool?.signedIn
                return (
                  <label key={id} className={`flex items-center gap-3 rounded-lg border px-3 py-2.5 ${config.defaultCli === id ? 'border-sky-600 bg-sky-950/30' : 'border-slate-700'} ${usable || config.defaultCli === id ? 'cursor-pointer' : 'opacity-60'}`}>
                    <input type="radio" name="defaultCli" checked={config.defaultCli === id} disabled={!usable && config.defaultCli !== id} onChange={() => save({ defaultCli: id }, `${tool?.name || id} is now the default`)} />
                    <span className="text-sm text-slate-200">{TOOL_NAMES[id]}</span>
                    {config.defaultCli === id && <span className="text-[11px] text-sky-300">default</span>}
                    <span className={`ml-auto text-[11px] ${!tool ? 'text-slate-500' : tool.signedIn ? 'text-emerald-400' : 'text-amber-400'}`}>
                      {!tool ? 'Checking…' : tool.signedIn ? `✓ Connected${tool.version ? ` · v${tool.version}` : ''}` : tool.installed ? 'Not signed in' : 'Not installed'}
                    </span>
                  </label>
                )
              })}
              <div className="flex items-center gap-3 flex-wrap">
                <button className={PRIMARY} onClick={onOpenSetup}>Install, sign in or test an assistant</button>
                <span className="text-xs text-slate-500">The default is the one that opens from project buttons and runs agents.</span>
              </div>
            </Section>

            <Section title="Projects folder" hint="Where new projects are created, and the first place “Add existing” looks.">
              <div className="flex gap-2">
                <input type="text" value={folder} onChange={e => setFolder(e.target.value)} disabled={config.projectsRootLocked} spellCheck={false} className={`${INPUT} flex-1 font-mono`} />
                <button className={PRIMARY} disabled={config.projectsRootLocked || !folder.trim() || folder.trim() === config.projectsRoot} onClick={() => save({ projectsRoot: folder.trim() }, 'Projects folder saved')}>Save</button>
              </div>
              {config.projectsRootLocked && <p className="text-xs text-slate-500">Set by the DASHBOARD_PROJECTS_DIR environment variable, so it cannot be changed here.</p>}
            </Section>

            <Section title="What agents are allowed to do" hint="Applies when you give an agent a task from a project page.">
              <Switch
                on={config.skipPermissions}
                warn
                onChange={next => save({ skipPermissions: next }, next ? 'Agents now have full access' : 'Agents are limited to editing files')}
                label="Full access: let agents run commands without asking"
                what="Off (recommended): an agent can create and edit files inside the project folder, and nothing else. On: with Claude Code or Grok it can also run any command on this computer without asking first. Only turn this on for projects and tasks you trust."
              />
            </Section>

            <Section title="Network" hint="Both are off unless you turn them on: the dashboard and the projects it starts can then be reached from this computer only.">
              <Switch
                on={config.shareProjectsOnNetwork}
                warn
                onChange={next => save({ shareProjectsOnNetwork: next }, next ? 'Projects you launch from now on are shared on your network' : 'Projects you launch from now on stay on this computer')}
                label="Let other devices on my network open launched projects"
                what="For testing a site on your phone. On: a project started with “npm run dev” can be opened by any device on the same Wi-Fi or network. Leave it off on public or shared Wi-Fi. Applies the next time a project is launched."
              />
              <Switch
                on={config.remoteAccess}
                warn
                onChange={next => save({ remoteAccess: next }, next ? 'Remote access is on. Restart the dashboard to finish.' : 'Remote access is off. Restart the dashboard to finish.')}
                label="Use the dashboard from my other devices"
                what="For opening the dashboard on your phone through Tailscale or a similar private network. On: pages opened under a local network or Tailscale address can control the dashboard, which can run commands on this computer. Only turn it on if you trust every device on your network. Restart the dashboard after changing it."
              />
            </Section>

            <Section title="API keys (optional)" hint="You do not need any of these. Everything runs on your assistant sign-in. Keys are kept in a file in your home folder, never in the project.">
              {KEYS.map(k => keyRow(k, !!config[k.has], config[k.masked] as string | null))}
              {config.hasAnthropicKey && (
                <Switch
                  on={config.anthropicMode === 'api'}
                  onChange={next => save({ anthropicMode: next ? 'api' : 'cli' }, next ? 'Using your Anthropic key' : 'Using your Claude Code sign-in')}
                  label="Use my Anthropic key instead of my Claude Code sign-in"
                  what="Reports and meetings are then billed to the key, per use."
                />
              )}
            </Section>

            <Section title="Extras" hint="Bigger features that are off until you want them. Turning one on adds its tab to the dashboard.">
              {EXTRAS.map(x => (
                <Switch key={x.id} on={config.extras[x.id]} label={x.label} what={x.what}
                  onChange={next => save({ extras: { [x.id]: next } }, `${x.label} ${next ? 'turned on' : 'turned off'}`)} />
              ))}
              {config.extras.telegram && (
                <div className="ml-12">
                  {keyRow({ id: 'telegram', field: 'telegramBotToken', label: 'Telegram bot token', placeholder: '123456:ABC-DEF…', where: '@BotFather in Telegram → /newbot', what: 'The bot starts as soon as a token is saved. It obeys nobody until you link it to your Telegram account with the code shown below.' }, config.hasTelegramToken, config.telegramMasked)}
                  {config.hasTelegramToken && (config.telegramOwnerId ? (
                    <p className="text-xs text-slate-400 mt-3">
                      <span className="text-emerald-400">Linked</span> to Telegram account {config.telegramOwnerId}. Nobody else can use the bot.{' '}
                      <button className="underline text-slate-300 hover:text-white" onClick={() => save({ telegramUnlink: true }, 'Bot unlinked. Send it the new code to link it again.')}>Unlink</button>
                    </p>
                  ) : config.telegramPairCode && (
                    <p className="text-xs text-amber-300 mt-3">
                      Not linked yet. Open a chat with your bot in Telegram and send: <code className="font-mono text-sm text-white bg-slate-800 rounded px-1.5 py-0.5">/start {config.telegramPairCode}</code>
                    </p>
                  ))}
                </div>
              )}
            </Section>

            <section className="rounded-xl border border-slate-800 bg-slate-800/20">
              <button onClick={() => setShowAdvanced(v => !v)} className="w-full flex items-center justify-between px-5 py-4 text-left">
                <span className="text-sm font-semibold text-white">Advanced</span>
                <span className="text-xs text-slate-500">{showAdvanced ? 'Hide' : 'Show'}</span>
              </button>
              {showAdvanced && (
                <div className="px-5 pb-5 flex flex-col gap-6">
                  <div>
                    <h4 className="text-sm text-slate-200">Claude model per agent size</h4>
                    <p className="text-xs text-slate-500 mt-0.5">Leave empty to use the default shown in grey. Change one when a newer model comes out or an old one is retired.</p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mt-2">
                      {CLAUDE_TIERS.map(t => (
                        <label key={t.id} className="text-xs text-slate-500">
                          {t.label}
                          <input type="text" value={claudeModels[t.id]} onChange={e => setClaudeModels(m => ({ ...m, [t.id]: e.target.value }))} placeholder={config.claudeModelDefaults?.[t.id] || 'default'} spellCheck={false} className={`${INPUT} w-full mt-1 font-mono`} />
                        </label>
                      ))}
                    </div>
                    <button className={`${PRIMARY} mt-2`} disabled={CLAUDE_TIERS.every(t => claudeModels[t.id].trim() === (config.claudeModels?.[t.id] || ''))} onClick={() => save({ claudeModels }, 'Claude models saved')}>Save models</button>
                  </div>

                  <div>
                    <h4 className="text-sm text-slate-200">Codex model per agent size</h4>
                    <p className="text-xs text-slate-500 mt-0.5">Leave empty to use Codex’s own default. The agent’s size already decides how hard Codex thinks (low, medium or high effort).</p>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 mt-2">
                      {TIERS.map(t => (
                        <label key={t.id} className="text-xs text-slate-500">
                          {t.label}
                          <input type="text" value={models[t.id]} onChange={e => setModels(m => ({ ...m, [t.id]: e.target.value }))} placeholder="default" spellCheck={false} className={`${INPUT} w-full mt-1 font-mono`} />
                        </label>
                      ))}
                    </div>
                    <button className={`${PRIMARY} mt-2`} disabled={TIERS.every(t => models[t.id].trim() === config.codexModels[t.id])} onClick={() => save({ codexModels: models }, 'Codex models saved')}>Save models</button>
                  </div>

                  <div>
                    <h4 className="text-sm text-slate-200">Ports</h4>
                    <p className="text-xs text-slate-500 mt-0.5">Only change these if another program already uses them. A change takes effect the next time you start the dashboard, and its address changes with it.</p>
                    <div className="flex items-end gap-2 mt-2 flex-wrap">
                      <label className="text-xs text-slate-500">
                        Dashboard page
                        <input type="number" value={ports.ui} disabled={config.portsLocked.ui} onChange={e => setPorts(p => ({ ...p, ui: e.target.value }))} className={`${INPUT} w-32 block mt-1`} />
                      </label>
                      <label className="text-xs text-slate-500">
                        Dashboard server
                        <input type="number" value={ports.api} disabled={config.portsLocked.api} onChange={e => setPorts(p => ({ ...p, api: e.target.value }))} className={`${INPUT} w-32 block mt-1`} />
                      </label>
                      <button
                        className={PRIMARY}
                        disabled={ports.ui === String(config.savedPorts.ui) && ports.api === String(config.savedPorts.api)}
                        onClick={() => save({ ports: { ui: Number(ports.ui), api: Number(ports.api) } }, 'Ports saved. Restart the dashboard to use them.')}
                      >
                        Save ports
                      </button>
                    </div>
                    <p className="text-xs text-slate-600 mt-1.5">
                      Running now on {config.ports.ui} and {config.ports.api}.
                      {(config.portsLocked.ui || config.portsLocked.api) && ' A port set by an environment variable cannot be changed here.'}
                    </p>
                  </div>

                  <div>
                    <h4 className="text-sm text-slate-200">Where things are kept</h4>
                    <p className="text-xs text-slate-500 mt-1">Settings and keys: <span className="font-mono text-slate-400 break-all">{config.configFile}</span></p>
                    <p className="text-xs text-slate-500 mt-1">Project list, reports and agent notes: <span className="font-mono text-slate-400 break-all">{config.dataDir}</span></p>
                  </div>

                  <div>
                    <h4 className="text-sm text-slate-200">Change the dashboard itself</h4>
                    <p className="text-xs text-slate-500 mt-0.5">Opens the dashboard’s own code with your assistant, so you can ask it for changes.</p>
                    <button className={`${BUTTON} mt-2`} onClick={() => { onEditDashboard(); onClose() }}>Open the dashboard’s code</button>
                  </div>
                </div>
              )}
            </section>
          </>
        )}
      </div>
    </div>
  )
}
