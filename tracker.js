// Feature & issue tracker: one list of features and bugs across all projects,
// each moving through backlog → planned → in-progress → review → shipped (or wontfix).
// Nothing is ever trimmed from the file: shipped items are the progress history.
// Items arrive three ways: added by hand on the board, reported by Claude Code sessions
// (POST /api/tracker/report, via tracker-report.js), and mirrored from dispatched agent tasks.

const { existsSync, readFileSync, writeFileSync, renameSync } = require('fs');

const TYPES = ['feature', 'bug'];
const STATUSES = ['backlog', 'planned', 'in-progress', 'review', 'shipped', 'wontfix'];
const PRIORITIES = ['high', 'medium', 'low'];

function attachTracker(app, { file, getProjects }) {
  function load() {
    try {
      if (!existsSync(file)) return { seq: 0, items: [] };
      const data = JSON.parse(readFileSync(file, 'utf8'));
      return { seq: data.seq || 0, items: Array.isArray(data.items) ? data.items : [] };
    } catch (e) {
      // A corrupt file must not be silently replaced by an empty one on the next save
      throw new Error(`Could not read ${file}: ${e.message}`);
    }
  }

  function save(data) {
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, JSON.stringify(data, null, 2));
    renameSync(tmp, file);
  }

  // Returns an error string, or null after copying the valid fields onto `target`
  function applyFields(target, body, { creating }) {
    if (creating || body.title !== undefined) {
      const title = typeof body.title === 'string' ? body.title.trim() : '';
      if (!title) return 'title is required';
      if (title.length > 200) return 'title must be 200 characters or fewer';
      target.title = title;
    }
    if (creating || body.projectId !== undefined) {
      if (!getProjects().some(p => p.id === body.projectId)) return 'unknown projectId';
      target.projectId = body.projectId;
    }
    if (creating || body.type !== undefined) {
      const type = body.type ?? 'feature';
      if (!TYPES.includes(type)) return `type must be one of: ${TYPES.join(', ')}`;
      target.type = type;
    }
    if (creating || body.priority !== undefined) {
      const priority = body.priority ?? 'medium';
      if (!PRIORITIES.includes(priority)) return `priority must be one of: ${PRIORITIES.join(', ')}`;
      target.priority = priority;
    }
    if (creating || body.description !== undefined) {
      if (body.description != null && typeof body.description !== 'string') return 'description must be text';
      target.description = (body.description || '').trim().slice(0, 5000);
    }
    if (creating || body.status !== undefined) {
      const status = body.status ?? 'backlog';
      if (!STATUSES.includes(status)) return `status must be one of: ${STATUSES.join(', ')}`;
      if (status !== target.status) {
        const now = new Date().toISOString();
        target.status = status;
        target.history = [...(target.history || []), { status, at: now }];
        if (status === 'in-progress' && !target.startedAt) target.startedAt = now;
        target.shippedAt = status === 'shipped' ? now : null;
      }
    }
    return null;
  }

  const normDir = d => String(d || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  const titleKey = t => String(t || '').toLowerCase().replace(/[^a-z0-9\u0370-\u03ff]+/g, ' ').trim();

  // The project whose folder is `dir` or contains it (the deepest one wins)
  function projectForDir(dir) {
    const target = normDir(dir);
    if (!target) return null;
    let best = null;
    for (const p of getProjects()) {
      const base = normDir(p.dir);
      if (!base || (target !== base && !target.startsWith(`${base}/`))) continue;
      if (!best || base.length > normDir(best.dir).length) best = p;
    }
    return best;
  }

  const guard = handler => (req, res) => {
    try { handler(req, res); } catch (e) { res.status(500).json({ error: e.message }); }
  };

  app.get('/api/tracker', guard((req, res) => {
    let { items } = load();
    if (req.query.projectId) items = items.filter(i => i.projectId === req.query.projectId);
    if (req.query.type) items = items.filter(i => i.type === req.query.type);
    if (req.query.status) items = items.filter(i => i.status === req.query.status);
    res.json({ items });
  }));

  app.post('/api/tracker', guard((req, res) => {
    const data = load();
    const now = new Date().toISOString();
    const item = { id: '', number: 0, createdAt: now, updatedAt: now, startedAt: null, shippedAt: null, history: [] };
    const error = applyFields(item, req.body || {}, { creating: true });
    if (error) return res.status(400).json({ error });
    data.seq += 1;
    item.number = data.seq;
    item.id = `trk-${data.seq}-${Math.random().toString(36).slice(2, 6)}`;
    data.items.unshift(item);
    save(data);
    res.status(201).json(item);
  }));

  // Report from a Claude Code session or a script: creates the item, or updates the one it
  // refers to (by number, else by the same title in the same project) so that reporting
  // "in-progress" and later "shipped" moves one card instead of adding two.
  // body: { projectId | dir, title, type?, status?, priority?, description?, number? }
  function report(body, source = 'claude') {
    const data = load();
    const projectId = body.projectId || projectForDir(body.dir)?.id;
    if (!projectId) return { error: 'no dashboard project matches this folder; pass projectId' };
    if (!getProjects().some(p => p.id === projectId)) return { error: 'unknown projectId' };

    let item = null;
    if (body.number != null) {
      item = data.items.find(i => i.number === Number(body.number));
      if (!item) return { error: `no item #${body.number}` };
      if (item.projectId !== projectId) return { error: `item #${body.number} belongs to another project` };
    } else {
      const key = titleKey(body.title);
      if (key) item = data.items.find(i => i.projectId === projectId && i.status !== 'wontfix' && titleKey(i.title) === key);
    }

    const now = new Date().toISOString();
    const creating = !item;
    const draft = creating
      ? { id: '', number: 0, createdAt: now, updatedAt: now, startedAt: null, shippedAt: null, history: [], source }
      : { ...item };
    const fields = { ...body, projectId };
    if (!creating) {
      // An update only changes what the report actually says
      for (const k of ['title', 'type', 'priority', 'description', 'status']) if (fields[k] == null || fields[k] === '') delete fields[k];
      delete fields.projectId;
    }
    const error = applyFields(draft, fields, { creating });
    if (error) return { error };
    draft.updatedAt = now;
    if (creating) {
      data.seq += 1;
      draft.number = data.seq;
      draft.id = `trk-${data.seq}-${Math.random().toString(36).slice(2, 6)}`;
      data.items.unshift(draft);
      item = draft;
    } else {
      Object.assign(item, draft);
    }
    save(data);
    return { item, created: creating };
  }

  // Mirrors agent tasks that were actually dispatched (they have a startedAt) onto the board:
  // running → In Progress, finished → In Review (the owner checks the deliverable and ships it),
  // failed → back to Planned, cancelled → Won't Do. Tasks that never ran are left out, so the
  // stand-up's undispatched suggestions do not flood the board. A card is only moved when the
  // task's own status changes, so moving it by hand is never undone.
  const TASK_STATUS = { 'in-progress': 'in-progress', done: 'review', error: 'planned', cancelled: 'wontfix' };
  function syncTasks(tasks) {
    const relevant = (tasks || []).filter(t => t && t.id && t.startedAt && TASK_STATUS[t.status]);
    if (relevant.length === 0) return 0;
    const data = load();
    const bySource = new Map(data.items.filter(i => i.sourceId).map(i => [i.sourceId, i]));
    const now = new Date().toISOString();
    let changed = 0;
    for (const t of relevant) {
      let item = bySource.get(t.id);
      if (item && item.sourceStatus === t.status) continue;
      const status = TASK_STATUS[t.status];
      if (!item) {
        if (!getProjects().some(p => p.id === t.projectId)) continue;
        const text = String(t.instruction || '').replace(/\s+/g, ' ').trim();
        if (!text) continue;
        data.seq += 1;
        item = {
          id: `trk-${data.seq}-${Math.random().toString(36).slice(2, 6)}`, number: data.seq,
          projectId: t.projectId,
          type: t.agentId === 'bug-detective' || /\b(bug|fix(es|ed)?|crash(es|ing)?|broken|error|regression)\b/i.test(text) ? 'bug' : 'feature',
          title: text.length > 140 ? `${text.slice(0, 137)}...` : text,
          description: [text, t.deliverable && `Deliverable: ${t.deliverable}`, t.agentName && `Agent: ${t.agentName}`].filter(Boolean).join('\n\n').slice(0, 5000),
          priority: PRIORITIES.includes(t.priority) ? t.priority : 'medium',
          status: null, createdAt: t.createdAt || now, updatedAt: now, startedAt: null, shippedAt: null, history: [],
          source: 'agent', sourceId: t.id,
        };
        data.items.unshift(item);
        bySource.set(t.id, item);
      }
      if (item.status !== status) {
        item.status = status;
        item.history = [...(item.history || []), { status, at: now }];
        if (status === 'in-progress' && !item.startedAt) item.startedAt = t.startedAt || now;
        item.shippedAt = null;
      }
      if (t.status === 'done' && t.outputFile && !item.description.includes(t.outputFile)) {
        item.description = `${item.description}\n\nOutput: ${t.outputFile}`.slice(0, 5000);
      }
      if (t.status === 'error' && t.error) {
        item.description = `${item.description}\n\nLast run failed: ${String(t.error).slice(0, 300)}`.slice(0, 5000);
      }
      item.sourceStatus = t.status;
      item.updatedAt = now;
      changed += 1;
    }
    if (changed) save(data);
    return changed;
  }

  app.get('/api/tracker/whereami', guard((req, res) => {
    const project = projectForDir(req.query.dir);
    if (!project) return res.status(400).json({ error: 'no dashboard project matches this folder; pass --project' });
    res.json({ projectId: project.id, name: project.name });
  }));

  app.post('/api/tracker/report', guard((req, res) => {
    const r = report(req.body || {});
    if (r.error) return res.status(400).json(r);
    res.status(r.created ? 201 : 200).json(r);
  }));

  app.patch('/api/tracker/:id', guard((req, res) => {
    const data = load();
    const item = data.items.find(i => i.id === req.params.id);
    if (!item) return res.status(404).json({ error: 'item_not_found' });
    const draft = { ...item };
    const error = applyFields(draft, req.body || {}, { creating: false });
    if (error) return res.status(400).json({ error });
    draft.updatedAt = new Date().toISOString();
    Object.assign(item, draft);
    save(data);
    res.json(item);
  }));

  app.delete('/api/tracker/:id', guard((req, res) => {
    const data = load();
    const idx = data.items.findIndex(i => i.id === req.params.id);
    if (idx === -1) return res.status(404).json({ error: 'item_not_found' });
    data.items.splice(idx, 1);
    save(data);
    res.json({ ok: true });
  }));

  return { report, syncTasks, projectForDir };
}

module.exports = { attachTracker };
