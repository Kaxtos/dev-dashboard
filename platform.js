// ─── Operating-system differences ─────────────────────────────────────────────
// Starting a shell command, stopping a process tree, finding what holds a port and opening
// things on the desktop all differ between Windows, macOS and Linux. They live here so the
// rest of the server does not need to care.

const { spawn, exec } = require('child_process');
const { accessSync } = require('fs');
const os = require('os');
const path = require('path');

const IS_WIN = process.platform === 'win32';
const IS_MAC = process.platform === 'darwin';

// Absolute path to cmd.exe: the dashboard may be started from a shell whose PATH lacks System32,
// in which case spawn('cmd') fails with ENOENT for every project launch.
const CMD_EXE = process.env.ComSpec || path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe');

// Run a command line through the system shell, with stdout/stderr piped back.
function spawnShell(cmd, opts = {}) {
  if (IS_WIN) return spawn(CMD_EXE, ['/c', cmd], { ...opts, detached: false, windowsHide: true });
  // Its own process group, so killTree can stop the dev server and everything it started
  return spawn('/bin/sh', ['-c', cmd], { ...opts, detached: true });
}

function killTree(pid, cb) {
  if (!pid) return cb && cb();
  if (IS_WIN) return exec(`taskkill /PID ${pid} /T /F`, () => cb && cb());
  try { process.kill(-pid, 'SIGTERM'); }
  catch { try { process.kill(pid, 'SIGTERM'); } catch { /* already gone */ } }
  if (cb) cb();
}

// Calls back with the ids of the processes listening on a port.
function pidsOnPort(port, cb) {
  if (IS_WIN) {
    return exec('netstat -ano', { shell: true }, (err, stdout) => {
      const pids = new Set();
      for (const line of String(stdout || '').split('\n')) {
        if (line.includes(`:${port} `) || line.includes(`:${port}\r`)) {
          const parts = line.trim().split(/\s+/);
          const pid = parts[parts.length - 1];
          if (pid && /^\d+$/.test(pid) && pid !== '0') pids.add(pid);
        }
      }
      cb([...pids]);
    });
  }
  exec(`lsof -ti tcp:${Number(port)} -sTCP:LISTEN`, (err, stdout) => {
    cb(String(stdout || '').split('\n').map(s => s.trim()).filter(s => /^\d+$/.test(s)));
  });
}

const VSCODE_WIN_PATHS = [
  path.join(os.homedir(), 'AppData', 'Local', 'Programs', 'Microsoft VS Code', 'Code.exe'),
  'C:\\Program Files\\Microsoft VS Code\\Code.exe',
  'C:\\Program Files (x86)\\Microsoft VS Code\\Code.exe',
];

// Opens a folder in VS Code. Calls back with an error message, or null when it opened.
function openInVsCode(dir, cb) {
  const detached = { detached: true, stdio: 'ignore' };
  if (IS_WIN) {
    const exe = VSCODE_WIN_PATHS.find(p => { try { accessSync(p); return true; } catch { return false; } });
    if (exe) { spawn(exe, [dir], detached).unref(); return cb(null); }
  }
  // Everywhere else (and Windows installs in an unusual place): the `code` command
  exec(IS_WIN ? 'where code' : 'command -v code', (err) => {
    if (!err) {
      const proc = spawn('code', [dir], { ...detached, shell: IS_WIN });
      proc.on('error', () => {});
      proc.unref();
      return cb(null);
    }
    if (IS_MAC) {
      return exec(`open -a "Visual Studio Code" ${JSON.stringify(dir)}`, (e) =>
        cb(e ? 'VS Code was not found. Install it, or add the "code" command to your PATH from inside VS Code.' : null));
    }
    cb('VS Code was not found. Install it, or add the "code" command to your PATH.');
  });
}

module.exports = { IS_WIN, IS_MAC, CMD_EXE, spawnShell, killTree, pidsOnPort, openInVsCode };
