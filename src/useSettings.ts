import { useEffect, useState } from 'react'

// What the dashboard needs to know about the saved settings to decide what to show.
export interface Settings {
  loaded: boolean
  extras: { reports: boolean; social: boolean; telegram: boolean }
}

let current: Settings = { loaded: false, extras: { reports: false, social: false, telegram: false } }
let requested = false
const listeners = new Set<(s: Settings) => void>()

// Re-read the settings from the server (call after Settings changes them).
export function refreshSettings() {
  requested = true
  fetch('/api/config')
    .then(r => r.json())
    .then(c => {
      current = { loaded: true, extras: { reports: !!c.extras?.reports, social: !!c.extras?.social, telegram: !!c.extras?.telegram } }
      listeners.forEach(fn => fn(current))
    })
    .catch(() => {})
}

export function useSettings(): Settings {
  const [settings, setSettings] = useState(current)
  useEffect(() => {
    listeners.add(setSettings)
    if (!requested) refreshSettings()
    else setSettings(current)
    return () => { listeners.delete(setSettings) }
  }, [])
  return settings
}
