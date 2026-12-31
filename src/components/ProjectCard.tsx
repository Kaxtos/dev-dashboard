import { Project } from '../types'
import { useAssistant } from '../useAssistant'

interface Props {
  project: Project
  onLaunch: (id: string) => void
  onStop: (id: string) => void
  onClaude: (id: string, name: string) => void
  onBuild: (id: string) => void
  onVSCode: (id: string, name: string) => void
  onDeploy: (id: string, name: string) => void
  onView: (url: string) => void
  onToggleLogs: (id: string) => void
  onArchive: (id: string, name: string, archived: boolean) => void
  showingLogs: boolean
  onClick?: () => void
}

export default function ProjectCard({
  project,
  onLaunch,
  onStop,
  onClaude,
  onBuild,
  onVSCode,
  onDeploy,
  onView,
  onToggleLogs,
  onArchive,
  showingLogs,
  onClick,
}: Props) {
  const assistant = useAssistant()
  const { id, name, description, emoji, color, bg, stack, status, running, url, apiPort, category, external, deployable, portless, archived } = project

  const statusLabel = status === 'running'
    ? portless
      ? 'Running'
      : url
        ? `${external ? 'Live · ' : 'Running · '}${url.replace('http://localhost', ':').replace('http://', '')}`
        : (external ? 'Live (external)' : 'Running')
    : status === 'starting' ? 'Starting...'
    : status === 'error' ? 'Error'
    : 'Stopped'

  const statusColor = status === 'running' ? '#10b981'
    : status === 'starting' ? '#f59e0b'
    : status === 'error' ? '#ef4444'
    : '#475569'

  return (
    <div
      className="project-card relative rounded-xl border border-slate-700/50 bg-slate-900/60 overflow-hidden flex flex-col cursor-pointer hover:border-slate-600/60 transition-colors"
      style={{ borderColor: running ? `${color}40` : undefined }}
      onClick={onClick}
    >
      {/* Colored top accent stripe */}
      <div
        className="h-1 w-full"
        style={{ background: running ? `linear-gradient(90deg, ${color}, ${color}88)` : '#1e293b' }}
      />

      {/* Card body */}
      <div className="p-4 flex flex-col flex-1 gap-3">

        {/* Header row */}
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-3">
            {/* Emoji icon */}
            <div
              className="w-10 h-10 rounded-lg flex items-center justify-center text-xl flex-shrink-0"
              style={{ background: bg }}
            >
              {emoji}
            </div>
            <div>
              <h3
                className={`font-semibold text-sm leading-tight ${url ? 'text-white hover:text-sky-400 cursor-pointer transition-colors' : 'text-white'}`}
                onClick={e => { if (url) { e.stopPropagation(); window.open(url, '_blank') } }}
                title={url ? `Open ${url}` : undefined}
              >
                {name}
                {url && <span className="ml-1 text-slate-600 text-xs">↗</span>}
              </h3>
              <span
                className="text-xs px-1.5 py-0.5 rounded mt-0.5 inline-block"
                style={{ background: `${color}20`, color }}
              >
                {category}
              </span>
            </div>
          </div>

          {/* Status dot */}
          <div className="flex items-center gap-1.5 flex-shrink-0 mt-1">
            <span
              className={`w-2 h-2 rounded-full ${status === 'running' ? 'status-running' : ''}`}
              style={{ background: statusColor, color: statusColor }}
            />
            <span className="text-xs" style={{ color: statusColor }}>
              {statusLabel}
            </span>
            <button
              onClick={e => { e.stopPropagation(); onArchive(id, name, !archived) }}
              className="ml-1 px-1.5 py-0.5 rounded text-xs text-slate-500 hover:text-slate-200 hover:bg-slate-800 transition-colors"
              title={archived ? 'Restore to the main dashboard' : 'Archive — hide from the main dashboard'}
            >
              {archived ? '↩ Restore' : '📦'}
            </button>
          </div>
        </div>

        {/* Description */}
        <p className="text-xs text-slate-400 leading-relaxed line-clamp-2 flex-1">
          {description}
        </p>

        {/* Stack badges */}
        <div className="flex flex-wrap gap-1">
          {stack.map(tech => (
            <span
              key={tech}
              className="text-xs px-2 py-0.5 rounded-md bg-slate-800 text-slate-400 border border-slate-700/50"
            >
              {tech}
            </span>
          ))}
          {apiPort && (
            <span className="text-xs px-2 py-0.5 rounded-md bg-slate-800 text-slate-500 border border-slate-700/50">
              API :{apiPort}
            </span>
          )}
        </div>

        {/* Action buttons */}
        <div className="flex gap-1.5 pt-1 border-t border-slate-800" onClick={e => e.stopPropagation()}>
          {/* Launch / Stop */}
          {!running ? (
            <button
              onClick={() => onLaunch(id)}
              className="flex-1 flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-lg text-xs font-medium transition-all bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white border border-slate-700/50"
            >
              <span>▶</span> Launch
            </button>
          ) : external ? (
            <button
              onClick={() => onStop(id)}
              className="flex-1 flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-lg text-xs font-medium transition-all bg-red-900/30 hover:bg-red-900/50 text-red-400 hover:text-red-300 border border-red-800/50"
            >
              <span>■</span> Stop
            </button>
          ) : (
            <button
              onClick={() => onStop(id)}
              className="flex-1 flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-lg text-xs font-medium transition-all bg-red-900/30 hover:bg-red-900/50 text-red-400 hover:text-red-300 border border-red-800/50"
            >
              <span>■</span> Stop
            </button>
          )}

          {/* View — only for web projects with a URL */}
          {!portless && (
            <button
              onClick={() => url && onView(url)}
              disabled={!url}
              className={`flex items-center justify-center gap-1 px-2.5 py-2 rounded-lg text-xs font-medium transition-all border ${
                url
                  ? 'bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white border-slate-700/50 cursor-pointer'
                  : 'bg-slate-900 text-slate-700 border-slate-800/50 cursor-not-allowed'
              }`}
              title={url ? `Open ${url}` : 'Launch first to view'}
            >
              🌐
            </button>
          )}

          {/* Logs toggle */}
          <button
            onClick={() => onToggleLogs(id)}
            className={`flex items-center justify-center gap-1 px-2.5 py-2 rounded-lg text-xs font-medium transition-all border ${
              showingLogs
                ? 'bg-slate-700 text-white border-slate-600'
                : 'bg-slate-800 hover:bg-slate-700 text-slate-400 hover:text-white border-slate-700/50'
            }`}
            title="View dev server logs"
          >
            📋
          </button>

          {/* Build: chat beside a live preview */}
          <button
            onClick={() => onBuild(id)}
            className="flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-lg text-xs font-medium transition-all border border-emerald-800/50 bg-emerald-950/40 hover:bg-emerald-900/40 text-emerald-400 hover:text-emerald-300 whitespace-nowrap"
            title={`Chat with ${assistant.name} next to a live preview of this project`}
          >
            💬 Build
          </button>

          {/* VS Code */}
          <button
            onClick={() => onVSCode(id, name)}
            className="flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-lg text-xs font-medium transition-all border border-sky-800/50 bg-sky-950/40 hover:bg-sky-900/40 text-sky-400 hover:text-sky-300"
            title="Open in Visual Studio Code"
          >
            <svg width="13" height="13" viewBox="0 0 100 100" fill="currentColor" xmlns="http://www.w3.org/2000/svg">
              <path d="M74.5 7.5L50.5 34.5L29 14L7.5 24.5V75.5L29 86L50.5 65.5L74.5 92.5L92.5 83.5V16.5L74.5 7.5ZM74.5 69.5L55 50L74.5 30.5V69.5ZM25 69.5L16.5 64.5V35.5L25 30.5L43.5 50L25 69.5Z"/>
            </svg>
          </button>

          {/* Claude Code */}
          <button
            onClick={() => onClaude(id, name)}
            className="flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-lg text-xs font-medium transition-all border border-violet-800/50 bg-violet-950/40 hover:bg-violet-900/40 text-violet-400 hover:text-violet-300 whitespace-nowrap"
            title={`Open in ${assistant.name}`}
          >
            ✦ {assistant.short}
          </button>

          {/* Deploy — Firebase projects only */}
          {deployable && (
            <button
              onClick={() => onDeploy(id, name)}
              className="flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-lg text-xs font-medium transition-all border border-orange-800/50 bg-orange-950/40 hover:bg-orange-900/40 text-orange-400 hover:text-orange-300"
              title="Deploy to Firebase"
            >
              <svg width="11" height="11" viewBox="0 0 32 32" fill="currentColor" xmlns="http://www.w3.org/2000/svg">
                <path d="M19.62 11.558l-3.203 2.98-2.972-5.995 1.538-3.448c.4-.7 1.024-.692 1.414 0z"/>
                <path d="M13.445 8.543l2.972 5.995-11.97 11.135z"/>
                <path d="M22.435 24.577l-8.99-15.034 9.058 4.55z"/>
                <path d="M5.044 24.273l.96-1.869 16.43-9.331-4.41 1.627z" opacity=".5"/>
                <path d="M13.445 8.543l-4.082 9.103L5.044 24.273z"/>
              </svg>
              Deploy
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
