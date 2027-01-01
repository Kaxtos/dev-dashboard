// Starts the real dashboard server for a test, in a sandbox: its own port, and a temporary
// home, settings and data folder, so a test run never touches the developer's own
// dashboard, settings or installed agents.

const { spawn } = require('child_process');
const { mkdtempSync, mkdirSync, rmSync } = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

// `prepare(dirs)` runs before the server starts and may return extra environment variables for it.
async function startServer({ prepare } = {}) {
  const sandbox = mkdtempSync(path.join(os.tmpdir(), 'dev-dashboard-test-'));
  const dirs = { home: path.join(sandbox, 'home'), config: path.join(sandbox, 'config'), data: path.join(sandbox, 'data'), projects: path.join(sandbox, 'projects') };
  Object.values(dirs).forEach(dir => mkdirSync(dir, { recursive: true }));
  // An assistant's folder must exist for agents to have somewhere to be installed
  mkdirSync(path.join(dirs.home, '.claude', 'skills'), { recursive: true });
  const extraEnv = (prepare && prepare(dirs)) || {};

  const port = await freePort();
  const child = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      HOME: dirs.home,
      USERPROFILE: dirs.home,
      DASHBOARD_API_PORT: String(port),
      DASHBOARD_PORT: String(await freePort()),
      DASHBOARD_CONFIG_DIR: dirs.config,
      DASHBOARD_DATA_DIR: dirs.data,
      DASHBOARD_PROJECTS_DIR: dirs.projects,
      ...extraEnv,
    },
  });
  let output = '';
  child.stdout.on('data', d => { output += d; });
  child.stderr.on('data', d => { output += d; });

  const url = `http://127.0.0.1:${port}`;

  // One request to the server. `origin` and `host` stand in for what a browser would send.
  async function api(route, { method = 'GET', body, origin, host } = {}) {
    const headers = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (origin) headers.Origin = origin;
    if (host) return rawRequest(port, route, { method, headers: { ...headers, Host: host } });
    const res = await fetch(url + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    let json = null;
    try { json = await res.json(); } catch { /* not JSON */ }
    return { status: res.status, json };
  }

  async function stop() {
    child.kill();
    await new Promise(resolve => { child.once('exit', resolve); setTimeout(resolve, 3000); });
    try { rmSync(sandbox, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* a file still in use: the OS clears its temp folder */ }
  }

  const deadline = Date.now() + 30000;
  for (;;) {
    try {
      const res = await fetch(`${url}/api/setup/ping`, { signal: AbortSignal.timeout(1000) });
      if (res.ok) break;
    } catch { /* not up yet */ }
    if (child.exitCode !== null || Date.now() > deadline) {
      await stop();
      throw new Error(`The test server did not start.\n${output}`);
    }
    await new Promise(r => setTimeout(r, 200));
  }

  return { url, port, dirs, api, stop, output: () => output };
}

// fetch() does not allow a custom Host header, so those requests go through http directly
function rawRequest(port, route, { method, headers }) {
  return new Promise((resolve, reject) => {
    const req = require('http').request({ host: '127.0.0.1', port, path: route, method, headers }, res => {
      res.resume();
      res.on('end', () => resolve({ status: res.statusCode, json: null }));
    });
    req.on('error', reject);
    req.end();
  });
}

async function waitFor(check, ms = 30000, every = 300) {
  const until = Date.now() + ms;
  for (;;) {
    const result = await check();
    if (result) return result;
    if (Date.now() > until) return null;
    await new Promise(r => setTimeout(r, every));
  }
}

module.exports = { startServer, freePort, waitFor, ROOT };
