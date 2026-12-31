import { useState, useEffect, useCallback, useRef } from 'react'
import { useAssistant } from '../useAssistant'
import { PROJECT_CATEGORIES } from '../categories'
import { Project } from '../types'
import DepartmentRoom from './DepartmentRoom'
import MeetingRoomPanel from './MeetingRoomPanel'
import AgentOffice, { type AgentJobState } from './AgentOffice'
import AgentTerminal, { type TerminalEntry } from './AgentTerminal'

type Tab = 'overview' | 'rooms' | 'live' | 'meetings' | 'env' | 'notes' | 'files' | 'edit'

interface EnvVar { key: string; value: string; hidden: boolean }
interface Link { label: string; url: string }
interface FileEntry { name: string; ext: string; size: number; modified: number; path: string }
interface AgentTemplate { id: string; name: string; emoji: string; category: string; color: string; description: string; slashCommand: string }

interface ApiField { key: string; label: string; placeholder: string; required: boolean; type: 'secret' | 'url' | 'text'; hint?: string }
interface ApiTemplate { id: string; name: string; icon: string; color: string; fields: ApiField[] }

const API_TEMPLATES: ApiTemplate[] = [
  { id: 'anthropic', name: 'Claude (Anthropic)', icon: '✦', color: '#d4a574', fields: [{ key: 'ANTHROPIC_API_KEY', label: 'API Key', placeholder: 'sk-ant-api03-...', required: true, type: 'secret', hint: 'console.anthropic.com → API Keys' }] },
  { id: 'openai', name: 'OpenAI', icon: '⬡', color: '#10a37f', fields: [{ key: 'OPENAI_API_KEY', label: 'API Key', placeholder: 'sk-proj-...', required: true, type: 'secret', hint: 'platform.openai.com → API Keys' }, { key: 'OPENAI_ORG_ID', label: 'Organization ID', placeholder: 'org-...', required: false, type: 'text', hint: 'Optional — for organization accounts' }] },
  { id: 'stripe', name: 'Stripe', icon: '💳', color: '#635bff', fields: [{ key: 'STRIPE_SECRET_KEY', label: 'Secret Key', placeholder: 'sk_live_...', required: true, type: 'secret', hint: 'dashboard.stripe.com → Developers → API Keys' }, { key: 'STRIPE_PUBLISHABLE_KEY', label: 'Publishable Key', placeholder: 'pk_live_...', required: true, type: 'text', hint: 'Safe to expose in frontend' }, { key: 'STRIPE_WEBHOOK_SECRET', label: 'Webhook Secret', placeholder: 'whsec_...', required: false, type: 'secret' }] },
  { id: 'firebase', name: 'Firebase', icon: '🔥', color: '#ff9800', fields: [{ key: 'VITE_FIREBASE_API_KEY', label: 'API Key', placeholder: 'AIzaSy...', required: true, type: 'text', hint: 'Project Settings → General → Web app' }, { key: 'VITE_FIREBASE_AUTH_DOMAIN', label: 'Auth Domain', placeholder: 'project.firebaseapp.com', required: true, type: 'text' }, { key: 'VITE_FIREBASE_PROJECT_ID', label: 'Project ID', placeholder: 'my-project-id', required: true, type: 'text' }, { key: 'VITE_FIREBASE_STORAGE_BUCKET', label: 'Storage Bucket', placeholder: 'my-project.appspot.com', required: true, type: 'text' }, { key: 'VITE_FIREBASE_MESSAGING_SENDER_ID', label: 'Sender ID', placeholder: '123456789', required: true, type: 'text' }, { key: 'VITE_FIREBASE_APP_ID', label: 'App ID', placeholder: '1:123:web:abc', required: true, type: 'text' }] },
  { id: 'telegram', name: 'Telegram Bot', icon: '✈️', color: '#2aabee', fields: [{ key: 'TELEGRAM_BOT_TOKEN', label: 'Bot Token', placeholder: '123456:ABC-DEF...', required: true, type: 'secret', hint: 'Get from @BotFather on Telegram' }, { key: 'TELEGRAM_WEBHOOK_URL', label: 'Webhook URL', placeholder: 'https://your-domain.com/webhook', required: false, type: 'url' }] },
  { id: 'supabase', name: 'Supabase', icon: '⚡', color: '#3ecf8e', fields: [{ key: 'VITE_SUPABASE_URL', label: 'Project URL', placeholder: 'https://xxxx.supabase.co', required: true, type: 'url', hint: 'Project → Settings → API' }, { key: 'VITE_SUPABASE_ANON_KEY', label: 'Anon / Public Key', placeholder: 'eyJhbGc...', required: true, type: 'secret' }, { key: 'SUPABASE_SERVICE_ROLE_KEY', label: 'Service Role Key', placeholder: 'eyJhbGc...', required: false, type: 'secret', hint: 'Server-side only' }] },
  { id: 'gemini', name: 'Google Gemini', icon: '♊', color: '#4285f4', fields: [{ key: 'GEMINI_API_KEY', label: 'API Key', placeholder: 'AIzaSy...', required: true, type: 'secret', hint: 'aistudio.google.com → Get API Key' }] },
  { id: 'resend', name: 'Resend', icon: '📧', color: '#e2e8f0', fields: [{ key: 'RESEND_API_KEY', label: 'API Key', placeholder: 're_...', required: true, type: 'secret', hint: 'resend.com → API Keys' }, { key: 'FROM_EMAIL', label: 'From Email', placeholder: 'hello@yourdomain.com', required: false, type: 'text' }] },
  { id: 'twilio', name: 'Twilio / WhatsApp', icon: '📱', color: '#f22f46', fields: [{ key: 'TWILIO_ACCOUNT_SID', label: 'Account SID', placeholder: 'AC...', required: true, type: 'text', hint: 'console.twilio.com → Account Info' }, { key: 'TWILIO_AUTH_TOKEN', label: 'Auth Token', placeholder: '', required: true, type: 'secret' }, { key: 'TWILIO_PHONE_NUMBER', label: 'Phone / WhatsApp Number', placeholder: '+1234567890', required: false, type: 'text' }] },
  { id: 'github', name: 'GitHub', icon: '🐙', color: '#888', fields: [{ key: 'GITHUB_TOKEN', label: 'Personal Access Token', placeholder: 'ghp_...', required: true, type: 'secret', hint: 'Settings → Developer settings → Personal access tokens' }, { key: 'GITHUB_CLIENT_ID', label: 'OAuth Client ID', placeholder: '', required: false, type: 'text' }, { key: 'GITHUB_CLIENT_SECRET', label: 'OAuth Client Secret', placeholder: '', required: false, type: 'secret' }] },
  { id: 'twitter', name: 'Twitter / X', icon: '𝕏', color: '#000000', fields: [{ key: 'TWITTER_API_KEY', label: 'API Key', placeholder: '', required: true, type: 'secret', hint: 'developer.twitter.com → Projects & Apps → Keys' }, { key: 'TWITTER_API_SECRET', label: 'API Secret', placeholder: '', required: true, type: 'secret' }, { key: 'TWITTER_ACCESS_TOKEN', label: 'Access Token', placeholder: '', required: true, type: 'secret' }, { key: 'TWITTER_ACCESS_SECRET', label: 'Access Token Secret', placeholder: '', required: true, type: 'secret' }] },
  { id: 'instagram', name: 'Instagram', icon: '📸', color: '#E1306C', fields: [{ key: 'INSTAGRAM_ACCESS_TOKEN', label: 'Access Token', placeholder: '', required: true, type: 'secret', hint: 'Meta for Developers → Graph API → User Token' }, { key: 'INSTAGRAM_BUSINESS_ID', label: 'Business Account ID', placeholder: '123456789', required: true, type: 'text', hint: 'Instagram Business Account ID (not username)' }] },
  { id: 'linkedin', name: 'LinkedIn', icon: '💼', color: '#0A66C2', fields: [{ key: 'LINKEDIN_ACCESS_TOKEN', label: 'Access Token', placeholder: '', required: true, type: 'secret', hint: 'LinkedIn Developer Portal → Auth → OAuth 2.0 token' }, { key: 'LINKEDIN_PERSON_ID', label: 'Person URN ID', placeholder: 'abc123xyz', required: true, type: 'text', hint: 'Your LinkedIn member ID (from API or profile URL)' }] },
  { id: 'facebook', name: 'Facebook Page', icon: '👥', color: '#1877F2', fields: [{ key: 'FACEBOOK_PAGE_TOKEN', label: 'Page Access Token', placeholder: '', required: true, type: 'secret', hint: 'Meta for Developers → Graph API → Page Token' }, { key: 'FACEBOOK_PAGE_ID', label: 'Page ID', placeholder: '123456789', required: true, type: 'text', hint: 'Facebook Page ID (from Page Settings → About)' }] },
]

const PRESET_COLORS = ['#10b981', '#3b82f6', '#8b5cf6', '#f43f5e', '#f59e0b', '#6366f1', '#f97316', '#14b8a6', '#ec4899', '#eab308', '#06b6d4', '#0ea5e9']
const PRESET_EMOJIS = ['🚀', '💡', '🛠️', '🤖', '📦', '💰', '🏠', '🎓', '⚖️', '🔨', '🐱', '🧸', '🏘️', '📋', '💊', '🏛️', '📊', '🌐', '🔐', '⚡', '🎯', '💎', '🌿', '🛋️']

const DEPARTMENT_META: Record<string, { icon: string; color: string }> = {
  Marketing: { icon: '📢', color: '#ec4899' },
  'Content Creation': { icon: '🎨', color: '#8b5cf6' },
  Development: { icon: '⚙️', color: '#3b82f6' },
  Business: { icon: '💼', color: '#7c3aed' },
}

interface Props {
  project: Project
  onClose: () => void
  onProjectUpdated: () => void
  onRemoved: (name: string) => void
  onLaunch: (id: string) => void
  onStop: (id: string) => void
  onClaude: (id: string, name: string) => void
  onBuild: (id: string) => void
  onVSCode: (id: string, name: string) => void
  onDeploy: (id: string, name: string) => void
  onView: (url: string) => void
}

export default function ProjectHQ({
  project, onClose, onProjectUpdated, onRemoved,
  onLaunch, onStop, onClaude, onBuild, onVSCode, onDeploy, onView,
}: Props) {
  const assistant = useAssistant()
  const [tab, setTab] = useState<Tab>('overview')

  // ── Env state ──
  const [envVars, setEnvVars] = useState<EnvVar[]>([])
  const [envLoading, setEnvLoading] = useState(true)
  const [envSaving, setEnvSaving] = useState(false)
  const [envMsg, setEnvMsg] = useState<{ text: string; type: 'ok' | 'err' } | null>(null)
  const [activeApiId, setActiveApiId] = useState<string | null>(null)
  const [apiFieldValues, setApiFieldValues] = useState<Record<string, string>>({})

  // ── Profile state ──
  const [notes, setNotes] = useState('')
  const [links, setLinks] = useState<Link[]>([])
  const [profileLoading, setProfileLoading] = useState(true)
  const [profileSaving, setProfileSaving] = useState(false)
  const [profileMsg, setProfileMsg] = useState<{ text: string; type: 'ok' | 'err' } | null>(null)

  // ── Edit state ──
  const [editName, setEditName] = useState(project.name)
  const [editDesc, setEditDesc] = useState(project.description)
  const [editEmoji, setEditEmoji] = useState(project.emoji)
  const [editColor, setEditColor] = useState(project.color)
  const [editStack, setEditStack] = useState<string[]>(project.stack)
  const [editStackInput, setEditStackInput] = useState('')
  const [editCategory, setEditCategory] = useState(project.category)
  const [editStartCmd, setEditStartCmd] = useState(project.startCmd)
  const [editDeployCmd, setEditDeployCmd] = useState('')
  const [editPort, setEditPort] = useState(String(project.defaultPort ?? ''))
  const [editPortless, setEditPortless] = useState(project.portless)
  const [editSaving, setEditSaving] = useState(false)
  const [editMsg, setEditMsg] = useState<{ text: string; type: 'ok' | 'err' } | null>(null)

  // ── Rooms state ──
  const [agentTemplates, setAgentTemplates] = useState<AgentTemplate[]>([])
  const [installedAgents, setInstalledAgents] = useState<Set<string>>(new Set())
  const [files, setFiles] = useState<FileEntry[]>([])
  const [filesLoading, setFilesLoading] = useState(false)
  const [toastMsg, setToastMsg] = useState<{ text: string; type: 'success' | 'error' } | null>(null)

  // ── Live tab state ──
  const [liveJobs, setLiveJobs] = useState<AgentJobState[]>([])
  const [selectedRunAgentId, setSelectedRunAgentId] = useState('')
  const [runTask, setRunTask] = useState('')
  const [activeJobId, setActiveJobId] = useState<string | null>(null)
  const [activeJobAgentId, setActiveJobAgentId] = useState<string | null>(null)
  const [jobLog, setJobLog] = useState<string[]>([])
  const [removing, setRemoving] = useState(false)
  const [confirmRemove, setConfirmRemove] = useState(false)
  const jobLogEndRef = useRef<HTMLDivElement>(null)

  // ── Terminal / Activity log state ──
  const [terminalEntries, setTerminalEntries] = useState<TerminalEntry[]>([])
  const [devLogs, setDevLogs] = useState<string[]>([])

  // ── Document viewer state ──
  const [docViewer, setDocViewer] = useState<{ agentId: string; filename: string; content: string; agentName: string; model?: string } | null>(null)
  const [docViewerLoading, setDocViewerLoading] = useState(false)

  const showToast = useCallback((text: string, type: 'success' | 'error' = 'success') => {
    setToastMsg({ text, type })
    setTimeout(() => setToastMsg(null), 3000)
  }, [])

  const fetchFiles = useCallback(async () => {
    setFilesLoading(true)
    try {
      const res = await fetch(`/api/projects/${project.id}/files`)
      const data = await res.json()
      setFiles(data.files || [])
    } catch { /* ignore */ }
    setFilesLoading(false)
  }, [project.id])

  // Fetch all data on mount
  useEffect(() => {
    fetch(`/api/projects/${project.id}/env`)
      .then(r => r.json())
      .then(d => setEnvVars((d.vars || []).map((v: { key: string; value: string }) => ({ ...v, hidden: true }))))
      .catch(() => {})
      .finally(() => setEnvLoading(false))

    fetch(`/api/projects/${project.id}/profile`)
      .then(r => r.json())
      .then(d => { setNotes(d.notes || ''); setLinks(d.links || []) })
      .catch(() => {})
      .finally(() => setProfileLoading(false))

    Promise.all([
      fetch('/api/agents/templates').then(r => r.json()),
      fetch('/api/agents/installed').then(r => r.json()),
    ]).then(([tpls, inst]) => {
      setAgentTemplates(tpls)
      setInstalledAgents(new Set(inst.installed || []))
    }).catch(() => {})

    fetchFiles()

  }, [project.id, fetchFiles])

  // ── Fetch activity log + dev server logs for terminal ──
  useEffect(() => {
    // Initial fetch of activity log
    fetch(`/api/projects/${project.id}/activity`)
      .then(r => r.json())
      .then(d => setTerminalEntries(d.entries || []))
      .catch(() => {})

    // Poll activity log every 2s when on live tab
    const iv = setInterval(() => {
      if (tab !== 'live') return
      fetch(`/api/projects/${project.id}/activity`)
        .then(r => r.json())
        .then(d => setTerminalEntries(d.entries || []))
        .catch(() => {})
    }, 2000)
    return () => clearInterval(iv)
  }, [project.id, tab])

  // Poll dev server logs
  useEffect(() => {
    if (tab !== 'live') return
    const fetchDevLogs = () => {
      fetch(`/api/projects/${project.id}/logs`)
        .then(r => r.json())
        .then(d => setDevLogs(d.logs || []))
        .catch(() => {})
    }
    fetchDevLogs()
    const iv = setInterval(fetchDevLogs, 2000)
    return () => clearInterval(iv)
  }, [project.id, tab])

  // ── Live tab helpers ──
  // Takes the project off the dashboard. Its folder and files stay exactly as they are.
  const removeProject = useCallback(async () => {
    setRemoving(true)
    try {
      const res = await fetch(`/api/projects/${project.id}`, { method: 'DELETE' })
      const data = await res.json()
      if (!res.ok || data.error) throw new Error(data.error || 'Could not remove the project')
      onRemoved(project.name)
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Could not remove the project', 'error')
      setRemoving(false)
    }
  }, [project.id, project.name, onRemoved, showToast])

  // Refresh files when switching to files tab
  useEffect(() => {
    if (tab === 'files') fetchFiles()
  }, [tab, fetchFiles])

  // Open any file by name in the doc viewer
  const handleFileClick = useCallback(async (filename: string) => {
    setDocViewerLoading(true)
    try {
      const res = await fetch(`/api/projects/${project.id}/files/${encodeURIComponent(filename)}`)
      const data = await res.json()
      const agentId = filename.replace(/^AGENT_MEMORY_/, '').replace(/[-_][0-9]{4}-[0-9]{2}-[0-9]{2}\.md$/, '').replace(/\.md$/, '')
      const agent = agentTemplates.find(a => a.id === agentId)
      setDocViewer({ agentId: agentId || 'file', filename, content: data.content, agentName: agent?.name ?? filename })
    } catch { showToast('Failed to load file', 'error') }
    setDocViewerLoading(false)
  }, [project.id, agentTemplates, showToast])

  const handleDocumentClick = useCallback(async (agentId: string) => {
    const job = liveJobs.find(j => j.agentId === agentId)
    const filename = job?.outputFile
    if (!filename) {
      // Fallback: find the most recent file with agentId prefix
      const match = files.filter(f => f.name.startsWith(agentId)).sort((a, b) => b.modified - a.modified)[0]
      if (!match) { showToast('No output file found', 'error'); return }
      setDocViewerLoading(true)
      try {
        const res = await fetch(`/api/projects/${project.id}/files/${encodeURIComponent(match.name)}`)
        const data = await res.json()
        const agent = agentTemplates.find(a => a.id === agentId)
        setDocViewer({ agentId, filename: match.name, content: data.content, agentName: agent?.name ?? agentId, model: job?.model })
      } catch { showToast('Failed to load file', 'error') }
      setDocViewerLoading(false)
      return
    }
    setDocViewerLoading(true)
    try {
      const res = await fetch(`/api/projects/${project.id}/files/${encodeURIComponent(filename)}`)
      const data = await res.json()
      const agent = agentTemplates.find(a => a.id === agentId)
      setDocViewer({ agentId, filename, content: data.content, agentName: agent?.name ?? agentId, model: job?.model })
    } catch { showToast('Failed to load file', 'error') }
    setDocViewerLoading(false)
  }, [liveJobs, files, project.id, agentTemplates, showToast])

  const handleRunAgent = useCallback(async (agentId?: string, task?: string) => {
    const aid = agentId || selectedRunAgentId
    const t = task || runTask
    if (!aid || !t.trim()) return
    try {
      const res = await fetch(`/api/projects/${project.id}/agents/run`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ agentId: aid, task: t.trim() }),
      })
      if (!res.ok) {
        const d = await res.json()
        showToast(d.error || 'Failed to start agent', 'error')
        return
      }
      const { jobId, model, provider, tier } = await res.json()
      setActiveJobId(jobId)
      setActiveJobAgentId(aid)
      setLiveJobs(prev => [...prev.filter(j => j.agentId !== aid), { agentId: aid, state: 'working', speechText: 'Starting...', model, provider }])
      setJobLog([`▶ ${model} via ${provider} (${tier} tier)`])
      if (tab !== 'live') setTab('live')
    } catch { showToast('Network error', 'error') }
  }, [selectedRunAgentId, runTask, project.id, tab, showToast])

  // SSE subscription for active job
  useEffect(() => {
    if (!activeJobId || !activeJobAgentId) return
    const agentId = activeJobAgentId
    const es = new EventSource(`/api/agents/jobs/${activeJobId}/stream`)
    es.onmessage = (e) => {
      const ev = JSON.parse(e.data)

      // Derive speech text from event
      let speech: string | null = null
      if (ev.type === 'tool_use') {
        if (ev.name === 'write_file') speech = `Writing ${ev.input?.filename || 'file'}...`
        else if (ev.name === 'read_file') speech = `Reading ${ev.input?.filename || 'file'}...`
        else if (ev.name === 'list_files') speech = 'Scanning files...'
        else speech = `Using ${ev.name}...`
      } else if (ev.type === 'text' && ev.content) {
        const t = ev.content.trim()
        speech = t.slice(0, 50) + (t.length > 50 ? '...' : '')
      } else if (ev.type === 'done') {
        speech = '✓ Done!'
      } else if (ev.type === 'error') {
        speech = `⚠ ${(ev.message || 'Error').slice(0, 40)}`
      }

      if (speech) {
        setLiveJobs(prev => prev.map(j => j.agentId === agentId ? { ...j, speechText: speech! } : j))
      }

      if (ev.type === 'done' || ev.type === 'error' || ev.type === 'cancelled') {
        const finalState = ev.type === 'done' ? 'done' : ev.type === 'error' ? 'error' : 'idle'
        setLiveJobs(prev => prev.map(j => j.agentId === agentId
          ? { ...j, state: finalState as AgentJobState['state'], outputFile: ev.outputFile ?? j.outputFile }
          : j))
      }

      setJobLog(prev => {
        let line: string | null = null
        if (ev.type === 'text') line = `💬 ${(ev.content || '').slice(0, 120)}`
        else if (ev.type === 'tool_use') line = `🔧 ${ev.name}(${ev.input ? JSON.stringify(ev.input).slice(0, 80) : ''})`
        else if (ev.type === 'tool_result') line = `  ↳ ${JSON.stringify(ev.result || {}).slice(0, 100)}`
        else if (ev.type === 'done') line = '✓ Complete'
        else if (ev.type === 'error') line = `✗ Error: ${ev.message}`
        else if (ev.type === 'cancelled') line = '⊘ Cancelled'
        return line !== null ? [...prev.slice(-100), line] : prev
      })

      if (ev.type === 'done' || ev.type === 'error' || ev.type === 'cancelled') {
        es.close()
        setActiveJobId(null)
        setActiveJobAgentId(null)
        fetchFiles()
      }
    }
    es.onerror = () => { es.close(); setActiveJobId(null); setActiveJobAgentId(null) }
    return () => es.close()
  }, [activeJobId, activeJobAgentId, fetchFiles])

  // Scroll job log to bottom
  useEffect(() => {
    jobLogEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [jobLog])

  // ── Env helpers ──
  const addEnvVar = () => setEnvVars(prev => [...prev, { key: '', value: '', hidden: false }])
  const updateEnvVar = (i: number, f: 'key' | 'value', v: string) => setEnvVars(prev => prev.map((x, idx) => idx === i ? { ...x, [f]: v } : x))
  const toggleHide = (i: number) => setEnvVars(prev => prev.map((x, idx) => idx === i ? { ...x, hidden: !x.hidden } : x))
  const removeEnvVar = (i: number) => setEnvVars(prev => prev.filter((_, idx) => idx !== i))

  const openApiTemplate = (id: string) => {
    if (activeApiId === id) { setActiveApiId(null); return }
    setActiveApiId(id)
    const tpl = API_TEMPLATES.find(t => t.id === id)!
    const prefilled: Record<string, string> = {}
    for (const f of tpl.fields) { prefilled[f.key] = envVars.find(v => v.key === f.key)?.value ?? '' }
    setApiFieldValues(prefilled)
  }

  const addApiToEnv = () => {
    const tpl = API_TEMPLATES.find(t => t.id === activeApiId)
    if (!tpl) return
    const newVars = tpl.fields.filter(f => apiFieldValues[f.key]?.trim()).map(f => ({ key: f.key, value: apiFieldValues[f.key].trim(), hidden: f.type === 'secret' }))
    if (newVars.length === 0) return
    setEnvVars(prev => {
      const existingKeys = new Set(prev.map(v => v.key))
      const toAdd = newVars.filter(v => !existingKeys.has(v.key))
      const updated = prev.map(v => { const r = newVars.find(n => n.key === v.key); return r ? { ...v, value: r.value } : v })
      return [...updated, ...toAdd]
    })
    setActiveApiId(null)
    setApiFieldValues({})
  }

  const saveEnv = async () => {
    setEnvSaving(true)
    setEnvMsg(null)
    try {
      const res = await fetch(`/api/projects/${project.id}/env`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ vars: envVars.filter(v => v.key.trim()), replace: true }) })
      setEnvMsg(res.ok ? { text: '.env saved', type: 'ok' } : { text: 'Failed to save', type: 'err' })
    } catch { setEnvMsg({ text: 'Network error', type: 'err' }) }
    setEnvSaving(false)
    setTimeout(() => setEnvMsg(null), 3000)
  }

  // ── Profile helpers ──
  const addLink = () => setLinks(prev => [...prev, { label: '', url: '' }])
  const updateLink = (i: number, f: 'label' | 'url', v: string) => setLinks(prev => prev.map((l, idx) => idx === i ? { ...l, [f]: v } : l))
  const removeLink = (i: number) => setLinks(prev => prev.filter((_, idx) => idx !== i))

  const saveProfile = async () => {
    setProfileSaving(true)
    setProfileMsg(null)
    try {
      const res = await fetch(`/api/projects/${project.id}/profile`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ notes, links: links.filter(l => l.url.trim()) }) })
      setProfileMsg(res.ok ? { text: 'Profile saved', type: 'ok' } : { text: 'Failed to save', type: 'err' })
    } catch { setProfileMsg({ text: 'Network error', type: 'err' }) }
    setProfileSaving(false)
    setTimeout(() => setProfileMsg(null), 3000)
  }

  // ── Edit helpers ──
  const addEditStackItem = () => {
    const item = editStackInput.trim()
    if (item && !editStack.includes(item)) setEditStack(prev => [...prev, item])
    setEditStackInput('')
  }

  const saveEdit = async () => {
    setEditSaving(true)
    setEditMsg(null)
    try {
      const res = await fetch(`/api/projects/${project.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: editName, description: editDesc, emoji: editEmoji, color: editColor, stack: editStack, category: editCategory, startCmd: editStartCmd, deployCmd: editDeployCmd || null, defaultPort: editPortless ? null : parseInt(editPort) || null, portless: editPortless }) })
      if (res.ok) { setEditMsg({ text: 'Project updated', type: 'ok' }); onProjectUpdated() }
      else { const d = await res.json(); setEditMsg({ text: d.error || 'Failed to save', type: 'err' }) }
    } catch { setEditMsg({ text: 'Network error', type: 'err' }) }
    setEditSaving(false)
    setTimeout(() => setEditMsg(null), 3000)
  }

  // ── Rooms helpers ──
  const handleInstallAgent = async (id: string) => {
    const send = (replace: boolean) => fetch('/api/agents/install', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, replace }) })
    let res = await send(false)
    let data = await res.json()
    // The user already has their own skill with this name: ask before replacing it
    if (res.status === 409 && data.error === 'skill_exists') {
      if (!window.confirm(`${data.message}\n\nReplace it with the dashboard's agent? Your version is kept beside it as a .backup file.`)) return
      res = await send(true)
      data = await res.json()
    }
    if (res.ok) {
      setInstalledAgents(prev => new Set([...prev, id]))
      showToast(`Installed — use ${data.invoke || data.slashCommand} in ${assistant.name}`)
    } else {
      showToast(data.message || 'Install failed', 'error')
    }
  }

  const handleLaunchAgent = async (id: string, name: string) => {
    const res = await fetch(`/api/agents/launch/${id}`, { method: 'POST' })
    if (res.ok) showToast(`Opening ${assistant.name} for ${name}...`)
    else showToast('Agent not installed', 'error')
  }


  const { id, name, emoji, color, bg, description, category, stack, status, running, url, deployable, portless, userCreated } = project
  const statusColor = status === 'running' ? '#10b981' : status === 'starting' ? '#f59e0b' : status === 'error' ? '#ef4444' : '#475569'
  const statusLabel = status === 'running' ? 'Running' : status === 'starting' ? 'Starting...' : status === 'error' ? 'Error' : 'Stopped'

  const tabs: { key: Tab; label: string; disabled?: boolean }[] = [
    { key: 'overview', label: '📋 Overview' },
    { key: 'rooms', label: '🤖 Agent Teams' },
    { key: 'live', label: '▶ Run an Agent' },
    { key: 'meetings', label: '🗓️ Meetings' },
    { key: 'files', label: `📁 Files${files.length > 0 ? ` (${files.length})` : ''}` },
    { key: 'env', label: '🔑 Keys (.env)' },
    { key: 'notes', label: '📝 Notes' },
    { key: 'edit', label: '⚙ Settings', disabled: !userCreated },
  ]

  // Installed agent list for Live tab
  const installedAgentsList = agentTemplates.filter(a => installedAgents.has(a.id))

  // Group templates by category
  const templatesByCategory = agentTemplates.reduce<Record<string, AgentTemplate[]>>((acc, t) => {
    if (!acc[t.category]) acc[t.category] = []
    acc[t.category].push(t)
    return acc
  }, {})

  return (
    <div className="fixed inset-0 z-[100] bg-[#020617] overflow-y-auto flex flex-col">

      {/* ── Top bar ── */}
      <div className="sticky top-0 z-20 bg-[#020617]/95 border-b border-slate-800 backdrop-blur-md">
        <div className="max-w-[1400px] mx-auto px-6 py-4 flex items-center gap-4">
          <button
            onClick={onClose}
            className="flex items-center gap-1.5 text-xs text-slate-500 hover:text-slate-300 transition-colors flex-shrink-0"
          >
            ← Dashboard
          </button>

          <div className="w-px h-4 bg-slate-700 flex-shrink-0" />

          <div
            className="w-9 h-9 rounded-lg flex items-center justify-center text-lg flex-shrink-0"
            style={{ background: bg }}
          >
            {emoji}
          </div>
          <div className="flex-1 min-w-0">
            <h1 className="text-sm font-bold text-white truncate">{name}</h1>
            <div className="flex items-center gap-2 mt-0.5">
              <span className="w-1.5 h-1.5 rounded-full" style={{ background: statusColor }} />
              <span className="text-xs" style={{ color: statusColor }}>{statusLabel}</span>
              <span className="text-xs text-slate-700">·</span>
              <span className="text-xs px-1.5 py-0.5 rounded" style={{ background: `${color}20`, color }}>{category}</span>
            </div>
          </div>

          {/* Quick actions */}
          <div className="flex items-center gap-2 flex-shrink-0">
            {!running ? (
              <button onClick={() => onLaunch(id)} className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700/50 transition-all">
                ▶ Launch
              </button>
            ) : (
              <button onClick={() => onStop(id)} className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-red-900/30 hover:bg-red-900/50 text-red-400 border border-red-800/50 transition-all">
                ■ Stop
              </button>
            )}
            {!portless && url && (
              <button onClick={() => onView(url)} className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700/50 transition-all">
                🌐 View
              </button>
            )}
            <button onClick={() => onBuild(id)} title="Chat next to a live preview of this project" className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-emerald-800/50 bg-emerald-950/40 hover:bg-emerald-900/40 text-emerald-400 transition-all">
              💬 Build
            </button>
            <button onClick={() => onVSCode(id, name)} className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-sky-800/50 bg-sky-950/40 hover:bg-sky-900/40 text-sky-400 transition-all">
              VS Code
            </button>
            <button onClick={() => onClaude(id, name)} className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-violet-800/50 bg-violet-950/40 hover:bg-violet-900/40 text-violet-400 transition-all">
              ✦ {assistant.short}
            </button>
            {deployable && (
              <button onClick={() => onDeploy(id, name)} className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-orange-800/50 bg-orange-950/40 hover:bg-orange-900/40 text-orange-400 transition-all">
                Deploy
              </button>
            )}
          </div>
        </div>

        {/* Tab nav */}
        <div className="max-w-[1400px] mx-auto px-6 flex gap-0.5 border-t border-slate-800/60">
          {tabs.map(t => (
            <button
              key={t.key}
              onClick={() => !t.disabled && setTab(t.key)}
              className={`px-4 py-2.5 text-xs font-medium transition-colors border-b-2 -mb-px ${
                tab === t.key ? 'border-sky-500 text-sky-400' : 'border-transparent text-slate-500 hover:text-slate-300'
              } ${t.disabled ? 'opacity-40 cursor-not-allowed' : ''}`}
              disabled={t.disabled}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {/* ── Tab content ── */}
      <div className="flex-1 max-w-[1400px] mx-auto w-full px-6 py-8">

        {/* ── OVERVIEW TAB ── */}
        {tab === 'overview' && (
          <div className="max-w-2xl flex flex-col gap-6">
            <p className="text-sm text-slate-400 leading-relaxed">{description}</p>

            <div>
              <p className="text-xs font-medium text-slate-500 mb-2 uppercase tracking-wider">Stack</p>
              <div className="flex flex-wrap gap-1.5">
                {stack.map(tech => (
                  <span key={tech} className="text-xs px-2 py-0.5 rounded-md bg-slate-800 text-slate-400 border border-slate-700/50">{tech}</span>
                ))}
              </div>
            </div>

            <div>
              <p className="text-xs font-medium text-slate-500 mb-1.5 uppercase tracking-wider">Directory</p>
              <button
                onClick={() => navigator.clipboard?.writeText(project.dir)}
                title="Click to copy"
                className="w-full text-left font-mono text-xs text-slate-400 bg-slate-800/60 border border-slate-700/50 rounded-lg px-3 py-2 hover:border-slate-600 transition-colors"
              >
                {project.dir}
              </button>
            </div>

            {links.filter(l => l.url).length > 0 && (
              <div>
                <p className="text-xs font-medium text-slate-500 mb-2 uppercase tracking-wider">Links</p>
                <div className="flex flex-col gap-1.5">
                  {links.filter(l => l.url).map((link, i) => (
                    <a key={i} href={link.url} target="_blank" rel="noopener noreferrer" className="flex items-center gap-2 text-xs text-sky-400 hover:text-sky-300 bg-slate-800/60 px-3 py-2 rounded-lg border border-slate-700/40 hover:border-slate-600 transition-all">
                      🔗 {link.label || link.url}<span className="ml-auto text-slate-600">↗</span>
                    </a>
                  ))}
                </div>
              </div>
            )}

            {notes && (
              <div>
                <p className="text-xs font-medium text-slate-500 mb-1.5 uppercase tracking-wider">Notes</p>
                <p className="text-xs text-slate-400 leading-relaxed whitespace-pre-wrap bg-slate-800/40 rounded-lg px-3 py-2 border border-slate-700/30">{notes}</p>
              </div>
            )}
          </div>
        )}

        {/* ── ROOMS TAB ── */}
        {tab === 'rooms' && (
          <div className="flex flex-col gap-6">
            <div className="flex items-center gap-3 text-xs text-slate-500">
              <span>🏢 Department Rooms — each room shows agents from that category and recent output files</span>
              {filesLoading && <span className="text-slate-700">Loading files...</span>}
              <button onClick={fetchFiles} className="ml-auto text-slate-600 hover:text-slate-400 transition-colors">↻ Refresh files</button>
            </div>

            {/* Floor plan grid */}
            <div
              className="rounded-2xl p-6"
              style={{
                background: 'radial-gradient(circle, #1e293b 1px, transparent 1px)',
                backgroundSize: '24px 24px',
                backgroundColor: '#0a0f1a',
              }}
            >
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4 gap-4">
                {Object.entries(DEPARTMENT_META).map(([cat, meta]) => {
                  const catTemplates = templatesByCategory[cat] || []
                  if (catTemplates.length === 0) return null
                  return (
                    <DepartmentRoom
                      key={cat}
                      category={cat}
                      icon={meta.icon}
                      color={meta.color}
                      agents={catTemplates}
                      installed={installedAgents}
                      files={files}
                      running={running}
                      onLaunchAgent={handleLaunchAgent}
                      onInstallAgent={handleInstallAgent}
                      onViewFile={() => setTab('meetings')}
                      onRunAgent={(agentId, task) => { handleRunAgent(agentId, task) }}
                    />
                  )
                })}
              </div>
            </div>
          </div>
        )}

        {/* ── LIVE TAB ── */}
        {tab === 'live' && (
          <div className="flex flex-col gap-4">

            <p className="text-xs text-slate-500">
              Agents run on your {assistant.name} sign-in. Optional API keys and what agents are allowed to do are under <span className="text-slate-300">⚙ Settings</span> on the dashboard.
            </p>

            {/* Run controls */}
            <div className="flex items-center gap-3 p-3 rounded-xl bg-slate-800/40 border border-slate-700/40">
              <select value={selectedRunAgentId} onChange={e => setSelectedRunAgentId(e.target.value)}
                className="bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-200 focus:outline-none focus:border-slate-500 flex-shrink-0">
                <option value="">Select agent...</option>
                {installedAgentsList.map(a => (
                  <option key={a.id} value={a.id}>{a.emoji} {a.name}</option>
                ))}
              </select>
              <input value={runTask} onChange={e => setRunTask(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') handleRunAgent() }}
                placeholder="What should this agent do? (press Enter or click Run)"
                className="flex-1 bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-200 placeholder-slate-600 focus:outline-none focus:border-slate-500" />
              {activeJobId ? (
                <button onClick={() => fetch(`/api/agents/jobs/${activeJobId}/cancel`, { method: 'POST' })}
                  className="px-4 py-2 rounded-lg text-xs font-medium bg-red-900/40 hover:bg-red-900/60 text-red-400 border border-red-800/50 transition-all flex-shrink-0">
                  ■ Cancel
                </button>
              ) : (
                <button onClick={() => handleRunAgent()} disabled={!selectedRunAgentId || !runTask.trim()}
                  className="px-4 py-2 rounded-lg text-xs font-medium bg-emerald-900/40 hover:bg-emerald-900/60 text-emerald-400 border border-emerald-800/50 transition-all disabled:opacity-50 flex-shrink-0">
                  ▶ Run
                </button>
              )}
            </div>

            {/* Model tier info */}
            {selectedRunAgentId && (() => {
              const tpl = agentTemplates.find(a => a.id === selectedRunAgentId)
              if (!tpl) return null
              const tier = (tpl as AgentTemplate & { modelTier?: string }).modelTier
              const tierColor = tier === 'light' ? 'text-emerald-500' : tier === 'medium' ? 'text-sky-400' : 'text-amber-400'
              const tierLabel = tier === 'light' ? '✦ Light — free model (Gemini/Groq)' : tier === 'medium' ? '◆ Medium — haiku or Gemini Flash' : '● Heavy — Sonnet 5, Opus 5 for bug-detective/code-reviewer (Anthropic required)'
              return <p className={`text-xs ${tierColor} -mt-2`}>{tierLabel}</p>
            })()}

            {/* ═══ SPLIT LAYOUT: Agent Office + Terminal ═══ */}
            <div className="grid grid-cols-1 xl:grid-cols-[1fr_420px] gap-4" style={{ minHeight: '580px' }}>

              {/* LEFT: Agent Office canvas */}
              <div className="flex flex-col gap-4">
                <AgentOffice
                  agents={installedAgentsList}
                  jobs={liveJobs}
                  onAgentClick={id => setSelectedRunAgentId(id)}
                  onDocumentClick={handleDocumentClick}
                />

                {/* Completed jobs — quick-open buttons */}
                {liveJobs.filter(j => j.state === 'done' && j.outputFile).length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    <span className="text-xs text-slate-600 self-center">📄 Outputs:</span>
                    {liveJobs.filter(j => j.state === 'done' && j.outputFile).map(j => {
                      const tpl = agentTemplates.find(a => a.id === j.agentId)
                      return (
                        <button key={j.agentId} onClick={() => handleDocumentClick(j.agentId)}
                          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs border border-emerald-800/50 bg-emerald-950/40 text-emerald-400 hover:bg-emerald-900/40 transition-all">
                          {tpl?.emoji} {tpl?.name ?? j.agentId} — {j.outputFile}
                        </button>
                      )
                    })}
                  </div>
                )}
              </div>

              {/* RIGHT: Integrated Terminal */}
              <div style={{ height: '580px' }}>
                <AgentTerminal
                  entries={terminalEntries}
                  devLogs={devLogs}
                  projectName={name}
                  projectEmoji={emoji}
                  isRunning={running}
                  activeAgent={activeJobAgentId}
                />
              </div>
            </div>
          </div>
        )}

        {/* ── DOCUMENT VIEWER OVERLAY ── */}
        {docViewer && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4" style={{ background: 'rgba(0,0,0,0.7)' }}>
            <div className="w-full max-w-3xl max-h-[85vh] flex flex-col rounded-2xl border border-slate-700/60 overflow-hidden" style={{ background: '#0d1117' }}>
              {/* Header */}
              <div className="flex items-center justify-between px-5 py-3 border-b border-slate-800">
                <div className="flex items-center gap-3">
                  <span className="text-lg">{agentTemplates.find(a => a.id === docViewer.agentId)?.emoji ?? '📄'}</span>
                  <div>
                    <div className="text-sm font-semibold text-white">{docViewer.agentName}</div>
                    <div className="text-xs text-slate-500 font-mono">{docViewer.filename}</div>
                  </div>
                  {docViewer.model && (
                    <span className="text-xs px-2 py-0.5 rounded-full bg-slate-800 text-slate-400 border border-slate-700/50">{docViewer.model.replace('models/', '')}</span>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => { navigator.clipboard?.writeText(docViewer.content); showToast('Copied to clipboard') }}
                    className="text-xs px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-400 border border-slate-700/50 transition-all"
                  >
                    Copy
                  </button>
                  <button onClick={() => setDocViewer(null)} className="text-slate-500 hover:text-white text-xl leading-none px-1 transition-colors">×</button>
                </div>
              </div>

              {/* Content */}
              <div className="flex-1 overflow-y-auto p-5">
                <div className="prose prose-invert prose-sm max-w-none">
                  {docViewer.content.split('\n').map((line, i) => {
                    if (line.startsWith('# '))     return <h1 key={i} className="text-xl font-bold text-white mt-4 mb-2">{line.slice(2)}</h1>
                    if (line.startsWith('## '))    return <h2 key={i} className="text-lg font-semibold text-slate-200 mt-3 mb-1.5">{line.slice(3)}</h2>
                    if (line.startsWith('### '))   return <h3 key={i} className="text-base font-semibold text-slate-300 mt-2 mb-1">{line.slice(4)}</h3>
                    if (line.startsWith('**') && line.endsWith('**')) return <p key={i} className="font-bold text-slate-200">{line.slice(2, -2)}</p>
                    if (line.startsWith('- ') || line.startsWith('* ')) return <li key={i} className="text-slate-300 ml-4">{line.slice(2)}</li>
                    if (line.startsWith('---'))    return <hr key={i} className="border-slate-700 my-3" />
                    if (line.trim() === '')        return <div key={i} className="h-2" />
                    return <p key={i} className="text-slate-300 leading-relaxed">{line}</p>
                  })}
                </div>
              </div>

              {/* Footer word count */}
              <div className="px-5 py-2 border-t border-slate-800 flex items-center justify-between">
                <span className="text-xs text-slate-600">{docViewer.content.split(/\s+/).filter(Boolean).length} words · {docViewer.content.length} chars</span>
                <button onClick={() => setDocViewer(null)} className="text-xs text-slate-600 hover:text-slate-400 transition-colors">Close</button>
              </div>
            </div>
          </div>
        )}

        {docViewerLoading && (
          <div className="fixed inset-0 z-50 flex items-center justify-center" style={{ background: 'rgba(0,0,0,0.5)' }}>
            <div className="text-slate-400 text-sm animate-pulse">Loading document...</div>
          </div>
        )}

        {/* ── FILES TAB ── */}
        {tab === 'files' && (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <p className="text-xs text-slate-500">
                {files.length} file{files.length !== 1 ? 's' : ''} in project directory — click any file to read it
              </p>
              <button
                onClick={fetchFiles}
                className="text-xs px-3 py-1.5 rounded-lg border border-slate-700/50 bg-slate-800/40 hover:bg-slate-700/40 text-slate-400 transition-all"
              >
                ↻ Refresh
              </button>
            </div>

            {filesLoading ? (
              <div className="text-center py-10 text-slate-500 text-sm animate-pulse">Loading files...</div>
            ) : files.length === 0 ? (
              <div className="text-center py-12 text-slate-600">
                <div className="text-3xl mb-3">📁</div>
                <p className="text-sm">No files yet</p>
                <p className="text-xs mt-1">Run an agent or create a meeting to generate output files</p>
              </div>
            ) : (() => {
              // Group files by type
              const groups: Record<string, typeof files> = {
                'Agent Memory': [],
                'Agent Outputs': [],
                'Report Files': [],
                'Meetings': [],
                'Config & Briefs': [],
                'Other': [],
              }
              for (const f of files) {
                if (f.name.startsWith('AGENT_MEMORY_')) groups['Agent Memory'].push(f)
                else if (f.name.startsWith('CEO_')) groups['Report Files'].push(f)
                else if (f.name.startsWith('MEETING_') || f.name.startsWith('meeting-')) groups['Meetings'].push(f)
                else if (f.name === 'CLAUDE.md' || f.name === 'AGENT_BRIEF.md' || f.name === 'CEO_TASKS.md') groups['Config & Briefs'].push(f)
                else if (['.md', '.txt'].includes(f.ext)) groups['Agent Outputs'].push(f)
                else groups['Other'].push(f)
              }

              const groupColors: Record<string, string> = {
                'Agent Memory': 'text-violet-400 border-violet-800/30',
                'Agent Outputs': 'text-sky-400 border-sky-800/30',
                'Report Files': 'text-amber-400 border-amber-800/30',
                'Meetings': 'text-emerald-400 border-emerald-800/30',
                'Config & Briefs': 'text-slate-400 border-slate-700/30',
                'Other': 'text-slate-500 border-slate-800/30',
              }
              const groupIcons: Record<string, string> = {
                'Agent Memory': '🧠',
                'Agent Outputs': '📄',
                'Report Files': '👔',
                'Meetings': '🗓️',
                'Config & Briefs': '📋',
                'Other': '📎',
              }

              return Object.entries(groups).map(([groupName, groupFiles]) => {
                if (groupFiles.length === 0) return null
                return (
                  <div key={groupName}>
                    <div className="flex items-center gap-2 mb-2">
                      <span className="text-sm">{groupIcons[groupName]}</span>
                      <span className={`text-xs font-semibold uppercase tracking-wider ${groupColors[groupName].split(' ')[0]}`}>{groupName}</span>
                      <span className="text-slate-700 text-xs">{groupFiles.length}</span>
                      <div className={`flex-1 h-px border-t ${groupColors[groupName].split(' ')[1]}`} />
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2">
                      {groupFiles.map(f => (
                        <button
                          key={f.name}
                          onClick={() => handleFileClick(f.name)}
                          className="flex items-center gap-3 px-4 py-3 rounded-xl bg-slate-900/60 border border-slate-800/60 hover:border-slate-600/60 hover:bg-slate-800/40 transition-all text-left group"
                        >
                          <span className="text-lg flex-shrink-0">
                            {f.ext === '.md' ? '📝' : f.ext === '.json' ? '📊' : f.ext === '.txt' ? '📄' : f.ext === '.log' ? '📜' : '📎'}
                          </span>
                          <div className="flex-1 min-w-0">
                            <p className="text-xs font-medium text-slate-200 truncate group-hover:text-white transition-colors">{f.name}</p>
                            <p className="text-[10px] text-slate-600 mt-0.5">
                              {(f.size / 1024).toFixed(1)} KB · {new Date(f.modified).toLocaleDateString()} {new Date(f.modified).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                            </p>
                          </div>
                          <span className="text-slate-700 text-xs opacity-0 group-hover:opacity-100 transition-opacity flex-shrink-0">Open →</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )
              })
            })()}
          </div>
        )}

        {/* ── MEETING ROOM TAB ── */}
        {tab === 'meetings' && (
          <div className="max-w-3xl">
            <MeetingRoomPanel
              projectId={project.id}
              installedAgents={agentTemplates.filter(t => installedAgents.has(t.id))}
              files={files}
              onToast={showToast}
              onRefreshFiles={fetchFiles}
            />
          </div>
        )}

        {/* ── ENV TAB ── */}
        {tab === 'env' && (
          <div className="max-w-2xl flex flex-col gap-4">
            {/* API quick-add */}
            <div>
              <p className="text-xs font-medium text-slate-400 mb-2 uppercase tracking-wider">Quick-add Popular API</p>
              <div className="grid grid-cols-5 gap-1.5">
                {API_TEMPLATES.map(tpl => (
                  <button key={tpl.id} onClick={() => openApiTemplate(tpl.id)} title={tpl.name}
                    className={`flex flex-col items-center gap-1 px-2 py-2.5 rounded-lg text-xs transition-all border ${activeApiId === tpl.id ? 'border-current bg-slate-700' : 'border-slate-700/50 bg-slate-800/60 hover:bg-slate-800 hover:border-slate-600'}`}
                    style={{ color: activeApiId === tpl.id ? tpl.color : undefined }}
                  >
                    <span className="text-base leading-none">{tpl.icon}</span>
                    <span className="text-slate-500 text-[10px] leading-tight text-center line-clamp-1">{tpl.name.split(' ')[0]}</span>
                  </button>
                ))}
              </div>
              {activeApiId && (() => {
                const tpl = API_TEMPLATES.find(t => t.id === activeApiId)!
                return (
                  <div className="mt-3 rounded-xl border p-4 flex flex-col gap-3" style={{ borderColor: tpl.color + '40', background: tpl.color + '08' }}>
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2"><span className="text-base">{tpl.icon}</span><span className="text-sm font-medium text-white">{tpl.name}</span></div>
                      <button onClick={() => setActiveApiId(null)} className="text-slate-500 hover:text-slate-300 text-lg leading-none">×</button>
                    </div>
                    {tpl.fields.map(field => (
                      <div key={field.key}>
                        <div className="flex items-center gap-1.5 mb-1">
                          <label className="text-xs font-medium text-slate-300">{field.label}</label>
                          {field.required ? <span className="text-red-400 text-xs">*</span> : <span className="text-slate-600 text-xs">(optional)</span>}
                        </div>
                        <input type={field.type === 'secret' ? 'password' : 'text'} value={apiFieldValues[field.key] ?? ''} onChange={e => setApiFieldValues(prev => ({ ...prev, [field.key]: e.target.value }))} placeholder={field.placeholder} className="w-full bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-xs font-mono text-slate-200 placeholder-slate-600 focus:outline-none focus:border-slate-500" />
                        {field.hint && <p className="text-xs text-slate-600 mt-0.5">{field.hint}</p>}
                        <p className="text-xs text-slate-700 mt-0.5 font-mono">{field.key}</p>
                      </div>
                    ))}
                    <button onClick={addApiToEnv} className="flex items-center justify-center gap-2 px-4 py-2 rounded-lg text-xs font-medium text-white transition-all" style={{ background: tpl.color }}>+ Add {tpl.name} to .env</button>
                  </div>
                )
              })()}
            </div>

            <div className="border-t border-slate-800 pt-1">
              <div className="flex items-center justify-between mb-3">
                <div>
                  <h3 className="text-xs font-medium text-slate-400 uppercase tracking-wider">All Variables</h3>
                  <p className="text-xs text-slate-600 mt-0.5">Stored in <span className="font-mono">.env</span></p>
                </div>
                <button onClick={addEnvVar} className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700/50 transition-all">+ Add Custom</button>
              </div>
              {envLoading ? <p className="text-xs text-slate-600 py-4 text-center">Loading...</p> : envVars.length === 0 ? (
                <div className="text-center py-6 text-slate-600"><p className="text-sm mb-1">No .env file yet</p><p className="text-xs">Quick-add an API above or add a custom variable</p></div>
              ) : (
                <div className="flex flex-col gap-2">
                  {envVars.map((v, i) => (
                    <div key={i} className="flex items-center gap-2 bg-slate-800/60 border border-slate-700/40 rounded-lg px-3 py-2">
                      <input type="text" value={v.key} onChange={e => updateEnvVar(i, 'key', e.target.value)} placeholder="KEY" className="w-48 bg-transparent text-xs font-mono text-slate-300 placeholder-slate-600 focus:outline-none border-r border-slate-700 pr-2 mr-1 flex-shrink-0" />
                      <input type={v.hidden ? 'password' : 'text'} value={v.value} onChange={e => updateEnvVar(i, 'value', e.target.value)} placeholder="value" className="flex-1 bg-transparent text-xs font-mono text-slate-400 placeholder-slate-600 focus:outline-none min-w-0" />
                      <button onClick={() => toggleHide(i)} className="text-slate-600 hover:text-slate-400 text-xs px-1 transition-colors flex-shrink-0" title={v.hidden ? 'Show' : 'Hide'}>{v.hidden ? '👁' : '🙈'}</button>
                      <button onClick={() => removeEnvVar(i)} className="text-slate-700 hover:text-red-400 text-xs px-1 transition-colors flex-shrink-0" title="Remove">🗑</button>
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div className="text-xs text-slate-600 bg-slate-800/30 border border-slate-700/30 rounded-lg px-3 py-2">Values stored as plain text in your project's .env file</div>
            <div className="flex items-center gap-3">
              <button onClick={saveEnv} disabled={envSaving} className="flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-medium bg-emerald-600 hover:bg-emerald-500 text-white transition-all disabled:opacity-50">
                {envSaving ? 'Saving...' : 'Save .env'}
              </button>
              {envMsg && <span className={`text-xs ${envMsg.type === 'ok' ? 'text-emerald-400' : 'text-red-400'}`}>{envMsg.text}</span>}
            </div>
          </div>
        )}

        {/* ── NOTES TAB ── */}
        {tab === 'notes' && (
          <div className="max-w-2xl flex flex-col gap-5">
            <div>
              <label className="block text-xs font-medium text-slate-400 mb-1.5">Notes</label>
              {profileLoading ? <p className="text-xs text-slate-600">Loading...</p> : (
                <textarea value={notes} onChange={e => setNotes(e.target.value)} placeholder="Add notes about this project..." rows={10} className="w-full bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-sm text-slate-200 placeholder-slate-600 focus:outline-none focus:border-slate-500 resize-none" />
              )}
            </div>
            <div>
              <div className="flex items-center justify-between mb-2">
                <label className="text-xs font-medium text-slate-400">Links</label>
                <button onClick={addLink} className="text-xs text-slate-500 hover:text-slate-300 transition-colors">+ Add Link</button>
              </div>
              <div className="flex flex-col gap-2">
                {links.map((link, i) => (
                  <div key={i} className="flex items-center gap-2">
                    <input type="text" value={link.label} onChange={e => updateLink(i, 'label', e.target.value)} placeholder="Label" className="w-32 bg-slate-800 border border-slate-700 rounded-lg px-2 py-1.5 text-xs text-slate-200 placeholder-slate-600 focus:outline-none focus:border-slate-500" />
                    <input type="text" value={link.url} onChange={e => updateLink(i, 'url', e.target.value)} placeholder="https://..." className="flex-1 bg-slate-800 border border-slate-700 rounded-lg px-2 py-1.5 text-xs text-slate-200 placeholder-slate-600 focus:outline-none focus:border-slate-500 font-mono" />
                    <button onClick={() => removeLink(i)} className="text-slate-600 hover:text-red-400 text-xs transition-colors">🗑</button>
                  </div>
                ))}
                {links.length === 0 && <p className="text-xs text-slate-600">No links yet</p>}
              </div>
            </div>
            <div className="flex items-center gap-3">
              <button onClick={saveProfile} disabled={profileSaving} className="flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-medium bg-emerald-600 hover:bg-emerald-500 text-white transition-all disabled:opacity-50">
                {profileSaving ? 'Saving...' : 'Save'}
              </button>
              {profileMsg && <span className={`text-xs ${profileMsg.type === 'ok' ? 'text-emerald-400' : 'text-red-400'}`}>{profileMsg.text}</span>}
            </div>
          </div>
        )}

        {/* ── EDIT TAB ── */}
        {tab === 'edit' && (
          <div className="max-w-2xl flex flex-col gap-4">
            {!userCreated ? (
              <div className="text-center py-12 text-slate-500">
                <p className="text-sm mb-1">Built-in project</p>
                <p className="text-xs">Only API keys and notes can be edited for built-in projects.</p>
              </div>
            ) : (
              <>
                <div>
                  <label className="block text-xs font-medium text-slate-400 mb-1.5">Project Name</label>
                  <input type="text" value={editName} onChange={e => setEditName(e.target.value)} className="w-full bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-sm text-slate-200 focus:outline-none focus:border-slate-500" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-400 mb-1.5">Description</label>
                  <textarea value={editDesc} onChange={e => setEditDesc(e.target.value)} rows={3} className="w-full bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-sm text-slate-200 focus:outline-none focus:border-slate-500 resize-none" />
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-medium text-slate-400 mb-1.5">Icon</label>
                    <div className="flex flex-wrap gap-1">
                      {PRESET_EMOJIS.slice(0, 16).map(e => (
                        <button key={e} type="button" onClick={() => setEditEmoji(e)} className={`w-7 h-7 rounded flex items-center justify-center text-sm transition-all ${editEmoji === e ? 'bg-slate-600 ring-1 ring-slate-400' : 'bg-slate-800 hover:bg-slate-700'}`}>{e}</button>
                      ))}
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-400 mb-1.5">Color</label>
                    <div className="flex flex-wrap gap-1.5 items-center">
                      {PRESET_COLORS.map(c => (
                        <button key={c} type="button" onClick={() => setEditColor(c)} className={`w-5 h-5 rounded-full border-2 transition-all ${editColor === c ? 'border-white scale-110' : 'border-transparent'}`} style={{ background: c }} />
                      ))}
                      <input type="color" value={editColor} onChange={e => setEditColor(e.target.value)} className="w-5 h-5 rounded-full cursor-pointer bg-transparent border-0" />
                    </div>
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-400 mb-1.5">Category</label>
                  <select value={editCategory} onChange={e => setEditCategory(e.target.value)} className="w-full bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-sm text-slate-200 focus:outline-none focus:border-slate-500">
                    {[...new Set([...PROJECT_CATEGORIES, editCategory])].filter(Boolean).map(c => <option key={c} value={c}>{c}</option>)}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-400 mb-1.5">Tech Stack</label>
                  <div className="flex gap-2 mb-2">
                    <input type="text" value={editStackInput} onChange={e => setEditStackInput(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addEditStackItem() } }} placeholder="Add tech…" className="flex-1 bg-slate-800 border border-slate-700 rounded-lg px-3 py-1.5 text-sm text-slate-200 placeholder-slate-600 focus:outline-none focus:border-slate-500" />
                    <button type="button" onClick={addEditStackItem} className="px-3 py-1.5 rounded-lg bg-slate-700 hover:bg-slate-600 text-slate-300 text-sm">+</button>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {editStack.map(item => (
                      <span key={item} className="flex items-center gap-1 text-xs px-2 py-0.5 rounded-md bg-slate-800 text-slate-300 border border-slate-700">
                        {item}<button type="button" onClick={() => setEditStack(s => s.filter(x => x !== item))} className="text-slate-500 hover:text-red-400 ml-0.5">×</button>
                      </span>
                    ))}
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <label className="text-xs font-medium text-slate-400">Port</label>
                      <label className="flex items-center gap-1 text-xs text-slate-500 cursor-pointer">
                        <input type="checkbox" checked={editPortless} onChange={e => setEditPortless(e.target.checked)} className="rounded" /> No web page
                      </label>
                    </div>
                    <input type="number" value={editPortless ? '' : editPort} onChange={e => setEditPort(e.target.value)} disabled={editPortless} className="w-full bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-sm text-slate-200 focus:outline-none focus:border-slate-500 disabled:opacity-40" />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-400 mb-1.5">Start Command</label>
                    <input type="text" value={editStartCmd} onChange={e => setEditStartCmd(e.target.value)} className="w-full bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-sm font-mono text-slate-200 focus:outline-none focus:border-slate-500" />
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-400 mb-1.5">Deploy Command (optional)</label>
                  <input type="text" value={editDeployCmd} onChange={e => setEditDeployCmd(e.target.value)} placeholder="e.g. firebase deploy" className="w-full bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-sm font-mono text-slate-200 placeholder-slate-600 focus:outline-none focus:border-slate-500" />
                </div>
                <div className="flex items-center gap-3 pt-2">
                  <button onClick={saveEdit} disabled={editSaving} className="flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-medium bg-emerald-600 hover:bg-emerald-500 text-white transition-all disabled:opacity-50">
                    {editSaving ? 'Saving...' : 'Save Changes'}
                  </button>
                  {editMsg && <span className={`text-xs ${editMsg.type === 'ok' ? 'text-emerald-400' : 'text-red-400'}`}>{editMsg.text}</span>}
                </div>
                <div className="mt-6 pt-5 border-t border-slate-800">
                  <h4 className="text-sm text-slate-200">Remove from the dashboard</h4>
                  <p className="text-xs text-slate-500 mt-1">Takes this project’s card away. The folder and all its files stay on your computer.</p>
                  {!confirmRemove ? (
                    <button onClick={() => setConfirmRemove(true)} className="mt-2 px-3 py-2 rounded-lg text-xs font-medium border border-red-800/50 bg-red-950/30 hover:bg-red-900/40 text-red-300">
                      Remove from dashboard
                    </button>
                  ) : (
                    <div className="mt-2 flex items-center gap-2 flex-wrap">
                      <span className="text-xs text-slate-300">Remove {project.name}? You can add it back any time with “Add Existing”.</span>
                      <button onClick={removeProject} disabled={removing} className="px-3 py-2 rounded-lg text-xs font-medium bg-red-700 hover:bg-red-600 text-white disabled:opacity-50">
                        {removing ? 'Removing…' : 'Yes, remove it'}
                      </button>
                      <button onClick={() => setConfirmRemove(false)} disabled={removing} className="px-3 py-2 rounded-lg text-xs font-medium border border-slate-600 text-slate-200 hover:bg-slate-700">Keep it</button>
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        )}
      </div>

      {/* Toast */}
      {toastMsg && (
        <div className={`fixed bottom-6 right-6 z-[200] px-4 py-2.5 rounded-lg text-sm font-medium shadow-lg border ${toastMsg.type === 'success' ? 'bg-slate-800 border-slate-700 text-slate-200' : 'bg-red-900/80 border-red-700 text-red-200'}`}>
          {toastMsg.text}
        </div>
      )}
    </div>
  )
}
