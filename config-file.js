// ─── Dashboard settings file ──────────────────────────────────────────────────
// One JSON file in the user's home folder holds every setting (API keys, default assistant,
// projects folder, ports). It lives outside the repo so it can never be committed by accident.

const { existsSync, readFileSync, writeFileSync, mkdirSync, chmodSync } = require('fs');
const os = require('os');
const path = require('path');

const CONFIG_DIR = process.env.DASHBOARD_CONFIG_DIR || path.join(os.homedir(), '.dev-dashboard');
const CONFIG_FILE = path.join(CONFIG_DIR, 'config.json');

const DEFAULT_PORTS = { ui: 4011, api: 5330 };

function loadConfig() {
  try {
    if (!existsSync(CONFIG_FILE)) return {};
    return JSON.parse(readFileSync(CONFIG_FILE, 'utf8'));
  } catch { return {}; }
}

function saveConfig(cfg) {
  // The file holds API keys, so on macOS and Linux only its owner may read it. (Windows keeps
  // a home folder private to its user already, and ignores these modes.)
  mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
  writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2), { mode: 0o600 });
  try { chmodSync(CONFIG_FILE, 0o600); } catch { /* a file made before this rule: best effort */ }
}

function validPort(value) {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1024 && n <= 65535 ? n : null;
}

// Environment variables win over the saved setting, which wins over the default.
function ports() {
  const cfg = loadConfig();
  return {
    ui: validPort(process.env.DASHBOARD_PORT) || validPort(cfg.uiPort) || DEFAULT_PORTS.ui,
    api: validPort(process.env.DASHBOARD_API_PORT) || validPort(cfg.apiPort) || DEFAULT_PORTS.api,
  };
}

module.exports = { CONFIG_DIR, CONFIG_FILE, DEFAULT_PORTS, loadConfig, saveConfig, validPort, ports };
