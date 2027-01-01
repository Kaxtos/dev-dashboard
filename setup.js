// ─── First-run setup ──────────────────────────────────────────────────────────
// Finds the AI coding CLIs on this machine, helps install and sign in to them, and saves the
// first-run choices. The dashboard never sees a password or token: signing in happens inside
// the CLI's own login flow, in a dashboard terminal.

const { exec } = require('child_process');
const { mkdirSync } = require('fs');
const os = require('os');
const path = require('path');

const SETUP_PROJECT_ID = '__setup__'; // marks wizard terminals so the dock leaves them alone

const TOOLS = {
  claude: {
    name: 'Claude Code',
    account: 'Claude account',
    versionCmd: 'claude --version',
    installCmd: 'npm install -g @anthropic-ai/claude-code',
    loginCmd: 'claude auth login',
    statusCmd: 'claude auth status',
    testCmd: 'claude -p "Reply with the single word OK" --output-format text',
    // `claude auth status` prints JSON; fall back to the exit code if that ever changes
    signedIn: ({ code, out }) => {
      try { return JSON.parse(out).loggedIn === true; } catch { return code === 0 && !/not logged in/i.test(out); }
    },
  },
  codex: {
    name: 'Codex',
    account: 'ChatGPT account',
    versionCmd: 'codex --version',
    installCmd: 'npm install -g @openai/codex',
    loginCmd: 'codex login',
    statusCmd: 'codex login status',
    testCmd: 'codex exec --skip-git-repo-check -s read-only "Reply with the single word OK"',
    signedIn: ({ code, out }) => code === 0 && /logged in/i.test(out) && !/not logged in/i.test(out),
  },
  grok: {
    name: 'Grok',
    account: 'Grok account',
    versionCmd: 'grok --version',
    installCmd: 'npm install -g @xai-official/grok',
    loginCmd: 'grok login',
    // Grok has no "am I signed in" command. `grok models` lists the models and says
    // "You are not authenticated." first when nobody is signed in. It reads no key or token here.
    statusCmd: 'grok models',
    testCmd: 'grok -p "Reply with the single word OK"',
    signedIn: ({ code, out }) => code === 0 && !/not authenticated|not signed in|not logged in/i.test(out),
  },
};

const TOOL_IDS = Object.keys(TOOLS);
// The saved choice of assistant: one of the known ids, Claude Code when it is anything else
const knownCli = value => (TOOL_IDS.includes(value) ? value : 'claude');

function run(cmd, timeout = 15000) {
  return new Promise(resolve => {
    const child = exec(cmd, { timeout, windowsHide: true, cwd: os.tmpdir() }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, out: `${stdout || ''}${stderr || ''}`.trim(), timedOut: !!err?.killed });
    });
    // Close stdin: `codex exec` reads piped input and would otherwise wait on it forever
    child.stdin?.end();
  });
}

async function toolStatus(id) {
  const tool = TOOLS[id];
  const version = await run(tool.versionCmd);
  if (version.code !== 0) return { id, name: tool.name, account: tool.account, installed: false, version: null, signedIn: false };
  const status = await run(tool.statusCmd);
  return {
    id, name: tool.name, account: tool.account,
    installed: true,
    version: (version.out.match(/\d+\.\d+\.\d+/) || [version.out.split('\n')[0]])[0],
    signedIn: tool.signedIn(status),
  };
}

function attachSetup(app, { getConfig, saveConfig, projectsRoot, createTerminal }) {
  // Lets start.js tell 'the dashboard is already running' from 'another program has the port'
  app.get('/api/setup/ping', (req, res) => res.json({ app: 'streamlinecy-dev-dashboard' }));

  app.get('/api/setup/status', async (req, res) => {
    const [claude, codex, grok, npm] = await Promise.all([toolStatus('claude'), toolStatus('codex'), toolStatus('grok'), run('npm --version')]);
    const cfg = getConfig();
    res.json({
      completed: !!cfg.setupCompleted,
      tools: { claude, codex, grok },
      hasNpm: npm.code === 0,
      defaultCli: knownCli(cfg.defaultCli),
      projectsRoot: projectsRoot(),
      projectsRootLocked: !!process.env.DASHBOARD_PROJECTS_DIR,
    });
  });

  // Opens a dashboard terminal running one fixed command. The command is chosen here, never by the caller.
  app.post('/api/setup/terminal', (req, res) => {
    const tool = TOOL_IDS.includes(req.body?.tool) ? TOOLS[req.body.tool] : null;
    const action = req.body?.action;
    if (!tool || !['install', 'login'].includes(action)) return res.status(400).json({ error: 'Unknown tool or action' });
    try {
      const terminal = createTerminal({
        dir: os.homedir(),
        title: `${action === 'install' ? 'Install' : 'Sign in to'} ${tool.name}`,
        projectId: SETUP_PROJECT_ID,
        command: action === 'install' ? tool.installCmd : tool.loginCmd,
      });
      res.status(201).json(terminal);
    } catch (err) {
      res.status(500).json({ error: `Could not start a terminal: ${err.message}` });
    }
  });

  // Sends one tiny prompt through the CLI to prove the sign-in really works.
  app.post('/api/setup/test', async (req, res) => {
    const tool = TOOL_IDS.includes(req.body?.tool) ? TOOLS[req.body.tool] : null;
    if (!tool) return res.status(400).json({ error: 'Unknown tool' });
    const result = await run(tool.testCmd, 120000);
    if (result.code === 0) return res.json({ ok: true });
    // Strip terminal colour codes, then prefer the CLI's own ERROR line over log noise
    const lines = result.out.replace(/\x1b\[[0-9;]*m/g, '').split('\n').map(l => l.trim()).filter(Boolean);
    const message = result.timedOut ? 'No reply after 2 minutes.'
      : (lines.reverse().find(l => /^error:/i.test(l)) || lines[0] || `Exited with code ${result.code}`).replace(/^error:\s*/i, '').slice(0, 300);
    // A saved login can expire while the CLI still reports it as signed in
    res.json({ ok: false, error: message, needsLogin: /sign in again|log ?in|logged out|unauthori[sz]ed|401|expired/i.test(result.out) });
  });

  app.post('/api/setup/complete', (req, res) => {
    const cfg = getConfig();
    const { projectsRoot: root, defaultCli } = req.body || {};
    if (root !== undefined && root !== '') {
      if (typeof root !== 'string' || !path.isAbsolute(root)) return res.status(400).json({ error: 'The projects folder must be a full path, for example C:\\Users\\you\\Projects' });
      try { mkdirSync(root, { recursive: true }); } catch (err) { return res.status(400).json({ error: `Could not create that folder: ${err.message}` }); }
      cfg.projectsRoot = path.normalize(root);
    }
    if (defaultCli !== undefined) cfg.defaultCli = knownCli(defaultCli);
    cfg.setupCompleted = true;
    saveConfig(cfg);
    res.json({ ok: true, projectsRoot: projectsRoot(), defaultCli: cfg.defaultCli || 'claude' });
  });
}

module.exports = { attachSetup, SETUP_PROJECT_ID, knownCli };
