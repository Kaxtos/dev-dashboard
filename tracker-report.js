#!/usr/bin/env node
// Reports a feature or bug to the Dev Dashboard's Features & Issues board.
// Meant to be run by Claude Code sessions from inside a project folder; the project is
// worked out from the current folder.
//
//   node tracker-report.js list
//   node tracker-report.js <feature|bug> <status> 'Title' ['Description'] [--priority high|medium|low] [--number N] [--project id]
//
// status: backlog | planned | in-progress | review | shipped | wontfix
// Reporting the same title again (or passing --number) updates that card instead of adding one.

const BASE = process.env.LAUNCHER_API || 'http://127.0.0.1:5330';
const TYPES = ['feature', 'bug'];
const STATUSES = ['backlog', 'planned', 'in-progress', 'review', 'shipped', 'wontfix'];

function usage(msg) {
  if (msg) console.error(`Error: ${msg}\n`);
  console.error("Usage:\n  node tracker-report.js list\n  node tracker-report.js <feature|bug> <status> 'Title' ['Description'] [--priority high|medium|low] [--number N] [--project id]\n\nstatus: " + STATUSES.join(' | '));
  process.exit(msg ? 1 : 0);
}

const flags = {};
const args = [];
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  if (argv[i].startsWith('--')) flags[argv[i].slice(2)] = argv[++i];
  else args.push(argv[i]);
}

async function call(method, url, body) {
  let res;
  try {
    res = await fetch(BASE + url, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  } catch {
    // The dashboard not running must never block the work itself
    console.log('Dev Dashboard is not running; nothing was recorded. Carry on.');
    process.exit(0);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { console.error(`Tracker refused: ${data.error || res.status}`); process.exit(1); }
  return data;
}

(async () => {
  if (args.length === 0 || args[0] === 'help') usage();

  if (args[0] === 'list') {
    const { items } = await call('GET', '/api/tracker');
    const { projectId } = flags.project ? { projectId: flags.project } : await call('GET', `/api/tracker/whereami?dir=${encodeURIComponent(process.cwd())}`);
    const open = items.filter(i => i.projectId === projectId && i.status !== 'shipped' && i.status !== 'wontfix');
    if (open.length === 0) return console.log(`No open items for ${projectId}.`);
    for (const i of open) console.log(`#${i.number} [${i.type}] [${i.status}] ${i.title}`);
    return;
  }

  const [type, status, title, description] = args;
  if (!TYPES.includes(type)) usage(`first argument must be one of: ${TYPES.join(', ')}, or list`);
  if (!STATUSES.includes(status)) usage(`status must be one of: ${STATUSES.join(', ')}`);
  if (!title && !flags.number) usage('a title is required');

  const r = await call('POST', '/api/tracker/report', {
    dir: process.cwd(), projectId: flags.project, type, status, title, description,
    priority: flags.priority, number: flags.number,
  });
  console.log(`${r.created ? 'Added' : 'Updated'} #${r.item.number} [${r.item.type}] [${r.item.status}] ${r.item.title}`);
})();
