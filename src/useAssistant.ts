import { useEffect, useState } from 'react'

// The coding assistant the dashboard opens by default, chosen in Setup.
export interface Assistant {
  id: 'claude' | 'codex'
  name: string            // "Claude Code" or "Codex"
  short: string           // label for small buttons
  instructionFile: string // CLAUDE.md or AGENTS.md
}

const FALLBACK: Assistant = { id: 'claude', name: 'Claude Code', short: 'Claude', instructionFile: 'CLAUDE.md' }

let current: Assistant = FALLBACK
let loaded = false
const listeners = new Set<(a: Assistant) => void>()

// Re-read the choice from the server (call after Setup changes it).
export function refreshAssistant() {
  loaded = true
  fetch('/api/config')
    .then(r => r.json())
    .then(c => {
      const id = c.defaultCli === 'codex' ? 'codex' : 'claude'
      current = {
        id,
        name: c.assistantName || (id === 'codex' ? 'Codex' : 'Claude Code'),
        short: id === 'codex' ? 'Codex' : 'Claude',
        instructionFile: c.instructionFile || (id === 'codex' ? 'AGENTS.md' : 'CLAUDE.md'),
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
