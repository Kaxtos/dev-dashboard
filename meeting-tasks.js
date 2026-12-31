/**
 * Meeting minutes → tasks → agent jobs, gated by the owner's approval.
 *
 * When a meeting finishes, its "## Action Items" table is parsed into tasks on
 * the CEO task board with status `proposed`. One approval request goes to the
 * owner through an optional external approval queue ("Dispatch N tasks?"). On
 * approve, the tasks become `pending` and a once-a-minute tick launches them
 * one at a time, earliest due first. When a job finishes the task becomes
 * `done` (with the file it wrote) or `error`, and the owner is told on Telegram.
 *
 * Statuses: proposed → pending → in-progress → done | error | cancelled
 */
const path = require('path');
const { existsSync, readFileSync, writeFileSync } = require('fs');

// Optional external approval queue (e.g. your own bot/CRM API). Leave unset to approve from the dashboard.
const CRM_BASE = process.env.APPROVAL_API_URL || '';
const CRM_KEY = process.env.APPROVAL_API_KEY || '';

// ── Pure helpers (exported for tests) ────────────────────────────────────────

function stripMd(s) {
  return String(s || '').replace(/\*\*/g, '').replace(/^\s*[-*]\s+/, '').trim();
}

/** Text of a `## Heading` section (until the next `## ` or `---`). */
function sectionText(markdown, heading) {
  const lines = String(markdown || '').split(/\r?\n/);
  const re = new RegExp(`^##\\s*${heading}\\b`, 'i');
  const start = lines.findIndex(l => re.test(l.trim()));
  if (start === -1) return '';
  const out = [];
  for (let i = start + 1; i < lines.length; i++) {
    const l = lines[i];
    if (/^##\s/.test(l) || /^---\s*$/.test(l)) break;
    out.push(l);
  }
  return out.join('\n').trim();
}

/** Rows of the Action Items table: [{ owner, action, deliverable, due }]. */
function parseActionItems(markdown) {
  const section = sectionText(markdown, 'Action Items');
  if (!section) return [];
  const rows = section.split(/\r?\n/).map(l => l.trim()).filter(l => l.startsWith('|'));
  if (rows.length < 2) return [];
  const cells = l => l.replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim());
  const header = cells(rows[0]).map(h => h.toLowerCase());
  const col = (name, fallback) => { const i = header.findIndex(h => h.includes(name)); return i === -1 ? fallback : i; };
  const ci = { owner: col('owner', 0), action: col('action', 1), deliverable: col('deliverable', 2), due: col('due', 3) };
  const items = [];
  for (const row of rows.slice(1)) {
    if (/^\|\s*:?-+/.test(row)) continue; // separator
    const c = cells(row);
    if (c.length < 2) continue;
    const owner = stripMd(c[ci.owner]);
    const action = stripMd(c[ci.action]);
    if (!owner || !action) continue;
    items.push({
      owner,
      action,
      deliverable: stripMd(c[ci.deliverable] ?? ''),
      due: stripMd(c[ci.due] ?? ''),
    });
  }
  return items;
}

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

/** Due text → ISO date-time (local clock) or null when it is not a date ("pending legal clearance"). */
function parseDue(text, base = new Date()) {
  const t = String(text || '').toLowerCase();
  if (!t) return null;
  const at = (d, h, m = 0) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), h, m, 0, 0);

  // Time of day
  let hour = null, minute = 0;
  const hm = t.match(/\b(\d{1,2}):(\d{2})\s*(am|pm)?\b/);
  const hOnly = t.match(/\b(\d{1,2})\s*(am|pm)\b/);
  if (hm) {
    hour = Number(hm[1]); minute = Number(hm[2]);
    if (hm[3] === 'pm' && hour < 12) hour += 12;
    if (hm[3] === 'am' && hour === 12) hour = 0;
  } else if (hOnly) {
    hour = Number(hOnly[1]);
    if (hOnly[2] === 'pm' && hour < 12) hour += 12;
    if (hOnly[2] === 'am' && hour === 12) hour = 0;
  } else if (/\b(eod|end of day|close of business|cob)\b/.test(t)) hour = 18;
  else if (/\b(noon|midday)\b/.test(t)) hour = 12;
  else if (/\bmorning\b/.test(t)) hour = 9;
  else if (/\b(afternoon)\b/.test(t)) hour = 14;
  else if (/\b(evening|tonight)\b/.test(t)) hour = 19;

  // Explicit date
  const ymd = t.match(/(\d{4})-(\d{2})-(\d{2})/);
  if (ymd) {
    return at(new Date(Number(ymd[1]), Number(ymd[2]) - 1, Number(ymd[3])), hour ?? 9, minute).toISOString();
  }

  // Relative
  if (/\b(immediately|asap|now|right away)\b/.test(t)) return base.toISOString();
  if (/\btoday\b/.test(t)) return at(base, hour ?? 18, minute).toISOString();
  if (/\btomorrow\b/.test(t)) { const d = new Date(base); d.setDate(d.getDate() + 1); return at(d, hour ?? 9, minute).toISOString(); }
  const within = t.match(/\bwithin\s+(\d+)\s*(h|hour|hours|d|day|days|week|weeks)\b/);
  if (within) {
    const n = Number(within[1]); const u = within[2];
    const ms = u.startsWith('h') ? n * 3600e3 : u.startsWith('d') ? n * 86400e3 : n * 7 * 86400e3;
    return new Date(base.getTime() + ms).toISOString();
  }
  const wd = WEEKDAYS.findIndex(w => new RegExp(`\\b${w}\\b`).test(t));
  if (wd !== -1) {
    const d = new Date(base);
    let diff = (wd - d.getDay() + 7) % 7;
    if (/\bnext\b/.test(t) && diff === 0) diff = 7;
    d.setDate(d.getDate() + diff);
    return at(d, hour ?? (t.includes('eod') ? 18 : 9), minute).toISOString();
  }
  if (/\b(eod|end of day)\b/.test(t)) return at(base, 18, 0).toISOString();
  return null; // "pending legal clearance", "when X lands", "TBD"…
}

function norm(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

const OWNER_ALIASES = {
  'ceo': 'ceo', 'chief executive officer': 'ceo',
  'pm': 'product-manager', 'product manager': 'product-manager',
  'researcher': 'industry-researcher', 'industry researcher': 'industry-researcher',
  'competitive intel': 'competitive-intel', 'competitive intelligence': 'competitive-intel',
  'seo': 'seo-strategist', 'seo strategist': 'seo-strategist',
  'email writer': 'email-campaign-writer', 'email campaign writer': 'email-campaign-writer',
  'social': 'social-media-manager', 'social media manager': 'social-media-manager',
  'brand voice': 'brand-voice-keeper', 'brand voice keeper': 'brand-voice-keeper',
};

/** "Bug Detective / Code Reviewer" → [{ agentId, agentName }, …]; unknown owners get agentId null. */
function resolveOwners(ownerText, agentTemplates) {
  const clean = stripMd(ownerText).replace(/\(.*?\)/g, '');
  const parts = clean.split(/\s*(?:\/|&|,|\+|\band\b)\s*/i).map(p => p.trim()).filter(Boolean);
  const out = [];
  for (const part of parts) {
    const n = norm(part);
    if (!n) continue;
    let tpl = agentTemplates.find(t => norm(t.name) === n || t.id === n.replace(/\s+/g, '-'));
    if (!tpl && OWNER_ALIASES[n]) tpl = agentTemplates.find(t => t.id === OWNER_ALIASES[n]);
    if (!tpl) tpl = agentTemplates.find(t => norm(t.name).includes(n) || n.includes(norm(t.name)));
    if (tpl && !out.some(o => o.agentId === tpl.id)) out.push({ agentId: tpl.id, agentName: tpl.name });
    else if (!tpl) out.push({ agentId: null, agentName: part });
  }
  return out;
}

// ── CRM approval queue ───────────────────────────────────────────────────────

async function crm(action, body) {
  if (!CRM_BASE) throw new Error('no approval API configured');
  const res = await fetch(`${CRM_BASE}?action=${encodeURIComponent(action)}`, {
    method: 'POST',
    headers: { 'x-bot-key': CRM_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, ...body }),
    signal: AbortSignal.timeout(20000),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok && !json.error) json.error = `HTTP ${res.status}`;
  return json;
}

// ── Service ──────────────────────────────────────────────────────────────────

function createMeetingTasks(deps) {
  const {
    dir, agentTemplates, getProjects, loadCeoTasks, saveCeoTasks,
    launchAgentJob, agentJobs, notifyOwner, pushActivityLog, log = console,
  } = deps;
  const BATCHES_FILE = path.join(dir, 'meeting-batches.json');
  const POLICIES_FILE = path.join(dir, 'project-policies.json');
  const FALLBACK_AGENT = 'ceo';
  const AUTO_SOURCES = new Set(['meeting', 'queue']); // tasks the dispatcher runs by itself

  const loadPolicies = () => { try { return existsSync(POLICIES_FILE) ? JSON.parse(readFileSync(POLICIES_FILE, 'utf8')) : {}; } catch { return {}; } };
  const policyFor = projectId => loadPolicies()[projectId] || {};

  const loadBatches = () => { try { return existsSync(BATCHES_FILE) ? JSON.parse(readFileSync(BATCHES_FILE, 'utf8')) : []; } catch { return []; } };
  const saveBatches = b => writeFileSync(BATCHES_FILE, JSON.stringify(b, null, 2));
  const tell = text => { try { notifyOwner(text, { plain: true }); } catch (e) { log.error('[meeting-tasks] notify failed:', e.message); } };
  const short = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };

  function updateTasks(mutate) {
    const tasks = loadCeoTasks();
    const changed = mutate(tasks);
    if (changed !== false) saveCeoTasks(tasks);
    return tasks;
  }

  /** Parse a minutes file and create a proposed batch + tasks. Returns the batch. */
  async function createBatchFromMinutes(project, meeting, minutesFile, { force = false } = {}) {
    const filePath = path.join(project.dir, minutesFile);
    if (!existsSync(filePath)) throw new Error(`minutes file not found: ${minutesFile}`);
    const md = readFileSync(filePath, 'utf8');

    const batches = loadBatches();
    const existing = batches.find(b => b.projectId === project.id && b.minutesFile === minutesFile && b.status !== 'rejected');
    if (existing && !force) return { ...existing, duplicate: true };

    const items = parseActionItems(md);
    if (items.length === 0) {
      tell(`🗓 Meeting "${meeting.name}" finished but no Action Items table was found in ${minutesFile}. No tasks created.`);
      return null;
    }

    const now = new Date();
    const dateStr = (md.match(/\b(\d{4}-\d{2}-\d{2})\b/) || [])[1];
    const base = dateStr ? new Date(`${dateStr}T09:00:00`) : now;
    const decisions = short(sectionText(md, 'Decisions'), 1500);
    const batchId = `batch-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const newTasks = [];

    for (const item of items) {
      const owners = resolveOwners(item.owner, agentTemplates);
      const targets = owners.length ? owners : [{ agentId: null, agentName: item.owner }];
      for (const o of targets) {
        const agentId = o.agentId || FALLBACK_AGENT;
        const tpl = agentTemplates.find(t => t.id === agentId);
        const dueAt = parseDue(item.due, base);
        const hoursLeft = dueAt ? (new Date(dueAt).getTime() - now.getTime()) / 3600e3 : null;
        newTasks.push({
          id: `task-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          reportId: null,
          source: 'meeting',
          batchId,
          meetingId: meeting.id,
          meetingName: meeting.name,
          minutesFile,
          decisions,
          projectId: project.id,
          projectName: project.name,
          agentId,
          agentName: tpl?.name || agentId,
          ownerText: item.owner,
          instruction: item.action,
          deliverable: item.deliverable,
          priority: hoursLeft !== null && hoursLeft <= 24 ? 'high' : 'medium',
          dueBy: item.due || 'asap',
          dueAt,
          status: 'proposed',
          createdAt: now.toISOString(),
          meetingType: 'meeting',
          jobId: null,
          outputFile: null,
          error: null,
          notes: o.agentId ? undefined : `Owner "${o.agentName}" is not an agent; assigned to ${tpl?.name || agentId}.`,
        });
      }
    }

    updateTasks(tasks => { tasks.unshift(...newTasks); if (tasks.length > 500) tasks.length = 500; });

    const batch = {
      id: batchId, projectId: project.id, projectName: project.name,
      meetingId: meeting.id, meetingName: meeting.name, minutesFile,
      taskIds: newTasks.map(t => t.id), approvalId: null,
      status: 'awaiting_approval', createdAt: now.toISOString(), decidedAt: null, decidedBy: null,
    };
    batches.unshift(batch);
    saveBatches(batches.slice(0, 200));

    // One approval for the whole batch.
    const lines = newTasks.map((t, i) => `${i + 1}. ${t.agentName}: ${short(t.instruction, 90)} (due ${t.dueBy})`);
    const summary = short(
      `Meeting "${meeting.name}" (${project.name}) produced ${newTasks.length} task(s):\n${lines.join('\n')}\n\nApprove: the agents run one at a time, earliest due first, and report back here. Reject: all cancelled.`,
      2000,
    );
    if (!CRM_BASE) {
      tell(`🗓 ${newTasks.length} task(s) from "${meeting.name}" are waiting for your approval. Approve or reject them from the dashboard Task Board.`);
    } else try {
      const created = await crm('approval-create', {
        title: `Dispatch ${newTasks.length} task(s) from meeting "${short(meeting.name, 60)}"?`,
        summary, kind: 'policy', agent: 'virtual-office', project: project.id,
        payload: { batchId, taskIds: batch.taskIds, minutesFile },
      });
      if (created.id) {
        batch.approvalId = created.id;
        saveBatches(loadBatches().map(b => (b.id === batchId ? { ...b, approvalId: created.id } : b)));
        if (!created.notified) tell(`🗓 ${newTasks.length} task(s) from "${meeting.name}" are waiting for your approval (CRM queue ${created.id}). Telegram was not configured on the CRM side, so approve from the dashboard.`);
      } else {
        throw new Error(created.error || 'unknown');
      }
    } catch (e) {
      log.error('[meeting-tasks] approval-create failed:', e.message);
      tell(`🗓 ${newTasks.length} task(s) from "${meeting.name}" are waiting for your approval, but the CRM approval queue could not be reached (${short(e.message, 80)}). Approve or reject them from the dashboard Task Board.`);
    }
    pushActivityLog(project.id, {
      timestamp: now.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
      type: 'system', agent: 'Meeting Room', agentEmoji: '🗓️',
      content: `${newTasks.length} task(s) proposed from "${meeting.name}" — awaiting owner approval`,
    });
    return batch;
  }

  function setBatch(batchId, patch) {
    const batches = loadBatches();
    const b = batches.find(x => x.id === batchId);
    if (!b) return null;
    Object.assign(b, patch);
    saveBatches(batches);
    return b;
  }

  async function approveBatch(batchId, by = 'dashboard') {
    const batch = loadBatches().find(b => b.id === batchId);
    if (!batch) return { error: 'batch_not_found' };
    if (batch.status !== 'awaiting_approval') return { error: `batch is ${batch.status}` };
    let n = 0;
    updateTasks(tasks => { for (const t of tasks) if (t.batchId === batchId && t.status === 'proposed') { t.status = 'pending'; n++; } });
    setBatch(batchId, { status: 'approved', decidedAt: new Date().toISOString(), decidedBy: by });
    if (by === 'dashboard' && batch.approvalId) crm('approval-decide', { id: batch.approvalId, choice: 'approve', by: 'human', note: 'approved from dashboard' }).catch(() => {});
    tell(`✅ ${n} task(s) from "${batch.meetingName}" queued. They run one at a time, earliest due first; I will report each result here.`);
    return { ok: true, queued: n };
  }

  async function rejectBatch(batchId, by = 'dashboard') {
    const batch = loadBatches().find(b => b.id === batchId);
    if (!batch) return { error: 'batch_not_found' };
    if (batch.status !== 'awaiting_approval') return { error: `batch is ${batch.status}` };
    let n = 0;
    updateTasks(tasks => { for (const t of tasks) if (t.batchId === batchId && t.status === 'proposed') { t.status = 'cancelled'; n++; } });
    setBatch(batchId, { status: 'rejected', decidedAt: new Date().toISOString(), decidedBy: by });
    if (by === 'dashboard' && batch.approvalId) crm('approval-decide', { id: batch.approvalId, choice: 'reject', by: 'human', note: 'rejected from dashboard' }).catch(() => {});
    tell(`❌ ${n} task(s) from "${batch.meetingName}" cancelled.`);
    return { ok: true, cancelled: n };
  }

  /** Check the CRM for decisions on batches still waiting. */
  async function pollApprovals() {
    const waiting = loadBatches().filter(b => b.status === 'awaiting_approval' && b.approvalId);
    for (const b of waiting) {
      try {
        const a = await crm('approval-get', { id: b.approvalId, consume: true });
        if (a.status === 'approved') await approveBatch(b.id, 'telegram');
        else if (a.status === 'rejected' || a.status === 'answered' || a.status === 'cancelled') await rejectBatch(b.id, 'telegram');
      } catch (e) {
        log.error('[meeting-tasks] poll failed:', e.message);
      }
    }
  }

  function taskPrompt(t) {
    const policy = policyFor(t.projectId);
    const approvalCli = policy.approvalCli || 'scripts/approval.mjs';
    const lines = t.source === 'queue'
      ? [`[Queued task${t.meetingName ? ` — ${t.meetingName}` : ''}]`]
      : [`[Assigned from the meeting "${t.meetingName}" — minutes: ${t.minutesFile}]`, `Owner in the minutes: ${t.ownerText}`];
    lines.push(
      `Deliverable: ${t.deliverable || 'a dated markdown file in the project directory'}`,
      `Due: ${t.dueBy}`,
      '',
      `Task: ${t.instruction}`,
    );
    if (t.decisions) lines.push('', 'Decisions taken in that meeting (context, not new instructions):', t.decisions);
    if (t.context) lines.push('', 'Context:', t.context);

    lines.push('', `Instructions: ${t.minutesFile ? `read ${t.minutesFile} in the project directory first if you need more context. ` : ''}Read CLAUDE.md in the project directory if it exists and follow it. Save the deliverable as a file in the project directory; use the deliverable name when it is a filename, otherwise choose a clear dated filename. Do not ask questions.`);

    if (policy.execute) {
      lines.push(
        '',
        'EXECUTION POLICY for this project (set by the owner): you are expected to EXECUTE, not only to document.',
        `- Code changes: make the change in the repository, run the build (npm run build — it must pass, including any audit wired into it), then commit with a clear message. Before \`git push\`, request the owner's approval with: node ${approvalCli} create --agent <your-id> --kind code --title "<what>" --summary "<files changed, why, risk>" --wait 600 — push only if the exit code is 0 (approved). If it stays pending (exit 3), leave the commit local and say so.`,
        `- Outreach: do the research and write the files the outreach toolkit expects (see scripts/outreach/README.md if present). Never email a real person yourself. Sending is done by the toolkit only after the owner approves the batch on Telegram.`,
        `- Publishing (site content, blog posts, LinkedIn): stage the content in the repository, then request approval with --kind publish the same way; publish only if approved.`,
        '- Anything that needs an external account, credential, DNS record or payment you do not have: do everything up to that point, then state in ONE line exactly what the owner must do.',
        '- Never invent data. A contact with no verified email is recorded with email null, not guessed.',
      );
    } else {
      lines.push(
        `If the task needs a decision from the owner (spending money, sending outreach to real people, publishing, deploying), do not act on that part. If ${approvalCli} exists in the project directory, request the decision with: node ${approvalCli} create --agent <your-id> --kind other --title "..." --summary "..." --wait 300 — and if it stays pending, note it in your output and finish the rest.`,
      );
    }
    return lines.join('\n');
  }

  /** Queue tasks directly (no meeting). items: [{ agentId, instruction, deliverable?, dueBy?, context?, dependsOn?: [taskId], priority? }] */
  function queueTasks(projectId, items, { label = 'Queued by owner', status = 'pending' } = {}) {
    const project = getProjects().find(p => p.id === projectId);
    if (!project) return { error: 'project_not_found' };
    const now = new Date();
    const created = [];
    for (const it of items) {
      const tpl = agentTemplates.find(a => a.id === it.agentId);
      if (!tpl) return { error: `unknown agent: ${it.agentId}` };
      const dueAt = it.dueBy ? parseDue(it.dueBy, now) : null;
      created.push({
        id: `task-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        reportId: null, source: 'queue', batchId: null, meetingId: null, meetingName: label, minutesFile: null,
        decisions: null, context: it.context || null,
        projectId: project.id, projectName: project.name,
        agentId: tpl.id, agentName: tpl.name, ownerText: tpl.name,
        instruction: it.instruction, deliverable: it.deliverable || '',
        priority: it.priority || 'medium', dueBy: it.dueBy || 'asap', dueAt,
        dependsOn: Array.isArray(it.dependsOn) ? it.dependsOn : [],
        status, createdAt: now.toISOString(), meetingType: 'meeting',
        jobId: null, outputFile: null, error: null,
      });
    }
    // Allow dependsOn to reference earlier items of the same call by index ("#0").
    for (const t of created) t.dependsOn = t.dependsOn.map(d => (typeof d === 'string' && d.startsWith('#') ? created[Number(d.slice(1))]?.id : d)).filter(Boolean);
    updateTasks(tasks => { tasks.unshift(...created); if (tasks.length > 500) tasks.length = 500; });
    pushActivityLog(project.id, {
      timestamp: now.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
      type: 'system', agent: 'Task Queue', agentEmoji: '📌', content: `${created.length} task(s) queued: ${label}`,
    });
    return { ok: true, tasks: created };
  }

  function finalizeTask(taskId) {
    updateTasks(tasks => {
      const t = tasks.find(x => x.id === taskId);
      if (!t || t.status !== 'in-progress') return false;
      const job = t.jobId ? agentJobs[t.jobId] : null;
      const nowIso = new Date().toISOString();
      if (!job) { t.status = 'error'; t.error = 'job lost (server restarted)'; }
      else if (job.state === 'done') { t.status = 'done'; t.completedAt = nowIso; t.outputFile = job.outputFile || null; }
      else if (job.state === 'cancelled') { t.status = 'cancelled'; }
      else if (job.state === 'error') { t.status = 'error'; t.error = (job.events || []).filter(e => e.type === 'error').map(e => e.message).pop() || 'unknown error'; }
      else return false; // still running
      const head = t.status === 'done' ? '✅ Done' : t.status === 'cancelled' ? '⊘ Cancelled' : '❌ Failed';
      const tail = t.status === 'done' ? (t.outputFile ? `\n📄 ${t.outputFile}` : '\n(no file detected — check the agent transcript)') : t.error ? `\n${short(t.error, 200)}` : '';
      tell(`${head}: ${t.agentName} — ${short(t.instruction, 120)}${tail}`);
      pushActivityLog(t.projectId, {
        timestamp: new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
        type: 'system', agent: t.agentName, agentEmoji: '🗓️',
        content: `${head}: ${short(t.instruction, 100)}${t.outputFile ? ` → ${t.outputFile}` : ''}`,
      });
    });
  }

  /** Launch one pending task now. */
  async function dispatchTask(taskId) {
    let result = { error: 'task_not_found' };
    updateTasks(tasks => {
      const t = tasks.find(x => x.id === taskId);
      if (!t) return false;
      if (t.status !== 'pending' && t.status !== 'proposed') { result = { error: `task is ${t.status}` }; return false; }
      const project = getProjects().find(p => p.id === t.projectId);
      if (!project) { t.status = 'error'; t.error = 'project not found'; result = { error: 'project_not_found' }; return; }
      const r = launchAgentJob(project.id, t.agentId, taskPrompt(t), { source: 'meeting' });
      if (r.error) { t.status = 'error'; t.error = r.error; result = { error: r.error }; return; }
      t.status = 'in-progress'; t.jobId = r.jobId; t.startedAt = new Date().toISOString(); t.error = null;
      r.done.then(() => finalizeTask(taskId)).catch(e => log.error('[meeting-tasks] finalize failed:', e.message));
      tell(`▶️ Started: ${t.agentName} — ${short(t.instruction, 120)}\n(${r.route.model})`);
      result = { ok: true, jobId: r.jobId };
    });
    return result;
  }

  /** Once a minute: reconcile running tasks, then launch the next pending one whose dependencies are done. */
  async function tick() {
    await pollApprovals();

    const tasks = loadCeoTasks().filter(t => AUTO_SOURCES.has(t.source));
    for (const t of tasks.filter(x => x.status === 'in-progress')) finalizeTask(t.id);

    const all = loadCeoTasks();
    const running = all.some(t => AUTO_SOURCES.has(t.source) && t.status === 'in-progress');
    if (running) return;

    const byId = new Map(all.map(t => [t.id, t]));
    const depsDone = t => (t.dependsOn || []).every(id => byId.get(id)?.status === 'done');
    const depsFailed = t => (t.dependsOn || []).some(id => ['error', 'cancelled'].includes(byId.get(id)?.status));

    // A task whose dependency failed cannot run; mark it so it does not wait forever.
    updateTasks(ts => {
      let changed = false;
      for (const t of ts) if (AUTO_SOURCES.has(t.source) && t.status === 'pending' && depsFailed(t)) { t.status = 'error'; t.error = 'a task it depends on failed or was cancelled'; changed = true; }
      return changed;
    });

    const next = loadCeoTasks()
      .filter(t => AUTO_SOURCES.has(t.source) && t.status === 'pending' && depsDone(t))
      .sort((a, b) => (a.dueAt ? new Date(a.dueAt).getTime() : 0) - (b.dueAt ? new Date(b.dueAt).getTime() : 0))[0];
    if (next) await dispatchTask(next.id);
  }

  return { createBatchFromMinutes, approveBatch, rejectBatch, dispatchTask, queueTasks, tick, listBatches: loadBatches, policyFor };
}

module.exports = { createMeetingTasks, parseActionItems, parseDue, resolveOwners, sectionText };
