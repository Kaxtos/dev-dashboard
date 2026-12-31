// ─── Dashboard terminals ──────────────────────────────────────────────────────
// Real shells (node-pty) streamed to the browser over WebSocket. Sessions live in this
// process, so they keep running when the browser tab closes and can be reattached from
// any device — the scrollback buffer is replayed on connect.

const pty = require('node-pty');
const { WebSocketServer } = require('ws');
const { randomUUID } = require('crypto');
const path = require('path');

const IS_WIN = process.platform === 'win32';
const SHELL = IS_WIN
  ? (process.env.ComSpec || path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe'))
  : (process.env.SHELL || 'bash');
const SCROLLBACK_CHARS = 250000;
const WS_PATH = /^\/api\/terminals\/([\w-]+)\/ws$/;
const { loadConfig } = require('./config-file');
const EXTRA_ORIGIN_HOSTS = (process.env.LAUNCHER_ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);

const terminals = new Map(); // id -> { id, title, dir, projectId, proc, buffer, clients, exited, exitCode, createdAt }

// "Use the dashboard from my other devices" in Settings. Read from the settings file at most
// once a second, because every request is checked.
let remoteAccess = { readAt: 0, on: false };
function remoteAccessOn() {
  if (Date.now() - remoteAccess.readAt > 1000) remoteAccess = { readAt: Date.now(), on: loadConfig().remoteAccess === true };
  return remoteAccess.on;
}

// A terminal is a remote shell, so a random website must not be able to reach it through the
// user's browser. Only pages served from this machine may connect. With remote access switched
// on in Settings, pages opened under a local network or Tailscale address may too. Requests
// with no Origin (non-browser clients) are let through.
function isTrustedOrigin(origin) {
  if (!origin) return true;
  let host;
  try { host = new URL(origin).hostname; } catch { return false; }
  if (EXTRA_ORIGIN_HOSTS.includes(host)) return true;
  if (host === 'localhost' || host === '[::1]' || /^127\.\d+\.\d+\.\d+$/.test(host)) return true;
  if (!remoteAccessOn()) return false;
  if (/^[a-z0-9-]+$/i.test(host)) return true; // machine names, Tailscale MagicDNS
  if (host.endsWith('.ts.net')) return true;
  const m = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(host);
  if (!m) return false;
  const a = Number(m[1]), b = Number(m[2]);
  return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 100 && b >= 64 && b <= 127);
}

// Quote one argument for a command typed into the terminal's shell.
function quoteArg(value) {
  const flat = String(value).replace(/\r?\n/g, ' ');
  return IS_WIN ? `"${flat.replace(/"/g, "'")}"` : `'${flat.replace(/'/g, `'\\''`)}'`;
}

function send(ws, msg) {
  if (ws.readyState === 1) ws.send(JSON.stringify(msg));
}

function describe(t) {
  return { id: t.id, title: t.title, dir: t.dir, projectId: t.projectId, exited: t.exited, exitCode: t.exitCode, createdAt: t.createdAt };
}

// Start a shell in `dir`; `command` (optional) is typed into it, so the shell stays open
// after the command exits — same as the old `start cmd /k` windows. Throws if the spawn fails.
function createTerminal({ dir, title, projectId = null, command }) {
  const proc = pty.spawn(SHELL, [], { name: 'xterm-256color', cols: 120, rows: 30, cwd: dir, env: process.env });
  const term = {
    id: randomUUID(), title: title || path.basename(dir), dir, projectId, proc,
    buffer: '', clients: new Set(), exited: false, exitCode: null, createdAt: new Date().toISOString(),
  };
  terminals.set(term.id, term);

  proc.onData(data => {
    term.buffer += data;
    if (term.buffer.length > SCROLLBACK_CHARS) {
      // Trim from a line boundary so the replay doesn't start mid escape sequence
      const cut = term.buffer.indexOf('\n', term.buffer.length - SCROLLBACK_CHARS);
      term.buffer = term.buffer.slice(cut === -1 ? term.buffer.length - SCROLLBACK_CHARS : cut + 1);
    }
    for (const ws of term.clients) send(ws, { type: 'output', data });
  });
  proc.onExit(({ exitCode }) => {
    term.exited = true;
    term.exitCode = exitCode;
    for (const ws of term.clients) send(ws, { type: 'exit', code: exitCode });
  });

  if (command) proc.write(command + '\r');
  return describe(term);
}

function listTerminals() {
  return [...terminals.values()].map(describe);
}

function getTerminal(id) {
  const term = terminals.get(id);
  return term ? describe(term) : null;
}

function killTerminal(id) {
  const term = terminals.get(id);
  if (!term) return false;
  terminals.delete(id);
  if (!term.exited) {
    try { term.proc.kill(); } catch { /* already gone */ }
  }
  for (const ws of term.clients) ws.close();
  return true;
}

function resize(term, cols, rows) {
  cols = Math.max(20, Math.min(400, Math.floor(Number(cols)) || 0));
  rows = Math.max(5, Math.min(200, Math.floor(Number(rows)) || 0));
  if (term.exited || (cols === term.proc.cols && rows === term.proc.rows)) return;
  try { term.proc.resize(cols, rows); } catch { /* pty closed between the check and the call */ }
}

function connect(term, ws) {
  term.clients.add(ws);
  ws.isAlive = true;
  if (term.buffer) send(ws, { type: 'output', data: term.buffer });
  if (term.exited) send(ws, { type: 'exit', code: term.exitCode });

  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('message', raw => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }
    if (term.exited || !msg) return;
    if (msg.type === 'input' && typeof msg.data === 'string') term.proc.write(msg.data);
    else if (msg.type === 'resize') resize(term, msg.cols, msg.rows);
  });
  ws.on('close', () => term.clients.delete(ws));
  ws.on('error', () => term.clients.delete(ws));
}

// Serve /api/terminals/:id/ws on the given http server.
function attachTerminalServer(server) {
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (req, socket, head) => {
    const m = WS_PATH.exec((req.url || '').split('?')[0]);
    const term = m && terminals.get(m[1]);
    if (!term || !isTrustedOrigin(req.headers.origin)) { socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, ws => connect(term, ws));
  });

  // Phones drop off the network without closing the socket — ping so dead clients get cleaned up
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) { ws.terminate(); continue; }
      ws.isAlive = false;
      ws.ping();
    }
  }, 30000);
  heartbeat.unref();
}

module.exports = { createTerminal, listTerminals, getTerminal, killTerminal, attachTerminalServer, isTrustedOrigin, quoteArg };
