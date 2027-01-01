#!/usr/bin/env node
// ─── Start the dashboard ──────────────────────────────────────────────────────
// `npm start` runs this. It checks the basics, installs and builds on the first run, starts
// the server, and opens your browser once the dashboard is actually ready.
// Works the same on Windows, macOS and Linux. Uses only what ships with Node, so it can
// run before `npm install` has.

const { spawn, spawnSync } = require('child_process');
const { existsSync, statSync, readdirSync } = require('fs');
const net = require('net');
const path = require('path');
const { ports, CONFIG_FILE } = require('./config-file');

const ROOT = __dirname;
const IS_WIN = process.platform === 'win32';
const NO_OPEN = process.argv.includes('--no-open') || !!process.env.DASHBOARD_NO_OPEN;
const say = (msg = '') => console.log(`  ${msg}`);

function fail(lines) {
  console.error('');
  for (const line of [].concat(lines)) console.error(`  ${line}`);
  console.error('');
  process.exit(1);
}

function portInUse(port) {
  const tryHost = host => new Promise(resolve => {
    const socket = net.createConnection({ port, host });
    const done = result => { socket.destroy(); resolve(result); };
    socket.setTimeout(500, () => done(false));
    socket.on('connect', () => done(true));
    socket.on('error', () => done(false));
  });
  return Promise.all([tryHost('127.0.0.1'), tryHost('::1')]).then(r => r.some(Boolean));
}

// True when the dashboard's own server (not some other program) answers on that port
async function isDashboard(apiPort) {
  try {
    const res = await fetch(`http://127.0.0.1:${apiPort}/api/setup/ping`, { signal: AbortSignal.timeout(1500) });
    return res.ok && (await res.json()).app === 'streamlinecy-dev-dashboard';
  } catch { return false; }
}

async function waitFor(check, ms) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (await check()) return true;
    await new Promise(r => setTimeout(r, 400));
  }
  return false;
}

function openBrowser(url) {
  if (NO_OPEN) return;
  const [cmd, args] = IS_WIN ? ['cmd', ['/c', 'start', '""', url]]
    : process.platform === 'darwin' ? ['open', [url]]
    : ['xdg-open', [url]];
  try {
    const child = spawn(cmd, args, { stdio: 'ignore', detached: true, windowsHide: true });
    child.on('error', () => {});
    child.unref();
  } catch { /* no browser to open: the address is printed below */ }
}

function npm(args, label) {
  say(label);
  // One fixed command line (never user input), run through the shell so npm.cmd is found on Windows
  const result = spawnSync(`npm ${args.join(' ')}`, { cwd: ROOT, stdio: 'inherit', shell: true });
  if (result.error) fail(['npm could not be started. Reinstall Node.js from https://nodejs.org and try again.']);
  if (result.status !== 0) fail([`"npm ${args.join(' ')}" did not finish. The messages above say why.`]);
}

// The built-in terminal is compiled during the install on Linux. Without these tools the
// install stops halfway with a long compiler log, so say what is missing before it starts.
function missingLinuxBuildTools() {
  if (process.platform !== 'linux') return [];
  const has = cmd => { try { return spawnSync(cmd, ['--version'], { stdio: 'ignore' }).status === 0; } catch { return false; } };
  const missing = [];
  if (!has('make')) missing.push('make');
  if (!['c++', 'g++', 'clang++'].some(has)) missing.push('a C++ compiler');
  if (!['python3', 'python'].some(has)) missing.push('Python');
  return missing;
}

// Newest change under a folder, so the page is rebuilt only when its source changed
function newestIn(dir) {
  let newest = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    newest = Math.max(newest, entry.isDirectory() ? newestIn(full) : statSync(full).mtimeMs);
  }
  return newest;
}

// True when package-lock.json changed after the last install (for example after an update).
function packagesAreStale() {
  try {
    const installed = statSync(path.join(ROOT, 'node_modules', '.package-lock.json')).mtimeMs;
    return statSync(path.join(ROOT, 'package-lock.json')).mtimeMs > installed;
  } catch {
    return false;
  }
}

function buildIsStale() {
  const built = path.join(ROOT, 'dist', 'index.html');
  if (!existsSync(built)) return true;
  const builtAt = statSync(built).mtimeMs;
  const sources = [newestIn(path.join(ROOT, 'src')), statSync(path.join(ROOT, 'index.html')).mtimeMs, statSync(path.join(ROOT, 'package.json')).mtimeMs];
  return sources.some(t => t > builtAt);
}

async function main() {
  console.log('\n  StreamlineCY Dev Dashboard\n');

  const major = Number(process.versions.node.split('.')[0]);
  if (major < 24) {
    fail([`This needs Node.js 24 or newer. You have ${process.versions.node}.`, 'Download the current version from https://nodejs.org, install it, and run this again.']);
  }

  const { ui, api } = ports();
  const url = `http://localhost:${ui}`;

  // Already running? Just bring it up instead of starting a second copy.
  const [uiBusy, apiBusy] = await Promise.all([portInUse(ui), portInUse(api)]);
  if (uiBusy && apiBusy && await isDashboard(api)) {
    say(`The dashboard is already running at ${url}`);
    openBrowser(url);
    return;
  }
  if (uiBusy || apiBusy) {
    const busy = [uiBusy && ui, apiBusy && api].filter(Boolean).join(' and ');
    fail([
      `Port ${busy} is being used by another program, so the dashboard cannot start.`,
      'Either close that program, or pick different ports:',
      IS_WIN ? '    set DASHBOARD_PORT=4111 && set DASHBOARD_API_PORT=5430 && npm start' : '    DASHBOARD_PORT=4111 DASHBOARD_API_PORT=5430 npm start',
      `You can also change them for good in ${CONFIG_FILE} ("uiPort" and "apiPort").`,
    ]);
  }

  if (!existsSync(path.join(ROOT, 'node_modules', 'vite')) || !existsSync(path.join(ROOT, 'node_modules', 'express'))) {
    const missing = missingLinuxBuildTools();
    if (missing.length) {
      fail([
        `The dashboard cannot be installed yet: ${missing.join(', ').replace(/, ([^,]*)$/, ' and $1')} ${missing.length === 1 ? 'is' : 'are'} not installed.`,
        'Its built-in terminal is compiled on the first start and needs them.',
        'On Debian or Ubuntu:   sudo apt install build-essential python3',
        'On Fedora:             sudo dnf install make gcc-c++ python3',
        'On Arch:               sudo pacman -S base-devel python',
        'Then run "npm start" again.',
      ]);
    }
    npm(['install'], 'First run: installing what the dashboard needs. This takes a minute or two...');
  } else if (packagesAreStale()) {
    npm(['install'], 'The dashboard was updated: installing the new versions of what it needs...');
  }
  if (buildIsStale()) npm(['run', 'build'], 'Preparing the dashboard page...');

  const env = { ...process.env, DASHBOARD_PORT: String(ui), DASHBOARD_API_PORT: String(api) };
  const children = [
    spawn(process.execPath, [path.join(ROOT, 'server.js')], { cwd: ROOT, env, stdio: 'inherit' }),
    spawn(process.execPath, [path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'preview', '--port', String(ui), '--strictPort'], { cwd: ROOT, env: { ...env, NODE_NO_WARNINGS: '1' }, stdio: ['ignore', 'ignore', 'inherit'] }),
  ];

  let stopping = false;
  const stop = (code = 0) => {
    if (stopping) return;
    stopping = true;
    for (const child of children) { try { child.kill(); } catch { /* already gone */ } }
    process.exit(code);
  };
  process.on('SIGINT', () => stop(0));
  process.on('SIGTERM', () => stop(0));
  children.forEach((child, i) => child.on('exit', code => {
    if (stopping) return;
    console.error(`\n  The dashboard ${i === 0 ? 'server' : 'page'} stopped unexpectedly${code ? ` (code ${code})` : ''}. The messages above say why.`);
    stop(1);
  }));

  const ready = await waitFor(async () => (await isDashboard(api)) && (await portInUse(ui)), 60000);
  if (!ready) {
    console.error('\n  The dashboard did not come up within a minute. The messages above say why.');
    return stop(1);
  }

  say(`Ready: ${url}`);
  say('Keep this window open while you use the dashboard. Press Ctrl+C here to stop it.\n');
  openBrowser(url);
}

main().catch(err => fail([`Could not start the dashboard: ${err.message}`]));
