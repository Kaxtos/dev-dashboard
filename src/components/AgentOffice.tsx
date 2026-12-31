import { useRef, useEffect } from 'react'

export interface AgentCharacter {
  id: string
  name: string
  emoji: string
  color: string
  category: string
}

export interface AgentJobState {
  agentId: string
  state: 'working' | 'done' | 'error' | 'idle'
  speechText: string
  model?: string
  provider?: string
  outputFile?: string
}

interface Props {
  agents: AgentCharacter[]
  jobs: AgentJobState[]
  onAgentClick?: (id: string) => void
  onDocumentClick?: (agentId: string) => void
}

interface Particle {
  x: number; y: number; vx: number; vy: number
  color: string; alpha: number; born: number; size: number
}

const DEPT_META: Record<string, { color: string; wallColor: string; label: string; zone: [number, number] }> = {
  'Marketing':        { color: '#ec4899', wallColor: '#9d174d', label: '📢 Marketing',        zone: [0, 0] },
  'Content Creation': { color: '#8b5cf6', wallColor: '#5b21b6', label: '🎨 Content Studio',   zone: [1, 0] },
  'Development':      { color: '#3b82f6', wallColor: '#1d4ed8', label: '⚙️ Development',      zone: [0, 1] },
  'Business':         { color: '#7c3aed', wallColor: '#4c1d95', label: '💼 Business HQ',       zone: [1, 1] },
}

const CANVAS_H = 580
const COLS = 3
const CELL_W = 110
const CELL_H = 106

function hexToRgb(hex: string) {
  const r = parseInt(hex.slice(1, 3), 16)
  const g = parseInt(hex.slice(3, 5), 16)
  const b = parseInt(hex.slice(5, 7), 16)
  return { r, g, b }
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.lineTo(x + w - r, y)
  ctx.quadraticCurveTo(x + w, y, x + w, y + r)
  ctx.lineTo(x + w, y + h - r)
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h)
  ctx.lineTo(x + r, y + h)
  ctx.quadraticCurveTo(x, y + h, x, y + h - r)
  ctx.lineTo(x, y + r)
  ctx.quadraticCurveTo(x, y, x + r, y)
  ctx.closePath()
}

function drawRoom(
  ctx: CanvasRenderingContext2D,
  rx: number, ry: number, rw: number, rh: number,
  meta: typeof DEPT_META[string],
  timestamp: number,
) {
  const { r, g, b } = hexToRgb(meta.color)

  // Floor fill (dark blue-gray)
  ctx.fillStyle = '#0d1520'
  ctx.fillRect(rx, ry, rw, rh)

  // Floor tiles
  const tile = 32
  for (let tx = rx; tx < rx + rw; tx += tile) {
    for (let ty = ry; ty < ry + rh; ty += tile) {
      const alt = (Math.floor((tx - rx) / tile) + Math.floor((ty - ry) / tile)) % 2
      ctx.fillStyle = alt ? 'rgba(255,255,255,0.018)' : 'rgba(0,0,0,0.12)'
      ctx.fillRect(tx, ty, tile, tile)
      ctx.strokeStyle = 'rgba(255,255,255,0.04)'
      ctx.lineWidth = 0.5
      ctx.strokeRect(tx, ty, tile, tile)
    }
  }

  // Wall at top (thick colored stripe)
  const wh = 18
  const { r: wr, g: wg, b: wb } = hexToRgb(meta.wallColor)
  ctx.fillStyle = `rgb(${wr},${wg},${wb})`
  ctx.fillRect(rx, ry, rw, wh)

  // Brick pattern on wall
  ctx.fillStyle = 'rgba(0,0,0,0.18)'
  for (let bx = 0; bx < rw; bx += 22) ctx.fillRect(rx + bx, ry, 1, wh)
  ctx.fillRect(rx, ry + 9, rw, 1)
  for (let bx = 11; bx < rw; bx += 22) ctx.fillRect(rx + bx, ry + 9, 1, 9)

  // Wall highlights top edge
  ctx.fillStyle = 'rgba(255,255,255,0.1)'
  ctx.fillRect(rx, ry, rw, 1)

  // Room label sign on wall
  ctx.save()
  const lblW = ctx.measureText(meta.label).width + 16
  const lblX = rx + 10
  const lblY = ry + 3
  roundRect(ctx, lblX, lblY, lblW, 12, 3)
  ctx.fillStyle = `rgba(0,0,0,0.35)`
  ctx.fill()
  ctx.font = 'bold 8px sans-serif'
  ctx.fillStyle = 'rgba(255,255,255,0.92)'
  ctx.textAlign = 'left'
  ctx.textBaseline = 'middle'
  ctx.fillText(meta.label, lblX + 8, lblY + 6)
  ctx.restore()

  // Left wall stripe
  ctx.fillStyle = `rgba(${r},${g},${b},0.3)`
  ctx.fillRect(rx, ry + wh, 5, rh - wh)

  // Skirting board (bottom)
  ctx.fillStyle = `rgba(${r},${g},${b},0.15)`
  ctx.fillRect(rx, ry + rh - 4, rw, 4)

  // Corner plant (bottom-right)
  drawPlant(ctx, rx + rw - 24, ry + rh - 34, timestamp, meta.color)
}

function drawPlant(ctx: CanvasRenderingContext2D, x: number, y: number, timestamp: number, accentColor: string) {
  // Pot
  ctx.fillStyle = '#92400e'
  roundRect(ctx, x - 7, y + 10, 14, 12, 2)
  ctx.fill()
  ctx.strokeStyle = '#451a03'
  ctx.lineWidth = 0.5
  ctx.stroke()
  // Soil
  ctx.fillStyle = '#78350f'
  ctx.fillRect(x - 6, y + 10, 12, 3)
  // Stems
  const sway = Math.sin(timestamp / 3500) * 1.5
  ctx.strokeStyle = '#16a34a'
  ctx.lineWidth = 1.5
  ctx.beginPath(); ctx.moveTo(x, y + 10); ctx.lineTo(x + sway, y + 2); ctx.stroke()
  ctx.beginPath(); ctx.moveTo(x, y + 10); ctx.lineTo(x - 5 + sway, y); ctx.stroke()
  ctx.beginPath(); ctx.moveTo(x, y + 10); ctx.lineTo(x + 5 + sway * 0.5, y + 4); ctx.stroke()
  // Leaves
  const { r, g, b } = hexToRgb(accentColor)
  ctx.fillStyle = '#22c55e'
  ctx.beginPath(); ctx.ellipse(x + sway, y - 1, 7, 4, -0.3, 0, Math.PI * 2); ctx.fill()
  ctx.fillStyle = '#16a34a'
  ctx.beginPath(); ctx.ellipse(x - 5 + sway, y + 1, 6, 3, 0.4, 0, Math.PI * 2); ctx.fill()
  ctx.beginPath(); ctx.ellipse(x + 5 + sway * 0.5, y + 5, 6, 3, -0.4, 0, Math.PI * 2); ctx.fill()
  // Subtle color accent leaf
  ctx.fillStyle = `rgba(${r},${g},${b},0.4)`
  ctx.beginPath(); ctx.ellipse(x + sway, y - 1, 4, 2, -0.3, 0, Math.PI * 2); ctx.fill()
}

function drawWorkstation(
  ctx: CanvasRenderingContext2D,
  cx: number, cy: number,
  agent: AgentCharacter,
  state: AgentJobState['state'],
  job: AgentJobState | undefined,
  timestamp: number,
  agentIdx: number,
  hasDoc: boolean,
) {
  const { r, g, b } = hexToRgb(agent.color)

  // === CHAIR (back of character, south side) ===
  ctx.fillStyle = '#1e293b'
  roundRect(ctx, cx - 13, cy + 14, 26, 16, 4)
  ctx.fill()
  ctx.strokeStyle = '#334155'
  ctx.lineWidth = 1
  ctx.stroke()
  // Chair back cushion
  ctx.fillStyle = `rgba(${r},${g},${b},0.2)`
  roundRect(ctx, cx - 11, cy + 14, 22, 6, 2)
  ctx.fill()

  // === DESK SURFACE ===
  const dW = 68, dH = 22, dX = cx - dW / 2, dY = cy - 14
  ctx.fillStyle = '#92400e'
  roundRect(ctx, dX, dY, dW, dH, 3)
  ctx.fill()
  ctx.strokeStyle = '#451a03'
  ctx.lineWidth = 1
  ctx.stroke()
  // Wood grain highlight
  ctx.fillStyle = 'rgba(255,255,255,0.07)'
  ctx.fillRect(dX + 2, dY + 2, dW - 4, 3)

  // Keyboard
  ctx.fillStyle = '#374151'
  roundRect(ctx, cx - 15, dY + 6, 30, 10, 2)
  ctx.fill()
  for (let k = 0; k < 5; k++) {
    ctx.fillStyle = '#4b5563'
    ctx.fillRect(cx - 13 + k * 6, dY + 8, 4, 5)
  }

  // Coffee mug (right of keyboard)
  const mug = { x: dX + dW - 10, y: dY + 6 }
  ctx.fillStyle = `rgba(${r},${g},${b},0.9)`
  ctx.beginPath(); ctx.arc(mug.x, mug.y + 4, 5, 0, Math.PI * 2); ctx.fill()
  ctx.fillStyle = 'rgba(255,255,255,0.15)'
  ctx.beginPath(); ctx.arc(mug.x, mug.y + 4, 3, 0, Math.PI * 2); ctx.fill()
  // Steam
  if (state !== 'working') {
    ctx.strokeStyle = 'rgba(255,255,255,0.25)'
    ctx.lineWidth = 0.8
    ctx.beginPath()
    ctx.moveTo(mug.x, mug.y - 1)
    ctx.quadraticCurveTo(mug.x + 3, mug.y - 4, mug.x, mug.y - 7 + Math.sin(timestamp / 600) * 1.5)
    ctx.stroke()
  }

  // === MONITOR ===
  const monW = 40, monH = 30, monY = dY - monH - 5
  // Stand
  ctx.fillStyle = '#1f2937'
  ctx.fillRect(cx - 2, dY - 5, 4, 5)
  ctx.fillRect(cx - 8, dY - 5, 16, 3)

  // Monitor frame
  roundRect(ctx, cx - monW / 2, monY, monW, monH, 3)

  // Glow when working
  if (state === 'working') {
    ctx.save()
    const gp = (Math.sin(timestamp / 500) + 1) / 2
    ctx.shadowColor = `rgba(${r},${g},${b},${0.4 + gp * 0.5})`
    ctx.shadowBlur = 12
  }

  const screenBg = state === 'working' ? '#051a05'
    : state === 'done'  ? '#021002'
    : state === 'error' ? '#1a0505' : '#0d1117'
  ctx.fillStyle = screenBg
  ctx.fill()
  ctx.strokeStyle = state === 'working' ? `rgb(${r},${g},${b})`
    : state === 'error' ? '#ef4444' : '#1f2937'
  ctx.lineWidth = 1.5
  ctx.stroke()

  if (state === 'working') ctx.restore()

  // Screen content (clipped to screen)
  ctx.save()
  ctx.beginPath()
  ctx.rect(cx - monW / 2 + 2, monY + 2, monW - 4, monH - 4)
  ctx.clip()

  if (state === 'working') {
    // Scrolling code lines
    const scroll = Math.floor(timestamp / 180) % 6
    for (let line = 0; line < 5; line++) {
      const lw = 4 + ((agentIdx * 9 + line * 13 + scroll * 3) % 28)
      const ly = monY + 3 + ((line + scroll) % 5) * 5
      const alpha = line === 4 ? 0.3 : 0.85
      ctx.globalAlpha = alpha
      ctx.fillStyle = `rgb(${r},${g},${b})`
      ctx.fillRect(cx - monW / 2 + 3, ly, lw, 2)
    }
    ctx.globalAlpha = 1
    // Cursor blink
    if (Math.floor(timestamp / 520) % 2) {
      ctx.fillStyle = `rgb(${r},${g},${b})`
      ctx.fillRect(cx - monW / 2 + 3, monY + monH - 8, 2, 5)
    }
  } else if (state === 'done') {
    ctx.fillStyle = '#22c55e'
    ctx.font = 'bold 13px monospace'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText('✓', cx, monY + monH / 2)
  } else if (state === 'error') {
    ctx.fillStyle = '#ef4444'
    ctx.font = 'bold 10px monospace'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText('ERR', cx, monY + monH / 2)
  } else {
    // Idle: screensaver dot
    const dotX = cx - 6 + ((timestamp / 40 + agentIdx * 15) % 14)
    const dotY = monY + monH / 2 - 1 + Math.sin(timestamp / 1800 + agentIdx) * 4
    ctx.fillStyle = `rgba(${r},${g},${b},0.25)`
    ctx.beginPath(); ctx.arc(dotX, dotY, 3, 0, Math.PI * 2); ctx.fill()
  }
  ctx.restore()

  // === CHARACTER (top-down head) ===
  let bobDy = 0
  if (state === 'working')      bobDy = Math.sin(timestamp / 280 + agentIdx * 0.8) * 2.5
  else if (state === 'error')   bobDy = Math.sin(timestamp / 90 + agentIdx) * 3
  else                          bobDy = Math.sin(timestamp / 1800 + agentIdx) * 1

  const headX = cx
  const headY = cy + bobDy

  // Working halo
  if (state === 'working') {
    const hp = (Math.sin(timestamp / 600) + 1) / 2
    ctx.beginPath(); ctx.arc(headX, headY, 18, 0, Math.PI * 2)
    ctx.fillStyle = `rgba(${r},${g},${b},${0.08 + hp * 0.12})`
    ctx.fill()
  }

  // Head circle
  ctx.beginPath(); ctx.arc(headX, headY, 14, 0, Math.PI * 2)
  ctx.fillStyle = `rgba(${r},${g},${b},0.2)`
  ctx.fill()
  ctx.strokeStyle = state === 'error' ? '#ef4444' : `rgba(${r},${g},${b},0.85)`
  ctx.lineWidth = state === 'working' ? 2 : 1.5
  ctx.stroke()

  // Error flash override alpha
  let alpha = 1
  if (state === 'error') {
    const phase = ((timestamp % 600) / 600)
    alpha = 0.35 + Math.abs(Math.sin(phase * Math.PI * 3)) * 0.65
  } else if (state === 'idle') {
    alpha = 0.72 + 0.28 * ((Math.sin(timestamp / 1800 + agentIdx) + 1) / 2)
  }
  ctx.globalAlpha = alpha
  ctx.font = '14px serif'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(agent.emoji, headX, headY + 0.5)
  ctx.globalAlpha = 1

  // Name label
  ctx.font = '8px sans-serif'
  ctx.fillStyle = 'rgba(148,163,184,0.75)'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'top'
  const nm = agent.name.length > 13 ? agent.name.slice(0, 12) + '…' : agent.name
  ctx.fillText(nm, cx, cy + 32)

  // === FLOATING DOCUMENT (when done) ===
  if (hasDoc && state === 'done') {
    const df = Math.sin(timestamp / 1100) * 2.5
    const docX = cx - 15, docY = monY - 46 + df

    ctx.save()
    ctx.shadowColor = 'rgba(34,197,94,0.6)'
    ctx.shadowBlur = 10

    // Doc body
    roundRect(ctx, docX, docY, 30, 38, 3)
    ctx.fillStyle = '#f0fdf4'
    ctx.fill()
    ctx.strokeStyle = '#22c55e'
    ctx.lineWidth = 1.5
    ctx.stroke()
    ctx.restore()

    // Folded corner
    ctx.fillStyle = '#bbf7d0'
    ctx.beginPath()
    ctx.moveTo(docX + 22, docY)
    ctx.lineTo(docX + 30, docY + 8)
    ctx.lineTo(docX + 22, docY + 8)
    ctx.closePath(); ctx.fill()
    ctx.strokeStyle = '#86efac'; ctx.lineWidth = 0.8
    ctx.beginPath()
    ctx.moveTo(docX + 22, docY); ctx.lineTo(docX + 22, docY + 8)
    ctx.lineTo(docX + 30, docY + 8); ctx.stroke()

    // Text lines on doc
    ctx.fillStyle = '#86efac'
    for (let l = 0; l < 4; l++) {
      const lw = l === 0 ? 20 : (7 + (l * 7 + agentIdx * 3) % 12)
      ctx.fillRect(docX + 4, docY + 12 + l * 6, lw, 1.5)
    }

    // VIEW label
    ctx.font = 'bold 6px sans-serif'
    ctx.fillStyle = '#22c55e'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'top'
    ctx.fillText('📄 VIEW', cx, docY + 40)

    // Subtle pulse ring
    const pr = 20 + Math.sin(timestamp / 800) * 2
    ctx.beginPath(); ctx.arc(cx, docY + 19, pr, 0, Math.PI * 2)
    ctx.strokeStyle = 'rgba(34,197,94,0.2)'
    ctx.lineWidth = 1
    ctx.stroke()
  }

  // === SPEECH BUBBLE ===
  const speech = job?.speechText
  if (speech && (state === 'working' || state === 'error')) {
    const maxW = 140, padX = 8, padY = 5
    ctx.font = '9px monospace'
    const words = speech.split(' ')
    const lines: string[] = []
    let line = ''
    for (const w of words) {
      const test = line ? line + ' ' + w : w
      if (ctx.measureText(test).width > maxW - padX * 2) { if (line) lines.push(line); line = w }
      else line = test
    }
    if (line) lines.push(line)
    const lh = 12
    const bw = Math.min(maxW, Math.max(...lines.map(l => ctx.measureText(l).width)) + padX * 2)
    const bh = lines.length * lh + padY * 2
    const bx = cx - bw / 2, by = monY - bh - 10

    ctx.save()
    ctx.shadowColor = 'rgba(0,0,0,0.5)'; ctx.shadowBlur = 6
    roundRect(ctx, bx, by, bw, bh, 5)
    ctx.fillStyle = '#1e293b'; ctx.fill()
    ctx.strokeStyle = '#475569'; ctx.lineWidth = 1; ctx.stroke()
    ctx.restore()

    // Tail
    ctx.beginPath()
    ctx.moveTo(cx - 4, by + bh); ctx.lineTo(cx + 4, by + bh); ctx.lineTo(cx, by + bh + 7)
    ctx.closePath(); ctx.fillStyle = '#1e293b'; ctx.fill()

    ctx.fillStyle = '#e2e8f0'; ctx.font = '9px monospace'
    ctx.textAlign = 'left'; ctx.textBaseline = 'top'
    lines.forEach((l, i) => ctx.fillText(l, bx + padX, by + padY + i * lh))
  }

  // === MODEL BADGE (working) ===
  if (state === 'working' && job?.provider) {
    const isFree = job.provider === 'google' || job.provider === 'groq'
    const label = isFree ? '✦ free' : '● paid'
    const bc = isFree ? '#22c55e' : '#f59e0b'
    ctx.font = 'bold 7px sans-serif'
    ctx.textAlign = 'center'
    const bw2 = ctx.measureText(label).width + 8
    const bx2 = cx - bw2 / 2, by2 = cy + 46
    roundRect(ctx, bx2, by2, bw2, 11, 3)
    ctx.fillStyle = isFree ? '#052e16' : '#451a03'; ctx.fill()
    ctx.strokeStyle = bc; ctx.lineWidth = 0.5; ctx.stroke()
    ctx.fillStyle = bc
    ctx.fillText(label, cx, by2 + 8.5)
  }
}

export default function AgentOffice({ agents, jobs, onAgentClick, onDocumentClick }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const particlesRef = useRef<Particle[]>([])
  const doneTriggeredRef = useRef<Set<string>>(new Set())

  // Compute agent positions with actual canvas width
  const computePositions = (W: number) => {
    const positions = new Map<string, { x: number; y: number; zoneColor: string }>()
    const byCategory: Record<string, AgentCharacter[]> = {}
    for (const a of agents) {
      const cat = a.category || 'Business'
      if (!byCategory[cat]) byCategory[cat] = []
      byCategory[cat].push(a)
    }
    const zoneW = W / 2, zoneH = CANVAS_H / 2
    const padX = 28, padY = 50

    for (const [cat, meta] of Object.entries(DEPT_META)) {
      const catAgents = byCategory[cat] || []
      const [zx, zy] = meta.zone
      catAgents.forEach((a, idx) => {
        const col = idx % COLS, row = Math.floor(idx / COLS)
        const x = zx * zoneW + padX + col * CELL_W + CELL_W / 2
        const y = zy * zoneH + padY + row * CELL_H + CELL_H / 2
        positions.set(a.id, { x, y, zoneColor: meta.color })
      })
    }
    return positions
  }


  useEffect(() => {
    const canvas = canvasRef.current, container = containerRef.current
    if (!canvas || !container) return
    let rafId: number

    const resize = () => { canvas.width = container.clientWidth; canvas.height = CANVAS_H }
    resize()
    const ro = new ResizeObserver(resize)
    ro.observe(container)

    function draw(timestamp: number) {
      if (!canvas) return
      const ctx = canvas.getContext('2d')
      if (!ctx) return
      const W = canvas.width

      ctx.clearRect(0, 0, W, CANVAS_H)

      // Background
      ctx.fillStyle = '#060d18'
      ctx.fillRect(0, 0, W, CANVAS_H)

      const zoneW = W / 2, zoneH = CANVAS_H / 2

      // Draw rooms
      for (const [, meta] of Object.entries(DEPT_META)) {
        const [zx, zy] = meta.zone
        drawRoom(ctx, zx * zoneW, zy * zoneH, zoneW, zoneH, meta, timestamp)
      }

      // Room dividers (hallway lines)
      ctx.strokeStyle = '#0a0f1a'
      ctx.lineWidth = 4
      ctx.beginPath(); ctx.moveTo(W / 2, 0); ctx.lineTo(W / 2, CANVAS_H); ctx.stroke()
      ctx.beginPath(); ctx.moveTo(0, CANVAS_H / 2); ctx.lineTo(W, CANVAS_H / 2); ctx.stroke()

      // Hallway center lines (subtle)
      ctx.strokeStyle = 'rgba(255,255,255,0.03)'
      ctx.lineWidth = 1
      ctx.setLineDash([6, 10])
      ctx.beginPath(); ctx.moveTo(W / 2, 0); ctx.lineTo(W / 2, CANVAS_H); ctx.stroke()
      ctx.beginPath(); ctx.moveTo(0, CANVAS_H / 2); ctx.lineTo(W, CANVAS_H / 2); ctx.stroke()
      ctx.setLineDash([])

      // Compute positions with actual width
      const positions = computePositions(W)

      // Draw workstations (back to front — by Y)
      const sortedAgents = [...agents].sort((a, b) => {
        const ya = positions.get(a.id)?.y ?? 0
        const yb = positions.get(b.id)?.y ?? 0
        return ya - yb
      })

      for (const agent of sortedAgents) {
        const pos = positions.get(agent.id)
        if (!pos) continue
        const job = jobs.find(j => j.agentId === agent.id)
        const state = job?.state ?? 'idle'
        const agentIdx = agents.indexOf(agent)
        const hasDoc = !!(job?.outputFile) && state === 'done'

        // Trigger celebrate particles on done
        if (state === 'done' && !doneTriggeredRef.current.has(agent.id)) {
          doneTriggeredRef.current.add(agent.id)
          const { r, g, b } = hexToRgb(agent.color)
          for (let i = 0; i < 10; i++) {
            const angle = (i / 10) * Math.PI * 2
            particlesRef.current.push({
              x: pos.x, y: pos.y, vx: Math.cos(angle) * (2 + Math.random() * 3),
              vy: Math.sin(angle) * (2 + Math.random() * 3),
              color: `rgb(${r},${g},${b})`, alpha: 1, born: timestamp, size: 3 + Math.random() * 2,
            })
          }
        }
        if (state === 'idle') doneTriggeredRef.current.delete(agent.id)

        drawWorkstation(ctx, pos.x, pos.y, agent, state, job, timestamp, agentIdx, hasDoc)
      }

      // Particles
      const alive: Particle[] = []
      for (const p of particlesRef.current) {
        const age = timestamp - p.born
        if (age > 900) continue
        p.x += p.vx; p.y += p.vy; p.vy += 0.08
        p.alpha = 1 - age / 900
        ctx.save()
        ctx.globalAlpha = p.alpha
        ctx.fillStyle = p.color
        ctx.beginPath(); ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2); ctx.fill()
        ctx.restore()
        alive.push(p)
      }
      particlesRef.current = alive

      rafId = requestAnimationFrame(draw)
    }

    rafId = requestAnimationFrame(draw)
    return () => { cancelAnimationFrame(rafId); ro.disconnect() }
  }, [agents, jobs])

  const handleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current
    if (!canvas) return
    const rect = canvas.getBoundingClientRect()
    const scaleX = canvas.width / rect.width
    const mx = (e.clientX - rect.left) * scaleX
    const my = (e.clientY - rect.top) * (canvas.height / rect.height)
    const W = canvas.width
    const positions = computePositions(W)

    for (const [id, pos] of positions) {
      const dx = mx - pos.x, dy = my - pos.y
      const dist = Math.sqrt(dx * dx + dy * dy)
      if (dist < 28) {
        const job = jobs.find(j => j.agentId === id)
        // Click the document zone (above monitor) if done + has doc
        if (job?.state === 'done' && job?.outputFile) {
          if (my < pos.y - 10) {
            onDocumentClick?.(id)
            return
          }
        }
        onAgentClick?.(id)
        return
      }
    }
  }

  return (
    <div
      ref={containerRef}
      className="w-full rounded-2xl overflow-hidden border border-slate-700/40 cursor-pointer select-none"
      style={{ height: CANVAS_H }}
    >
      <canvas
        ref={canvasRef}
        style={{ display: 'block', width: '100%', height: CANVAS_H }}
        onClick={handleClick}
      />
    </div>
  )
}
