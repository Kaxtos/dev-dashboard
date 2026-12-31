import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import os from 'os'
import path from 'path'
import { readFileSync } from 'fs'

// Same order as config-file.js: environment variable, then the saved setting, then the default.
function savedPorts(): { uiPort?: number; apiPort?: number; remoteAccess?: boolean } {
  try {
    const dir = process.env.DASHBOARD_CONFIG_DIR || path.join(os.homedir(), '.dev-dashboard')
    return JSON.parse(readFileSync(path.join(dir, 'config.json'), 'utf8'))
  } catch {
    return {}
  }
}
const saved = savedPorts()
const uiPort = Number(process.env.DASHBOARD_PORT) || Number(saved.uiPort) || 4011
const apiPort = Number(process.env.DASHBOARD_API_PORT) || Number(saved.apiPort) || 5330

const serverOptions = {
  port: uiPort,
  // Loopback only: remote devices reach the dashboard through `tailscale serve`, which
  // forwards your Tailscale devices (and nobody else) to this port.
  host: '127.0.0.1',
  // Hostnames the dashboard may be opened under via Tailscale, when "Use the dashboard from
  // my other devices" is on in Settings. Read at start, so a change needs a restart.
  allowedHosts: saved.remoteAccess === true ? [os.hostname().toLowerCase(), '.ts.net'] : [],
  proxy: {
    '/api': {
      target: `http://127.0.0.1:${apiPort}`,
      changeOrigin: true,
      ws: true, // dashboard terminals stream over /api/terminals/:id/ws
    },
  },
}

export default defineConfig({
  plugins: [react()],
  server: serverOptions,   // npm run dev
  preview: serverOptions,  // npm start (serves the built page)
})
