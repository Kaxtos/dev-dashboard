import { useState, useEffect, useCallback } from 'react'

type Platform = 'twitter' | 'instagram' | 'linkedin' | 'facebook' | 'tiktok'
type PostStatus = 'draft' | 'approved' | 'scheduled' | 'posting' | 'posted' | 'failed' | 'rejected'

interface SocialPost {
  id: string
  projectId: string
  projectName: string
  projectEmoji: string
  platform: Platform
  content: string
  hashtags: string[]
  imagePrompt: string | null
  imageUrl: string | null
  scheduledFor: string | null
  status: PostStatus
  createdBy: string
  createdAt: string
  postedAt: string | null
  postUrl: string | null
  error: string | null
}

interface Stats {
  total: number
  draft: number
  approved: number
  scheduled: number
  posted: number
  failed: number
  postedToday: number
  byPlatform: Record<string, number>
}

interface Project {
  id: string
  name: string
  emoji: string
}

const PLATFORM_META: Record<Platform, { label: string; icon: string; color: string; limit: number }> = {
  twitter:   { label: 'X / Twitter', icon: '𝕏',  color: '#000000', limit: 280 },
  instagram: { label: 'Instagram',   icon: '📸', color: '#E1306C', limit: 2200 },
  linkedin:  { label: 'LinkedIn',    icon: '💼', color: '#0A66C2', limit: 3000 },
  facebook:  { label: 'Facebook',    icon: '👥', color: '#1877F2', limit: 63206 },
  tiktok:    { label: 'TikTok',      icon: '🎵', color: '#000000', limit: 2200 },
}

const STATUS_STYLES: Record<PostStatus, string> = {
  draft:     'text-slate-400 bg-slate-800/60 border-slate-700/50',
  approved:  'text-emerald-400 bg-emerald-950/40 border-emerald-800/50',
  scheduled: 'text-sky-400 bg-sky-950/40 border-sky-800/50',
  posting:   'text-amber-400 bg-amber-950/40 border-amber-800/50',
  posted:    'text-violet-400 bg-violet-950/40 border-violet-800/50',
  failed:    'text-red-400 bg-red-950/40 border-red-800/50',
  rejected:  'text-slate-600 bg-slate-900/30 border-slate-800/30',
}

const STATUS_LABELS: Record<PostStatus, string> = {
  draft: 'Draft', approved: 'Approved', scheduled: 'Scheduled',
  posting: 'Posting...', posted: 'Posted', failed: 'Failed', rejected: 'Rejected',
}

interface Props {
  onToast: (msg: string, type?: 'success' | 'error') => void
  projects: Project[]
}

export default function SocialQueuePanel({ onToast, projects }: Props) {
  const [posts, setPosts] = useState<SocialPost[]>([])
  const [stats, setStats] = useState<Stats | null>(null)
  const [loading, setLoading] = useState(true)
  const [statusFilter, setStatusFilter] = useState<string>('all')
  const [platformFilter, setPlatformFilter] = useState<string>('all')
  const [projectFilter, setProjectFilter] = useState<string>('all')
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editContent, setEditContent] = useState('')
  const [editHashtags, setEditHashtags] = useState('')
  const [editImageUrl, setEditImageUrl] = useState('')
  const [editSchedule, setEditSchedule] = useState('')
  const [publishing, setPublishing] = useState<Set<string>>(new Set())
  const [showCompose, setShowCompose] = useState(false)
  const [compose, setCompose] = useState({ projectId: '', platform: 'twitter' as Platform, content: '', hashtags: '', imageUrl: '', scheduledFor: '' })

  const fetchAll = useCallback(async () => {
    try {
      const [postsRes, statsRes] = await Promise.all([
        fetch('/api/social/queue'),
        fetch('/api/social/stats'),
      ])
      if (postsRes.ok) { const d = await postsRes.json(); setPosts(d.posts || []) }
      if (statsRes.ok) setStats(await statsRes.json())
    } catch { /* ignore */ }
    setLoading(false)
  }, [])

  useEffect(() => {
    fetchAll()
    const iv = setInterval(fetchAll, 8000)
    return () => clearInterval(iv)
  }, [fetchAll])

  const updatePost = async (postId: string, updates: Partial<SocialPost>) => {
    try {
      const res = await fetch(`/api/social/queue/${postId}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(updates),
      })
      if (res.ok) {
        const updated = await res.json()
        setPosts(prev => prev.map(p => p.id === postId ? updated : p))
      }
    } catch { onToast('Update failed', 'error') }
  }

  const publishNow = async (postId: string) => {
    setPublishing(prev => new Set([...prev, postId]))
    try {
      const res = await fetch(`/api/social/queue/${postId}/publish`, { method: 'POST' })
      const data = await res.json()
      if (res.ok) {
        onToast('Post published!', 'success')
        setPosts(prev => prev.map(p => p.id === postId ? data.post : p))
      } else {
        onToast(data.error || 'Failed to publish', 'error')
        setPosts(prev => prev.map(p => p.id === postId ? { ...p, status: 'failed', error: data.error } : p))
      }
    } catch { onToast('Network error', 'error') }
    setPublishing(prev => { const s = new Set(prev); s.delete(postId); return s })
  }

  const deletePost = async (postId: string) => {
    try {
      await fetch(`/api/social/queue/${postId}`, { method: 'DELETE' })
      setPosts(prev => prev.filter(p => p.id !== postId))
      onToast('Post deleted', 'success')
    } catch { onToast('Delete failed', 'error') }
  }

  const saveEdit = async (postId: string) => {
    await updatePost(postId, {
      content: editContent,
      hashtags: editHashtags.split(/[\s,]+/).map(h => h.replace(/^#/, '')).filter(Boolean),
      imageUrl: editImageUrl || null,
      scheduledFor: editSchedule || null,
      status: editSchedule ? 'scheduled' : (posts.find(p => p.id === postId)?.status === 'posted' ? 'posted' : 'draft'),
    })
    setEditingId(null)
    onToast('Post updated', 'success')
  }

  const startEdit = (post: SocialPost) => {
    setEditingId(post.id)
    setEditContent(post.content)
    setEditHashtags(post.hashtags.join(' '))
    setEditImageUrl(post.imageUrl || '')
    setEditSchedule(post.scheduledFor ? post.scheduledFor.slice(0, 16) : '')
  }

  const submitCompose = async () => {
    if (!compose.projectId || !compose.content.trim()) { onToast('Project and content required', 'error'); return }
    try {
      const res = await fetch('/api/social/queue', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectId: compose.projectId,
          platform: compose.platform,
          content: compose.content.trim(),
          hashtags: compose.hashtags.split(/[\s,]+/).map(h => h.replace(/^#/, '')).filter(Boolean),
          imageUrl: compose.imageUrl || null,
          scheduledFor: compose.scheduledFor || null,
        }),
      })
      if (res.ok) {
        const post = await res.json()
        setPosts(prev => [post, ...prev])
        setCompose({ projectId: '', platform: 'twitter', content: '', hashtags: '', imageUrl: '', scheduledFor: '' })
        setShowCompose(false)
        onToast('Post added to queue', 'success')
      }
    } catch { onToast('Failed to add post', 'error') }
  }

  const filtered = posts.filter(p => {
    if (statusFilter !== 'all' && p.status !== statusFilter) return false
    if (platformFilter !== 'all' && p.platform !== platformFilter) return false
    if (projectFilter !== 'all' && p.projectId !== projectFilter) return false
    return true
  })

  const charLimit = (platform: Platform) => PLATFORM_META[platform]?.limit ?? 280

  if (loading) return (
    <div className="flex items-center justify-center h-64 text-slate-500 animate-pulse">
      <div className="text-center"><div className="text-3xl mb-3">📱</div><p className="text-sm">Loading queue...</p></div>
    </div>
  )

  return (
    <div className="space-y-6">

      {/* ── Header ── */}
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-xl font-bold text-white">Social Queue</h2>
          <p className="text-xs text-slate-500 mt-0.5">Agents queue posts here · You approve · Auto-poster publishes on schedule</p>
        </div>
        <button
          onClick={() => setShowCompose(v => !v)}
          className="px-4 py-2 rounded-lg text-sm font-semibold border border-emerald-800/50 bg-emerald-950/40 hover:bg-emerald-900/40 text-emerald-300 transition-all"
        >
          + Compose Post
        </button>
      </div>

      {/* ── Stats ── */}
      {stats && (
        <div className="grid grid-cols-7 gap-3">
          {[
            { label: 'Total', value: stats.total, color: 'text-slate-300' },
            { label: 'Draft', value: stats.draft, color: 'text-slate-400' },
            { label: 'Approved', value: stats.approved, color: 'text-emerald-400' },
            { label: 'Scheduled', value: stats.scheduled, color: 'text-sky-400' },
            { label: 'Posted', value: stats.posted, color: 'text-violet-400' },
            { label: 'Today', value: stats.postedToday, color: 'text-amber-400' },
            { label: 'Failed', value: stats.failed, color: 'text-red-400' },
          ].map(s => (
            <div key={s.label} className="bg-slate-900/60 border border-slate-800/60 rounded-xl p-3 text-center">
              <div className={`text-xl font-black ${s.color}`}>{s.value}</div>
              <div className="text-[10px] text-slate-600 mt-0.5">{s.label}</div>
            </div>
          ))}
        </div>
      )}

      {/* ── Platform breakdown ── */}
      {stats && (
        <div className="flex gap-2 flex-wrap">
          {(Object.entries(PLATFORM_META) as [Platform, typeof PLATFORM_META[Platform]][]).map(([key, meta]) => (
            <div key={key} className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900/60 border border-slate-800/60 text-xs">
              <span>{meta.icon}</span>
              <span className="text-slate-400">{meta.label}</span>
              <span className="font-bold text-white">{stats.byPlatform[key] || 0}</span>
            </div>
          ))}
        </div>
      )}

      {/* ── Compose form ── */}
      {showCompose && (
        <div className="bg-slate-900/80 border border-emerald-800/30 rounded-2xl p-5 space-y-4">
          <h3 className="text-sm font-semibold text-white">Compose New Post</h3>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-xs text-slate-500 mb-1 block">Project</label>
              <select value={compose.projectId} onChange={e => setCompose(v => ({ ...v, projectId: e.target.value }))}
                className="w-full bg-slate-800/60 border border-slate-700/60 rounded-lg px-3 py-2 text-sm text-slate-200 focus:outline-none focus:border-slate-500">
                <option value="">Select project...</option>
                {projects.map(p => <option key={p.id} value={p.id}>{p.emoji} {p.name}</option>)}
              </select>
            </div>
            <div>
              <label className="text-xs text-slate-500 mb-1 block">Platform</label>
              <select value={compose.platform} onChange={e => setCompose(v => ({ ...v, platform: e.target.value as Platform }))}
                className="w-full bg-slate-800/60 border border-slate-700/60 rounded-lg px-3 py-2 text-sm text-slate-200 focus:outline-none focus:border-slate-500">
                {(Object.entries(PLATFORM_META) as [Platform, typeof PLATFORM_META[Platform]][]).map(([k, m]) => (
                  <option key={k} value={k}>{m.icon} {m.label}</option>
                ))}
              </select>
            </div>
          </div>
          <div>
            <label className="text-xs text-slate-500 mb-1 block">Content</label>
            <textarea value={compose.content} onChange={e => setCompose(v => ({ ...v, content: e.target.value }))}
              rows={4} placeholder="Write your post..."
              className="w-full bg-slate-800/60 border border-slate-700/60 rounded-lg px-3 py-2 text-sm text-slate-200 placeholder-slate-500 focus:outline-none focus:border-slate-500 resize-none" />
            <div className={`text-xs mt-1 text-right ${compose.content.length > charLimit(compose.platform) ? 'text-red-400' : 'text-slate-600'}`}>
              {compose.content.length} / {charLimit(compose.platform)}
            </div>
          </div>
          <div className="grid grid-cols-3 gap-3">
            <div className="col-span-1">
              <label className="text-xs text-slate-500 mb-1 block">Hashtags</label>
              <input value={compose.hashtags} onChange={e => setCompose(v => ({ ...v, hashtags: e.target.value }))}
                placeholder="#cats #store" className="w-full bg-slate-800/60 border border-slate-700/60 rounded-lg px-3 py-2 text-sm text-slate-200 placeholder-slate-500 focus:outline-none focus:border-slate-500" />
            </div>
            <div className="col-span-1">
              <label className="text-xs text-slate-500 mb-1 block">Image URL (Instagram)</label>
              <input value={compose.imageUrl} onChange={e => setCompose(v => ({ ...v, imageUrl: e.target.value }))}
                placeholder="https://..." className="w-full bg-slate-800/60 border border-slate-700/60 rounded-lg px-3 py-2 text-sm text-slate-200 placeholder-slate-500 focus:outline-none focus:border-slate-500" />
            </div>
            <div className="col-span-1">
              <label className="text-xs text-slate-500 mb-1 block">Schedule (optional)</label>
              <input type="datetime-local" value={compose.scheduledFor} onChange={e => setCompose(v => ({ ...v, scheduledFor: e.target.value }))}
                className="w-full bg-slate-800/60 border border-slate-700/60 rounded-lg px-3 py-2 text-sm text-slate-200 focus:outline-none focus:border-slate-500" />
            </div>
          </div>
          <div className="flex gap-2 justify-end">
            <button onClick={() => setShowCompose(false)} className="px-4 py-2 text-xs text-slate-500 hover:text-slate-300 transition-colors">Cancel</button>
            <button onClick={submitCompose} className="px-4 py-2 rounded-lg text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white transition-all">Add to Queue</button>
          </div>
        </div>
      )}

      {/* ── Filters ── */}
      <div className="flex flex-wrap gap-2">
        {/* Status filter */}
        <div className="flex gap-1 border border-slate-700/60 rounded-lg p-0.5">
          {(['all', 'draft', 'approved', 'scheduled', 'posted', 'failed'] as const).map(s => (
            <button key={s} onClick={() => setStatusFilter(s)}
              className={`px-3 py-1.5 rounded-md text-xs font-medium transition-all capitalize ${statusFilter === s ? 'bg-slate-700 text-white' : 'text-slate-500 hover:text-slate-300'}`}>
              {s === 'all' ? `All (${posts.length})` : `${STATUS_LABELS[s as PostStatus]} (${posts.filter(p => p.status === s).length})`}
            </button>
          ))}
        </div>

        {/* Platform filter */}
        <div className="flex gap-1 border border-slate-700/60 rounded-lg p-0.5">
          <button onClick={() => setPlatformFilter('all')} className={`px-3 py-1.5 rounded-md text-xs transition-all ${platformFilter === 'all' ? 'bg-slate-700 text-white' : 'text-slate-500 hover:text-slate-300'}`}>All</button>
          {(Object.entries(PLATFORM_META) as [Platform, typeof PLATFORM_META[Platform]][]).map(([k, m]) => (
            <button key={k} onClick={() => setPlatformFilter(k)} className={`px-3 py-1.5 rounded-md text-xs transition-all ${platformFilter === k ? 'bg-slate-700 text-white' : 'text-slate-500 hover:text-slate-300'}`}>
              {m.icon}
            </button>
          ))}
        </div>

        {/* Project filter */}
        <select value={projectFilter} onChange={e => setProjectFilter(e.target.value)}
          className="bg-slate-800/60 border border-slate-700/60 rounded-lg px-3 py-1.5 text-xs text-slate-300 focus:outline-none">
          <option value="all">All Projects</option>
          {projects.map(p => <option key={p.id} value={p.id}>{p.emoji} {p.name}</option>)}
        </select>

        <button onClick={fetchAll} className="ml-auto px-3 py-1.5 rounded-lg text-xs border border-slate-700/50 bg-slate-800/40 hover:bg-slate-700/40 text-slate-400 transition-all">
          ↻ Refresh
        </button>
      </div>

      {/* ── Post list ── */}
      {filtered.length === 0 ? (
        <div className="bg-slate-900/60 border border-slate-800/60 rounded-xl p-12 text-center">
          <div className="text-4xl mb-3">📱</div>
          <p className="text-slate-400 text-sm">No posts in this view.</p>
          <p className="text-slate-600 text-xs mt-1">Run the social-media-manager agent on a project, or compose a post manually.</p>
        </div>
      ) : (
        <div className="space-y-3">
          {filtered.map(post => {
            const meta = PLATFORM_META[post.platform]
            const isEditing = editingId === post.id
            const isPublishing = publishing.has(post.id)
            const charCount = isEditing ? editContent.length : post.content.length
            const overLimit = charCount > meta.limit

            return (
              <div key={post.id} className={`bg-slate-900/60 border rounded-xl overflow-hidden transition-all ${post.status === 'rejected' ? 'opacity-40 border-slate-800/30' : 'border-slate-800/60'}`}>
                {/* Card header */}
                <div className="flex items-center gap-3 px-4 pt-4 pb-3">
                  {/* Platform badge */}
                  <div className="w-8 h-8 rounded-lg flex items-center justify-center text-sm font-bold flex-shrink-0"
                    style={{ background: meta.color + '20', color: meta.color, border: `1px solid ${meta.color}30` }}>
                    {meta.icon}
                  </div>

                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-xs font-semibold text-white">{post.projectEmoji} {post.projectName}</span>
                      <span className="text-slate-600 text-xs">→</span>
                      <span className="text-xs text-slate-400">{meta.label}</span>
                      <span className={`text-[10px] font-semibold px-1.5 py-0.5 rounded border ${STATUS_STYLES[post.status]}`}>
                        {isPublishing ? 'Posting...' : STATUS_LABELS[post.status]}
                      </span>
                      {post.scheduledFor && post.status === 'scheduled' && (
                        <span className="text-[10px] text-sky-400">⏰ {new Date(post.scheduledFor).toLocaleString()}</span>
                      )}
                      {post.postUrl && (
                        <a href={post.postUrl} target="_blank" rel="noopener noreferrer" className="text-[10px] text-violet-400 hover:text-violet-300">↗ View post</a>
                      )}
                      <span className="text-[10px] text-slate-700 ml-auto">by {post.createdBy}</span>
                    </div>
                  </div>
                </div>

                {/* Content */}
                <div className="px-4 pb-3">
                  {isEditing ? (
                    <div className="space-y-2">
                      <textarea value={editContent} onChange={e => setEditContent(e.target.value)} rows={4}
                        className="w-full bg-slate-800/60 border border-slate-700/60 rounded-lg px-3 py-2 text-sm text-slate-200 focus:outline-none focus:border-sky-600 resize-none" />
                      <div className={`text-xs text-right ${overLimit ? 'text-red-400' : 'text-slate-600'}`}>{charCount} / {meta.limit}</div>
                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label className="text-[10px] text-slate-600 block mb-1">Hashtags (space-separated)</label>
                          <input value={editHashtags} onChange={e => setEditHashtags(e.target.value)}
                            className="w-full bg-slate-800/60 border border-slate-700/60 rounded px-2 py-1.5 text-xs text-slate-200 focus:outline-none focus:border-slate-500" />
                        </div>
                        {post.platform === 'instagram' && (
                          <div>
                            <label className="text-[10px] text-slate-600 block mb-1">Image URL</label>
                            <input value={editImageUrl} onChange={e => setEditImageUrl(e.target.value)}
                              placeholder="https://..." className="w-full bg-slate-800/60 border border-slate-700/60 rounded px-2 py-1.5 text-xs text-slate-200 focus:outline-none focus:border-slate-500" />
                          </div>
                        )}
                      </div>
                      <div>
                        <label className="text-[10px] text-slate-600 block mb-1">Schedule (optional)</label>
                        <input type="datetime-local" value={editSchedule} onChange={e => setEditSchedule(e.target.value)}
                          className="bg-slate-800/60 border border-slate-700/60 rounded px-2 py-1.5 text-xs text-slate-200 focus:outline-none focus:border-slate-500" />
                      </div>
                      <div className="flex gap-2">
                        <button onClick={() => saveEdit(post.id)} className="px-3 py-1.5 rounded text-xs font-semibold bg-sky-600 hover:bg-sky-500 text-white transition-all">Save</button>
                        <button onClick={() => setEditingId(null)} className="px-3 py-1.5 rounded text-xs text-slate-500 hover:text-slate-300 transition-colors">Cancel</button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <p className="text-sm text-slate-300 leading-relaxed whitespace-pre-wrap">{post.content}</p>
                      {post.hashtags.length > 0 && (
                        <p className="text-xs text-sky-500 mt-1">{post.hashtags.map(h => `#${h}`).join(' ')}</p>
                      )}
                      {post.imagePrompt && !post.imageUrl && (
                        <p className="text-xs text-amber-500/70 mt-1 italic">🖼 Image needed: {post.imagePrompt}</p>
                      )}
                      {post.imageUrl && (
                        <p className="text-xs text-emerald-500 mt-1">🖼 Image: <a href={post.imageUrl} target="_blank" rel="noopener noreferrer" className="underline">{post.imageUrl.slice(0, 60)}...</a></p>
                      )}
                      {post.error && (
                        <p className="text-xs text-red-400 mt-1 bg-red-950/30 border border-red-800/30 rounded px-2 py-1">⚠ {post.error}</p>
                      )}
                    </>
                  )}
                </div>

                {/* Actions */}
                {!isEditing && post.status !== 'posted' && post.status !== 'rejected' && (
                  <div className="flex items-center gap-2 px-4 pb-4 flex-wrap">
                    {post.status === 'draft' && (
                      <button onClick={() => updatePost(post.id, { status: 'approved' })}
                        className="px-3 py-1.5 rounded text-xs font-semibold border border-emerald-800/50 bg-emerald-950/40 hover:bg-emerald-900/40 text-emerald-300 transition-all">
                        ✓ Approve
                      </button>
                    )}
                    {(post.status === 'approved' || post.status === 'failed') && (
                      <button onClick={() => publishNow(post.id)} disabled={isPublishing}
                        className="px-3 py-1.5 rounded text-xs font-semibold border border-sky-800/50 bg-sky-950/40 hover:bg-sky-900/40 text-sky-300 disabled:opacity-40 transition-all">
                        {isPublishing ? '⏳ Posting...' : '🚀 Post Now'}
                      </button>
                    )}
                    <button onClick={() => startEdit(post)}
                      className="px-3 py-1.5 rounded text-xs border border-slate-700/50 bg-slate-800/40 hover:bg-slate-700/40 text-slate-400 transition-all">
                      ✎ Edit
                    </button>
                    {post.status === 'draft' && (
                      <button onClick={() => updatePost(post.id, { status: 'rejected' })}
                        className="px-3 py-1.5 rounded text-xs border border-red-800/30 bg-red-950/20 hover:bg-red-950/40 text-red-500 transition-all">
                        ✗ Reject
                      </button>
                    )}
                    <button onClick={() => deletePost(post.id)}
                      className="ml-auto px-3 py-1.5 rounded text-xs text-slate-700 hover:text-red-500 transition-colors">
                      Delete
                    </button>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
