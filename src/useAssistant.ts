import { useEffect, useState } from 'react'

// The coding assistant the dashboard opens by default, chosen in Setup.
export interface Assistant {
  id: 'claude' | 'codex' | 'grok'
  name: string            // "Claude Code", "Codex" or "Grok"
  short: string           // label for small buttons
  instructionFile: string // CLAUDE.md or AGENTS.md
}

const FALLBACK: Assistant = { id: 'claude', name: 'Claude Code', short: 'Claude', instructionFile: 'CLAUDE.md' }

const KNOWN: Record<Assistant['id'], Omit<Assistant, 'id'>> = {
  claude: { name: 'Claude Code', short: 'Claude', instructionFile: 'CLAUDE.md' },
  codex: { name: 'Codex', short: 'Codex', instructionFile: 'AGENTS.md' },
  grok: { name: 'Grok', short: 'Grok', instructionFile: 'AGENTS.md' },
}

let current: Assistant = FALLBACK
let loaded = false
const listeners = new Set<(a: Assistant) => void>()

// Re-read the choice from the server (call after Setup changes it).
export function refreshAssistant() {
  loaded = true
  fetch('/api/config')
    .then(r => r.json())
    .then(c => {
      const id: Assistant['id'] = c.defaultCli === 'codex' || c.defaultCli === 'grok' ? c.defaultCli : 'claude'
      current = {
        id,
        name: c.assistantName || KNOWN[id].name,
        short: KNOWN[id].short,
        instructionFile: c.instructionFile || KNOWN[id].instructionFile,
      }
      listeners.forEach(fn => fn(current))
    })
    .catch(() => {})
}

export function useAssistant(): Assistant {
  const [assistant, setAssistant] = useState(current)
  useEffect(() => {
    listeners.add(setAssistant)
    if (!loaded) refreshAssistant()
    else setAssistant(current)
    return () => { listeners.delete(setAssistant) }
  }, [])
  return assistant
}
