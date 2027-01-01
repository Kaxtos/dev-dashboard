const express = require('express');
const { spawn, exec } = require('child_process');
const { writeFileSync, accessSync, mkdirSync, existsSync, readFileSync, readdirSync, rmSync, statSync, unlinkSync } = require('fs');
const path = require('path');
const os = require('os');
const net = require('net');
const cors = require('cors');

const app = express();
const { CONFIG_FILE, loadConfig, saveConfig, validPort, ports, DEFAULT_PORTS } = require('./config-file');
const { IS_WIN, spawnShell, killTree, pidsOnPort, openInVsCode } = require('./platform');
const STREAMLINE_CONFIG_FILE = CONFIG_FILE;
const loadStreamlineConfig = loadConfig;
const saveStreamlineConfig = saveConfig;
const API_PORT = ports().api;
// Terminals opened by the dashboard inherit this, so tracker-report.js finds the API on any port
if (!process.env.LAUNCHER_API) process.env.LAUNCHER_API = `http://127.0.0.1:${API_PORT}`;
// Everything the dashboard stores about your projects lives here (git-ignored).
const DATA_DIR = process.env.DASHBOARD_DATA_DIR || path.join(__dirname, 'data');
mkdirSync(DATA_DIR, { recursive: true });
// Folder new projects are created in: env var > saved setting > ~/Projects.
function projectsRoot() {
  return process.env.DASHBOARD_PROJECTS_DIR || loadStreamlineConfig().projectsRoot || path.join(os.homedir(), 'Projects');
}
const CLAUDE_SKILLS_DIR = path.join(os.homedir(), '.claude', 'skills');
const CODEX_SKILLS_DIR = path.join(os.homedir(), '.codex', 'skills');
const GROK_SKILLS_DIR = path.join(os.homedir(), '.grok', 'skills');
const CLI_NAMES = { claude: 'Claude Code', codex: 'Codex', grok: 'Grok' };
// The value saved for the default assistant: a known id, Claude Code when it is anything else
const knownCli = value => (Object.hasOwn(CLI_NAMES, value) ? value : 'claude');
const agentTemplates = require('./agents-library');
const { startBot, stopBot, sendImageToOwner, notifyOwner, newPairCode } = require('./telegram-bot');
const { parseEnvFile, updateEnvContent } = require('./env-file');
const { createMeetingTasks } = require('./meeting-tasks');
const { attachTracker } = require('./tracker');
const { attachSetup } = require('./setup');
const { attachProjectImport } = require('./project-import');
const { attachChat } = require('./chat');
const { createTerminal, listTerminals, getTerminal, killTerminal, attachTerminalServer, isTrustedOrigin, quoteArg } = require('./terminals');

// The API can run commands and has no login, so only pages served from this machine may call
// it (plus the local network / Tailscale when remote access is on in Settings, see
// isTrustedOrigin). This stops a random website open in the same browser from reaching it,
// including through DNS rebinding (Host check).
app.use((req, res, next) => {
  const host = String(req.headers.host || '').replace(/:\d+$/, '');
  if (!isTrustedOrigin(req.headers.origin) || (host && !isTrustedOrigin(`http://${host}`))) {
    return res.status(403).json({ error: 'Origin not allowed' });
  }
  next();
});
app.use(cors({ origin: (origin, cb) => cb(null, isTrustedOrigin(origin)) }));
app.use(express.json());

// Built-in projects. Empty by default: projects you add are saved to data/user-projects.json.
const PROJECTS = [];

// ─── Persistence helpers ──────────────────────────────────────────────────────


const USER_PROJECTS_FILE = path.join(DATA_DIR, 'user-projects.json');
const PROFILES_FILE = path.join(DATA_DIR, 'project-profiles.json');
const MEETINGS_FILE = path.join(DATA_DIR, 'project-meetings.json');

function loadUserProjects() {
  try {
    if (!existsSync(USER_PROJECTS_FILE)) return [];
    return JSON.parse(readFileSync(USER_PROJECTS_FILE, 'utf8'));
  } catch (e) {
    console.warn('[launcher] user-projects.json is malformed — ignoring:', e.message);
    return [];
  }
}

function saveUserProjects(projects) {
  writeFileSync(USER_PROJECTS_FILE, JSON.stringify(projects, null, 2));
}

function loadProfiles() {
  try {
    if (!existsSync(PROFILES_FILE)) return {};
    return JSON.parse(readFileSync(PROFILES_FILE, 'utf8'));
  } catch {
    return {};
  }
}

function saveProfiles(profiles) {
  writeFileSync(PROFILES_FILE, JSON.stringify(profiles, null, 2));
}

// Archived projects stay registered but are hidden from the main dashboard and the CEO stand-ups.
// Kept in its own file because the hardcoded PROJECTS can be archived too.
const ARCHIVED_FILE = path.join(DATA_DIR, 'archived-projects.json');

function loadArchivedIds() {
  try {
    if (!existsSync(ARCHIVED_FILE)) return new Set();
    return new Set(JSON.parse(readFileSync(ARCHIVED_FILE, 'utf8')));
  } catch {
    return new Set();
  }
}

const archivedIds = loadArchivedIds();

function loadMeetings() {
  try {
    if (!existsSync(MEETINGS_FILE)) return {};
    return JSON.parse(readFileSync(MEETINGS_FILE, 'utf8'));
  } catch { return {}; }
}

function saveMeetings(data) {
  writeFileSync(MEETINGS_FILE, JSON.stringify(data, null, 2));
}

// ─── Social Queue Persistence ────────────────────────────────────────────────

const SOCIAL_QUEUE_FILE = path.join(DATA_DIR, 'social-queue.json');

function loadSocialQueue() {
  try {
    if (!existsSync(SOCIAL_QUEUE_FILE)) return {};
    return JSON.parse(readFileSync(SOCIAL_QUEUE_FILE, 'utf8'));
  } catch { return {}; }
}

function saveSocialQueue(data) {
  writeFileSync(SOCIAL_QUEUE_FILE, JSON.stringify(data, null, 2));
}

function addToSocialQueue(post) {
  const q = loadSocialQueue();
  if (!q[post.projectId]) q[post.projectId] = [];
  q[post.projectId].unshift(post);
  // Keep max 200 posts per project
  q[post.projectId] = q[post.projectId].slice(0, 200);
  saveSocialQueue(q);
  return post;
}

function getSocialQueueAll() {
  const q = loadSocialQueue();
  return Object.values(q).flat().sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
}

function updateSocialPost(postId, updates) {
  const q = loadSocialQueue();
  for (const pid of Object.keys(q)) {
    const idx = q[pid].findIndex(p => p.id === postId);
    if (idx !== -1) {
      q[pid][idx] = { ...q[pid][idx], ...updates };
      saveSocialQueue(q);
      return q[pid][idx];
    }
  }
  return null;
}

function findSocialPost(postId) {
  const q = loadSocialQueue();
  for (const posts of Object.values(q)) {
    const p = posts.find(p => p.id === postId);
    if (p) return p;
  }
  return null;
}

// ─── Platform Posting Functions ───────────────────────────────────────────────

function readProjectEnvVars(projectDir) {
  try {
    const envPath = path.join(projectDir, '.env');
    if (!existsSync(envPath)) return {};
    const vars = {};
    for (const line of readFileSync(envPath, 'utf8').split('\n')) {
      if (!line.trim() || line.startsWith('#')) continue;
      const idx = line.indexOf('=');
      if (idx === -1) continue;
      vars[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
    }
    return vars;
  } catch { return {}; }
}

async function postToTwitter(text, env) {
  const { TwitterApi } = require('twitter-api-v2');
  if (!env.TWITTER_API_KEY || !env.TWITTER_API_SECRET || !env.TWITTER_ACCESS_TOKEN || !env.TWITTER_ACCESS_SECRET) {
    throw new Error('Missing Twitter credentials. Add TWITTER_API_KEY, TWITTER_API_SECRET, TWITTER_ACCESS_TOKEN, TWITTER_ACCESS_SECRET to this project\'s .env');
  }
  const client = new TwitterApi({
    appKey: env.TWITTER_API_KEY,
    appSecret: env.TWITTER_API_SECRET,
    accessToken: env.TWITTER_ACCESS_TOKEN,
    accessSecret: env.TWITTER_ACCESS_SECRET,
  });
  const tweet = await client.v2.tweet(text.slice(0, 280));
  return { url: `https://twitter.com/i/web/status/${tweet.data.id}`, id: tweet.data.id };
}

async function postToLinkedIn(text, env) {
  if (!env.LINKEDIN_ACCESS_TOKEN || !env.LINKEDIN_PERSON_ID) {
    throw new Error('Missing LinkedIn credentials. Add LINKEDIN_ACCESS_TOKEN and LINKEDIN_PERSON_ID to this project\'s .env');
  }
  const res = await fetch('https://api.linkedin.com/v2/ugcPosts', {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${env.LINKEDIN_ACCESS_TOKEN}`, 'Content-Type': 'application/json', 'X-Restli-Protocol-Version': '2.0.0' },
    body: JSON.stringify({
      author: `urn:li:person:${env.LINKEDIN_PERSON_ID}`,
      lifecycleState: 'PUBLISHED',
      specificContent: { 'com.linkedin.ugc.ShareContent': { shareCommentary: { text: text.slice(0, 3000) }, shareMediaCategory: 'NONE' } },
      visibility: { 'com.linkedin.ugc.MemberNetworkVisibility': 'PUBLIC' },
    }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.message || `LinkedIn error ${res.status}`);
  const urnId = data.id?.split(':').pop();
  return { url: urnId ? `https://www.linkedin.com/feed/update/${data.id}` : 'https://www.linkedin.com/feed/', id: data.id };
}

async function postToFacebook(text, env) {
  if (!env.FACEBOOK_PAGE_TOKEN || !env.FACEBOOK_PAGE_ID) {
    throw new Error('Missing Facebook credentials. Add FACEBOOK_PAGE_TOKEN and FACEBOOK_PAGE_ID to this project\'s .env');
  }
  const res = await fetch(`https://graph.facebook.com/v19.0/${env.FACEBOOK_PAGE_ID}/feed`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: text, access_token: env.FACEBOOK_PAGE_TOKEN }),
  });
  const data = await res.json();
  if (!res.ok || data.error) throw new Error(data.error?.message || `Facebook error ${res.status}`);
  return { url: `https://www.facebook.com/${data.id}`, id: data.id };
}

async function postToInstagram(text, imageUrl, env) {
  if (!env.INSTAGRAM_ACCESS_TOKEN || !env.INSTAGRAM_BUSINESS_ID) {
    throw new Error('Missing Instagram credentials. Add INSTAGRAM_ACCESS_TOKEN and INSTAGRAM_BUSINESS_ID to this project\'s .env');
  }
  if (!imageUrl) throw new Error('Instagram requires an image URL. Set the Image URL field on this post before publishing.');
  // Step 1 — create container
  const createRes = await fetch(`https://graph.facebook.com/v19.0/${env.INSTAGRAM_BUSINESS_ID}/media`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ image_url: imageUrl, caption: text, access_token: env.INSTAGRAM_ACCESS_TOKEN }),
  });
  const createData = await createRes.json();
  if (!createRes.ok || createData.error) throw new Error(createData.error?.message || 'Instagram: failed to create media container');
  // Step 2 — publish
  const pubRes = await fetch(`https://graph.facebook.com/v19.0/${env.INSTAGRAM_BUSINESS_ID}/media_publish`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ creation_id: createData.id, access_token: env.INSTAGRAM_ACCESS_TOKEN }),
  });
  const pubData = await pubRes.json();
  if (!pubRes.ok || pubData.error) throw new Error(pubData.error?.message || 'Instagram: failed to publish media');
  return { url: `https://www.instagram.com/`, id: pubData.id };
}

async function publishSocialPost(postId) {
  const post = findSocialPost(postId);
  if (!post) throw new Error('Post not found');
  const project = ALL_PROJECTS.find(p => p.id === post.projectId);
  if (!project) throw new Error('Project not found');

  updateSocialPost(postId, { status: 'posting' });
  try {
    const env = readProjectEnvVars(project.dir);
    const fullText = post.hashtags?.length
      ? `${post.content}\n\n${post.hashtags.map(h => `#${h.replace(/^#/, '')}`).join(' ')}`
      : post.content;

    let result;
    if (post.platform === 'twitter')   result = await postToTwitter(fullText, env);
    else if (post.platform === 'linkedin') result = await postToLinkedIn(fullText, env);
    else if (post.platform === 'facebook') result = await postToFacebook(fullText, env);
    else if (post.platform === 'instagram') result = await postToInstagram(fullText, post.imageUrl, env);
    else throw new Error(`Platform "${post.platform}" posting not yet supported`);

    return updateSocialPost(postId, {
      status: 'posted',
      postedAt: new Date().toISOString(),
      postUrl: result.url,
      platformPostId: result.id,
      error: null,
    });
  } catch (e) {
    updateSocialPost(postId, { status: 'failed', error: e.message });
    throw e;
  }
}

// ─── CEO Data Persistence ─────────────────────────────────────────────────────

const CEO_REPORTS_FILE = path.join(DATA_DIR, 'ceo-reports.json');
const CEO_TASKS_FILE = path.join(DATA_DIR, 'ceo-tasks.json');
let trackerApi = null; // set where the tracker routes are attached

function loadCeoReports() {
  try {
    if (!existsSync(CEO_REPORTS_FILE)) return [];
    return JSON.parse(readFileSync(CEO_REPORTS_FILE, 'utf8'));
  } catch { return []; }
}

function saveCeoReports(reports) {
  writeFileSync(CEO_REPORTS_FILE, JSON.stringify(reports, null, 2));
}

function loadCeoTasks() {
  try {
    if (!existsSync(CEO_TASKS_FILE)) return [];
    return JSON.parse(readFileSync(CEO_TASKS_FILE, 'utf8'));
  } catch { return []; }
}

function saveCeoTasks(tasks) {
  writeFileSync(CEO_TASKS_FILE, JSON.stringify(tasks, null, 2));
  // Dispatched agent tasks show up on the Features & Issues board by themselves
  try { trackerApi?.syncTasks(tasks); } catch (e) { console.error('[Tracker] task sync failed:', e.message); }
}

// ─── CEO Orchestration ────────────────────────────────────────────────────────

// ── Anthropic access: Claude Code subscription (CLI) or API key ──────────────
// Default is the CLI, which uses the same login as the terminal and does not
// consume API credits. Set anthropicMode: 'api' in the config to use the SDK.

function anthropicMode() {
  const cfg = loadStreamlineConfig();
  return cfg.anthropicMode === 'api' ? 'api' : 'cli';
}

function anthropicAvailable() {
  return anthropicMode() === 'cli' || !!loadStreamlineConfig().anthropicApiKey;
}

// One prompt in, final text out, through `claude -p` on the user's subscription.
function claudeCliOnce(model, system, userText, { cwd, onProc } = {}) {
  const prompt = `${system}\n\n---\n\n${userText}\n\n---\n\nReply with your answer only. Do not use tools, do not read or write files, and do not ask questions.`;
  return new Promise((resolve, reject) => {
    const proc = spawn('claude', ['-p', '-', '--model', model, '--output-format', 'text', '--tools', '""'], {
      cwd: cwd || __dirname,
      env: { ...process.env },
      windowsHide: true,
      shell: true,
    });
    if (onProc) onProc(proc);
    let out = '', err = '';
    proc.stdout.on('data', d => { out += d.toString(); });
    proc.stderr.on('data', d => { err += d.toString(); });
    proc.on('error', e => reject(new Error(`Claude CLI error: ${e.message}. Make sure the claude CLI is installed and logged in.`)));
    proc.on('close', code => {
      const text = out.trim();
      if (text) return resolve(text);
      const detail = (err.match(/error:.*$/im) || [err.trim().split('\n').pop() || ''])[0];
      reject(new Error(`Claude CLI exited with code ${code}${detail ? `: ${detail}` : ''}`));
    });
    proc.stdin.write(prompt);
    proc.stdin.end();
  });
}

// Which coding CLI the user picked in setup: 'claude' (default), 'codex' or 'grok'.
function defaultCli() {
  return knownCli(loadStreamlineConfig().defaultCli);
}

// File each assistant reads its project instructions from.
function instructionFile() {
  return defaultCli() === 'claude' ? 'CLAUDE.md' : 'AGENTS.md'; // Codex and Grok both read AGENTS.md
}

// Codex has no per-agent model list like Claude's, so an agent's tier sets how hard Codex
// thinks instead. To pin a model per tier, add to the config file, for example:
//   "codexModels": { "heavy": "<model name>" }
// Claude model per agent size. "review" is for the agents where a missed defect costs real
// time (bug detective, code reviewer). Change them in Settings, under Advanced, or in the
// config file:  "claudeModels": { "heavy": "<model name>" }
const CLAUDE_TIERS = ['light', 'medium', 'heavy', 'review'];
const CLAUDE_MODEL_DEFAULTS = { light: 'claude-haiku-5-5', medium: 'claude-haiku-5-5', heavy: 'claude-sonnet-5-6', review: 'claude-opus-5-6' };
function claudeModel(tier) {
  return loadStreamlineConfig().claudeModels?.[tier] || CLAUDE_MODEL_DEFAULTS[tier] || CLAUDE_MODEL_DEFAULTS.medium;
}

const CODEX_EFFORT = { light: 'low', medium: 'medium', heavy: 'high' };
function codexRoute(tier) {
  const pinned = loadStreamlineConfig().codexModels?.[tier] || null;
  const effort = CODEX_EFFORT[tier] || 'medium';
  return { provider: 'codex', model: pinned ? `${pinned} (${effort} effort)` : `codex (${effort} effort)`, codexModel: pinned, effort, useTools: true, tier };
}
function codexModelArgs(tier) {
  const r = codexRoute(tier);
  const safe = v => String(v).replace(/[^\w.:\/-]/g, ''); // these go through the shell
  return ['-c', `model_reasoning_effort=${safe(r.effort)}`, ...(r.codexModel ? ['-m', safe(r.codexModel)] : [])];
}

// One prompt in, final text out, through `codex exec` on the user's ChatGPT login.
// Codex picks its own model; the Claude model name is not used.
function codexCliOnce(system, userText, { cwd, onProc, tier = 'heavy' } = {}) {
  const prompt = `${system}\n\n---\n\n${userText}\n\n---\n\nReply with your answer only. Do not run commands, do not read or write files, and do not ask questions.`;
  const outFile = path.join(os.tmpdir(), `dashboard-codex-${Date.now()}-${Math.random().toString(36).slice(2)}.txt`);
  return new Promise((resolve, reject) => {
    const proc = spawn('codex', ['exec', '--skip-git-repo-check', '-s', 'read-only', ...codexModelArgs(tier), '-o', `"${outFile}"`, '-'], {
      cwd: cwd || __dirname,
      env: { ...process.env },
      windowsHide: true,
      shell: true,
    });
    if (onProc) onProc(proc);
    let err = '';
    proc.stdout.on('data', () => {});
    proc.stderr.on('data', d => { err += d.toString(); });
    proc.on('error', e => reject(new Error(`Codex CLI error: ${e.message}. Make sure the codex CLI is installed and logged in.`)));
    proc.on('close', code => {
      let text = '';
      try { text = readFileSync(outFile, 'utf8').trim(); } catch { /* no reply written */ }
      try { unlinkSync(outFile); } catch { /* nothing to clean up */ }
      if (text) return resolve(text);
      const detail = (err.match(/error:.*$/im) || [err.trim().split('\n').pop() || ''])[0];
      reject(new Error(`Codex CLI exited with code ${code}${detail ? `: ${detail}` : ''}`));
    });
    proc.stdin.write(prompt);
    proc.stdin.end();
  });
}

// Grok chooses its own model and how hard to think, so an agent's size changes nothing here.
function grokRoute(tier) {
  return { provider: 'grok', model: 'Grok', useTools: true, tier };
}

// One prompt in, final text out, through `grok -p` on the user's Grok sign-in. The prompt is
// read from stdin. Without --always-approve a headless Grok run refuses every step that needs
// approval, so it cannot change files or run commands here.
function grokCliOnce(system, userText, { cwd, onProc } = {}) {
  const prompt = `${system}\n\n---\n\n${userText}\n\n---\n\nReply with your answer only. Do not run commands, do not read or write files, and do not ask questions.`;
  return new Promise((resolve, reject) => {
    const proc = spawn('grok', ['--output-format', 'json', '-p'], {
      cwd: cwd || __dirname,
      env: { ...process.env },
      windowsHide: true,
      shell: true,
    });
    if (onProc) onProc(proc);
    let out = '', err = '';
    proc.stdout.on('data', d => { out += d.toString(); });
    proc.stderr.on('data', d => { err += d.toString(); });
    proc.on('error', e => reject(new Error(`Grok CLI error: ${e.message}. Make sure the grok CLI is installed and signed in.`)));
    proc.on('close', code => {
      // The reply is one JSON object: { text, sessionId, ... }, or { type: "error", message }
      let text = '', detail = '';
      try {
        const reply = JSON.parse(out.trim());
        if (reply.type === 'error') detail = String(reply.message || '');
        else text = String(reply.text || reply.result || '').trim();
      } catch { if (code === 0) text = out.trim(); }
      if (text) return resolve(text);
      if (!detail) detail = (err.match(/error:.*$/im) || [err.trim().split('\n').pop() || ''])[0];
      reject(new Error(`Grok CLI exited with code ${code}${detail ? `: ${detail}` : ''}`));
    });
    proc.stdin.on('error', () => {});
    proc.stdin.write(prompt);
    proc.stdin.end();
  });
}

// Single-turn Anthropic call that honours the configured access mode.
async function anthropicChat(model, system, userText, maxTokens = 4096, opts = {}) {
  if (anthropicMode() === 'cli' && defaultCli() === 'codex') return codexCliOnce(system, userText, { tier: /haiku/.test(model) ? 'light' : 'heavy', ...opts });
  if (anthropicMode() === 'cli' && defaultCli() === 'grok') return grokCliOnce(system, userText, opts);
  if (anthropicMode() === 'cli') return claudeCliOnce(model, system, userText, opts);
  const { default: Anthropic } = require('@anthropic-ai/sdk');
  const client = new Anthropic({ apiKey: loadStreamlineConfig().anthropicApiKey });
  const resp = await client.messages.create({
    model, max_tokens: maxTokens, system,
    messages: [{ role: 'user', content: userText }],
  });
  return resp.content.filter(b => b.type === 'text').map(b => b.text).join('\n').trim();
}

async function runCeoMeeting(meetingType) {
  if (!anthropicAvailable()) {
    console.warn('[CEO] Anthropic set to API mode but no API key configured — skipping meeting');
    return null;
  }

  const now = new Date();
  const dateStr = now.toISOString().slice(0, 10);
  const timeStr = now.toTimeString().slice(0, 5);

  // Collect project context
  const projectSummaries = ALL_PROJECTS.filter(p => !archivedIds.has(p.id)).map(p => {
    const isRunning = !!(runningProjects[p.id]?.status === 'running');
    const hasApiPort = !!p.apiPort;
    const envPath = path.join(p.dir, '.env');
    const hasEnv = existsSync(envPath);
    const envVarCount = hasEnv
      ? readFileSync(envPath, 'utf8').split('\n').filter(l => l.includes('=') && !l.startsWith('#')).length
      : 0;

    // Read existing CEO context file if present
    let ceoContext = '';
    try {
      const ctxPath = path.join(p.dir, 'CEO_CONTEXT.md');
      if (existsSync(ctxPath)) ceoContext = readFileSync(ctxPath, 'utf8').slice(0, 800);
    } catch { /* ignore */ }

    return {
      id: p.id,
      name: p.name,
      category: p.category,
      description: p.description,
      stack: p.stack,
      isRunning,
      hasApiPort,
      envVarCount,
      portless: p.portless,
      ceoContext: ceoContext || null,
    };
  });

  // Load pending/in-progress tasks
  const existingTasks = loadCeoTasks().filter(t => t.status !== 'done' && t.status !== 'cancelled');

  // Build CEO system prompt
  const ceoTpl = agentTemplates.find(t => t.id === 'ceo');
  const ceoSkill = ceoTpl?.skillContent || '';
  const ceoSoul = ceoTpl?.soulContent || '';

  const systemPrompt = `${ceoSoul}\n\n---\n\n${ceoSkill}\n\n---\n\nYou are running the ${meetingType === 'morning' ? 'MORNING STAND-UP (09:00)' : 'AFTERNOON REVIEW (14:00)'}.

Your response MUST follow this exact format — a JSON block followed by a markdown report:

\`\`\`json
{
  "healthScore": <number 1-10>,
  "summary": "<2-3 sentence executive summary>",
  "projects": [
    {
      "id": "<project id>",
      "name": "<project name>",
      "status": "green|yellow|red",
      "statusNote": "<one line>",
      "revenueTrack": "on-track|at-risk|not-started",
      "securityScore": <1-10>,
      "growthScore": <1-10>
    }
  ],
  "tasks": [
    {
      "agentId": "<agent id from roster>",
      "agentName": "<agent name>",
      "projectId": "<project id>",
      "projectName": "<project name>",
      "instruction": "<specific task — no ambiguity>",
      "deliverable": "<exact file or output expected>",
      "priority": "high|medium|low",
      "dueBy": "${meetingType === 'morning' ? 'afternoon' : 'tomorrow-morning'}"
    }
  ],
  "risks": ["<risk 1>", "<risk 2>"],
  "growthDirectives": ["<directive 1>", "<directive 2>"],
  "revenueActions": ["<action 1>", "<action 2>"]
}
\`\`\`

Then write the full markdown CEO report after the JSON block.`;

  const userMessage = `Date: ${dateStr} ${timeStr}
Meeting type: ${meetingType === 'morning' ? 'Morning Stand-Up' : 'Afternoon Review'}

## Current Portfolio (${projectSummaries.length} projects)

${projectSummaries.map(p => `### ${p.name} (${p.id})
- Category: ${p.category}
- Description: ${p.description}
- Stack: ${p.stack.join(', ') || 'unknown'}
- Running: ${p.isRunning ? 'YES' : 'NO'}
- .env vars configured: ${p.envVarCount}
- Portless agent: ${p.portless ? 'yes' : 'no'}
${p.ceoContext ? `- Last CEO context:\n${p.ceoContext}` : ''}`).join('\n\n')}

## Pending Tasks (carry-forward)
${existingTasks.length > 0
  ? existingTasks.map(t => `- [${t.priority?.toUpperCase()}] ${t.agentName} on ${t.projectName}: ${t.instruction} (${t.status})`).join('\n')
  : 'None — clean slate for today.'}

Now run the ${meetingType === 'morning' ? 'morning stand-up' : 'afternoon review'}. Assign tasks to agents across all projects. Every project must have at least one task. Focus on growth, revenue, and security.`;

  try {
    const rawText = await anthropicChat(claudeModel('heavy'), systemPrompt, userMessage, 8192);

    // Parse JSON block
    let parsedData = null;
    const jsonMatch = rawText.match(/```json\s*([\s\S]*?)```/);
    if (jsonMatch) {
      try { parsedData = JSON.parse(jsonMatch[1]); } catch { /* continue */ }
    }

    // Extract markdown report (everything after the json block)
    const reportMarkdown = rawText.replace(/```json[\s\S]*?```/, '').trim();

    // Build report record
    const reportId = `report-${Date.now()}`;
    const report = {
      id: reportId,
      type: meetingType,
      date: dateStr,
      time: timeStr,
      createdAt: now.toISOString(),
      healthScore: parsedData?.healthScore ?? null,
      summary: parsedData?.summary ?? '',
      projects: parsedData?.projects ?? [],
      risks: parsedData?.risks ?? [],
      growthDirectives: parsedData?.growthDirectives ?? [],
      revenueActions: parsedData?.revenueActions ?? [],
      markdown: reportMarkdown,
      rawText,
    };

    // Save report
    const reports = loadCeoReports();
    reports.unshift(report);
    saveCeoReports(reports.slice(0, 100)); // keep last 100

    // Save tasks
    if (parsedData?.tasks?.length > 0) {
      const tasks = loadCeoTasks();
      const newTasks = parsedData.tasks.map(t => ({
        id: `task-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        reportId,
        agentId: t.agentId,
        agentName: t.agentName,
        projectId: t.projectId,
        projectName: t.projectName,
        instruction: t.instruction,
        deliverable: t.deliverable,
        priority: t.priority,
        dueBy: t.dueBy,
        status: 'pending',
        createdAt: now.toISOString(),
        meetingType,
      }));
      saveCeoTasks([...newTasks, ...tasks].slice(0, 500));

      // Write CEO_TASKS.md to each affected project directory
      const tasksByProject = {};
      for (const t of newTasks) {
        if (!tasksByProject[t.projectId]) tasksByProject[t.projectId] = [];
        tasksByProject[t.projectId].push(t);
      }
      for (const [pid, ptasks] of Object.entries(tasksByProject)) {
        const proj = ALL_PROJECTS.find(p => p.id === pid);
        if (!proj) continue;
        const tasksContent = [
          `# CEO Task Assignments — ${meetingType === 'morning' ? 'Morning' : 'Afternoon'} — ${dateStr}`,
          '',
          ...ptasks.map(t => [
            `## [${t.id}] ${t.agentName} — ${t.priority.toUpperCase()}`,
            `**Project:** ${t.projectName}`,
            `**Instruction:** ${t.instruction}`,
            `**Deliverable:** ${t.deliverable}`,
            `**Due:** ${t.dueBy}`,
            `**Status:** ${t.status}`,
            '',
          ].join('\n')),
        ].join('\n');
        try {
          writeFileSync(path.join(proj.dir, 'CEO_TASKS.md'), tasksContent);
        } catch { /* project dir may not exist */ }
      }
    }

    // Write markdown report to launcher directory
    const reportFilename = `CEO_REPORT_${meetingType.toUpperCase()}_${dateStr}.md`;
    try {
      writeFileSync(path.join(DATA_DIR, reportFilename), `# CEO ${meetingType === 'morning' ? 'Morning' : 'Afternoon'} Report — ${dateStr}\n\n${reportMarkdown}`);
    } catch { /* ignore */ }

    console.log(`[CEO] ${meetingType} meeting complete — health: ${parsedData?.healthScore ?? '?'}/10, tasks: ${parsedData?.tasks?.length ?? 0}`);
    return report;
  } catch (e) {
    console.error('[CEO] Meeting failed:', e.message);
    return null;
  }
}

// ─── Agent Memory ─────────────────────────────────────────────────────────────

const AGENT_MEMORY_FILE = path.join(DATA_DIR, 'agent-memory.json');

function loadAgentMemory() {
  try {
    if (!existsSync(AGENT_MEMORY_FILE)) return {};
    return JSON.parse(readFileSync(AGENT_MEMORY_FILE, 'utf8'));
  } catch { return {}; }
}

function saveAgentMemory(data) {
  writeFileSync(AGENT_MEMORY_FILE, JSON.stringify(data, null, 2));
}

// Returns last N sessions for an agent+project as a formatted string for injection
function getMemoryContext(agentId, projectId, limit = 5) {
  const all = loadAgentMemory();
  const key = `${agentId}::${projectId}`;
  const sessions = (all[key] || []).slice(0, limit);
  if (sessions.length === 0) return null;
  const lines = sessions.map((s, i) =>
    `### Session ${sessions.length - i} — ${s.date} ${s.time}\n**Task:** ${s.task}\n**Outcome:** ${s.summary}\n**Files written:** ${s.filesWritten.join(', ') || 'none'}`
  );
  return `## Your Memory from Previous Sessions on ${projectId}\n\n${lines.join('\n\n')}`;
}

// Append a completed session to memory and write AGENT_MEMORY_[id].md to project dir
function recordMemorySession(agentId, projectId, projectDir, task, textOutput, filesWritten) {
  const now = new Date();
  // Build a 2–3 sentence summary from the first meaningful lines of output
  const summaryLines = textOutput
    .split('\n')
    .map(l => l.trim())
    .filter(l => l.length > 20 && !l.startsWith('#') && !l.startsWith('```'))
    .slice(0, 3);
  const summary = summaryLines.join(' ').slice(0, 400) || 'Task completed.';

  const session = {
    date: now.toISOString().slice(0, 10),
    time: now.toTimeString().slice(0, 5),
    task: task.slice(0, 300),
    summary,
    filesWritten,
    createdAt: now.toISOString(),
  };

  // Persist to agent-memory.json
  const all = loadAgentMemory();
  const key = `${agentId}::${projectId}`;
  if (!all[key]) all[key] = [];
  all[key].unshift(session);
  all[key] = all[key].slice(0, 20); // keep last 20 sessions per agent+project
  saveAgentMemory(all);

  // Write human-readable AGENT_MEMORY_[agentId].md into project dir
  try {
    const sessions = all[key];
    const mdLines = [
      `# Agent Memory — ${agentId} on ${projectId}`,
      `Last updated: ${now.toISOString()}`,
      '',
      ...sessions.map((s, i) => [
        `## Session ${i + 1} — ${s.date} ${s.time}`,
        `**Task:** ${s.task}`,
        `**Outcome:** ${s.summary}`,
        `**Files written:** ${s.filesWritten.join(', ') || 'none'}`,
        '',
      ].join('\n')),
    ];
    writeFileSync(path.join(projectDir, `AGENT_MEMORY_${agentId}.md`), mdLines.join('\n'));
  } catch { /* project dir may not exist */ }
}

// ─── Dashboard config (API keys) ───────────────────────────────────────────

// Optional sections, off until switched on in Settings: { reports, social, telegram }
function extrasEnabled() {
  const e = loadStreamlineConfig().extras || {};
  return { reports: !!e.reports, social: !!e.social, telegram: !!e.telegram };
}

// jobId → { id, projectId, agentId, task, state, events[], sseClients: Set, provider, model, tier, useTools, startedAt, finishedAt }
const agentJobs = {};

// ── Per-project agent activity log (in-memory, rolling 500 entries per project) ──
const projectActivityLogs = {}; // projectId → TerminalEntry[]

function pushActivityLog(projectId, entry) {
  if (!projectActivityLogs[projectId]) projectActivityLogs[projectId] = [];
  const log = projectActivityLogs[projectId];
  log.push(entry);
  if (log.length > 500) projectActivityLogs[projectId] = log.slice(-500);
}

function slugify(name) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
}

function findAvailablePort(from, allProjects) {
  const usedPorts = new Set(allProjects.map(p => p.defaultPort).filter(Boolean));
  let port = from || 5200;
  while (usedPorts.has(port)) port++;
  return port;
}

function deriveBg(hex) {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return '#' + [r, g, b].map(c => Math.floor(c * 0.15).toString(16).padStart(2, '0')).join('');
}

function generateProjectClaudeMd(project, notes) {
  const stackList = (project.stack || []).map(s => `- ${s}`).join('\n') || '- (not specified)';
  const portLine = project.portless
    ? 'No HTTP port (bot/service)'
    : `${project.defaultPort || 'TBD'} — ${project.startCmd}`;
  const notesSection = notes ? `\n## Notes from Developer\n${notes}\n` : '';
  return [
    `# ${project.name}`,
    '',
    `## Project Brief`,
    project.description || '(no description)',
    '',
    `## Tech Stack`,
    stackList,
    '',
    `## Default Port / Start Command`,
    portLine,
    '',
    `## Category`,
    project.category,
    '',
    `## Initial Task`,
    `You have just been handed this brand new project directory.`,
    `1. Review this brief carefully.`,
    `2. If the directory is empty, scaffold the project using the specified tech stack.`,
    `3. Implement the core features described in the brief.`,
    `4. Ask clarifying questions if the brief is ambiguous before starting significant work.`,
    notesSection,
    `---`,
    `Generated by StreamlineCY Dev Dashboard on ${new Date().toISOString()}`,
    '',
  ].join('\n');
}

function generateAgentClaudeMd(agent, relatedProjects) {
  const projectList = relatedProjects.length > 0
    ? relatedProjects.map(p => `- ${p.name} (${p.dir})`).join('\n')
    : '- Standalone (no associated project)';
  const instructionsSection = agent.instructions
    ? `\n## Instructions\n${agent.instructions}\n`
    : '';
  return [
    `# ${agent.name} — Agent Brief`,
    '',
    `## Purpose`,
    agent.description,
    '',
    `## Agent Type`,
    agent.type || 'Claude Code agent',
    '',
    `## Associated Projects`,
    projectList,
    instructionsSection,
    `## First Steps`,
    `1. Read this brief fully.`,
    `2. Check if there are any existing files in this directory relevant to the agent's purpose.`,
    `3. Begin implementation.`,
    '',
    `---`,
    `Generated by StreamlineCY Dev Dashboard on ${new Date().toISOString()}`,
    '',
  ].join('\n');
}

// Appended to the system prompt of Claude Code sessions opened from the dashboard. It is typed
// into cmd.exe inside double quotes, so it must stay free of double quotes and percent signs.
const TRACKER_SCRIPT = path.join(__dirname, 'tracker-report.js').replace(/\\/g, '/');
const TRACKER_PROMPT = [
  `This project is tracked on the owner's Dev Dashboard, on its Features and Issues board. Keep that board up to date yourself, without being asked, and do not mention it unless a command fails.`,
  `When you start building a feature or fixing a bug, run: node ${TRACKER_SCRIPT} feature in-progress 'Short title' 'One or two sentences of detail' (write bug instead of feature for a defect).`,
  `When that work is finished and verified, run the same command with the same title and the status shipped.`,
  `For a bug or an idea you notice but will not work on now, use the status backlog.`,
  `Before adding, run: node ${TRACKER_SCRIPT} list. It shows this project's open items; to update one of them pass --number N instead of creating a duplicate.`,
  `Titles are plain descriptions a non-developer understands, under 100 characters, with no secrets. Report real features and bugs only, not questions, reading, or small chores.`,
  `If the command says the dashboard is not running, carry on with the work.`,
].join(' ');

// Opens Claude Code in a dashboard terminal (terminals.js) so it is usable from the browser.
// Returns the terminal, or null if the shell could not be started.
function openClaudeTerminal(dir, initialPrompt, meta = {}) {
  try {
    // Sessions in a dashboard project are told to keep the Features & Issues board up to date
    const tracked = trackerApi?.projectForDir(dir) ? ` --append-system-prompt ${quoteArg(TRACKER_PROMPT)}` : '';
    // `codex "task"` and `grok "task"` open their own screen with that first request, as `claude "task"` does
    const cli = defaultCli();
    const command = cli === 'claude'
      ? `claude${tracked}${initialPrompt ? ` ${quoteArg(initialPrompt)}` : ''}`
      : `${cli}${initialPrompt ? ` ${quoteArg(initialPrompt)}` : ''}`;
    return createTerminal({ dir, title: meta.title, projectId: meta.projectId, command });
  } catch (err) {
    console.error('Failed to open Claude terminal:', err.message);
    return null;
  }
}

// Opens Claude Code in a real cmd window on this machine's desktop.
function openClaudeWindow(dir, initialPrompt) {
  const promptArg = initialPrompt ? ` "${String(initialPrompt).replace(/"/g, "'")}"` : '';
  const batContent = `@echo off\ncd /d "${dir}"\n${defaultCli()}${promptArg}\n`;
  const batPath = path.join(os.tmpdir(), `launcher-claude-${Date.now()}.bat`);
  writeFileSync(batPath, batContent);
  exec(`start cmd /k "${batPath}"`, { shell: true }, (err) => {
    if (err) console.error('Failed to open Claude terminal:', err.message);
  });
}

// ─── Combined project list ─────────────────────────────────────────────────────

let userProjects = loadUserProjects();
let ALL_PROJECTS = [...PROJECTS, ...userProjects];

// ─── LAN IP for mobile access ────────────────────────────────────────────────

function getLanIp() {
  const interfaces = os.networkInterfaces();
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name]) {
      if (iface.family === 'IPv4' && !iface.internal) return iface.address;
    }
  }
  return null;
}
const LAN_IP = getLanIp();

// "Let other devices on my network open launched projects" in Settings. Off by default: a
// launched project is then reachable from this computer only.
const shareProjectsOnNetwork = () => loadStreamlineConfig().shareProjectsOnNetwork === true;
const lanIpIfShared = () => (shareProjectsOnNetwork() ? LAN_IP : null);

// ─── In-memory state ──────────────────────────────────────────────────────────

// In-memory state: id -> { process, pid, url, lanUrl, logs, status }
const runningProjects = {};
// External detection: id -> { url } (running but not launched by us)
const externalProjects = {};
// Ports actively used by projects we launched — excluded from external detection
const claimedPorts = new Set();

// ─── Port detection ────────────────────────────────────────────────────────────

function isPortOpen(port) {
  // Try both IPv4 (127.0.0.1) and IPv6 (::1) — Vite often binds to ::1.
  // Must REJECT on failure so Promise.any waits for a real connection success.
  const tryHost = (host) => new Promise((resolve, reject) => {
    const socket = net.createConnection({ port, host });
    const timer = setTimeout(() => { socket.destroy(); reject(); }, 400);
    socket.on('connect', () => { clearTimeout(timer); socket.destroy(); resolve(true); });
    socket.on('error', () => { clearTimeout(timer); reject(); });
  });
  return Promise.any([tryHost('127.0.0.1'), tryHost('::1')]).catch(() => false);
}

// Build port -> [projectIds] map — ports shared by multiple projects can't be auto-detected
const portOwners = {};
for (const p of ALL_PROJECTS) {
  if (!p.defaultPort) continue; // skip portless projects (e.g. bots)
  if (!portOwners[p.defaultPort]) portOwners[p.defaultPort] = [];
  portOwners[p.defaultPort].push(p.id);
}

// Poll every 4 seconds: detect projects already running externally.
// Only checks ports that belong to exactly ONE project (ambiguous ports are skipped).
async function detectExternalProjects() {
  for (const project of ALL_PROJECTS) {
    if (!project.defaultPort) continue; // portless — can't detect externally
    if (runningProjects[project.id]) continue;
    if ((portOwners[project.defaultPort] || []).length > 1) continue; // shared port — skip
    if (claimedPorts.has(project.defaultPort)) continue; // port taken by a launched project

    const open = await isPortOpen(project.defaultPort);
    if (open) {
      if (!externalProjects[project.id]) {
        externalProjects[project.id] = { url: `http://localhost:${project.defaultPort}` };
      }
    } else {
      delete externalProjects[project.id];
    }
  }
}

detectExternalProjects();
setInterval(detectExternalProjects, 4000);

// ─── API Routes ────────────────────────────────────────────────────────────────

app.get('/api/projects', (req, res) => {
  const sharedLanIp = lanIpIfShared();
  const result = ALL_PROJECTS.map(p => {
    const state = runningProjects[p.id];
    const external = externalProjects[p.id];
    const isRunning = !!(state || external);
    return {
      ...p,
      deployable: !!p.deployCmd,
      portless: !!p.portless,
      archived: archivedIds.has(p.id),
      running: isRunning,
      url: state?.url || external?.url || null,
      lanUrl: state?.lanUrl || (external?.url && sharedLanIp ? external.url.replace('localhost', sharedLanIp) : null),
      status: state?.status || (external ? 'running' : 'stopped'),
      external: !state && !!external, // true = detected but not launched by us
    };
  });
  res.json(result);
});

app.post('/api/projects/:id/archive', (req, res) => {
  const project = ALL_PROJECTS.find(p => p.id === req.params.id);
  if (!project) return res.status(404).json({ error: 'Project not found' });

  if (req.body.archived === false) archivedIds.delete(project.id);
  else archivedIds.add(project.id);
  writeFileSync(ARCHIVED_FILE, JSON.stringify([...archivedIds], null, 2));
  res.json({ ok: true, archived: archivedIds.has(project.id) });
});

app.post('/api/projects/:id/launch', (req, res) => {
  const project = ALL_PROJECTS.find(p => p.id === req.params.id);
  if (!project) return res.status(404).json({ error: 'Project not found' });

  const existing = runningProjects[project.id];
  if (existing) {
    return res.json({ already: true, url: existing.url, pid: existing.pid });
  }
  if (!project.startCmd) {
    return res.status(400).json({ error: `${project.name} has no start command yet. Open the project and add one under Settings.` });
  }

  const shared = shareProjectsOnNetwork();
  const state = { process: null, pid: null, url: null, lanUrl: null, logs: [], status: 'starting' };
  runningProjects[project.id] = state;
  if (project.defaultPort) claimedPorts.add(project.defaultPort); // reserve default port immediately

  // Only when sharing is switched on in Settings: append a LAN-bind flag so the dev server is
  // reachable from a phone or another computer on the same network.
  // The flag differs by framework: Vite uses `--host`, Next.js uses `-H 0.0.0.0`.
  // Blindly appending `--host` crashes Next.js ("unknown option '--host'"), so detect the framework.
  let cmd = project.startCmd;
  if (shared && /npm run dev/.test(cmd) && !project.portless) {
    let devScript = '';
    try {
      const pkg = JSON.parse(readFileSync(path.join(project.dir, 'package.json'), 'utf8'));
      devScript = (pkg.scripts && pkg.scripts.dev) || '';
    } catch (_) { /* no package.json — fall through */ }

    // A start command that already passes its own flags (e.g. a pinned --port) has its `--` separator
    const sep = cmd.includes(' -- ') ? ' ' : ' -- ';
    if (/\bnext\b/.test(devScript)) cmd += `${sep}-H 0.0.0.0`;
    else if (/\bvite\b/.test(devScript) || !devScript) cmd += `${sep}--host`;
    // other frameworks: leave the command untouched
  }

  // Ports near the default that something else already holds — the port probe below must not
  // mistake them for this project (e.g. another app sitting on defaultPort + 1).
  const portsOpenBeforeLaunch = project.defaultPort
    ? Promise.all([0, 1, 2, 3, 4, 5].map(offset => isPortOpen(project.defaultPort + offset)))
    : Promise.resolve([]);

  const proc = spawnShell(cmd, { cwd: project.dir });

  state.process = proc;
  state.pid = proc.pid;

  const captureOutput = (data) => {
    const raw = data.toString();
    // Strip ANSI escape codes (Vite 7+ injects color codes mid-URL)
    const text = raw.replace(/\x1b\[[0-9;]*m/g, '');
    const lines = text.split('\n');
    state.logs.push(...lines);
    if (state.logs.length > 200) state.logs = state.logs.slice(-200);

    if (project.portless) {
      // Portless process (e.g. Telegram bot) — mark running when it prints a ready signal
      if (!state.url && /running|ready|started|listening/i.test(text)) {
        state.url = null;
        state.status = 'running';
      }
    } else {
      // Fast path: grab any localhost URL from stdout (works across all Vite versions).
      // A project can print several (a monorepo starts more than one server): the first one
      // is used, but the project's own default port always wins, even if it shows up later.
      const loggedPorts = [...text.matchAll(/https?:\/\/localhost:(\d+)/g)].map(m => parseInt(m[1]));
      const actualPort = loggedPorts.includes(project.defaultPort) ? project.defaultPort : (state.url ? null : loggedPorts[0]);
      if (actualPort) {
        state.url = `http://localhost:${actualPort}`;
        state.lanUrl = shared && LAN_IP ? `http://${LAN_IP}:${actualPort}` : null;
        state.status = 'running';
        claimedPorts.add(actualPort);
      }
    }
  };

  proc.stdout && proc.stdout.on('data', captureOutput);
  proc.stderr && proc.stderr.on('data', captureOutput);

  proc.on('exit', () => {
    // Stopped and launched again already: on macOS and Linux the old process can finish
    // exiting after the new one has started. The state and ports now belong to the new one.
    if (runningProjects[project.id] && runningProjects[project.id] !== state) return;
    // Release all ports this project held
    if (project.defaultPort) claimedPorts.delete(project.defaultPort);
    if (state.url) {
      const m = state.url.match(/:(\d+)/);
      if (m) claimedPorts.delete(parseInt(m[1]));
    }
    delete runningProjects[project.id];
  });

  proc.on('error', (err) => {
    if (runningProjects[project.id]) {
      runningProjects[project.id].status = 'error';
      runningProjects[project.id].logs.push(`ERROR: ${err.message}`);
    }
  });

  if (project.portless) {
    // Portless fallback: if no ready signal within 10s but process is still alive, assume running
    setTimeout(() => {
      const s = runningProjects[project.id];
      if (s && s.status === 'starting') s.status = 'running';
    }, 10000);
  } else {
    // Reliable fallback: actively probe ports if stdout detection failed (Windows encoding issues)
    // Scans defaultPort through defaultPort+5 every 500ms for up to 30s
    const pollStart = Date.now();
    const pollForPort = async () => {
      const s = runningProjects[project.id];
      if (!s || s.url) return; // already resolved or process gone

      const openBefore = await portsOpenBeforeLaunch;
      for (let offset = 0; offset <= 5; offset++) {
        if (openBefore[offset]) continue;
        const port = project.defaultPort + offset;
        // Skip ports actively owned by other running projects
        const takenByOther = Object.values(runningProjects).some(r => {
          if (r === s) return false;
          const m = r.url?.match(/:(\d+)/);
          return m && parseInt(m[1]) === port;
        });
        if (takenByOther) continue;

        const open = await isPortOpen(port);
        if (open) {
          const current = runningProjects[project.id];
          if (current && !current.url) {
            current.url = `http://localhost:${port}`;
            current.status = 'running';
            claimedPorts.add(port);
          }
          return;
        }
      }

      if (Date.now() - pollStart < 30000) {
        setTimeout(pollForPort, 500);
      } else {
        // Final fallback: assume defaultPort
        const s = runningProjects[project.id];
        if (s && !s.url) {
          s.url = `http://localhost:${project.defaultPort}`;
          s.status = 'running';
        }
      }
    };

    setTimeout(pollForPort, 1500); // start polling after process has had time to spin up
  }

  res.json({ started: true, pid: proc.pid });
});

app.post('/api/projects/:id/stop', (req, res) => {
  const id = req.params.id;
  const state = runningProjects[id];
  const external = externalProjects[id];

  if (state) {
    // Launched by us — kill by PID tree
    killTree(state.pid, () => { if (runningProjects[id] === state) delete runningProjects[id]; });
    return res.json({ stopped: true });
  }

  if (external) {
    // External process — find PID via netstat, then kill
    const project = ALL_PROJECTS.find(p => p.id === id);
    const port = project?.defaultPort;
    if (!port) return res.status(400).json({ error: 'No port known for this project' });

    pidsOnPort(port, pids => {
      pids.forEach(pid => killTree(pid));
      delete externalProjects[id];
    });
    return res.json({ stopped: true });
  }

  res.json({ stopped: false, message: 'Not running' });
});

app.get('/api/projects/:id/logs', (req, res) => {
  const state = runningProjects[req.params.id];
  res.json({ logs: state?.logs || [], status: state?.status || 'stopped' });
});

app.post('/api/launcher/claude', (req, res) => {
  const launcherDir = __dirname;
  const terminal = openClaudeTerminal(launcherDir, null, { title: 'Dev Dashboard' });
  if (!terminal) return res.status(500).json({ error: 'Could not start a terminal' });
  res.json({ opened: true, dir: launcherDir, terminalId: terminal.id });
});

app.post('/api/projects/:id/claude', (req, res) => {
  const project = ALL_PROJECTS.find(p => p.id === req.params.id);
  if (!project) return res.status(404).json({ error: 'Project not found' });

  const terminal = openClaudeTerminal(project.dir, null, { title: project.name, projectId: project.id });
  if (!terminal) return res.status(500).json({ error: `Could not start a terminal in ${project.dir}` });
  res.json({ opened: true, dir: project.dir, terminalId: terminal.id });
});

app.post('/api/projects/:id/deploy', (req, res) => {
  const project = ALL_PROJECTS.find(p => p.id === req.params.id);
  if (!project) return res.status(404).json({ error: 'Project not found' });
  if (!project.deployCmd) return res.status(400).json({ error: 'No deploy command configured for this project' });

  try {
    const terminal = createTerminal({ dir: project.dir, title: `Deploy ${project.name}`, projectId: project.id, command: project.deployCmd });
    res.json({ started: true, dir: project.dir, cmd: project.deployCmd, terminalId: terminal.id });
  } catch (err) {
    console.error('Failed to open deploy terminal:', err.message);
    res.status(500).json({ error: `Could not start a terminal in ${project.dir}` });
  }
});

// ─── Dashboard terminals ──────────────────────────────────────────────────────

app.use('/api/terminals', (req, res, next) => {
  if (!isTrustedOrigin(req.headers.origin)) return res.status(403).json({ error: 'Origin not allowed' });
  next();
});

app.get('/api/terminals', (req, res) => {
  res.json(listTerminals());
});

// Plain shell in the same folder as an existing terminal
app.post('/api/terminals/:id/shell', (req, res) => {
  const source = getTerminal(req.params.id);
  if (!source) return res.status(404).json({ error: 'Terminal not found' });
  try {
    const terminal = createTerminal({ dir: source.dir, title: `${source.title} — shell`, projectId: source.projectId });
    res.status(201).json(terminal);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Claude Code in a real cmd window on this machine, for when you are sitting at it
app.post('/api/terminals/:id/native', (req, res) => {
  const source = getTerminal(req.params.id);
  if (!source) return res.status(404).json({ error: 'Terminal not found' });
  if (!IS_WIN) return res.status(400).json({ error: 'Opening a separate desktop window is only available on Windows. Use the terminal here instead.' });
  openClaudeWindow(source.dir);
  res.json({ opened: true, dir: source.dir });
});

app.delete('/api/terminals/:id', (req, res) => {
  if (!killTerminal(req.params.id)) return res.status(404).json({ error: 'Terminal not found' });
  res.json({ ok: true });
});

app.post('/api/projects/:id/vscode', (req, res) => {
  const project = ALL_PROJECTS.find(p => p.id === req.params.id);
  if (!project) return res.status(404).json({ error: 'Project not found' });

  openInVsCode(project.dir, (error) => {
    if (error) return res.status(500).json({ error });
    res.json({ opened: true, dir: project.dir });
  });
});

// ─── Create New Project ───────────────────────────────────────────────────────

app.post('/api/projects/create', (req, res) => {
  const { name, description, emoji, color, stack, dir, defaultPort, category, startCmd, deployCmd, portless, notes } = req.body;

  const missing = [];
  if (!name) missing.push('name');
  if (!dir) missing.push('dir');
  if (!category) missing.push('category');
  if (!portless && !startCmd) missing.push('startCmd');
  if (missing.length) return res.status(400).json({ error: 'missing_fields', fields: missing });

  // Generate unique ID
  let baseSlug = slugify(name);
  let id = baseSlug;
  let suffix = 2;
  while (ALL_PROJECTS.some(p => p.id === id)) id = `${baseSlug}-${suffix++}`;

  // Check port collision
  const port = portless ? null : (parseInt(defaultPort) || null);
  if (port && ALL_PROJECTS.some(p => p.defaultPort === port)) {
    const suggested = findAvailablePort(port + 1, ALL_PROJECTS);
    return res.status(409).json({ error: 'port_conflict', port, suggested });
  }

  const accentColor = color || '#6366f1';
  const bg = deriveBg(accentColor);

  // Create directory
  try {
    mkdirSync(dir, { recursive: true });
  } catch (e) {
    return res.status(500).json({ error: 'fs_error', message: e.message });
  }

  // Write the assistant's instruction file (CLAUDE.md, or AGENTS.md for Codex) if not already present
  const claudeMdPath = path.join(dir, instructionFile());
  let claudeMdWritten = false;
  if (!existsSync(claudeMdPath)) {
    const projectForMd = { name, description, stack: stack || [], defaultPort: port, startCmd, category, portless: !!portless };
    writeFileSync(claudeMdPath, generateProjectClaudeMd(projectForMd, notes));
    claudeMdWritten = true;
  }

  const newProject = {
    id,
    name,
    description: description || '',
    emoji: emoji || '🚀',
    color: accentColor,
    bg,
    stack: stack || [],
    dir,
    defaultPort: port,
    apiPort: null,
    category,
    startCmd: startCmd || 'npm run dev',
    deployCmd: deployCmd || null,
    portless: !!portless,
    userCreated: true,
    createdAt: new Date().toISOString(),
  };

  userProjects.push(newProject);
  saveUserProjects(userProjects);
  ALL_PROJECTS.push(newProject);

  if (port) {
    if (!portOwners[port]) portOwners[port] = [];
    portOwners[port].push(id);
  }

  openClaudeTerminal(dir);
  res.status(201).json({ ok: true, id, dir, claudeMdWritten, claudeTerminalOpened: true });
});

// ─── Create Agent ─────────────────────────────────────────────────────────────

app.post('/api/agents/create', (req, res) => {
  const { name, description, type, projectIds, instructions } = req.body;

  if (!name || !description) {
    return res.status(400).json({ error: 'missing_fields', fields: ['name', 'description'].filter(f => !req.body[f]) });
  }

  const agent = { name, description, type: type || 'Claude Code agent', instructions: instructions || '' };
  const relatedProjects = (projectIds || []).map(id => ALL_PROJECTS.find(p => p.id === id)).filter(Boolean);

  let targetDir;
  let briefFile;
  let addedToDashboard = false;

  if (relatedProjects.length > 0) {
    targetDir = relatedProjects[0].dir;
    briefFile = 'AGENT_BRIEF.md';
    const briefPath = path.join(targetDir, briefFile);
    const briefContent = generateAgentClaudeMd(agent, relatedProjects);
    if (existsSync(briefPath)) {
      const existing = readFileSync(briefPath, 'utf8');
      writeFileSync(briefPath, existing + `\n---\n## ${name} — Added ${new Date().toISOString()}\n\n` + briefContent);
    } else {
      writeFileSync(briefPath, briefContent);
    }
  } else {
    const slug = slugify(name);
    targetDir = path.join(projectsRoot(), slug);
    try {
      mkdirSync(targetDir, { recursive: true });
    } catch (e) {
      return res.status(500).json({ error: 'fs_error', message: e.message });
    }

    briefFile = instructionFile();
    writeFileSync(path.join(targetDir, briefFile), generateAgentClaudeMd(agent, []));

    let agentId = slug;
    let s = 2;
    while (ALL_PROJECTS.some(p => p.id === agentId)) agentId = `${slug}-${s++}`;

    const agentProject = {
      id: agentId,
      name,
      description,
      emoji: '🤖',
      color: '#6366f1',
      bg: deriveBg('#6366f1'),
      stack: [],
      dir: targetDir,
      defaultPort: null,
      apiPort: null,
      category: 'Tools',
      startCmd: 'node index.js',
      deployCmd: null,
      portless: true,
      userCreated: true,
      createdAt: new Date().toISOString(),
    };

    userProjects.push(agentProject);
    saveUserProjects(userProjects);
    ALL_PROJECTS.push(agentProject);
    addedToDashboard = true;
  }

  openClaudeTerminal(targetDir);
  res.status(201).json({ ok: true, dir: targetDir, briefFile, addedToDashboard, claudeTerminalOpened: true });
});

// ─── Project Env (API keys / .env file) ───────────────────────────────────────

app.get('/api/projects/:id/env', (req, res) => {
  const project = ALL_PROJECTS.find(p => p.id === req.params.id);
  if (!project) return res.status(404).json({ error: 'Project not found' });

  const envPath = path.join(project.dir, '.env');
  if (!existsSync(envPath)) return res.json({ vars: [] });

  try {
    res.json({ vars: parseEnvFile(readFileSync(envPath, 'utf8')) });
  } catch (e) {
    res.status(500).json({ error: 'fs_error', message: e.message });
  }
});

app.post('/api/projects/:id/env', (req, res) => {
  const project = ALL_PROJECTS.find(p => p.id === req.params.id);
  if (!project) return res.status(404).json({ error: 'Project not found' });

  const { vars = [], replace = false } = req.body || {};
  if (!Array.isArray(vars)) return res.status(400).json({ error: 'vars must be a list' });
  const envPath = path.join(project.dir, '.env');

  // Only the lines that changed are rewritten: comments, blank lines and untouched values stay
  let content;
  try {
    content = updateEnvContent(existsSync(envPath) ? readFileSync(envPath, 'utf8') : '', vars, replace === true);
  } catch (e) {
    return res.status(400).json({ error: e.message });
  }
  try {
    writeFileSync(envPath, content);
  } catch (e) {
    return res.status(500).json({ error: 'fs_error', message: e.message });
  }
  res.json({ ok: true, path: envPath, count: parseEnvFile(content).length });
});

// ─── Project Profile (notes & links) ──────────────────────────────────────────

app.get('/api/projects/:id/profile', (req, res) => {
  const profiles = loadProfiles();
  res.json(profiles[req.params.id] || { notes: '', links: [] });
});

app.patch('/api/projects/:id/profile', (req, res) => {
  const { notes, links } = req.body;
  const profiles = loadProfiles();
  profiles[req.params.id] = { notes: notes || '', links: links || [] };
  saveProfiles(profiles);
  res.json({ ok: true });
});

// ─── Update User-Created Project ──────────────────────────────────────────────

app.patch('/api/projects/:id', (req, res) => {
  const id = req.params.id;
  const project = ALL_PROJECTS.find(p => p.id === id);
  if (!project) return res.status(404).json({ error: 'Project not found' });
  if (!project.userCreated) return res.status(403).json({ error: 'Cannot edit built-in projects' });

  const { name, description, emoji, color, stack, category, startCmd, deployCmd, defaultPort, portless } = req.body;
  const port = portless ? null : (parseInt(defaultPort) || project.defaultPort);
  const accentColor = color || project.color;

  Object.assign(project, {
    name: name || project.name,
    description: description ?? project.description,
    emoji: emoji || project.emoji,
    color: accentColor,
    bg: deriveBg(accentColor),
    stack: stack || project.stack,
    category: category || project.category,
    startCmd: startCmd || project.startCmd,
    deployCmd: deployCmd || null,
    defaultPort: port,
    portless: !!portless,
  });

  const idx = userProjects.findIndex(p => p.id === id);
  if (idx !== -1) {
    userProjects[idx] = { ...userProjects[idx], ...project };
    saveUserProjects(userProjects);
  }

  res.json({ ok: true });
});

// ── Project HQ Routes (files + meetings) ─────────────────────

const FILE_EXTENSIONS = new Set(['.md', '.txt', '.json', '.html', '.csv', '.yaml', '.yml', '.log']);

// GET /api/projects/:id/files
app.get('/api/projects/:id/files', (req, res) => {
  const project = ALL_PROJECTS.find(p => p.id === req.params.id);
  if (!project) return res.status(404).json({ error: 'not_found' });
  if (!project.dir || !existsSync(project.dir)) return res.json({ files: [] });
  try {
    const entries = readdirSync(project.dir, { withFileTypes: true });
    const files = entries
      .filter(e => e.isFile() && FILE_EXTENSIONS.has(path.extname(e.name).toLowerCase()))
      .map(e => {
        try {
          const stat = statSync(path.join(project.dir, e.name));
          return { name: e.name, ext: path.extname(e.name).toLowerCase(), size: stat.size, modified: stat.mtimeMs, path: e.name };
        } catch { return null; }
      })
      .filter(Boolean)
      .sort((a, b) => b.modified - a.modified)
      .slice(0, 30);
    res.json({ files });
  } catch (e) {
    res.json({ files: [] });
  }
});

// GET /api/projects/:id/files/content?path=filename
app.get('/api/projects/:id/files/content', (req, res) => {
  const project = ALL_PROJECTS.find(p => p.id === req.params.id);
  if (!project) return res.status(404).json({ error: 'not_found' });
  const relPath = req.query.path;
  if (!relPath) return res.status(400).json({ error: 'missing_path' });
  const fullPath = path.resolve(project.dir, String(relPath));
  // Security: must be inside the project folder (a folder beside it with a longer name is not)
  const fromProject = path.relative(path.resolve(project.dir), fullPath);
  if (!fromProject || fromProject.split(path.sep)[0] === '..' || path.isAbsolute(fromProject)) return res.status(403).json({ error: 'forbidden' });
  if (!existsSync(fullPath)) return res.status(404).json({ error: 'file_not_found' });
  try {
    const content = readFileSync(fullPath, 'utf8');
    res.json({ content, name: path.basename(fullPath), ext: path.extname(fullPath).toLowerCase() });
  } catch (e) {
    res.status(500).json({ error: 'read_error', message: e.message });
  }
});

// GET /api/projects/:id/meetings
app.get('/api/projects/:id/meetings', (req, res) => {
  const data = loadMeetings();
  res.json(data[req.params.id] || { meetings: [] });
});

// POST /api/projects/:id/meetings
app.post('/api/projects/:id/meetings', (req, res) => {
  const project = ALL_PROJECTS.find(p => p.id === req.params.id);
  if (!project) return res.status(404).json({ error: 'not_found' });
  const { name, agentIds, scheduleLabel, schedule, agenda } = req.body;
  if (!name || !agentIds || agentIds.length === 0) return res.status(400).json({ error: 'missing_fields' });
  const data = loadMeetings();
  if (!data[req.params.id]) data[req.params.id] = { meetings: [] };
  const meeting = {
    id: `meeting-${Date.now()}`,
    name, agentIds,
    agenda: (agenda || '').trim() || null,
    scheduleLabel: scheduleLabel || 'On demand',
    schedule: schedule || null,
    createdAt: new Date().toISOString(),
    runs: [],
  };
  data[req.params.id].meetings.push(meeting);
  saveMeetings(data);
  res.status(201).json({ ok: true, meeting });
});

// DELETE /api/projects/:id/meetings/:mid
app.delete('/api/projects/:id/meetings/:mid', (req, res) => {
  const data = loadMeetings();
  const pid = req.params.id;
  if (!data[pid]) return res.status(404).json({ error: 'not_found' });
  data[pid].meetings = (data[pid].meetings || []).filter(m => m.id !== req.params.mid);
  saveMeetings(data);
  res.json({ ok: true });
});

// POST /api/projects/:id/meetings/:mid/run
app.post('/api/projects/:id/meetings/:mid/run', (req, res) => {
  const project = ALL_PROJECTS.find(p => p.id === req.params.id);
  if (!project) return res.status(404).json({ error: 'not_found' });
  const data = loadMeetings();
  const pid = req.params.id;
  const meeting = (data[pid]?.meetings || []).find(m => m.id === req.params.mid);
  if (!meeting) return res.status(404).json({ error: 'meeting_not_found' });

  // Build combined brief from each agent's SKILL.md + SOUL.md
  const agentSections = meeting.agentIds.map(agentId => {
    const tpl = agentTemplates.find(t => t.id === agentId);
    if (!tpl) return '';
    const skillDir = path.join(CLAUDE_SKILLS_DIR, agentId);
    let skillContent = tpl.skillContent;
    let soulContent = tpl.soulContent;
    // Use installed versions if available
    try {
      if (existsSync(path.join(skillDir, 'SKILL.md'))) skillContent = readFileSync(path.join(skillDir, 'SKILL.md'), 'utf8');
      if (existsSync(path.join(skillDir, 'SOUL.md'))) soulContent = readFileSync(path.join(skillDir, 'SOUL.md'), 'utf8');
    } catch { /* use template content */ }
    return `## ${tpl.emoji} ${tpl.name}\n\n### Identity\n${soulContent}\n\n### Operating Instructions\n${skillContent}`;
  }).filter(Boolean).join('\n\n---\n\n');

  const dateStr = new Date().toISOString().slice(0, 10);
  const briefContent = [
    `# Meeting Brief — ${meeting.name}`,
    `Generated: ${new Date().toISOString()}`,
    `Project: ${project.name}`,
    '',
    '## Instructions',
    'This is a collaborative work session. Read each participant\'s identity and instructions below.',
    'Work through each participant\'s domain in sequence.',
    `Save your outputs as dated files in this directory (e.g., research-${dateStr}.md, blog-${dateStr}.md).`,
    '',
    '## Participants',
    meeting.agentIds.map(id => {
      const tpl = agentTemplates.find(t => t.id === id);
      return tpl ? `- ${tpl.emoji} **${tpl.name}** — ${tpl.description}` : `- ${id}`;
    }).join('\n'),
    '',
    '---',
    '',
    agentSections,
  ].join('\n');

  const briefPath = path.join(project.dir, 'MEETING_BRIEF.md');
  try {
    writeFileSync(briefPath, briefContent);
  } catch (e) {
    return res.status(500).json({ error: 'write_error', message: e.message });
  }

  const agenda = (req.body?.agenda || meeting.agenda || '').trim() || null;
  const run = { id: `run-${Date.now()}`, runAt: new Date().toISOString(), agents: meeting.agentIds, status: 'running', jobId: null, outputFile: null };
  if (!data[pid]) data[pid] = { meetings: [] };
  const meetingIdx = data[pid].meetings.findIndex(m => m.id === req.params.mid);
  if (meetingIdx >= 0) {
    if (!data[pid].meetings[meetingIdx].runs) data[pid].meetings[meetingIdx].runs = [];
    data[pid].meetings[meetingIdx].runs.unshift(run);
  }

  // No API key for any participant: fall back to a Claude Code terminal that starts the meeting by itself.
  const canRunInServer = meeting.agentIds.some(id => selectProvider(id));
  if (!canRunInServer) {
    run.status = 'terminal';
    saveMeetings(data);
    openClaudeTerminal(project.dir, `Read MEETING_BRIEF.md and run this meeting autonomously. Play every participant in turn, let them discuss and disagree, then write the minutes with decisions and action items to MEETING_MINUTES_${dateStr}.md. Do not ask me anything.`);
    return res.json({ ok: true, briefPath, mode: 'terminal' });
  }

  // Server-run discussion: every participant speaks through its own model, streamed as a job.
  const jobId = `job-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const job = {
    id: jobId, projectId: pid, agentId: 'meeting', task: `Meeting: ${meeting.name}`,
    state: 'running', events: [], sseClients: new Set(),
    provider: 'mixed', model: 'per-agent', tier: 'meeting', useTools: false,
    startedAt: new Date().toISOString(), finishedAt: null,
  };
  agentJobs[jobId] = job;
  run.jobId = jobId;
  saveMeetings(data);

  (async () => {
    try {
      const fname = await runMeetingJob(job, project, { ...meeting, agenda });
      if (job.state !== 'cancelled') {
        job.state = 'done'; job.finishedAt = new Date().toISOString(); job.outputFile = fname;
        pushJobEvent(job, { type: 'done', outputFile: fname });
      }
      updateMeetingRun(pid, meeting.id, run.id, { status: job.state === 'cancelled' ? 'cancelled' : 'done', outputFile: fname });
      // Minutes → proposed tasks → owner approval on Telegram → dispatch.
      if (fname && job.state !== 'cancelled') {
        try {
          const batch = await meetingTasks.createBatchFromMinutes(project, meeting, fname);
          if (batch) updateMeetingRun(pid, meeting.id, run.id, { batchId: batch.id, taskCount: batch.taskIds.length });
        } catch (e) { console.error('[Meeting] task creation failed:', e.message); }
      }
    } catch (e) {
      job.state = 'error'; job.finishedAt = new Date().toISOString();
      pushJobEvent(job, { type: 'error', message: e.message });
      updateMeetingRun(pid, meeting.id, run.id, { status: 'error', error: e.message });
      console.error('[Meeting] run failed:', e.message);
    }
  })();

  res.json({ ok: true, briefPath, mode: 'autonomous', jobId });
});

function updateMeetingRun(projectId, meetingId, runId, patch) {
  const data = loadMeetings();
  const meeting = (data[projectId]?.meetings || []).find(m => m.id === meetingId);
  const run = meeting?.runs?.find(r => r.id === runId);
  if (!run) return;
  Object.assign(run, patch);
  saveMeetings(data);
}

// ── Autonomous meeting discussion ─────────────────────────────

// One request, one text reply, on whichever provider the agent's tier routes to.
async function chatOnce(route, system, userText, maxTokens = 2000, opts = {}) {
  const cfg = loadStreamlineConfig();
  if (route.provider === 'codex') return codexCliOnce(system, userText, { ...opts, tier: route.tier });
  if (route.provider === 'grok') return grokCliOnce(system, userText, opts);
  if (route.provider === 'anthropic') {
    return anthropicChat(route.model, system, userText, maxTokens, opts);
  }
  const { default: OpenAI } = require('openai');
  const baseURL = route.provider === 'google'
    ? 'https://generativelanguage.googleapis.com/v1beta/openai/'
    : 'https://api.groq.com/openai/v1';
  const apiKey = route.provider === 'google' ? cfg.googleApiKey : cfg.groqApiKey;
  const client = new OpenAI({ apiKey, baseURL });
  const resp = await client.chat.completions.create({
    model: route.model, max_tokens: maxTokens,
    messages: [{ role: 'system', content: system }, { role: 'user', content: userText }],
  });
  return (resp.choices[0]?.message?.content || '').trim();
}

function loadAgentPersona(agentId) {
  const tpl = agentTemplates.find(t => t.id === agentId);
  if (!tpl) return null;
  const skillDir = path.join(CLAUDE_SKILLS_DIR, agentId);
  let skill = tpl.skillContent, soul = tpl.soulContent;
  try {
    if (existsSync(path.join(skillDir, 'SKILL.md'))) skill = readFileSync(path.join(skillDir, 'SKILL.md'), 'utf8');
    if (existsSync(path.join(skillDir, 'SOUL.md')))  soul  = readFileSync(path.join(skillDir, 'SOUL.md'),  'utf8');
  } catch { /* template content */ }
  return { tpl, skill, soul };
}

const MEETING_ROUNDS = 2;

// Round-robin discussion: opening statements, then discussion rounds, then minutes written by the chair.
// Returns the minutes filename written into the project directory.
async function runMeetingJob(job, project, meeting) {
  const participants = [];
  for (const agentId of meeting.agentIds) {
    const persona = loadAgentPersona(agentId);
    const route = selectProvider(agentId);
    if (!persona || !route) {
      pushJobEvent(job, { type: 'text', speaker: 'Meeting Room', emoji: '🗓️', content: `⚠ ${agentId} skipped — no persona installed or no API key for its model tier.` });
      continue;
    }
    participants.push({ agentId, name: persona.tpl.name, emoji: persona.tpl.emoji, route, persona });
  }
  if (participants.length === 0) throw new Error('No participant could be routed to a model. Add an API key in the Live tab.');

  const dateStr = new Date().toISOString().slice(0, 10);
  const roster = participants.map(p => `- ${p.emoji} ${p.name} — ${p.persona.tpl.description}`).join('\n');
  const agenda = meeting.agenda
    || `Review the current state of ${project.name}, surface the biggest problems and opportunities in each participant's domain, agree on decisions, and assign concrete next actions.`;

  const transcript = [];
  const transcriptText = () => transcript.length
    ? transcript.map(t => `### ${t.emoji} ${t.name}\n${t.text}`).join('\n\n')
    : '(nobody has spoken yet)';

  const meetingContext = [
    `# Meeting: ${meeting.name}`,
    `Date: ${dateStr}`,
    `Project: ${project.name}`,
    project.description ? `Project description: ${project.description}` : null,
    `Project directory: ${project.dir}`,
    '',
    '## Agenda',
    agenda,
    '',
    '## Participants',
    roster,
  ].filter(l => l !== null).join('\n');

  const speak = async (p, instruction, maxTokens) => {
    if (job.state === 'cancelled') return null;
    const memory = getMemoryContext(p.agentId, project.id);
    const system = [
      p.persona.soul, '---', p.persona.skill, '---',
      `You are ${p.name}, attending a team meeting for the project "${project.name}" with the colleagues listed in the brief.`,
      'Speak in first person as yourself. Address colleagues by name when you respond to them.',
      'Be concrete and specific to this project. No filler, no restating the agenda, no headings, no sign-off.',
      'Keep your turn to 120-220 words.',
      memory ? `---\n\n${memory}` : null,
    ].filter(Boolean).join('\n\n');
    const user = `${meetingContext}\n\n## Transcript so far\n${transcriptText()}\n\n## Your turn\n${instruction}`;
    const text = await chatOnce(p.route, system, user, maxTokens, { cwd: project.dir, onProc: proc => { job._proc = proc; } });
    job._proc = null;
    if (job.state === 'cancelled' || !text) return null;
    transcript.push({ name: p.name, emoji: p.emoji, agentId: p.agentId, text });
    job.agentId = p.agentId; // attribute the activity-log line to the speaker
    pushJobEvent(job, { type: 'text', speaker: p.name, emoji: p.emoji, agentId: p.agentId, content: text });
    job.agentId = 'meeting';
    return text;
  };

  pushJobEvent(job, { type: 'text', speaker: 'Meeting Room', emoji: '🗓️', content: `"${meeting.name}" is starting with ${participants.length} participant${participants.length > 1 ? 's' : ''}.\n\nAgenda: ${agenda}` });

  for (const p of participants) {
    await speak(p, `Give your opening take on the agenda from your area of expertise: what is the single most important thing you see for ${project.name} right now, and what do you propose to do about it? If colleagues have already spoken, react to them briefly.`, 1200);
  }
  for (let round = 2; round <= MEETING_ROUNDS; round++) {
    for (const p of participants) {
      await speak(p, `Discussion round ${round}. Respond to what your colleagues said: agree, push back, or refine. Then state one concrete action you commit to (what, the deliverable or file, and by when).`, 1200);
    }
  }
  if (job.state === 'cancelled') return null;

  const chair = participants.find(p => p.agentId === 'ceo')
    || participants.find(p => p.agentId === 'product-manager')
    || participants[0];
  const minutes = await chatOnce(
    chair.route,
    `You are ${chair.name}, chairing this meeting. Write the official minutes in Markdown. Be specific and only record actions participants actually committed to.`,
    `${meetingContext}\n\n## Full transcript\n${transcriptText()}\n\n## Task\nWrite the minutes with exactly these sections:\n## Summary\n3-5 sentences.\n## Decisions\nBullet list.\n## Action Items\nA Markdown table with columns Owner | Action | Deliverable | Due.\n## Open Questions\nBullet list, or "None".`,
    3000,
    { cwd: project.dir, onProc: proc => { job._proc = proc; } },
  );
  job._proc = null;
  if (job.state === 'cancelled') return null;

  const slug = meeting.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'meeting';
  // Time suffix so a second run on the same day never overwrites the first minutes.
  const hhmm = new Date().toTimeString().slice(0, 5).replace(':', '');
  const fname = `MEETING_${slug}_${dateStr}_${hhmm}.md`;
  const fileContent = [
    `# ${meeting.name} — ${dateStr}`, '',
    `Project: ${project.name}`,
    `Participants: ${participants.map(p => `${p.emoji} ${p.name}`).join(', ')}`, '',
    minutes, '', '---', '', '## Transcript', '', transcriptText(), '',
  ].join('\n');
  writeFileSync(path.join(project.dir, fname), fileContent);

  pushJobEvent(job, { type: 'text', speaker: chair.name, emoji: chair.emoji, agentId: chair.agentId, content: `📝 Minutes\n\n${minutes}` });
  pushJobEvent(job, { type: 'tool_use', name: 'write_file', input: { filename: fname } });

  for (const p of participants) {
    const own = transcript.filter(t => t.agentId === p.agentId).map(t => t.text).join('\n\n');
    try { recordMemorySession(p.agentId, project.id, project.dir, `Meeting: ${meeting.name}`, own, [fname]); } catch { /* memory is best-effort */ }
  }
  return fname;
}

// ── Agent Library Routes ──────────────────────────────────────

// Agent assignment persistence helpers
const AGENT_ASSIGNMENTS_FILE = path.join(DATA_DIR, 'agent-assignments.json');
function loadAgentAssignments() {
  try {
    if (!existsSync(AGENT_ASSIGNMENTS_FILE)) return {};
    return JSON.parse(readFileSync(AGENT_ASSIGNMENTS_FILE, 'utf8'));
  } catch(e) { return {}; }
}
function saveAgentAssignments(data) {
  writeFileSync(AGENT_ASSIGNMENTS_FILE, JSON.stringify(data, null, 2));
}

// GET /api/agents/templates — metadata only (no skill content), includes assignedProjects
app.get('/api/agents/templates', (req, res) => {
  const assignments = loadAgentAssignments();
  res.json(agentTemplates.map(({ skillContent, soulContent, ...meta }) => ({
    ...meta,
    assignedProjects: assignments[meta.id] || [],
  })));
});

// GET /api/agents/assignments — all agent-project assignments
app.get('/api/agents/assignments', (req, res) => {
  res.json(loadAgentAssignments());
});

// PUT /api/agents/:agentId/assignments — update which projects an agent is assigned to
app.put('/api/agents/:agentId/assignments', (req, res) => {
  const { agentId } = req.params;
  const { projectIds } = req.body;
  if (!Array.isArray(projectIds)) return res.status(400).json({ error: 'projectIds must be an array' });
  const assignments = loadAgentAssignments();
  if (projectIds.length === 0) {
    delete assignments[agentId];
  } else {
    assignments[agentId] = projectIds;
  }
  saveAgentAssignments(assignments);
  res.json({ ok: true, agentId, projectIds });
});

// GET /api/projects/:projectId/agents — agents assigned to a specific project
app.get('/api/projects/:projectId/agents', (req, res) => {
  const { projectId } = req.params;
  const assignments = loadAgentAssignments();
  const assignedAgentIds = Object.entries(assignments)
    .filter(([, projects]) => projects.includes(projectId))
    .map(([agentId]) => agentId);
  const agents = agentTemplates
    .filter(t => assignedAgentIds.includes(t.id))
    .map(({ skillContent, soulContent, ...meta }) => meta);
  res.json(agents);
});

// Agents are installed as skills for every assistant present on this machine, so they can be
// used by name in Claude Code, in Codex and in Grok.
function skillHomes() {
  const homes = [];
  if (defaultCli() === 'claude' || existsSync(path.join(os.homedir(), '.claude'))) homes.push({ cli: 'claude', dir: CLAUDE_SKILLS_DIR });
  if (defaultCli() === 'codex' || existsSync(path.join(os.homedir(), '.codex'))) homes.push({ cli: 'codex', dir: CODEX_SKILLS_DIR });
  if (defaultCli() === 'grok' || existsSync(path.join(os.homedir(), '.grok'))) homes.push({ cli: 'grok', dir: GROK_SKILLS_DIR });
  return homes;
}

// Codex and Grok read a name and description header to list a skill; the persona goes in the same file.
function codexSkillFile(tpl) {
  return `---\nname: ${JSON.stringify(tpl.id)}\ndescription: ${JSON.stringify(String(tpl.description || tpl.name).replace(/\s+/g, ' '))}\n---\n\n${tpl.skillContent}\n\n---\n\n${tpl.soulContent}\n`;
}

function installedSkillIds() {
  const ids = new Set();
  for (const home of skillHomes()) {
    try {
      if (!existsSync(home.dir)) continue;
      readdirSync(home.dir, { withFileTypes: true })
        .filter(d => d.isDirectory() && !d.name.startsWith('.') && existsSync(path.join(home.dir, d.name, 'SKILL.md')))
        .forEach(d => ids.add(d.name));
    } catch { /* unreadable home: skip */ }
  }
  return [...ids];
}

// GET /api/agents/installed — skills found for Claude Code, Codex and Grok
app.get('/api/agents/installed', (req, res) => {
  res.json({ installed: installedSkillIds() });
});

// The files the dashboard writes for one agent and one assistant
function skillFiles(tpl, cli) {
  return { 'SKILL.md': cli === 'claude' ? tpl.skillContent : codexSkillFile(tpl), 'SOUL.md': tpl.soulContent };
}

const sameText = (a, b) => String(a).replace(/\r\n/g, '\n') === String(b).replace(/\r\n/g, '\n');

// Files in a skill folder that differ from what the dashboard would write there: the user's
// own skill with the same name, or an agent they edited. These are never replaced or deleted
// without asking.
function foreignSkillFiles(tpl, home) {
  const dir = path.join(home.dir, tpl.id);
  return Object.entries(skillFiles(tpl, home.cli))
    .map(([name, content]) => ({ file: path.join(dir, name), content }))
    .filter(({ file, content }) => {
      try { return existsSync(file) && !sameText(readFileSync(file, 'utf8'), content); } catch { return true; }
    })
    .map(({ file }) => file);
}

// POST /api/agents/install — write the skill for each assistant.
// A skill of the same name that is not the dashboard's own is kept unless { replace: true } is
// sent, and then it is copied to a .backup file beside it first.
app.post('/api/agents/install', (req, res) => {
  const { id, replace } = req.body;
  const tpl = agentTemplates.find(t => t.id === id);
  if (!tpl) return res.status(404).json({ error: 'template_not_found' });
  try {
    const homes = skillHomes();
    const foreign = homes.flatMap(home => foreignSkillFiles(tpl, home));
    if (foreign.length && replace !== true) {
      return res.status(409).json({
        error: 'skill_exists',
        message: `You already have a different "${id}" skill in ${path.dirname(foreign[0])}.`,
        files: foreign,
      });
    }
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
    for (const file of foreign) writeFileSync(`${file}.backup-${stamp}`, readFileSync(file));
    for (const home of homes) {
      const dir = path.join(home.dir, id);
      mkdirSync(dir, { recursive: true });
      for (const [name, content] of Object.entries(skillFiles(tpl, home.cli))) writeFileSync(path.join(dir, name), content);
    }
    res.json({
      ok: true,
      dir: path.join(homes[0].dir, id),
      slashCommand: tpl.slashCommand,
      installedFor: homes.map(h => CLI_NAMES[h.cli]),
      // How to call the agent in the default assistant: /name in Claude Code and Grok, $name in Codex
      invoke: defaultCli() === 'codex' ? '$' + id : tpl.slashCommand,
    });
  } catch (e) {
    res.status(500).json({ error: 'fs_error', message: e.message });
  }
});

// DELETE /api/agents/uninstall/:id — remove the skill from each assistant
app.delete('/api/agents/uninstall/:id', (req, res) => {
  if (!agentTemplates.some(t => t.id === req.params.id) && !/^[\w-]+$/.test(req.params.id)) return res.status(400).json({ error: 'bad_id' });
  const homes = skillHomes().filter(h => existsSync(path.join(h.dir, req.params.id)));
  const dirs = homes.map(h => path.join(h.dir, req.params.id));
  if (dirs.length === 0) return res.status(404).json({ error: 'not_installed' });
  // Deleting is final, so a folder is removed without asking only when it holds exactly what
  // the dashboard installed. Anything else needs ?force=1, which the page sends after asking.
  const tpl = agentTemplates.find(t => t.id === req.params.id);
  // "Changed" also covers extra files in the folder, such as the backup of a replaced skill.
  const holdsOnlyOurs = h => {
    try { return readdirSync(path.join(h.dir, tpl.id)).every(name => name in skillFiles(tpl, h.cli)); } catch { return false; }
  };
  const changed = tpl ? homes.filter(h => foreignSkillFiles(tpl, h).length > 0 || !holdsOnlyOurs(h)).map(h => path.join(h.dir, tpl.id)) : dirs;
  if (changed.length && req.query.force !== '1') {
    return res.status(409).json({
      error: 'skill_changed',
      message: `The "${req.params.id}" skill in ${changed[0]} was changed, or was not installed by the dashboard.`,
      dirs: changed,
    });
  }
  try {
    dirs.forEach(dir => rmSync(dir, { recursive: true, force: true }));
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: 'fs_error', message: e.message });
  }
});

// POST /api/agents/launch/:id — open the default assistant in the skill's folder
app.post('/api/agents/launch/:id', (req, res) => {
  if (!/^[\w-]+$/.test(req.params.id)) return res.status(400).json({ error: 'bad_id' });
  const own = path.join({ claude: CLAUDE_SKILLS_DIR, codex: CODEX_SKILLS_DIR, grok: GROK_SKILLS_DIR }[defaultCli()], req.params.id);
  const dir = existsSync(own) ? own : skillHomes().map(h => path.join(h.dir, req.params.id)).find(d => existsSync(d));
  if (!dir) return res.status(404).json({ error: 'not_installed' });
  openClaudeTerminal(dir);
  res.json({ ok: true });
});

// ─── Autonomous Agent Runner ──────────────────────────────────────────────────

function pushJobEvent(job, event) {
  job.events.push(event);
  const data = `data: ${JSON.stringify(event)}\n\n`;
  for (const client of job.sseClients) {
    try { client.write(data); } catch { /* ignore disconnected clients */ }
  }

  // Also push to project activity log
  if (job.projectId) {
    const now = new Date();
    const ts = now.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const tpl = agentTemplates.find(t => t.id === job.agentId);
    const agentName = tpl?.name || job.agentId;
    const agentEmoji = tpl?.emoji || '>';

    let type = 'text';
    let content = '';
    if (event.type === 'text') { type = 'text'; content = (event.content || '').slice(0, 200); }
    else if (event.type === 'tool_use') { type = 'tool'; content = `${event.name}(${event.input ? JSON.stringify(event.input).slice(0, 120) : ''})`; }
    else if (event.type === 'tool_result') { type = 'result'; content = JSON.stringify(event.result || {}).slice(0, 150); }
    else if (event.type === 'done') { type = 'success'; content = `Task complete${event.outputFile ? ` → ${event.outputFile}` : ''}`; }
    else if (event.type === 'error') { type = 'error'; content = event.message || 'Unknown error'; }
    else if (event.type === 'cancelled') { type = 'info'; content = 'Job cancelled'; }
    else return; // skip unknown event types for activity log

    pushActivityLog(job.projectId, { timestamp: ts, type, agent: agentName, agentEmoji, content });
  }
}

// Image models, verified live against the Models API. Use the GA ids, not the
// `-preview` aliases — preview aliases get retired without notice.
const IMAGE_MODELS = {
  draft:    'gemini-3.1-flash-lite-image', // Nano Banana 2 Lite — bulk/throwaway
  standard: 'gemini-3.1-flash-image',      // Nano Banana 2 — default
  pro:      'gemini-3-pro-image',          // Nano Banana Pro — hero shots, product photography
};

async function generateImageWithGemini(prompt, filename, projectDir, quality = 'standard') {
  const cfg = loadStreamlineConfig();
  if (!cfg.googleApiKey) return { error: 'GOOGLE_API_KEY not configured in dashboard settings' };
  const model = IMAGE_MODELS[quality] || IMAGE_MODELS.standard;

  const safeFilename = filename.replace(/[^a-z0-9_\-]/gi, '_').toLowerCase();
  const outputDir = path.join(projectDir, 'ai-images');
  mkdirSync(outputDir, { recursive: true });

  let resp;
  try {
    resp = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${cfg.googleApiKey}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          generationConfig: { responseModalities: ['TEXT', 'IMAGE'] },
        }),
      }
    );
  } catch (e) { return { error: `Network error: ${e.message}` }; }

  if (!resp.ok) {
    const err = await resp.json().catch(() => ({}));
    return { error: err.error?.message || `Gemini API error ${resp.status}` };
  }

  const data = await resp.json();
  const parts = data.candidates?.[0]?.content?.parts || [];
  const imagePart = parts.find(p => p.inlineData?.mimeType?.startsWith('image/'));
  if (!imagePart) return { error: 'No image in Gemini response — try a more descriptive prompt' };

  const ext = (imagePart.inlineData.mimeType.split('/')[1] || 'png').split('+')[0];
  const outputFilename = `${safeFilename}.${ext}`;
  const outputPath = path.join(outputDir, outputFilename);
  writeFileSync(outputPath, Buffer.from(imagePart.inlineData.data, 'base64'));

  // Auto-send to Telegram owner
  const projectName = path.basename(projectDir);
  sendImageToOwner(outputPath, `🖼 *${projectName}* — ${outputFilename}\n_${prompt.slice(0, 150)}_`);

  return {
    ok: true,
    filename: outputFilename,
    model,
    path: `ai-images/${outputFilename}`,
    message: `Image saved to ai-images/${outputFilename}`,
  };
}

const SOCIAL_POST_SCHEMA = {
  platform: { type: 'string', enum: ['twitter', 'instagram', 'linkedin', 'facebook', 'tiktok'], description: 'Target social media platform' },
  content: { type: 'string', description: 'Post text/caption (without hashtags)' },
  hashtags: { type: 'array', items: { type: 'string' }, description: 'Hashtags without # prefix, e.g. ["cats", "cute"]' },
  imagePrompt: { type: 'string', description: 'Description of the image needed for this post (Instagram/visual platforms)' },
  scheduledFor: { type: 'string', description: 'ISO 8601 datetime to auto-publish (optional — omit to leave as draft)' },
};

const ANTHROPIC_TOOLS = [
  { name: 'write_file', description: 'Write content to a file in the project directory. Use this to save all outputs.',
    input_schema: { type: 'object', properties: { filename: { type: 'string', description: 'Filename (no path, just name like "output.md")' }, content: { type: 'string', description: 'File content' } }, required: ['filename', 'content'] } },
  { name: 'read_file', description: 'Read a file from the project directory.',
    input_schema: { type: 'object', properties: { filename: { type: 'string' } }, required: ['filename'] } },
  { name: 'list_files', description: 'List all files in the project directory.',
    input_schema: { type: 'object', properties: {} } },
  { name: 'queue_social_post', description: 'Queue a social media post for review and publishing. Use this to submit posts to the social queue instead of just writing them to a file.',
    input_schema: { type: 'object', properties: SOCIAL_POST_SCHEMA, required: ['platform', 'content'] } },
  { name: 'generate_image', description: 'Generate an image using Gemini AI and save it to the project ai-images/ folder. Use this whenever an image needs to be created.',
    input_schema: { type: 'object', properties: {
      prompt: { type: 'string', description: 'Detailed image description — include style, mood, lighting, colors, composition' },
      filename: { type: 'string', description: 'Output filename without extension, kebab-case (e.g. "hero-banner", "product-screenshot")' },
      quality: { type: 'string', enum: ['draft', 'standard', 'pro'], description: 'pro for hero images and product photography, standard (default) for most work, draft for bulk or throwaway thumbnails' },
    }, required: ['prompt', 'filename'] } },
];

const OPENAI_TOOLS = [
  { type: 'function', function: { name: 'write_file', description: 'Write content to a file in the project directory.',
    parameters: { type: 'object', properties: { filename: { type: 'string' }, content: { type: 'string' } }, required: ['filename', 'content'] } } },
  { type: 'function', function: { name: 'read_file', description: 'Read a file from the project directory.',
    parameters: { type: 'object', properties: { filename: { type: 'string' } }, required: ['filename'] } } },
  { type: 'function', function: { name: 'list_files', description: 'List all files in the project directory.',
    parameters: { type: 'object', properties: {} } } },
  { type: 'function', function: { name: 'queue_social_post', description: 'Queue a social media post for review and publishing.',
    parameters: { type: 'object', properties: SOCIAL_POST_SCHEMA, required: ['platform', 'content'] } } },
  { type: 'function', function: { name: 'generate_image', description: 'Generate an image using Gemini AI and save it to the project ai-images/ folder.',
    parameters: { type: 'object', properties: {
      prompt: { type: 'string', description: 'Detailed image description — include style, mood, lighting, colors, composition' },
      filename: { type: 'string', description: 'Output filename without extension, kebab-case (e.g. "hero-banner", "product-screenshot")' },
      quality: { type: 'string', enum: ['draft', 'standard', 'pro'], description: 'pro for hero images and product photography, standard (default) for most work, draft for bulk or throwaway thumbnails' },
    }, required: ['prompt', 'filename'] } } },
];

// Agents that rely on server-side tools (generate_image, queue_social_post).
// These stay on the direct API loop — the CLI subprocess can't call back into the server.
const SUBPROCESS_EXCLUDED_AGENTS = new Set([
  'image-generator', 'image-prompt-engineer',
  'social-media-manager', 'ad-copy-writer', 'email-campaign-writer',
]);

async function executeTool(name, input, projectDir, jobCtx = {}) {
  try {
    if (name === 'write_file') {
      const target = path.resolve(projectDir, input.filename);
      if (!target.startsWith(path.resolve(projectDir))) return { error: 'path_traversal' };
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, input.content, 'utf8');
      return { ok: true, bytesWritten: input.content.length };
    }
    if (name === 'read_file') {
      const target = path.resolve(projectDir, input.filename);
      if (!target.startsWith(path.resolve(projectDir))) return { error: 'path_traversal' };
      if (!existsSync(target)) return { error: 'file_not_found' };
      return { ok: true, content: readFileSync(target, 'utf8') };
    }
    if (name === 'list_files') {
      const files = readdirSync(projectDir, { withFileTypes: true }).filter(e => e.isFile()).map(e => e.name);
      return { ok: true, files };
    }
    if (name === 'queue_social_post') {
      const { platform, content, hashtags, imagePrompt, scheduledFor } = input;
      const project = ALL_PROJECTS.find(p => p.id === jobCtx.projectId);
      const post = {
        id: `post-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        projectId: jobCtx.projectId || 'unknown',
        projectName: project?.name || jobCtx.projectId || 'Unknown',
        projectEmoji: project?.emoji || '📁',
        platform,
        content: content || '',
        hashtags: hashtags || [],
        imagePrompt: imagePrompt || null,
        imageUrl: null,
        scheduledFor: scheduledFor || null,
        status: scheduledFor ? 'scheduled' : 'draft',
        createdBy: jobCtx.agentId || 'agent',
        createdAt: new Date().toISOString(),
        postedAt: null,
        postUrl: null,
        platformPostId: null,
        error: null,
      };
      addToSocialQueue(post);
      return { ok: true, postId: post.id, status: post.status, message: `Post queued for ${platform} — review it in the Social Queue tab.` };
    }
    if (name === 'generate_image') {
      const result = await generateImageWithGemini(input.prompt, input.filename, projectDir, input.quality);
      return result;
    }
    return { error: 'unknown_tool' };
  } catch (e) { return { error: e.message }; }
}

function selectProvider(agentId) {
  const tpl = agentTemplates.find(t => t.id === agentId);
  const tier = tpl?.modelTier || 'medium';
  const cfg = loadStreamlineConfig();

  const anthropicOk = anthropicAvailable();

  // Codex or Grok as the default assistant takes the place of Claude Code. Agents that need the
  // dashboard's own tools (posting, image generation) still go through an API key.
  const cli = defaultCli();
  const useOtherCli = cli !== 'claude' && anthropicMode() === 'cli' && !SUBPROCESS_EXCLUDED_AGENTS.has(agentId);
  const cliRoute = cli === 'grok' ? grokRoute : codexRoute;

  if (tier === 'light') {
    if (cfg.googleApiKey)    return { provider: 'google',    model: 'models/gemini-3.7-flash',  useTools: false, tier };
    if (cfg.groqApiKey)      return { provider: 'groq',      model: 'openai/gpt-oss-120b',      useTools: false, tier };
    if (useOtherCli)         return cliRoute(tier);
    if (anthropicOk)         return { provider: 'anthropic', model: claudeModel(tier), useTools: false, tier };
  }
  if (tier === 'medium') {
    if (cfg.googleApiKey)    return { provider: 'google',    model: 'models/gemini-3.7-flash',  useTools: true, tier };
    if (useOtherCli)         return cliRoute(tier);
    if (anthropicOk)         return { provider: 'anthropic', model: claudeModel(tier), useTools: true, tier };
  }
  if (tier === 'heavy') {
    // Agents where a missed defect costs real time get the "review" model; the rest of the heavy tier gets the "heavy" one.
    const OPUS_AGENTS = new Set(['bug-detective', 'code-reviewer']);
    const model = claudeModel(OPUS_AGENTS.has(agentId) ? 'review' : 'heavy');
    if (useOtherCli)         return cliRoute(tier);
    if (anthropicOk)         return { provider: 'anthropic', model, useTools: true, tier };
  }
  return null;
}

async function runAnthropicJob(job, project, systemPrompt) {
  const { default: Anthropic } = require('@anthropic-ai/sdk');
  const client = new Anthropic({ apiKey: loadStreamlineConfig().anthropicApiKey });
  const system = job.useTools
    ? systemPrompt + '\n\nComplete the task fully and autonomously. Use write_file to save all outputs. For social media posts, use queue_social_post. For images, use generate_image — it calls Gemini AI and saves the file to ai-images/ in the project. Pass quality: "pro" for hero images and product photography, "draft" for bulk thumbnails. Do not ask clarifying questions.'
    : systemPrompt + '\n\nComplete the task fully in your response. Write all output inline — the server will automatically save your response as a file.';
  const messages = [{ role: 'user', content: job.task }];
  const jobCtx = { projectId: job.projectId, agentId: job.agentId };

  while (true) {
    if (job.state === 'cancelled') break;
    const resp = await client.messages.create({
      model: job.model, max_tokens: 16000, system,
      tools: job.useTools ? ANTHROPIC_TOOLS : undefined,
      messages,
    });

    const toolUseBlocks = [];
    for (const block of resp.content) {
      if (block.type === 'text' && block.text) {
        pushJobEvent(job, { type: 'text', content: block.text });
      } else if (block.type === 'tool_use') {
        toolUseBlocks.push(block);
        pushJobEvent(job, { type: 'tool_use', name: block.name, input: block.input });
      }
    }

    if (resp.stop_reason === 'end_turn') {
      if (!job.useTools) {
        const textOutput = resp.content.filter(b => b.type === 'text').map(b => b.text).join('\n');
        const fname = `${job.agentId}-${new Date().toISOString().slice(0, 10)}.md`;
        await executeTool('write_file', { filename: fname, content: textOutput }, project.dir, jobCtx);
        job.outputFile = fname;
        pushJobEvent(job, { type: 'tool_use', name: 'write_file', input: { filename: fname } });
      }
      break;
    }

    if (toolUseBlocks.length > 0) {
      messages.push({ role: 'assistant', content: resp.content });
      const results = [];
      for (const b of toolUseBlocks) {
        const r = await executeTool(b.name, b.input, project.dir, jobCtx);
        if (b.name === 'write_file' && r.ok) job.outputFile = b.input.filename;
        if (b.name === 'queue_social_post' && r.ok) pushJobEvent(job, { type: 'text', content: `📱 Queued ${b.input.platform} post for review.` });
        if (b.name === 'generate_image' && r.ok) pushJobEvent(job, { type: 'text', content: `🖼️ Generated image: ${r.filename}` });
        pushJobEvent(job, { type: 'tool_result', name: b.name, result: r });
        results.push({ type: 'tool_result', tool_use_id: b.id, content: JSON.stringify(r) });
      }
      messages.push({ role: 'user', content: results });
    }
  }
}

async function runOpenAICompatibleJob(job, project, systemPrompt) {
  const { default: OpenAI } = require('openai');
  const cfg = loadStreamlineConfig();
  const baseURL = job.provider === 'google'
    ? 'https://generativelanguage.googleapis.com/v1beta/openai/'
    : 'https://api.groq.com/openai/v1';
  const apiKey = job.provider === 'google' ? cfg.googleApiKey : cfg.groqApiKey;

  const client = new OpenAI({ apiKey, baseURL });
  const system = job.useTools
    ? systemPrompt + '\n\nComplete the task fully and autonomously. Use write_file to save all outputs. For social media posts, use queue_social_post. For images, use generate_image — it calls Gemini AI and saves the file to ai-images/ in the project. Pass quality: "pro" for hero images and product photography, "draft" for bulk thumbnails. Do not ask clarifying questions.'
    : systemPrompt + '\n\nComplete the task fully in your response. Write all output inline — the server will automatically save your response as a file.';
  const jobCtx = { projectId: job.projectId, agentId: job.agentId };

  const messages = [
    { role: 'system', content: system },
    { role: 'user', content: job.task },
  ];

  while (true) {
    if (job.state === 'cancelled') break;
    const resp = await client.chat.completions.create({
      model: job.model,
      max_tokens: 8192,
      messages,
      tools: job.useTools ? OPENAI_TOOLS : undefined,
    });

    const choice = resp.choices[0];
    const msg = choice.message;

    if (msg.content) {
      pushJobEvent(job, { type: 'text', content: msg.content });
    }

    if (choice.finish_reason === 'stop' || choice.finish_reason === 'end_turn') {
      if (!job.useTools && msg.content) {
        const fname = `${job.agentId}-${new Date().toISOString().slice(0, 10)}.md`;
        await executeTool('write_file', { filename: fname, content: msg.content }, project.dir, jobCtx);
        job.outputFile = fname;
        pushJobEvent(job, { type: 'tool_use', name: 'write_file', input: { filename: fname } });
      }
      break;
    }

    if (choice.finish_reason === 'tool_calls' && msg.tool_calls?.length > 0) {
      messages.push({ role: 'assistant', content: msg.content || '', tool_calls: msg.tool_calls });
      for (const tc of msg.tool_calls) {
        let input = {};
        try { input = JSON.parse(tc.function.arguments); } catch { /* ignore */ }
        pushJobEvent(job, { type: 'tool_use', name: tc.function.name, input });
        const r = await executeTool(tc.function.name, input, project.dir, jobCtx);
        if (tc.function.name === 'write_file' && r.ok) job.outputFile = input.filename;
        if (tc.function.name === 'queue_social_post' && r.ok) pushJobEvent(job, { type: 'text', content: `📱 Queued ${input.platform} post for review.` });
        if (tc.function.name === 'generate_image' && r.ok) pushJobEvent(job, { type: 'text', content: `🖼️ Generated image: ${r.filename}` });
        pushJobEvent(job, { type: 'tool_result', name: tc.function.name, result: r });
        messages.push({ role: 'tool', tool_call_id: tc.id, content: JSON.stringify(r) });
      }
    } else {
      break;
    }
  }
}

function detectRecentlyWrittenFiles(dir, sinceMs) {
  const skip = new Set(['CLAUDE.md', 'AGENTS.md', 'package.json', 'package-lock.json', '.env', 'node_modules']);
  const results = [];
  // Check root dir + common output subdirs
  const dirs = [dir];
  try {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory() && !skip.has(entry.name) && !entry.name.startsWith('.')) {
        dirs.push(path.join(dir, entry.name));
      }
    }
  } catch {}
  for (const d of dirs) {
    try {
      for (const entry of readdirSync(d, { withFileTypes: true })) {
        if (!entry.isFile() || skip.has(entry.name)) continue;
        try {
          if (statSync(path.join(d, entry.name)).mtimeMs >= sinceMs) {
            // Store relative path from project root
            const rel = path.relative(dir, path.join(d, entry.name));
            results.push(rel);
          }
        } catch {}
      }
    } catch {}
  }
  return results;
}

async function runClaudeSubprocessJob(job, tpl, project) {
  // Load installed SKILL/SOUL or fall back to template
  const skillDir = path.join(CLAUDE_SKILLS_DIR, job.agentId);
  let skill = tpl.skillContent, soul = tpl.soulContent;
  try {
    if (existsSync(path.join(skillDir, 'SKILL.md'))) skill = readFileSync(path.join(skillDir, 'SKILL.md'), 'utf8');
    if (existsSync(path.join(skillDir, 'SOUL.md')))  soul  = readFileSync(path.join(skillDir, 'SOUL.md'),  'utf8');
  } catch { /* use template content */ }

  const memoryContext = getMemoryContext(job.agentId, job.projectId);
  const context = memoryContext
    ? `${soul}\n\n---\n\n${skill}\n\n---\n\nProject: ${project.name}\nProject Directory: ${project.dir}\n\n---\n\n${memoryContext}`
    : `${soul}\n\n---\n\n${skill}\n\n---\n\nProject: ${project.name}\nProject Directory: ${project.dir}`;

  const isCodex = job.provider === 'codex';
  const isGrok = job.provider === 'grok';
  const cliName = isCodex ? 'Codex' : isGrok ? 'Grok' : 'Claude';
  const fullAccess = !!loadStreamlineConfig().skipPermissions;
  const prompt = `${context}\n\n---\n\nComplete the task fully and autonomously. Use your built-in file tools to save all outputs as files in the project directory. Do not ask clarifying questions.\n\nTask: ${job.task}`;

  const startTime = Date.now();

  return new Promise((resolve) => {
    // Use stdin piping instead of -p argument to avoid Windows 8191-char command line limit
    // Codex runs sandboxed to the project folder; its tier decides how hard it thinks.
    const proc = spawn(isCodex ? 'codex' : isGrok ? 'grok' : 'claude', isCodex ? [
      'exec', '--skip-git-repo-check', '-s', 'workspace-write', ...codexModelArgs(job.tier), '-',
    ] : isGrok ? [
      // Same rule as Claude Code below. `-p` comes last and takes the prompt from stdin.
      // A single-task Grok run refuses what needs approval, so edits inside the project folder
      // are allowed by a rule (quoted for the shell).
      ...(fullAccess ? ['--always-approve'] : ['--permission-mode', 'acceptEdits', '--allow', '"Edit(./**)"']), '-p',
    ] : [
      '-p', '-',
      // Default: the agent may create and edit files in the project folder, nothing else.
      // "Full access" in Settings lets it also run commands without asking.
      ...(fullAccess ? ['--dangerously-skip-permissions'] : ['--permission-mode', 'acceptEdits']),
      '--model', job.model,
    ], {
      cwd: project.dir,
      env: { ...process.env },
      windowsHide: true,
      shell: true,
    });

    // Pipe the prompt via stdin
    proc.stdin.write(prompt);
    proc.stdin.end();

    job._proc = proc;
    let fullText = '';

    proc.stdout.on('data', (data) => {
      const chunk = data.toString();
      fullText += chunk;
      pushJobEvent(job, { type: 'text', content: chunk });
    });

    proc.stderr.on('data', (data) => {
      // Claude CLI writes UI chrome (spinners, tool names) to stderr — skip it
      // Only surface lines that look like real error messages
      const txt = data.toString();
      if (isGrok) {
        // Grok names a failure as "Error: ..." and a step it was not allowed to take as "permission required: ..."
        const lines = txt.replace(/\x1b\[[0-9;]*m/g, '').split(/\r?\n/).map(l => l.trim()).filter(l => /^(error:|permission required:)/i.test(l));
        for (const line of lines) pushJobEvent(job, { type: 'text', content: line + '\n' });
        return;
      }
      if (isCodex) {
        // Codex logs its progress and retries to stderr; show only its own final ERROR lines, once each
        const errors = txt.replace(/\x1b\[[0-9;]*m/g, '').split(/\r?\n/).filter(l => /^ERROR:/.test(l.trim()));
        for (const line of errors) {
          if (job._lastCliError === line) continue;
          job._lastCliError = line;
          pushJobEvent(job, { type: 'text', content: line.trim() + '\n' });
        }
        return;
      }
      if (txt.trim() && /error:/i.test(txt) && !/^\s*[◆●⎿✓]/.test(txt)) {
        pushJobEvent(job, { type: 'text', content: txt });
      }
    });

    proc.on('error', (err) => {
      job.state = 'error';
      job.finishedAt = new Date().toISOString();
      pushJobEvent(job, { type: 'error', message: `${cliName} could not be started: ${err.message}. Open Settings and check that it is installed and signed in.` });
      resolve();
    });

    proc.on('close', (code) => {
      if (job.state === 'cancelled') { resolve(); return; }

      const filesWritten = detectRecentlyWrittenFiles(project.dir, startTime);
      const outputFile = filesWritten[0] || null;

      job.state = (code === 0 || fullText.length > 0) ? 'done' : 'error';
      job.finishedAt = new Date().toISOString();
      job.outputFile = outputFile;
      job.filesWritten = filesWritten;
      job.projectDir = project.dir;

      if (job.state === 'error' && !fullText) {
        pushJobEvent(job, { type: 'error', message: `${cliName} stopped without a result (exit code ${code}). Open Settings and use "Send a test message" to check the sign-in.` });
      } else {
        pushJobEvent(job, { type: 'done', outputFile });
        recordMemorySession(job.agentId, job.projectId, project.dir, job.task, fullText, filesWritten);
      }
      resolve();
    });
  });
}

async function runAgentJob(jobId) {
  const job = agentJobs[jobId];
  const tpl = agentTemplates.find(t => t.id === job.agentId);
  const project = ALL_PROJECTS.find(p => p.id === job.projectId);

  if (!tpl || !project) {
    pushJobEvent(job, { type: 'error', message: 'Agent or project not found.' });
    job.state = 'error'; job.finishedAt = new Date().toISOString(); return;
  }

  // Use Claude Code CLI subprocess for Anthropic agents that don't need server-side tools.
  // This eliminates the multi-turn tool loop — Claude handles all file I/O natively.
  if (['anthropic', 'codex', 'grok'].includes(job.provider) && !SUBPROCESS_EXCLUDED_AGENTS.has(job.agentId)) {
    await runClaudeSubprocessJob(job, tpl, project);
    return;
  }

  // Load SKILL + SOUL (installed versions take priority over template)
  const skillDir = path.join(CLAUDE_SKILLS_DIR, job.agentId);
  let skill = tpl.skillContent, soul = tpl.soulContent;
  try {
    if (existsSync(path.join(skillDir, 'SKILL.md'))) skill = readFileSync(path.join(skillDir, 'SKILL.md'), 'utf8');
    if (existsSync(path.join(skillDir, 'SOUL.md')))  soul  = readFileSync(path.join(skillDir, 'SOUL.md'),  'utf8');
  } catch { /* use template content */ }

  // Inject agent memory from previous sessions
  const memoryContext = getMemoryContext(job.agentId, job.projectId);
  const baseSystem = memoryContext
    ? `${soul}\n\n---\n\n${skill}\n\n---\n\nProject: ${project.name}\nProject Directory: ${project.dir}\n\n---\n\n${memoryContext}`
    : `${soul}\n\n---\n\n${skill}\n\n---\n\nProject: ${project.name}\nProject Directory: ${project.dir}`;

  try {
    if (job.provider === 'anthropic') {
      await runAnthropicJob(job, project, baseSystem);
    } else {
      await runOpenAICompatibleJob(job, project, baseSystem);
    }
    if (job.state !== 'cancelled') {
      job.state = 'done'; job.finishedAt = new Date().toISOString();

      // Save this session to agent memory
      const textOutput = job.events.filter(e => e.type === 'text').map(e => e.content).join('\n');
      const filesWritten = job.events.filter(e => e.type === 'tool_use' && e.name === 'write_file').map(e => e.input?.filename).filter(Boolean);
      job.filesWritten = filesWritten;
      job.projectDir = project.dir;
      job.outputFile = filesWritten[0] || null;
      pushJobEvent(job, { type: 'done', outputFile: job.outputFile });
      recordMemorySession(job.agentId, job.projectId, project.dir, job.task, textOutput, filesWritten);
    }
  } catch (e) {
    job.state = 'error'; job.finishedAt = new Date().toISOString();
    pushJobEvent(job, { type: 'error', message: e.message });
  }
}

// Settings routes
const CODEX_TIERS = ['light', 'medium', 'heavy'];

app.get('/api/config', (req, res) => {
  const cfg = loadStreamlineConfig();
  const mask = (k) => k ? k.substring(0, 8) + '...' + k.slice(-4) : null;
  const active = ports();
  res.json({
    hasAnthropicKey: !!cfg.anthropicApiKey,
    anthropicMode: anthropicMode(),
    projectsRoot: projectsRoot(),
    projectsRootLocked: !!process.env.DASHBOARD_PROJECTS_DIR,
    defaultCli: defaultCli(),
    assistantName: CLI_NAMES[defaultCli()],
    instructionFile: instructionFile(),
    hasGoogleKey: !!cfg.googleApiKey,
    hasGroqKey: !!cfg.groqApiKey,
    hasTelegramToken: !!cfg.telegramBotToken,
    anthropicMasked: mask(cfg.anthropicApiKey),
    googleMasked: mask(cfg.googleApiKey),
    groqMasked: mask(cfg.groqApiKey),
    telegramMasked: mask(cfg.telegramBotToken),
    telegramOwnerId: cfg.telegramOwnerId || null,
    // Shown in Settings until the bot is linked: the owner sends it to the bot to prove who they are
    telegramPairCode: cfg.telegramOwnerId ? null : (cfg.telegramPairCode || null),
    extras: extrasEnabled(),
    skipPermissions: !!cfg.skipPermissions,
    shareProjectsOnNetwork: cfg.shareProjectsOnNetwork === true,
    remoteAccess: cfg.remoteAccess === true,
    codexModels: Object.fromEntries(CODEX_TIERS.map(t => [t, (cfg.codexModels && cfg.codexModels[t]) || ''])),
    // Saved Claude models ('' means "use the default"), and what the defaults are
    claudeModels: Object.fromEntries(CLAUDE_TIERS.map(t => [t, (cfg.claudeModels && cfg.claudeModels[t]) || ''])),
    claudeModelDefaults: CLAUDE_MODEL_DEFAULTS,
    // Ports in use right now, and what is saved for the next start
    ports: active,
    savedPorts: { ui: validPort(cfg.uiPort) || DEFAULT_PORTS.ui, api: validPort(cfg.apiPort) || DEFAULT_PORTS.api },
    portsLocked: { ui: !!process.env.DASHBOARD_PORT, api: !!process.env.DASHBOARD_API_PORT },
    configFile: STREAMLINE_CONFIG_FILE,
    dataDir: DATA_DIR,
  });
});

app.post('/api/config', (req, res) => {
  const cfg = loadStreamlineConfig();
  const body = req.body || {};
  const { anthropicApiKey, googleApiKey, groqApiKey, telegramBotToken, anthropicMode: mode } = body;
  const clean = (v) => (typeof v === 'string' ? v.trim() : v) || undefined;
  if (anthropicApiKey !== undefined)  cfg.anthropicApiKey  = clean(anthropicApiKey);
  if (mode !== undefined)             cfg.anthropicMode    = mode === 'api' ? 'api' : undefined; // undefined = CLI (default)
  if (googleApiKey !== undefined)     cfg.googleApiKey     = clean(googleApiKey);
  if (groqApiKey !== undefined)       cfg.groqApiKey       = clean(groqApiKey);
  if (telegramBotToken !== undefined) cfg.telegramBotToken = clean(telegramBotToken);
  if (body.telegramUnlink === true) { cfg.telegramOwnerId = undefined; cfg.telegramPairCode = newPairCode(); }

  if (body.defaultCli !== undefined) cfg.defaultCli = knownCli(body.defaultCli);
  if (body.skipPermissions !== undefined) cfg.skipPermissions = body.skipPermissions === true ? true : undefined;
  if (body.shareProjectsOnNetwork !== undefined) cfg.shareProjectsOnNetwork = body.shareProjectsOnNetwork === true ? true : undefined;
  if (body.remoteAccess !== undefined) cfg.remoteAccess = body.remoteAccess === true ? true : undefined;
  if (body.extras && typeof body.extras === 'object') {
    const next = { ...extrasEnabled() };
    for (const key of ['reports', 'social', 'telegram']) if (body.extras[key] !== undefined) next[key] = body.extras[key] === true;
    cfg.extras = next;
  }
  if (body.codexModels && typeof body.codexModels === 'object') {
    const models = {};
    for (const tier of CODEX_TIERS) {
      const value = String(body.codexModels[tier] || '').trim();
      if (value && !/^[\w.:\/-]{1,80}$/.test(value)) return res.status(400).json({ error: `"${value}" does not look like a model name.` });
      if (value) models[tier] = value;
    }
    cfg.codexModels = Object.keys(models).length ? models : undefined;
  }
  if (body.claudeModels && typeof body.claudeModels === 'object') {
    const models = {};
    for (const tier of CLAUDE_TIERS) {
      const value = String(body.claudeModels[tier] || '').trim();
      if (value && !/^[\w.:\/-]{1,80}$/.test(value)) return res.status(400).json({ error: `"${value}" does not look like a model name.` });
      if (value) models[tier] = value;
    }
    cfg.claudeModels = Object.keys(models).length ? models : undefined;
  }
  if (body.projectsRoot !== undefined && !process.env.DASHBOARD_PROJECTS_DIR) {
    const root = String(body.projectsRoot || '').trim();
    if (!root || !path.isAbsolute(root)) return res.status(400).json({ error: 'The projects folder must be a full path, for example C:\\Users\\you\\Projects' });
    try { mkdirSync(root, { recursive: true }); } catch (err) { return res.status(400).json({ error: `Could not create that folder: ${err.message}` }); }
    cfg.projectsRoot = path.normalize(root);
  }
  if (body.ports && typeof body.ports === 'object') {
    const ui = validPort(body.ports.ui), api = validPort(body.ports.api);
    if (!ui || !api) return res.status(400).json({ error: 'Ports must be whole numbers between 1024 and 65535.' });
    if (ui === api) return res.status(400).json({ error: 'The two ports must be different.' });
    cfg.uiPort = ui === DEFAULT_PORTS.ui ? undefined : ui;
    cfg.apiPort = api === DEFAULT_PORTS.api ? undefined : api;
  }

  // Clean up undefined keys
  Object.keys(cfg).forEach(k => cfg[k] === undefined && delete cfg[k]);
  saveStreamlineConfig(cfg);
  // Restart the Telegram bot if its token or its switch changed
  if (telegramBotToken !== undefined || (body.extras && body.extras.telegram !== undefined)) {
    stopBot();
    initTelegramBot();
  }
  res.json({ ok: true });
});

// Checks that a key is accepted by its service. Tests the key typed in the form, or the saved one.
const KEY_TESTS = {
  anthropic: { field: 'anthropicApiKey', name: 'Anthropic', request: key => ['https://api.anthropic.com/v1/models?limit=1', { headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' } }] },
  google:    { field: 'googleApiKey',    name: 'Google',    request: key => ['https://generativelanguage.googleapis.com/v1beta/models?pageSize=1', { headers: { 'x-goog-api-key': key } }] },
  groq:      { field: 'groqApiKey',      name: 'Groq',      request: key => ['https://api.groq.com/openai/v1/models', { headers: { Authorization: `Bearer ${key}` } }] },
  telegram:  { field: 'telegramBotToken', name: 'Telegram', request: key => [`https://api.telegram.org/bot${encodeURIComponent(key)}/getMe`, {}] },
};

app.post('/api/config/test-key', async (req, res) => {
  const test = KEY_TESTS[req.body?.provider];
  if (!test) return res.status(400).json({ error: 'Unknown service' });
  const key = String(req.body.key || '').trim() || loadStreamlineConfig()[test.field];
  if (!key) return res.json({ ok: false, error: 'There is no key to test yet. Paste one first.' });
  try {
    const [url, options] = test.request(key);
    const response = await fetch(url, { ...options, signal: AbortSignal.timeout(15000) });
    if (response.ok) return res.json({ ok: true });
    const rejected = [400, 401, 403, 404].includes(response.status);
    res.json({ ok: false, error: rejected
      ? `${test.name} did not accept this key. Check that you copied all of it.`
      : `${test.name} answered with an error (${response.status}). Try again in a minute.` });
  } catch (err) {
    res.json({ ok: false, error: `Could not reach ${test.name}. Check your internet connection.` });
  }
});

// Create and start an agent job. Returns { jobId, route, done } or { error }.
// `done` resolves when the job finishes (the meeting-task dispatcher waits on it).
function launchAgentJob(projectId, agentId, task, { source = 'manual' } = {}) {
  const project = ALL_PROJECTS.find(p => p.id === projectId);
  if (!project) return { error: 'project_not_found' };

  const route = selectProvider(agentId);
  if (!route) return { error: 'No API key configured for this agent tier. Add a key in the Live tab.' };

  const jobId = `job-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const job = {
    id: jobId, projectId, agentId, task: task.trim(), source,
    state: 'running', events: [], sseClients: new Set(),
    provider: route.provider, model: route.model, tier: route.tier, useTools: route.useTools,
    startedAt: new Date().toISOString(), finishedAt: null,
  };
  agentJobs[jobId] = job;

  // Log job start to activity log
  const tpl = agentTemplates.find(t => t.id === agentId);
  const now = new Date();
  const ts = now.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  pushActivityLog(projectId, {
    timestamp: ts, type: 'system',
    agent: tpl?.name || agentId, agentEmoji: tpl?.emoji || '>',
    content: `Starting task: "${task.trim().slice(0, 100)}" [${route.model} via ${route.provider}]${source === 'meeting' ? ' (from meeting)' : ''}`
  });

  const done = runAgentJob(jobId).catch(e => console.error('runAgentJob error:', e));
  return { jobId, route, done };
}

// Run agent autonomously
app.post('/api/projects/:projectId/agents/run', (req, res) => {
  const { agentId, task } = req.body;
  if (!agentId || !task?.trim()) return res.status(400).json({ error: 'agentId and task are required' });

  const r = launchAgentJob(req.params.projectId, agentId, task.trim());
  if (r.error === 'project_not_found') return res.status(404).json({ error: 'project_not_found' });
  if (r.error) return res.status(400).json({ error: r.error });

  res.json({ jobId: r.jobId, model: r.route.model, provider: r.route.provider, tier: r.route.tier });
});

// Stream job events via SSE
app.get('/api/agents/jobs/:jobId/stream', async (req, res) => {
  const job = agentJobs[req.params.jobId];
  if (!job) return res.status(404).json({ error: 'job_not_found' });

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  // Replay existing events
  for (const event of job.events) {
    res.write(`data: ${JSON.stringify(event)}\n\n`);
    await new Promise(r => setTimeout(r, 5));
  }

  // If job is already done/error, send final event and close
  if (job.state === 'done' || job.state === 'error' || job.state === 'cancelled') {
    res.end(); return;
  }

  // Subscribe to future events
  job.sseClients.add(res);
  req.on('close', () => {
    job.sseClients.delete(res);
    res.end();
  });
});

// Cancel a running job
app.post('/api/agents/jobs/:jobId/cancel', (req, res) => {
  const job = agentJobs[req.params.jobId];
  if (!job) return res.status(404).json({ error: 'job_not_found' });
  job.state = 'cancelled';
  job.finishedAt = new Date().toISOString();
  if (job._proc) {
    try { job._proc.kill(); } catch { /* already exited */ }
  }
  pushJobEvent(job, { type: 'cancelled' });
  res.json({ ok: true });
});

// Get project activity log (agent terminal entries)
app.get('/api/projects/:id/activity', (req, res) => {
  const log = projectActivityLogs[req.params.id] || [];
  res.json({ entries: log });
});

// Clear project activity log
app.delete('/api/projects/:id/activity', (req, res) => {
  projectActivityLogs[req.params.id] = [];
  res.json({ ok: true });
});

// Read a specific file from a project directory
app.get('/api/projects/:id/files/:filename', (req, res) => {
  const project = ALL_PROJECTS.find(p => p.id === req.params.id);
  if (!project) return res.status(404).json({ error: 'project_not_found' });
  const safeName = path.basename(req.params.filename);
  const target = path.join(project.dir, safeName);
  if (!target.startsWith(path.resolve(project.dir))) return res.status(400).json({ error: 'invalid_path' });
  if (!existsSync(target)) return res.status(404).json({ error: 'file_not_found' });
  try {
    const content = readFileSync(target, 'utf8');
    res.json({ content, name: safeName });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// SSE endpoint for live log streaming
app.get('/api/projects/:id/stream', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  const send = () => {
    const state = runningProjects[req.params.id];
    const data = JSON.stringify({
      logs: state?.logs?.slice(-50) || [],
      status: state?.status || 'stopped',
      url: state?.url || null,
    });
    res.write(`data: ${data}\n\n`);
  };

  send();
  const interval = setInterval(send, 1000);

  req.on('close', () => {
    clearInterval(interval);
    res.end();
  });
});

// ─── CEO Routes ───────────────────────────────────────────────────────────────

// Trigger a CEO meeting now
app.post('/api/ceo/run-meeting', async (req, res) => {
  const { type } = req.body;
  if (!type || !['morning', 'afternoon'].includes(type)) {
    return res.status(400).json({ error: 'type must be "morning" or "afternoon"' });
  }
  try {
    const report = await runCeoMeeting(type);
    if (!report) return res.status(500).json({ error: 'Meeting failed — check server logs' });
    res.json({ ok: true, report });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Get all CEO reports (paginated)
app.get('/api/ceo/reports', (req, res) => {
  const reports = loadCeoReports();
  const limit = parseInt(req.query.limit) || 20;
  const offset = parseInt(req.query.offset) || 0;
  res.json({
    total: reports.length,
    reports: reports.slice(offset, offset + limit),
  });
});

// Get a single CEO report
app.get('/api/ceo/reports/:id', (req, res) => {
  const reports = loadCeoReports();
  const report = reports.find(r => r.id === req.params.id);
  if (!report) return res.status(404).json({ error: 'not_found' });
  res.json(report);
});

// Get all CEO tasks
app.get('/api/ceo/tasks', (req, res) => {
  const tasks = loadCeoTasks();
  const status = req.query.status;
  res.json(status ? tasks.filter(t => t.status === status) : tasks);
});

// Update a CEO task (status, notes)
app.patch('/api/ceo/tasks/:id', (req, res) => {
  const tasks = loadCeoTasks();
  const idx = tasks.findIndex(t => t.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'task_not_found' });
  const allowed = ['status', 'notes', 'completedAt'];
  for (const k of allowed) {
    if (req.body[k] !== undefined) tasks[idx][k] = req.body[k];
  }
  if (req.body.status === 'done') tasks[idx].completedAt = new Date().toISOString();
  saveCeoTasks(tasks);
  res.json(tasks[idx]);
});

// ─── Meeting task batches (minutes → tasks → approval → dispatch) ─────────────

app.get('/api/meetings/batches', (req, res) => {
  res.json(meetingTasks.listBatches());
});

app.post('/api/meetings/batches/:id/approve', async (req, res) => {
  const r = await meetingTasks.approveBatch(req.params.id, 'dashboard');
  res.status(r.error ? 400 : 200).json(r);
});

app.post('/api/meetings/batches/:id/reject', async (req, res) => {
  const r = await meetingTasks.rejectBatch(req.params.id, 'dashboard');
  res.status(r.error ? 400 : 200).json(r);
});

// Create tasks from an already-finished meeting (latest run with minutes, or body.outputFile)
app.post('/api/projects/:pid/meetings/:mid/import-tasks', async (req, res) => {
  const project = ALL_PROJECTS.find(p => p.id === req.params.pid);
  if (!project) return res.status(404).json({ error: 'project_not_found' });
  const meeting = (loadMeetings()[req.params.pid]?.meetings || []).find(m => m.id === req.params.mid);
  if (!meeting) return res.status(404).json({ error: 'meeting_not_found' });
  const outputFile = req.body?.outputFile || (meeting.runs || []).find(r => r.outputFile)?.outputFile;
  if (!outputFile) return res.status(400).json({ error: 'no minutes file for this meeting' });
  try {
    const batch = await meetingTasks.createBatchFromMinutes(project, meeting, outputFile, { force: !!req.body?.force });
    if (!batch) return res.status(400).json({ error: 'no Action Items table found in the minutes' });
    res.status(batch.duplicate ? 409 : 201).json(batch);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Queue tasks directly for the dispatcher (no meeting). body: { projectId, label?, tasks: [{ agentId, instruction, deliverable?, dueBy?, context?, dependsOn?: ["#0"|taskId] }] }
app.post('/api/ceo/tasks', (req, res) => {
  const { projectId, label, tasks } = req.body || {};
  if (!projectId || !Array.isArray(tasks) || tasks.length === 0) return res.status(400).json({ error: 'projectId and tasks[] are required' });
  const r = meetingTasks.queueTasks(projectId, tasks, { label: label || 'Queued by owner' });
  res.status(r.error ? 400 : 201).json(r);
});

// Run one task now, regardless of queue order
app.post('/api/ceo/tasks/:id/dispatch', async (req, res) => {
  const r = await meetingTasks.dispatchTask(req.params.id);
  res.status(r.error ? 400 : 200).json(r);
});

// Get CEO schedule info (next meeting times)
app.get('/api/ceo/schedule', (req, res) => {
  const now = new Date();
  const today = now.toISOString().slice(0, 10);
  const reports = loadCeoReports();
  const todayReports = reports.filter(r => r.date === today);
  res.json({
    morningDone: todayReports.some(r => r.type === 'morning'),
    afternoonDone: todayReports.some(r => r.type === 'afternoon'),
    lastReport: reports[0] || null,
    schedule: { morning: '09:00', afternoon: '14:00' },
  });
});

// ─── Feature & Issue Tracker Routes ───────────────────────────────────────────

trackerApi = attachTracker(app, { file: path.join(DATA_DIR, 'tracker-items.json'), getProjects: () => ALL_PROJECTS });
try { trackerApi.syncTasks(loadCeoTasks()); } catch (e) { console.error('[Tracker] task sync failed:', e.message); }

// ─── Social Queue Routes ──────────────────────────────────────────────────────

// GET all posts across all projects (with optional filters)
app.get('/api/social/queue', (req, res) => {
  let posts = getSocialQueueAll();
  if (req.query.projectId) posts = posts.filter(p => p.projectId === req.query.projectId);
  if (req.query.platform)  posts = posts.filter(p => p.platform  === req.query.platform);
  if (req.query.status)    posts = posts.filter(p => p.status    === req.query.status);
  res.json({ total: posts.length, posts });
});

// GET posts for a specific project
app.get('/api/projects/:id/social-queue', (req, res) => {
  const q = loadSocialQueue();
  res.json({ posts: q[req.params.id] || [] });
});

// POST manually add a post (from UI)
app.post('/api/social/queue', (req, res) => {
  const { projectId, platform, content, hashtags, imagePrompt, imageUrl, scheduledFor } = req.body;
  if (!projectId || !platform || !content) return res.status(400).json({ error: 'projectId, platform, and content are required' });
  const project = ALL_PROJECTS.find(p => p.id === projectId);
  const post = {
    id: `post-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    projectId, projectName: project?.name || projectId, projectEmoji: project?.emoji || '📁',
    platform, content, hashtags: hashtags || [], imagePrompt: imagePrompt || null,
    imageUrl: imageUrl || null, scheduledFor: scheduledFor || null,
    status: scheduledFor ? 'scheduled' : 'draft',
    createdBy: 'manual', createdAt: new Date().toISOString(),
    postedAt: null, postUrl: null, platformPostId: null, error: null,
  };
  addToSocialQueue(post);
  res.status(201).json(post);
});

// PATCH update a post (approve, reject, edit content, set image URL, schedule)
app.patch('/api/social/queue/:postId', (req, res) => {
  const allowed = ['status', 'content', 'hashtags', 'imageUrl', 'scheduledFor', 'platform', 'imagePrompt'];
  const updates = {};
  for (const k of allowed) { if (req.body[k] !== undefined) updates[k] = req.body[k]; }
  const post = updateSocialPost(req.params.postId, updates);
  if (!post) return res.status(404).json({ error: 'post_not_found' });
  res.json(post);
});

// DELETE a post
app.delete('/api/social/queue/:postId', (req, res) => {
  const q = loadSocialQueue();
  for (const pid of Object.keys(q)) {
    const idx = q[pid].findIndex(p => p.id === req.params.postId);
    if (idx !== -1) { q[pid].splice(idx, 1); saveSocialQueue(q); return res.json({ ok: true }); }
  }
  res.status(404).json({ error: 'post_not_found' });
});

// POST publish a post now
app.post('/api/social/queue/:postId/publish', async (req, res) => {
  try {
    const post = await publishSocialPost(req.params.postId);
    res.json({ ok: true, post });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// GET social queue stats
app.get('/api/social/stats', (req, res) => {
  const posts = getSocialQueueAll();
  const today = new Date().toISOString().slice(0, 10);
  res.json({
    total: posts.length,
    draft: posts.filter(p => p.status === 'draft').length,
    approved: posts.filter(p => p.status === 'approved').length,
    scheduled: posts.filter(p => p.status === 'scheduled').length,
    posted: posts.filter(p => p.status === 'posted').length,
    failed: posts.filter(p => p.status === 'failed').length,
    postedToday: posts.filter(p => p.status === 'posted' && p.postedAt?.slice(0, 10) === today).length,
    byPlatform: ['twitter', 'instagram', 'linkedin', 'facebook', 'tiktok'].reduce((acc, pl) => {
      acc[pl] = posts.filter(p => p.platform === pl).length; return acc;
    }, {}),
  });
});

// ─── Meeting tasks service ────────────────────────────────────────────────────

const meetingTasks = createMeetingTasks({
  dir: DATA_DIR,
  agentTemplates,
  getProjects: () => ALL_PROJECTS,
  loadCeoTasks, saveCeoTasks,
  launchAgentJob, agentJobs,
  notifyOwner, pushActivityLog,
});

// ─── CEO Scheduled Meetings (node-cron) ───────────────────────────────────────

try {
  const cron = require('node-cron');

  // Meeting tasks: poll approvals, reconcile running jobs, launch the next task
  cron.schedule('* * * * *', () => {
    meetingTasks.tick().catch(e => console.error('[MeetingTasks] tick error:', e.message));
  });

  // CEO morning stand-up at 09:00
  cron.schedule('0 9 * * *', () => {
    if (!extrasEnabled().reports) return;
    console.log('[CEO] Triggering morning meeting...');
    runCeoMeeting('morning').catch(e => console.error('[CEO] Morning error:', e));
  });
  // CEO afternoon review at 14:00
  cron.schedule('0 14 * * *', () => {
    if (!extrasEnabled().reports) return;
    console.log('[CEO] Triggering afternoon review...');
    runCeoMeeting('afternoon').catch(e => console.error('[CEO] Afternoon error:', e));
  });

  // Social auto-poster — check every 5 minutes for scheduled posts
  cron.schedule('*/5 * * * *', async () => {
    if (!extrasEnabled().social) return;
    const now = new Date();
    const posts = getSocialQueueAll().filter(p =>
      p.status === 'scheduled' && p.scheduledFor && new Date(p.scheduledFor) <= now
    );
    for (const post of posts) {
      console.log(`[Social] Auto-posting ${post.platform} post ${post.id} for ${post.projectId}`);
      try {
        await publishSocialPost(post.id);
        console.log(`[Social] Posted ${post.id} successfully`);
      } catch (e) {
        console.error(`[Social] Failed to post ${post.id}:`, e.message);
      }
    }
  });

  // Both schedules do nothing until their extra is switched on in Settings.
} catch (e) {
  console.warn('[Scheduler] node-cron not available:', e.message);
}

// ─── Telegram Bot Integration ────────────────────────────────────────────────

function launchProjectById(id, cb) {
  const project = ALL_PROJECTS.find(p => p.id === id);
  if (!project) return cb('Project not found');
  if (runningProjects[id]?.status === 'running') return cb(null, { already: true });

  const state = { process: null, pid: null, url: null, logs: [], status: 'starting' };
  runningProjects[project.id] = state;
  if (project.defaultPort) claimedPorts.add(project.defaultPort);

  const proc = spawnShell(project.startCmd, { cwd: project.dir });
  state.process = proc;
  state.pid = proc.pid;

  const captureOutput = (data) => {
    const text = data.toString().replace(/\x1b\[[0-9;]*m/g, '');
    state.logs.push(...text.split('\n'));
    if (state.logs.length > 200) state.logs = state.logs.slice(-200);
    if (!state.url) {
      if (project.portless) {
        if (/running|ready|started|listening/i.test(text)) { state.status = 'running'; }
      } else {
        const urlMatch = text.match(/https?:\/\/localhost:(\d+)/);
        if (urlMatch) { state.url = urlMatch[0]; state.status = 'running'; }
      }
    }
  };
  proc.stdout.on('data', captureOutput);
  proc.stderr.on('data', captureOutput);
  proc.on('exit', () => {
    if (project.defaultPort) claimedPorts.delete(project.defaultPort);
    if (runningProjects[id]) { runningProjects[id].status = 'stopped'; delete runningProjects[id]; }
  });
  cb(null, { pid: proc.pid });
}

function stopProjectById(id, cb) {
  const state = runningProjects[id];
  const external = externalProjects[id];
  if (state) {
    killTree(state.pid, () => { if (runningProjects[id] === state) delete runningProjects[id]; });
    return cb(null);
  }
  if (external) {
    const project = ALL_PROJECTS.find(p => p.id === id);
    const port = project?.defaultPort;
    if (!port) return cb('No port known');
    pidsOnPort(port, pids => {
      pids.forEach(pid => killTree(pid));
      delete externalProjects[id];
    });
    return cb(null);
  }
  cb('Not running');
}

function getInstalledAgents() {
  try {
    return installedSkillIds();
  } catch { return []; }
}

function getSocialStats() {
  const posts = getSocialQueueAll();
  const today = new Date().toISOString().slice(0, 10);
  return {
    total: posts.length,
    draft: posts.filter(p => p.status === 'draft').length,
    approved: posts.filter(p => p.status === 'approved').length,
    scheduled: posts.filter(p => p.status === 'scheduled').length,
    posted: posts.filter(p => p.status === 'posted').length,
    failed: posts.filter(p => p.status === 'failed').length,
    postedToday: posts.filter(p => p.status === 'posted' && p.postedAt?.slice(0, 10) === today).length,
  };
}

function initTelegramBot() {
  const cfg = loadStreamlineConfig();
  if (!extrasEnabled().telegram || !cfg.telegramBotToken) return;
  // Not linked to anyone yet: make the code its owner must send to it
  if (!cfg.telegramOwnerId && !cfg.telegramPairCode) {
    cfg.telegramPairCode = newPairCode();
    saveStreamlineConfig(cfg);
  }
  try {
    startBot(cfg.telegramBotToken, {
      ALL_PROJECTS,
      runningProjects,
      externalProjects,
      agentJobs,
      agentTemplates,
      selectProvider,
      runAgentJob,
      runCeoMeeting,
      loadCeoTasks,
      getInstalledAgents,
      getSocialStats,
      getConfig: loadStreamlineConfig,
      saveConfig: saveStreamlineConfig,
      launchProject: launchProjectById,
      stopProject: stopProjectById,
      get LAN_IP() { return lanIpIfShared(); },
    });
  } catch (e) {
    console.error('[Telegram] Failed to start bot:', e.message);
  }
}

// ─── Config endpoint for Telegram bot token ──────────────────────────────────

app.post('/api/telegram/start', (req, res) => {
  const cfg = loadStreamlineConfig();
  if (!cfg.telegramBotToken) return res.status(400).json({ error: 'No telegramBotToken in config' });
  try {
    initTelegramBot();
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/telegram/stop', (req, res) => {
  stopBot();
  res.json({ ok: true });
});

// ─── Start server ────────────────────────────────────────────────────────────

attachSetup(app, { getConfig: loadStreamlineConfig, saveConfig: saveStreamlineConfig, projectsRoot, createTerminal });

// Build view: chat with the assistant next to a live preview of the project
attachChat(app, {
  getProject: (id) => ALL_PROJECTS.find(p => p.id === id),
  getConfig: loadStreamlineConfig,
  defaultCli,
  dataDir: DATA_DIR,
});

attachProjectImport(app, {
  getProjects: () => ALL_PROJECTS,
  projectsRoot, slugify, deriveBg,
  isRunning: (id) => !!(runningProjects[id] || externalProjects[id]),
  addProject: (project) => {
    userProjects.push(project);
    saveUserProjects(userProjects);
    ALL_PROJECTS.push(project);
    if (project.defaultPort) (portOwners[project.defaultPort] = portOwners[project.defaultPort] || []).push(project.id);
  },
  // Arrays are edited in place: the Telegram bot and the tracker hold references to them
  removeProject: (id) => {
    for (const list of [userProjects, ALL_PROJECTS]) {
      const i = list.findIndex(p => p.id === id);
      if (i !== -1) list.splice(i, 1);
    }
    saveUserProjects(userProjects);
    for (const port of Object.keys(portOwners)) portOwners[port] = portOwners[port].filter(pid => pid !== id);
    if (archivedIds.delete(id)) writeFileSync(ARCHIVED_FILE, JSON.stringify([...archivedIds], null, 2));
  },
});

// Loopback only — the API has no login and can run commands, so it is never exposed to the
// network directly. The browser reaches it through the Vite proxy.
const httpServer = app.listen(API_PORT, '127.0.0.1', () => {
  console.log(`\n  ┌─────────────────────────────────────────┐`);
  console.log(`  │  StreamlineCY Dev Dashboard API         │`);
  console.log(`  │  http://localhost:${API_PORT}                  │`);
  console.log(`  └─────────────────────────────────────────┘\n`);

  // Auto-start Telegram bot if configured
  initTelegramBot();
});

attachTerminalServer(httpServer);
