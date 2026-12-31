import { useEffect, useState } from 'react'

// Folder new projects are created in. Comes from the server (setting or ~/Projects).
export function useProjectsRoot(): string {
  const [root, setRoot] = useState('')
  useEffect(() => {
    fetch('/api/config')
      .then(r => r.json())
      .then(c => setRoot(String(c.projectsRoot || '').replace(/[\\/]+$/, '')))
      .catch(() => {})
  }, [])
  return root
}

// Joins a folder and a name with the separator that folder already uses (\ on Windows, / elsewhere).
export function joinPath(root: string, name: string): string {
  return `${root}${root.includes('\\') ? '\\' : '/'}${name}`
}
