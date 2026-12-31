// ─── Add existing projects ────────────────────────────────────────────────────
// Looks at a folder and works out what kind of project it is (name, start command, port), so
// projects that already exist on disk can be added without typing anything. Nothing in the
// project folder is changed.

const { existsSync, readFileSync, readdirSync, statSync } = require('fs');
const path = require('path');

const MARKERS = ['package.json', 'requirements.txt', 'pyproject.toml', 'manage.py', 'Cargo.toml', 'go.mod', 'composer.json', 'Gemfile', 'pom.xml', 'index.html', '.git'];
const SKIP_FOLDERS = new Set(['node_modules', 'dist', 'build', '$RECYCLE.BIN', 'System Volume Information']);
const COLORS = ['#6366f1', '#0ea5e9', '#10b981', '#f59e0b', '#ec4899', '#8b5cf6', '#14b8a6', '#ef4444'];

// package name → label shown on the card, in display order
const STACK = [
  ['next', 'Next.js'], ['nuxt', 'Nuxt'], ['astro', 'Astro'], ['@angular/core', 'Angular'], ['@sveltejs/kit', 'SvelteKit'],
  ['svelte', 'Svelte'], ['vue', 'Vue'], ['react-native', 'React Native'], ['expo', 'Expo'], ['react', 'React'],
  ['vite', 'Vite'], ['electron', 'Electron'], ['express', 'Express'], ['fastify', 'Fastify'], ['@nestjs/core', 'NestJS'],
  ['typescript', 'TypeScript'], ['tailwindcss', 'Tailwind'], ['firebase', 'Firebase'], ['prisma', 'Prisma'],
];
// Port a framework's dev server uses when nothing else is configured
const DEFAULT_PORTS = [
  [/\bnext\b/, 3000], [/\bnuxt\b/, 3000], [/\bastro\b/, 4321], [/\bng serve\b/, 4200], [/\breact-scripts\b/, 3000],
  [/\bexpo\b/, 8081], [/\bvite\b/, 5173],
];
const UI_PACKAGES = ['next', 'nuxt', 'astro', '@angular/core', '@sveltejs/kit', 'svelte', 'vue', 'react', 'vite'];
const API_PACKAGES = ['express', 'fastify', '@nestjs/core', 'koa', 'hono'];

function readText(file) {
  try { return readFileSync(file, 'utf8'); } catch { return ''; }
}

function titleCase(folder) {
  return folder.replace(/[-_.]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/\b[a-z]/g, c => c.toUpperCase()) || folder;
}

function sameDir(a, b) {
  const norm = p => path.resolve(String(p)).replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? norm(a).toLowerCase() === norm(b).toLowerCase() : norm(a) === norm(b);
}

function looksLikeProject(dir) {
  return MARKERS.some(m => existsSync(path.join(dir, m)));
}

function portFromText(text) {
  const m = /(?:--port[= ]|\s-p\s+|\bPORT=)(\d{2,5})\b/.exec(text);
  return m ? Number(m[1]) : null;
}

function detectNode(dir, info) {
  let pkg;
  try { pkg = JSON.parse(readText(path.join(dir, 'package.json'))); } catch { return; }
  if (!pkg || typeof pkg !== 'object') return;
  const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
  const scripts = pkg.scripts || {};

  if (typeof pkg.description === 'string') info.description = pkg.description.slice(0, 200);
  info.stack = STACK.filter(([name]) => deps[name]).map(([, label]) => label).slice(0, 5);
  if (info.stack.length === 0) info.stack = ['Node.js'];

  const script = ['dev', 'start', 'serve'].find(s => typeof scripts[s] === 'string');
  if (script) {
    info.startCmd = script === 'start' ? 'npm start' : `npm run ${script}`;
    const text = scripts[script];
    let port = portFromText(text);
    if (!port) {
      for (const file of ['vite.config.ts', 'vite.config.js', 'vite.config.mjs']) {
        const m = /\bport:\s*(\d{2,5})\b/.exec(readText(path.join(dir, file)));
        if (m) { port = Number(m[1]); break; }
      }
    }
    if (!port) port = portFromText(readText(path.join(dir, '.env')).split('\n').filter(l => /^PORT=/.test(l)).join(' '));
    if (!port) port = (DEFAULT_PORTS.find(([re]) => re.test(text)) || [])[1] || null;
    if (!port) {
      // A plain Node server ("node server.js"): read the port out of the file it runs
      const entry = /\b(?:node|nodemon|tsx|ts-node)\s+(?:--[\w-]+(?:=\S+)?\s+)*([\w./\\-]+\.[cm]?[jt]s)\b/.exec(text);
      const source = entry ? readText(path.join(dir, entry[1])).slice(0, 200000) : '';
      const m = /\bPORT\s*(?:\|\||\?\?)\s*['"]?(\d{2,5})\b/.exec(source)
        || /\b(?:const|let|var)\s+port\s*=\s*['"]?(\d{2,5})\b/i.exec(source)
        || /\.listen\(\s*(\d{2,5})\b/.exec(source);
      if (m) port = Number(m[1]);
    }
    info.defaultPort = port;
  }

  if (deps['react-native'] || deps.expo) info.category = 'Mobile';
  else if (UI_PACKAGES.some(p => deps[p])) info.category = 'Web App';
  else if (API_PACKAGES.some(p => deps[p])) info.category = 'API';
  info.emoji = info.category === 'Mobile' ? '📱' : info.category === 'API' ? '🔌' : info.category === 'Web App' ? '🌐' : '📦';
}

function detectOther(dir, info) {
  const has = f => existsSync(path.join(dir, f));
  if (has('manage.py')) {
    Object.assign(info, { stack: ['Python', 'Django'], startCmd: 'python manage.py runserver', defaultPort: 8000, category: 'Web App', emoji: '🐍' });
  } else if (has('requirements.txt') || has('pyproject.toml')) {
    Object.assign(info, { stack: ['Python'], emoji: '🐍' });
  } else if (has('Cargo.toml')) {
    Object.assign(info, { stack: ['Rust'], startCmd: 'cargo run', emoji: '🦀' });
  } else if (has('go.mod')) {
    Object.assign(info, { stack: ['Go'], startCmd: 'go run .', emoji: '🐹' });
  } else if (has('composer.json')) {
    Object.assign(info, { stack: ['PHP'], emoji: '🐘' });
  } else if (has('Gemfile')) {
    Object.assign(info, { stack: ['Ruby'], emoji: '💎' });
  } else if (has('pom.xml')) {
    Object.assign(info, { stack: ['Java'], emoji: '☕' });
  } else if (has('index.html')) {
    Object.assign(info, { stack: ['HTML'], category: 'Website', emoji: '🌐' });
  }
}

// Everything the dashboard can work out about a folder without running anything.
function detectProject(dir) {
  const folder = path.basename(path.resolve(dir));
  const info = {
    dir: path.resolve(dir), folder, name: titleCase(folder), description: '',
    stack: [], startCmd: null, defaultPort: null, category: 'Tools', emoji: '📁',
  };
  if (existsSync(path.join(dir, 'package.json'))) detectNode(dir, info);
  if (info.stack.length === 0) detectOther(dir, info);
  return info;
}

function listProjectFolders(root) {
  let entries;
  try { entries = readdirSync(root, { withFileTypes: true }); } catch { return null; }
  const found = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.') || SKIP_FOLDERS.has(entry.name)) continue;
    const dir = path.join(root, entry.name);
    try { if (looksLikeProject(dir)) found.push(dir); } catch { /* unreadable folder */ }
    if (found.length >= 300) break;
  }
  return found.sort((a, b) => path.basename(a).localeCompare(path.basename(b)));
}

function attachProjectImport(app, { getProjects, addProject, removeProject, isRunning, projectsRoot, slugify, deriveBg }) {
  const alreadyAdded = dir => getProjects().some(p => p.dir && sameDir(p.dir, dir));

  // What is in a folder: the folder itself if it is a project, and every project folder inside it.
  app.get('/api/projects/scan', (req, res) => {
    const root = String(req.query.dir || '').trim() || projectsRoot();
    if (!path.isAbsolute(root)) return res.status(400).json({ error: 'Type the full path of the folder, for example C:\\Users\\you\\Projects' });
    let stat;
    try { stat = statSync(root); } catch { return res.json({ root, exists: false, found: [] }); }
    if (!stat.isDirectory()) return res.status(400).json({ error: 'That path is a file, not a folder.' });

    const dirs = listProjectFolders(root);
    if (dirs === null) return res.status(400).json({ error: 'That folder could not be opened.' });
    if (looksLikeProject(root) && existsSync(path.join(root, 'package.json'))) dirs.unshift(path.resolve(root));
    res.json({
      root: path.resolve(root),
      exists: true,
      found: dirs.map(dir => ({ ...detectProject(dir), added: alreadyAdded(dir) })),
    });
  });

  app.post('/api/projects/import', (req, res) => {
    const dirs = Array.isArray(req.body?.dirs) ? req.body.dirs : [];
    if (dirs.length === 0) return res.status(400).json({ error: 'Choose at least one folder to add.' });

    const added = [], skipped = [];
    for (const raw of dirs.slice(0, 300)) {
      const dir = typeof raw === 'string' ? raw.trim() : '';
      let ok = false;
      try { ok = !!dir && path.isAbsolute(dir) && statSync(dir).isDirectory(); } catch { /* missing */ }
      if (!ok) { skipped.push({ dir, reason: 'Folder not found' }); continue; }
      if (alreadyAdded(dir)) { skipped.push({ dir, reason: 'Already on the dashboard' }); continue; }

      const info = detectProject(dir);
      const projects = getProjects();
      const base = slugify(info.folder) || 'project';
      let id = base, n = 2;
      while (projects.some(p => p.id === id)) id = `${base}-${n++}`;
      const color = COLORS[projects.length % COLORS.length];

      addProject({
        id,
        name: info.name,
        description: info.description,
        emoji: info.emoji,
        color,
        bg: deriveBg(color),
        stack: info.stack,
        dir: info.dir,
        defaultPort: info.defaultPort,
        apiPort: null,
        category: info.category,
        startCmd: info.startCmd || '',
        deployCmd: null,
        // No port known: the project still starts, it just has no page to open
        portless: !info.defaultPort,
        userCreated: true,
        imported: true,
        createdAt: new Date().toISOString(),
      });
      added.push({ id, name: info.name });
    }
    res.status(added.length ? 201 : 200).json({ ok: true, added, skipped });
  });

  // Takes a project off the dashboard. The folder and its files are left exactly as they are.
  app.delete('/api/projects/:id', (req, res) => {
    const project = getProjects().find(p => p.id === req.params.id);
    if (!project) return res.status(404).json({ error: 'Project not found' });
    if (isRunning(project.id)) return res.status(409).json({ error: 'Stop the project first, then remove it.' });
    removeProject(project.id);
    res.json({ ok: true });
  });
}

module.exports = { attachProjectImport, detectProject };
