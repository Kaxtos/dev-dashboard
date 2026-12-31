// ─── StreamlineCY Telegram Bot — Interactive Command Center ──────────────────
// Full remote control via inline keyboard buttons. Zero typing required.
// Requires telegramBotToken in the dashboard config.

const TelegramBot = require('node-telegram-bot-api');
const path = require('path');
const { existsSync, readdirSync } = require('fs');
const crypto = require('crypto');

let bot = null;
let ctx = null;

// Per-chat state machine for text input flows
const chatStates = {}; // chatId → { action, projectIdx, agentIdx, ... }

const PAGE_SIZE = 6;

// ─── Quick task presets per agent category/id ────────────────────────────────

const QUICK_TASKS = {
  'bug-detective':       ['Find and fix bugs', 'Security vulnerability scan', 'Error handling audit'],
  'code-reviewer':       ['Full code review', 'Check best practices', 'Find tech debt'],
  'test-architect':      ['Write unit tests', 'Test coverage report', 'Integration test plan'],
  'docs-writer':         ['Write README', 'API documentation', 'Add code comments'],
  'seo-strategist':      ['Full SEO audit', 'Keyword research', 'Meta tags & schema review'],
  'social-media-manager':['Create week of content', 'Engagement strategy', 'Platform-specific posts'],
  'blog-writer':         ['Write blog post', 'Content ideas brainstorm', 'Industry trend article'],
  'product-manager':     ['Feature roadmap', 'Write user stories', 'Priority review'],
  'ceo':                 ['Full project status report', 'Growth strategy plan', 'Revenue action items'],
  'industry-researcher': ['Market analysis', 'Competitor research', 'Industry trends report'],
  'ad-copy-writer':      ['Write ad variations', 'A/B test copy', 'Landing page copy'],
  'email-campaign-writer':['Welcome email sequence', 'Re-engagement campaign', 'Product launch email'],
  'image-generator':     ['Product hero image', 'Social media banner', 'Logo concepts'],
  'image-prompt-engineer':['Optimize image prompts', 'Brand style guide', 'Visual direction'],
  'video-script-writer': ['Product demo script', 'Explainer video script', 'Social video hook'],
  'presentation-builder':['Pitch deck (HTML)', 'Product overview presentation', 'Quarterly review deck'],
  'brand-voice-keeper':  ['Brand voice audit', 'Tone guidelines', 'Content consistency check'],
  'competitive-intel':   ['Competitor analysis', 'Market positioning', 'Feature comparison'],
  'proposal-writer':     ['Client proposal', 'Partnership pitch', 'Project scope document'],
  'meeting-analyst':     ['Meeting summary', 'Action items extract', 'Decision log'],
};

const DEFAULT_QUICK_TASKS = ['Give me project updates', 'Full analysis & recommendations', 'Create an action plan'];

// ─── Bot lifecycle ───────────────────────────────────────────────────────────

function startBot(token, dashboardCtx) {
  if (bot) { try { bot.stopPolling(); } catch {} }
  ctx = dashboardCtx;
  bot = new TelegramBot(token, { polling: true });
  bot.on('polling_error', (err) => console.error('[Telegram] Polling error:', err.code || err.message));
  registerHandlers();
  console.log('[Telegram] Bot started — interactive mode');
  return bot;
}

function stopBot() {
  if (bot) { try { bot.stopPolling(); } catch {} bot = null; }
}

// ─── Auth ────────────────────────────────────────────────────────────────────

// The bot can start projects and run agents, so it obeys one Telegram account only. Until
// that account is linked it obeys nobody: linking needs the code shown in the dashboard's
// Settings, which only someone at the computer can see.
function isAuthorized(msg) {
  const ownerId = ctx.getConfig().telegramOwnerId;
  if (!ownerId) return false;
  const userId = msg.from?.id || msg.message?.from?.id;
  return String(userId) === String(ownerId);
}

const NOT_LINKED = 'This bot is not linked to anyone yet. Open the dashboard on your computer, go to Settings → Extras, and send the code shown there like this: /start YOURCODE';
const PAIR_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O or 1/I, which are easy to mistype
const MAX_WRONG_CODES = 5;
let wrongCodes = 0;

function newPairCode() {
  return Array.from({ length: 8 }, () => PAIR_ALPHABET[crypto.randomInt(PAIR_ALPHABET.length)]).join('');
}

// /start CODE from the person at the computer links the bot to their Telegram account
function linkOwner(msg, typed) {
  if (msg.chat.type !== 'private') return bot.sendMessage(msg.chat.id, 'Link this bot in a private chat with it, not in a group.');
  const cfg = ctx.getConfig();
  if (!typed || !cfg.telegramPairCode) return bot.sendMessage(msg.chat.id, NOT_LINKED);
  const a = Buffer.from(String(typed).toUpperCase()), b = Buffer.from(cfg.telegramPairCode);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    // Guessing is hopeless anyway, and a handful of wrong tries replaces the code
    if (++wrongCodes >= MAX_WRONG_CODES) {
      wrongCodes = 0;
      cfg.telegramPairCode = newPairCode();
      ctx.saveConfig(cfg);
      return bot.sendMessage(msg.chat.id, 'Too many wrong codes. A new code is now shown in the dashboard under Settings → Extras.');
    }
    return bot.sendMessage(msg.chat.id, 'That code is not right. Check the code in the dashboard under Settings → Extras.');
  }
  wrongCodes = 0;
  cfg.telegramOwnerId = String(msg.from.id);
  delete cfg.telegramPairCode;
  ctx.saveConfig(cfg);
  bot.sendMessage(msg.chat.id, `✅ Linked to your account (ID: ${msg.from.id}). Nobody else can use this bot.`);
  showMainMenu(msg.chat.id);
}

function guardMsg(handler) {
  return (msg, ...args) => {
    if (!isAuthorized(msg)) {
      if (/^\/start\b/.test(msg.text || '')) return; // answered by the /start handler
      return bot.sendMessage(msg.chat.id, ctx.getConfig().telegramOwnerId ? '🔒 Unauthorized.' : NOT_LINKED);
    }
    handler(msg, ...args);
  };
}

function guardCb(handler) {
  return (query) => {
    if (!isAuthorized(query)) return bot.answerCallbackQuery(query.id, { text: '🔒 Unauthorized' });
    handler(query);
  };
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function isProjectRunning(p) {
  const state = ctx.runningProjects[p.id];
  const external = (ctx.externalProjects || {})[p.id];
  return !!(state?.status === 'running' || state?.status === 'starting' || external);
}

function getProjectUrl(p) {
  return ctx.runningProjects[p.id]?.url || (ctx.externalProjects || {})[p.id]?.url || null;
}

function getProjectLanUrl(p) {
  const state = ctx.runningProjects[p.id];
  if (state?.lanUrl) return state.lanUrl;
  const url = getProjectUrl(p);
  if (url && ctx.LAN_IP) return url.replace('localhost', ctx.LAN_IP);
  return null;
}

function getInstalledAgentIds() {
  return ctx.getInstalledAgents();
}

function chunk(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

// Edit message or send new (handles both callback and fresh message contexts)
function editOrSend(chatId, msgId, text, opts = {}) {
  if (msgId) {
    return bot.editMessageText(text, { chat_id: chatId, message_id: msgId, parse_mode: 'Markdown', ...opts })
      .catch(() => bot.sendMessage(chatId, text, { parse_mode: 'Markdown', ...opts }));
  }
  return bot.sendMessage(chatId, text, { parse_mode: 'Markdown', ...opts });
}

// ─── Register handlers ──────────────────────────────────────────────────────

function registerHandlers() {
  // /start — link the owner (with the code from Settings) or show the main menu
  bot.onText(/^\/start(?:@\w+)?(?:\s+(\S+))?/, (msg, match) => {
    if (!ctx.getConfig().telegramOwnerId) return linkOwner(msg, match && match[1]);
    if (!isAuthorized(msg)) return bot.sendMessage(msg.chat.id, '🔒 Unauthorized.');
    showMainMenu(msg.chat.id);
  });

  bot.onText(/\/help/, guardMsg((msg) => showMainMenu(msg.chat.id)));
  bot.onText(/\/menu/, guardMsg((msg) => showMainMenu(msg.chat.id)));

  // Callback queries — the main navigation engine
  bot.on('callback_query', guardCb(handleCallback));

  // Text messages — either state-machine input or dispatch
  bot.on('message', guardMsg((msg) => {
    if (!msg.text || msg.text.startsWith('/')) return;
    const state = chatStates[msg.chat.id];
    if (state?.action === 'awaiting_task') {
      runAgentTask(msg.chat.id, state.projectIdx, state.agentIdx, msg.text);
      delete chatStates[msg.chat.id];
    } else if (state?.action === 'awaiting_dispatch') {
      delete chatStates[msg.chat.id];
      handleDispatch(msg.chat.id, msg.text).catch(e => console.error('[Telegram] Dispatch unhandled:', e.message));
    } else {
      handleDispatch(msg.chat.id, msg.text).catch(e => console.error('[Telegram] Dispatch unhandled:', e.message));
    }
  }));
}

// ─── MAIN MENU ──────────────────────────────────────────────────────────────

function showMainMenu(chatId, msgId) {
  const projects = ctx.ALL_PROJECTS;
  const runCount = projects.filter(p => isProjectRunning(p)).length;
  const activeJobs = Object.values(ctx.agentJobs).filter(j => j.state === 'running').length;

  const text = `*StreamlineCY Command Center*\n\n` +
    `📦 ${projects.length} projects (${runCount} running)\n` +
    `🤖 ${activeJobs} active jobs`;

  editOrSend(chatId, msgId, text, {
    reply_markup: { inline_keyboard: [
      [{ text: '📦 Projects', callback_data: 'm:ps' }, { text: '📊 Status', callback_data: 'm:st' }],
      [{ text: '👔 CEO', callback_data: 'm:ceo' }, { text: '📱 Social', callback_data: 'm:so' }],
      [{ text: '🧠 Dispatch', callback_data: 'm:dp' }],
    ]}
  });
}

// ─── PROJECTS: Category picker ──────────────────────────────────────────────

function showProjectCategories(chatId, msgId) {
  const projects = ctx.ALL_PROJECTS;
  const cats = {};
  projects.forEach(p => { const c = p.category || 'Other'; cats[c] = (cats[c] || 0) + 1; });

  const rows = [];
  // "All" button first
  rows.push([{ text: `All (${projects.length})`, callback_data: 'ps:All:0' }]);
  // Category buttons in pairs
  const catNames = Object.keys(cats).sort();
  const pairs = chunk(catNames, 2);
  for (const pair of pairs) {
    rows.push(pair.map(c => ({ text: `${c} (${cats[c]})`, callback_data: `ps:${c}:0` })));
  }
  rows.push([{ text: '◀ Back', callback_data: 'm' }]);

  editOrSend(chatId, msgId, '*📦 Projects — Pick a category:*', {
    reply_markup: { inline_keyboard: rows }
  });
}

// ─── PROJECTS: List by category (paginated) ─────────────────────────────────

function showProjectList(chatId, msgId, category, page) {
  const projects = ctx.ALL_PROJECTS;
  const filtered = category === 'All' ? projects : projects.filter(p => p.category === category);
  const total = filtered.length;
  const start = page * PAGE_SIZE;
  const pageItems = filtered.slice(start, start + PAGE_SIZE);

  let text = `*📦 ${category} Projects* (${total})\n`;

  const rows = pageItems.map(p => {
    const idx = projects.indexOf(p);
    const icon = isProjectRunning(p) ? '🟢' : '⚫';
    return [{ text: `${icon} ${p.emoji || ''} ${p.name}`, callback_data: `p:${idx}` }];
  });

  // Pagination row
  const nav = [];
  if (page > 0) nav.push({ text: '◀ Prev', callback_data: `ps:${category}:${page - 1}` });
  if (start + PAGE_SIZE < total) nav.push({ text: 'Next ▶', callback_data: `ps:${category}:${page + 1}` });
  if (nav.length) rows.push(nav);

  rows.push([{ text: '◀ Categories', callback_data: 'm:ps' }, { text: '🏠 Menu', callback_data: 'm' }]);

  editOrSend(chatId, msgId, text, { reply_markup: { inline_keyboard: rows } });
}

// ─── PROJECT: Action menu (context-aware) ───────────────────────────────────

function showProjectActions(chatId, msgId, projectIdx) {
  const p = ctx.ALL_PROJECTS[projectIdx];
  if (!p) return;

  const running = isProjectRunning(p);
  const url = getProjectUrl(p);
  const status = running ? '🟢 Running' : '⚫ Stopped';

  const lanUrl = getProjectLanUrl(p);

  let text = `${p.emoji || ''} *${p.name}*  ${status}`;
  if (url) text += `\n🖥 ${url}`;
  if (lanUrl) text += `\n📱 ${lanUrl}`;
  text += `\n📁 \`${p.category}\` — ${(p.stack || []).slice(0, 4).join(', ')}`;

  const rows = [];

  // Row 1: Launch/Stop + Logs
  if (running) {
    rows.push([
      { text: '🛑 Stop', callback_data: `p:${projectIdx}:s` },
      { text: '📝 Logs', callback_data: `p:${projectIdx}:lg` },
    ]);
  } else {
    rows.push([
      { text: '🚀 Launch', callback_data: `p:${projectIdx}:l` },
      { text: '📝 Logs', callback_data: `p:${projectIdx}:lg` },
    ]);
  }

  // Row 2: Agent + Images
  rows.push([
    { text: '🤖 Run Agent', callback_data: `p:${projectIdx}:ag:0` },
    { text: '🖼 Images', callback_data: `p:${projectIdx}:im` },
  ]);

  // Row 3: Back
  rows.push([{ text: '◀ Back', callback_data: `ps:${p.category || 'All'}:0` }, { text: '🏠 Menu', callback_data: 'm' }]);

  editOrSend(chatId, msgId, text, { reply_markup: { inline_keyboard: rows } });
}

// ─── AGENT PICKER (paginated, for a project) ────────────────────────────────

function showAgentPicker(chatId, msgId, projectIdx, page) {
  const p = ctx.ALL_PROJECTS[projectIdx];
  const agents = ctx.agentTemplates;
  const total = agents.length;
  const start = page * PAGE_SIZE;
  const pageItems = agents.slice(start, start + PAGE_SIZE);

  const text = `🤖 *Pick an agent for ${p.emoji || ''} ${p.name}:*`;

  const rows = pageItems.map(a => {
    const aIdx = agents.indexOf(a);
    return [{ text: `${a.emoji || '🤖'} ${a.name}`, callback_data: `p:${projectIdx}:r:${aIdx}` }];
  });

  const nav = [];
  if (page > 0) nav.push({ text: '◀ Prev', callback_data: `p:${projectIdx}:ag:${page - 1}` });
  if (start + PAGE_SIZE < total) nav.push({ text: 'Next ▶', callback_data: `p:${projectIdx}:ag:${page + 1}` });
  if (nav.length) rows.push(nav);

  rows.push([{ text: '◀ Back', callback_data: `p:${projectIdx}` }, { text: '🏠 Menu', callback_data: 'm' }]);

  editOrSend(chatId, msgId, text, { reply_markup: { inline_keyboard: rows } });
}

// ─── AGENT QUICK TASKS ──────────────────────────────────────────────────────

function showQuickTasks(chatId, msgId, projectIdx, agentIdx) {
  const p = ctx.ALL_PROJECTS[projectIdx];
  const a = ctx.agentTemplates[agentIdx];
  if (!p || !a) return;

  const tasks = QUICK_TASKS[a.id] || DEFAULT_QUICK_TASKS;

  const text = `${a.emoji || '🤖'} *${a.name}* → ${p.emoji || ''} *${p.name}*\n\nPick a task or write your own:`;

  const rows = tasks.map((t, i) => {
    // Callback data: p:<projIdx>:q:<agentIdx>:<taskIdx>
    return [{ text: t, callback_data: `p:${projectIdx}:q:${agentIdx}:${i}` }];
  });

  // Custom task button
  rows.push([{ text: '✏️ Custom task...', callback_data: `p:${projectIdx}:ct:${agentIdx}` }]);
  rows.push([{ text: '◀ Back', callback_data: `p:${projectIdx}:ag:0` }, { text: '🏠 Menu', callback_data: 'm' }]);

  editOrSend(chatId, msgId, text, { reply_markup: { inline_keyboard: rows } });
}

// ─── CEO MENU ───────────────────────────────────────────────────────────────

function showCeoMenu(chatId, msgId) {
  const text = `👔 *CEO Command Center*`;

  editOrSend(chatId, msgId, text, {
    reply_markup: { inline_keyboard: [
      [{ text: '☀️ Morning Meeting', callback_data: 'ceo:m' }, { text: '🌤 Afternoon Review', callback_data: 'ceo:a' }],
      [{ text: '📋 View Tasks', callback_data: 'ceo:t:0' }, { text: '📊 Latest Report', callback_data: 'ceo:rpt' }],
      [{ text: '◀ Back', callback_data: 'm' }],
    ]}
  });
}

// ─── STATUS ──────────────────────────────────────────────────────────────────

function showStatus(chatId, msgId) {
  const projects = ctx.ALL_PROJECTS;
  const runningList = projects.filter(p => isProjectRunning(p));
  const activeJobs = Object.values(ctx.agentJobs).filter(j => j.state === 'running');

  let text = `*📊 Dashboard Status*\n\n`;
  text += `📦 Projects: ${projects.length} total, ${runningList.length} running\n`;
  text += `🤖 Active jobs: ${activeJobs.length}\n`;

  if (runningList.length > 0) {
    text += `\n*Running:*\n`;
    for (const p of runningList) {
      const lanUrl = getProjectLanUrl(p);
      text += `  🟢 ${p.emoji || ''} ${p.name}${lanUrl ? '\n     📱 ' + lanUrl : ''}\n`;
    }
  }

  if (activeJobs.length > 0) {
    text += `\n*Active Jobs:*\n`;
    for (const j of activeJobs) {
      const tpl = ctx.agentTemplates.find(t => t.id === j.agentId);
      const prj = ctx.ALL_PROJECTS.find(p => p.id === j.projectId);
      text += `  ⚡ ${tpl?.emoji || ''} ${tpl?.name || j.agentId} → ${prj?.name || j.projectId}\n`;
    }
  }

  editOrSend(chatId, msgId, text, {
    reply_markup: { inline_keyboard: [
      [{ text: '🔄 Refresh', callback_data: 'm:st' }, { text: '🏠 Menu', callback_data: 'm' }],
    ]}
  });
}

// ─── SOCIAL ──────────────────────────────────────────────────────────────────

function showSocial(chatId, msgId) {
  const stats = ctx.getSocialStats();
  const text = `📱 *Social Queue*\n\n` +
    `📝 Draft: ${stats.draft}  ·  ✅ Approved: ${stats.approved}\n` +
    `📅 Scheduled: ${stats.scheduled}  ·  📤 Posted: ${stats.posted}\n` +
    `❌ Failed: ${stats.failed}  ·  Today: ${stats.postedToday}\n` +
    `Total: ${stats.total}`;

  editOrSend(chatId, msgId, text, {
    reply_markup: { inline_keyboard: [
      [{ text: '🔄 Refresh', callback_data: 'm:so' }, { text: '🏠 Menu', callback_data: 'm' }],
    ]}
  });
}

// ─── DISPATCH ────────────────────────────────────────────────────────────────

function showDispatchPrompt(chatId, msgId) {
  chatStates[chatId] = { action: 'awaiting_dispatch' };

  editOrSend(chatId, msgId, `🧠 *Dispatch Mode*\n\nType any task and I'll route it to the right project + agent.\n\n_Example: "write a blog post for my shop"_`, {
    reply_markup: { inline_keyboard: [
      [{ text: '❌ Cancel', callback_data: 'm' }],
    ]}
  });
}

// Escape Markdown special chars so Telegram doesn't choke
function esc(text) {
  if (!text) return '';
  return String(text).replace(/([_*`\[\]])/g, '\\$1');
}

async function handleDispatch(chatId, taskText) {
  await bot.sendMessage(chatId, `🧠 Analyzing: "${esc(taskText.slice(0, 100))}"...`).catch(() => {});

  try {
    const cfg = ctx.getConfig();
    if (!cfg.anthropicApiKey) {
      return bot.sendMessage(chatId, '❌ No Anthropic API key. Add one in dashboard.', {
        reply_markup: { inline_keyboard: [[{ text: '🏠 Menu', callback_data: 'm' }]] }
      });
    }

    const { default: Anthropic } = require('@anthropic-ai/sdk');
    const client = new Anthropic({ apiKey: cfg.anthropicApiKey });

    const projectList = ctx.ALL_PROJECTS.map((p, i) =>
      `${i}: "${p.name}" (${p.id}) - ${p.description?.slice(0, 50) || ''}`
    ).join('\n');

    const agentList = ctx.agentTemplates.map((a, i) =>
      `${i}: "${a.name}" (${a.id}) - ${a.category || ''}`
    ).join('\n');

    console.log('[Telegram] Dispatch calling API for:', taskText.slice(0, 80));

    const response = await client.messages.create({
      model: (cfg.claudeModels && cfg.claudeModels.light) || 'claude-haiku-5-5',
      max_tokens: 300,
      system: `You route tasks to projects and agents. Return ONLY raw JSON, no markdown.
For agent tasks: {"projectIdx":N,"agentIdx":N,"task":"instruction","reason":"why"}
For launch/stop: {"action":"launch","projectIdx":N} or {"action":"stop","projectIdx":N}
For CEO meeting: {"action":"ceo","type":"morning"} or {"action":"ceo","type":"afternoon"}
If unclear: {"action":"unknown","reason":"why"}
projectIdx and agentIdx are numbers from the lists. Always try to match.`,
      messages: [{ role: 'user', content: `"${taskText}"\n\nPROJECTS:\n${projectList}\n\nAGENTS:\n${agentList}` }],
    });

    const raw = (response.content[0]?.text || '').trim();
    console.log('[Telegram] Dispatch response:', raw.slice(0, 300));

    // Extract JSON
    let decision;
    const jsonStr = raw.match(/\{[^{}]*\}/)?.[0] || '';
    try {
      if (!jsonStr) throw new Error('No JSON');
      decision = JSON.parse(jsonStr);
    } catch {
      console.error('[Telegram] Parse failed. Raw:', raw.slice(0, 200));
      return bot.sendMessage(chatId, '🤔 Couldn\'t route this task. Use the menu instead.', {
        reply_markup: { inline_keyboard: [[{ text: '📦 Projects', callback_data: 'm:ps' }, { text: '🏠 Menu', callback_data: 'm' }]] }
      });
    }

    console.log('[Telegram] Decision:', JSON.stringify(decision));

    // Handle actions
    if (decision.action === 'launch' && decision.projectIdx != null) {
      return launchProject(chatId, decision.projectIdx);
    }
    if (decision.action === 'stop' && decision.projectIdx != null) {
      return stopProject(chatId, decision.projectIdx);
    }
    if (decision.action === 'ceo') {
      return runCeoMeeting(chatId, decision.type);
    }
    if (decision.action === 'unknown') {
      return bot.sendMessage(chatId, `🤔 ${esc(decision.reason || 'Could not determine task')}`, {
        reply_markup: { inline_keyboard: [[{ text: '📦 Projects', callback_data: 'm:ps' }, { text: '🏠 Menu', callback_data: 'm' }]] }
      });
    }

    // Agent task — confirm
    const pIdx = parseInt(decision.projectIdx);
    const aIdx = parseInt(decision.agentIdx);
    const p = ctx.ALL_PROJECTS[pIdx];
    const a = ctx.agentTemplates[aIdx];

    if (!p || !a) {
      console.error('[Telegram] Bad indices. pIdx:', pIdx, 'aIdx:', aIdx);
      return bot.sendMessage(chatId, `🤔 Routing failed (project: ${pIdx}, agent: ${aIdx}). Pick manually:`, {
        reply_markup: { inline_keyboard: [[{ text: '📦 Projects', callback_data: 'm:ps' }, { text: '🏠 Menu', callback_data: 'm' }]] }
      });
    }

    const taskFinal = String(decision.task || taskText).slice(0, 200);
    chatStates[chatId] = { action: 'dispatch_pending', projectIdx: pIdx, agentIdx: aIdx, task: taskFinal };

    // Send confirmation WITHOUT Markdown to avoid silent failures from special chars
    await bot.sendMessage(chatId,
      `🧠 Dispatch Plan:\n\n` +
      `${a.emoji || '🤖'} ${a.name} → ${p.emoji || ''} ${p.name}\n` +
      `📝 ${taskFinal}\n` +
      `💡 ${decision.reason || ''}`,
      {
        reply_markup: { inline_keyboard: [
          [
            { text: '✅ Run it', callback_data: 'dp:go' },
            { text: '❌ Cancel', callback_data: 'm' },
          ]
        ]}
      }
    );
  } catch (e) {
    console.error('[Telegram] Dispatch error:', e.stack || e.message);
    bot.sendMessage(chatId, `❌ Dispatch error: ${esc(e.message)}`, {
      reply_markup: { inline_keyboard: [[{ text: '📦 Projects', callback_data: 'm:ps' }, { text: '🏠 Menu', callback_data: 'm' }]] }
    }).catch(() => {});
  }
}

// ─── ACTION HANDLERS ────────────────────────────────────────────────────────

function launchProject(chatId, projectIdx, msgId) {
  const p = ctx.ALL_PROJECTS[projectIdx];
  if (!p) return;

  if (isProjectRunning(p)) {
    const url = getProjectUrl(p);
    return editOrSend(chatId, msgId, `⚡ *${p.name}* is already running!${url ? '\n🌐 ' + url : ''}`, {
      reply_markup: { inline_keyboard: [[{ text: '◀ Back', callback_data: `p:${projectIdx}` }]] }
    });
  }

  ctx.launchProject(p.id, (err) => {
    if (err) return bot.sendMessage(chatId, `❌ Failed: ${err}`);
    bot.sendMessage(chatId, `🚀 *${p.name}* starting...`, { parse_mode: 'Markdown' });
    pollProjectReady(chatId, p, projectIdx);
  });
}

function pollProjectReady(chatId, project, projectIdx) {
  let attempts = 0;
  const check = setInterval(() => {
    attempts++;
    const state = ctx.runningProjects[project.id];
    if (state?.status === 'running') {
      clearInterval(check);
      const url = state.url ? `\n🖥 ${state.url}` : '';
      const lanUrl = state.lanUrl ? `\n📱 ${state.lanUrl}` : (state.url && ctx.LAN_IP ? `\n📱 ${state.url.replace('localhost', ctx.LAN_IP)}` : '');
      bot.sendMessage(chatId, `✅ *${project.name}* is running!${url}${lanUrl}`, {
        parse_mode: 'Markdown',
        reply_markup: { inline_keyboard: [[{ text: `Open ${project.name}`, callback_data: `p:${projectIdx}` }]] }
      });
    } else if (attempts > 30 || !state || state.status === 'error') {
      clearInterval(check);
      bot.sendMessage(chatId, `⚠️ *${project.name}* didn't start within 30s.`, {
        parse_mode: 'Markdown',
        reply_markup: { inline_keyboard: [[{ text: '📝 Logs', callback_data: `p:${projectIdx}:lg` }, { text: '🏠 Menu', callback_data: 'm' }]] }
      });
    }
  }, 1000);
}

function stopProject(chatId, projectIdx, msgId) {
  const p = ctx.ALL_PROJECTS[projectIdx];
  if (!p) return;

  ctx.stopProject(p.id, (err) => {
    if (err) return bot.sendMessage(chatId, `❌ ${err}`);
    bot.sendMessage(chatId, `🛑 *${p.name}* stopped.`, {
      parse_mode: 'Markdown',
      reply_markup: { inline_keyboard: [[{ text: `◀ ${p.name}`, callback_data: `p:${projectIdx}` }, { text: '🏠 Menu', callback_data: 'm' }]] }
    });
  });
}

function showLogs(chatId, projectIdx) {
  const p = ctx.ALL_PROJECTS[projectIdx];
  if (!p) return;
  const state = ctx.runningProjects[p.id];
  if (!state?.logs?.length) {
    return bot.sendMessage(chatId, `📝 No logs for *${p.name}*.`, {
      parse_mode: 'Markdown',
      reply_markup: { inline_keyboard: [[{ text: '◀ Back', callback_data: `p:${projectIdx}` }]] }
    });
  }
  const last = state.logs.slice(-20).join('\n').slice(-3000);
  bot.sendMessage(chatId, `📝 *${p.name}* logs:\n\`\`\`\n${last}\n\`\`\``, {
    parse_mode: 'Markdown',
    reply_markup: { inline_keyboard: [
      [{ text: '🔄 Refresh', callback_data: `p:${projectIdx}:lg` }, { text: '◀ Back', callback_data: `p:${projectIdx}` }]
    ]}
  });
}

function showImages(chatId, projectIdx) {
  const p = ctx.ALL_PROJECTS[projectIdx];
  if (!p) return;

  const imagesDir = path.join(p.dir, 'ai-images');
  if (!existsSync(imagesDir)) {
    return bot.sendMessage(chatId, `📁 No images for *${p.name}*.`, {
      parse_mode: 'Markdown',
      reply_markup: { inline_keyboard: [[{ text: '◀ Back', callback_data: `p:${projectIdx}` }]] }
    });
  }

  const files = readdirSync(imagesDir).filter(f => /\.(png|jpe?g|gif|webp)$/i.test(f)).slice(-10);
  if (!files.length) {
    return bot.sendMessage(chatId, `📁 No images in *${p.name}*/ai-images.`, {
      parse_mode: 'Markdown',
      reply_markup: { inline_keyboard: [[{ text: '◀ Back', callback_data: `p:${projectIdx}` }]] }
    });
  }

  bot.sendMessage(chatId, `🖼 Sending ${files.length} image(s)...`, { parse_mode: 'Markdown' });
  for (const file of files) {
    bot.sendPhoto(chatId, path.join(imagesDir, file), { caption: `${p.emoji || ''} ${p.name} — ${file}` })
      .catch(e => bot.sendMessage(chatId, `❌ ${file}: ${e.message}`));
  }
  // Send back button after images
  setTimeout(() => {
    bot.sendMessage(chatId, 'Done.', {
      reply_markup: { inline_keyboard: [[{ text: '◀ Back', callback_data: `p:${projectIdx}` }, { text: '🏠 Menu', callback_data: 'm' }]] }
    });
  }, files.length * 200 + 500);
}

// ─── Auto-send job output files ──────────────────────────────────────────────

function sendJobFiles(chatId, job, agent, project) {
  const dir = job.projectDir;
  const SENDABLE_EXT = /\.(pdf|png|jpe?g|gif|webp|svg|doc|docx|xls|xlsx|csv|html|txt|md|pptx?)$/i;

  // Collect files from job.filesWritten + parse output text for filenames
  const candidates = new Set(job.filesWritten || []);

  // Also extract filenames mentioned in output (e.g. "saved as `report.pdf`" or "filename.md")
  const allText = (job.events || []).filter(e => e.type === 'text').map(e => e.content).join('\n');
  const mentioned = allText.match(/[`"']?([a-zA-Z0-9_\-]+\.(pdf|png|jpe?g|gif|webp|md|html|csv|doc|docx|xls|xlsx|txt|pptx?))[`"']?/gi) || [];
  for (const m of mentioned) {
    const clean = m.replace(/[`"']/g, '');
    candidates.add(clean);
  }

  const sent = new Set();
  for (const file of candidates) {
    if (!SENDABLE_EXT.test(file)) continue;
    if (sent.has(file)) continue;

    // Try project root, then subdirs
    let filePath = path.join(dir, file);
    if (!existsSync(filePath)) {
      // Try common subdirs
      for (const sub of ['invoices', 'output', 'reports', 'ai-images', 'docs', 'presentations']) {
        const alt = path.join(dir, sub, path.basename(file));
        if (existsSync(alt)) { filePath = alt; break; }
      }
    }
    if (!existsSync(filePath)) continue;
    sent.add(file);

    const caption = `${agent.emoji || ''} ${agent.name} → ${project.emoji || ''} ${project.name}\n📄 ${path.basename(file)}`;

    if (/\.(png|jpe?g|gif|webp)$/i.test(file)) {
      bot.sendPhoto(chatId, filePath, { caption }).catch(e =>
        console.error(`[Telegram] Failed to send photo ${file}:`, e.message));
    } else {
      bot.sendDocument(chatId, filePath, { caption }).catch(e =>
        console.error(`[Telegram] Failed to send doc ${file}:`, e.message));
    }
  }

  if (sent.size > 0) console.log(`[Telegram] Sent ${sent.size} file(s) to chat`);
}

// ─── Agent task execution ────────────────────────────────────────────────────

function runAgentTask(chatId, projectIdx, agentIdx, task) {
  const p = ctx.ALL_PROJECTS[projectIdx];
  const a = ctx.agentTemplates[agentIdx];
  if (!p || !a) return bot.sendMessage(chatId, '❌ Project or agent not found.');

  const route = ctx.selectProvider(a.id);
  if (!route) {
    return bot.sendMessage(chatId, '❌ No API key for this agent tier.', {
      reply_markup: { inline_keyboard: [[{ text: '🏠 Menu', callback_data: 'm' }]] }
    });
  }

  const jobId = `tg-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const job = {
    id: jobId, projectId: p.id, agentId: a.id, task,
    state: 'running', events: [], sseClients: new Set(),
    provider: route.provider, model: route.model, tier: route.tier, useTools: route.useTools,
    startedAt: new Date().toISOString(), finishedAt: null,
  };
  ctx.agentJobs[jobId] = job;
  ctx.runAgentJob(jobId).catch(e => console.error('[Telegram] Job error:', e));

  bot.sendMessage(chatId,
    `⚡ *Job started*\n\n` +
    `${a.emoji || ''} *${a.name}* → ${p.emoji || ''} *${p.name}*\n` +
    `📝 _${task.slice(0, 200)}_\n` +
    `🔧 \`${route.model}\`\n\nI'll notify you when it's done.`,
    { parse_mode: 'Markdown' }
  );

  pollJobDone(chatId, jobId, a, p, projectIdx);
}

function pollJobDone(chatId, jobId, agent, project, projectIdx) {
  let attempts = 0;
  const check = setInterval(() => {
    attempts++;
    const job = ctx.agentJobs[jobId];
    if (!job || job.state === 'done') {
      clearInterval(check);
      const elapsed = job ? Math.round((new Date(job.finishedAt) - new Date(job.startedAt)) / 1000) : 0;
      const lastText = job?.events?.filter(e => e.type === 'text').slice(-1)[0]?.content || '';
      const summary = lastText.slice(-500);
      bot.sendMessage(chatId,
        `✅ *Job complete!*\n\n` +
        `${agent.emoji || ''} ${agent.name} → ${project.emoji || ''} ${project.name}\n` +
        `⏱ ${elapsed}s\n\n` +
        (summary ? `📄 Output:\n\`\`\`\n${summary}\n\`\`\`` : '(no text output)'),
        {
          parse_mode: 'Markdown',
          reply_markup: { inline_keyboard: [
            [{ text: `◀ ${project.name}`, callback_data: `p:${projectIdx}` }, { text: '🏠 Menu', callback_data: 'm' }]
          ]}
        }
      );

      // Auto-send generated files (PDFs, images, docs) to Telegram
      // Uses filesWritten + parses output text for mentioned filenames
      if (job) {
        // Set projectDir fallback from project object if not set by job
        if (!job.projectDir) job.projectDir = project.dir;
        sendJobFiles(chatId, job, agent, project);
      }
    } else if (job.state === 'error' || job.state === 'cancelled') {
      clearInterval(check);
      const lastErr = job.events?.filter(e => e.type === 'error').slice(-1)[0];
      const lastText = job.events?.filter(e => e.type === 'text').slice(-1)[0];
      const errMsg = lastErr?.message || lastErr?.content || lastText?.content || 'Unknown error';
      bot.sendMessage(chatId, `❌ Job ${job.state}.\n\`\`\`\n${errMsg.slice(-500)}\n\`\`\``, {
        parse_mode: 'Markdown',
        reply_markup: { inline_keyboard: [
          [{ text: '🔄 Retry', callback_data: `p:${projectIdx}:r:${ctx.agentTemplates.findIndex(a => a.id === agent.id)}` },
           { text: '🏠 Menu', callback_data: 'm' }]
        ]}
      });
    } else if (attempts > 300) {
      clearInterval(check);
      bot.sendMessage(chatId, `⚠️ Job still running after 5 min. Check dashboard.`, {
        reply_markup: { inline_keyboard: [[{ text: '🏠 Menu', callback_data: 'm' }]] }
      });
    }
  }, 1000);
}

// ─── CEO actions ─────────────────────────────────────────────────────────────

async function runCeoMeeting(chatId, type) {
  if (!['morning', 'afternoon'].includes(type)) return;

  bot.sendMessage(chatId, `🧑‍💼 Running *${type} CEO meeting*... This may take a minute.`, { parse_mode: 'Markdown' });

  try {
    const report = await ctx.runCeoMeeting(type);
    if (!report) return bot.sendMessage(chatId, '❌ CEO meeting failed.', {
      reply_markup: { inline_keyboard: [[{ text: '🏠 Menu', callback_data: 'm' }]] }
    });

    let text = `✅ *CEO ${type} meeting complete!*\n\n📊 *Health Scores:*\n`;

    if (report.projects) {
      for (const p of report.projects.slice(0, 10)) {
        const bar = '█'.repeat(p.healthScore || 0) + '░'.repeat(10 - (p.healthScore || 0));
        text += `${p.emoji || ''} ${p.name}: ${bar} ${p.healthScore}/10\n`;
      }
    }

    if (report.tasks?.length) {
      text += `\n📋 *${report.tasks.length} tasks assigned*\n`;
      for (const t of report.tasks.slice(0, 5)) {
        const tpl = ctx.agentTemplates.find(a => a.id === t.agentId);
        text += `• ${tpl?.emoji || ''} ${tpl?.name || t.agentId} → ${t.instruction?.slice(0, 60) || 'N/A'}\n`;
      }
      if (report.tasks.length > 5) text += `... +${report.tasks.length - 5} more\n`;
    }

    bot.sendMessage(chatId, text, {
      parse_mode: 'Markdown',
      reply_markup: { inline_keyboard: [
        [{ text: '📋 View Tasks', callback_data: 'ceo:t:0' }, { text: '🏠 Menu', callback_data: 'm' }]
      ]}
    });
  } catch (e) {
    bot.sendMessage(chatId, `❌ CEO error: ${e.message}`, {
      reply_markup: { inline_keyboard: [[{ text: '🏠 Menu', callback_data: 'm' }]] }
    });
  }
}

function showCeoTasks(chatId, msgId, page) {
  const tasks = ctx.loadCeoTasks();
  const active = tasks.filter(t => t.status === 'pending' || t.status === 'in-progress');

  if (!active.length) {
    return editOrSend(chatId, msgId, '📋 No pending CEO tasks.', {
      reply_markup: { inline_keyboard: [
        [{ text: '☀️ Run Morning', callback_data: 'ceo:m' }, { text: '🌤 Run Afternoon', callback_data: 'ceo:a' }],
        [{ text: '◀ Back', callback_data: 'm:ceo' }],
      ]}
    });
  }

  const start = page * PAGE_SIZE;
  const pageItems = active.slice(start, start + PAGE_SIZE);

  let text = `📋 *CEO Tasks* (${active.length})\n\n`;
  for (const t of pageItems) {
    const tpl = ctx.agentTemplates.find(a => a.id === t.agentId);
    const prj = ctx.ALL_PROJECTS.find(p => p.id === t.projectId);
    const icon = t.status === 'in-progress' ? '🔄' : '⏳';
    text += `${icon} ${tpl?.emoji || ''} *${tpl?.name || t.agentId}* → ${prj?.name || t.projectId}\n  _${t.instruction?.slice(0, 70) || 'N/A'}_\n\n`;
  }

  const nav = [];
  if (page > 0) nav.push({ text: '◀ Prev', callback_data: `ceo:t:${page - 1}` });
  if (start + PAGE_SIZE < active.length) nav.push({ text: 'Next ▶', callback_data: `ceo:t:${page + 1}` });

  const rows = [];
  if (nav.length) rows.push(nav);
  rows.push([{ text: '◀ CEO Menu', callback_data: 'm:ceo' }, { text: '🏠 Menu', callback_data: 'm' }]);

  editOrSend(chatId, msgId, text, { reply_markup: { inline_keyboard: rows } });
}

function showLatestReport(chatId) {
  // Just send pointer to dashboard — reports are too long for Telegram
  bot.sendMessage(chatId, `📊 *Latest CEO Report*\n\nReports are best viewed on the dashboard. Open the CEO Panel to see full health scores, tasks, and analysis.`, {
    parse_mode: 'Markdown',
    reply_markup: { inline_keyboard: [
      [{ text: '📋 View Tasks', callback_data: 'ceo:t:0' }],
      [{ text: '◀ CEO Menu', callback_data: 'm:ceo' }, { text: '🏠 Menu', callback_data: 'm' }],
    ]}
  });
}

// ─── CALLBACK ROUTER ─────────────────────────────────────────────────────────

function handleCallback(query) {
  const data = query.data;
  const chatId = query.message.chat.id;
  const msgId = query.message.message_id;

  // Clear text input state when user taps a button (but preserve dispatch_pending for dp:go)
  if (data !== 'dp:go') delete chatStates[chatId];

  bot.answerCallbackQuery(query.id).catch(() => {});

  // Main menu
  if (data === 'm') return showMainMenu(chatId, msgId);

  // Main menu sections
  if (data === 'm:ps') return showProjectCategories(chatId, msgId);
  if (data === 'm:st') return showStatus(chatId, msgId);
  if (data === 'm:ceo') return showCeoMenu(chatId, msgId);
  if (data === 'm:so') return showSocial(chatId, msgId);
  if (data === 'm:dp') return showDispatchPrompt(chatId, msgId);

  // Projects list: ps:<category>:<page>
  const psMatch = data.match(/^ps:(.+):(\d+)$/);
  if (psMatch) return showProjectList(chatId, msgId, psMatch[1], parseInt(psMatch[2]));

  // Dispatch confirm: dp:go — reads task from chatStates
  if (data === 'dp:go') {
    const pending = chatStates[chatId];
    if (!pending || pending.action !== 'dispatch_pending') {
      return bot.sendMessage(chatId, '⚠️ Dispatch expired. Try again.', {
        reply_markup: { inline_keyboard: [[{ text: '🏠 Menu', callback_data: 'm' }]] }
      });
    }
    const { projectIdx, agentIdx, task } = pending;
    delete chatStates[chatId];
    bot.editMessageText('⚡ Dispatching...', { chat_id: chatId, message_id: msgId }).catch(() => {});
    return runAgentTask(chatId, projectIdx, agentIdx, task);
  }

  // CEO routes
  if (data === 'ceo:m') return runCeoMeeting(chatId, 'morning');
  if (data === 'ceo:a') return runCeoMeeting(chatId, 'afternoon');
  if (data === 'ceo:rpt') return showLatestReport(chatId);
  const ceoTaskMatch = data.match(/^ceo:t:(\d+)$/);
  if (ceoTaskMatch) return showCeoTasks(chatId, msgId, parseInt(ceoTaskMatch[1]));

  // Project routes: p:<idx>[:action[:param[:param2]]]
  const pMatch = data.match(/^p:(\d+)(?::(.+))?$/);
  if (pMatch) {
    const pIdx = parseInt(pMatch[1]);
    const rest = pMatch[2] || '';

    if (!rest) return showProjectActions(chatId, msgId, pIdx);
    if (rest === 'l') return launchProject(chatId, pIdx, msgId);
    if (rest === 's') return stopProject(chatId, pIdx, msgId);
    if (rest === 'lg') return showLogs(chatId, pIdx);
    if (rest === 'im') return showImages(chatId, pIdx);

    // Agent picker: ag:<page>
    const agMatch = rest.match(/^ag:(\d+)$/);
    if (agMatch) return showAgentPicker(chatId, msgId, pIdx, parseInt(agMatch[1]));

    // Agent quick tasks menu: r:<agentIdx>
    const rMatch = rest.match(/^r:(\d+)$/);
    if (rMatch) return showQuickTasks(chatId, msgId, pIdx, parseInt(rMatch[1]));

    // Run quick task: q:<agentIdx>:<taskIdx>
    const qMatch = rest.match(/^q:(\d+):(\d+)$/);
    if (qMatch) {
      const aIdx = parseInt(qMatch[1]);
      const tIdx = parseInt(qMatch[2]);
      const a = ctx.agentTemplates[aIdx];
      const tasks = QUICK_TASKS[a?.id] || DEFAULT_QUICK_TASKS;
      const task = tasks[tIdx] || tasks[0];
      bot.editMessageText('⚡ Starting...', { chat_id: chatId, message_id: msgId }).catch(() => {});
      return runAgentTask(chatId, pIdx, aIdx, task);
    }

    // Custom task: ct:<agentIdx> — enter text input mode
    const ctMatch = rest.match(/^ct:(\d+)$/);
    if (ctMatch) {
      const aIdx = parseInt(ctMatch[1]);
      const a = ctx.agentTemplates[aIdx];
      const p = ctx.ALL_PROJECTS[pIdx];
      chatStates[chatId] = { action: 'awaiting_task', projectIdx: pIdx, agentIdx: aIdx };
      return editOrSend(chatId, msgId,
        `✏️ *Custom Task*\n\n${a?.emoji || ''} *${a?.name}* → ${p?.emoji || ''} *${p?.name}*\n\nType your task:`, {
        reply_markup: { inline_keyboard: [[{ text: '❌ Cancel', callback_data: `p:${pIdx}:r:${aIdx}` }]] }
      });
    }
  }
}

// ─── Public API (called from server.js) ──────────────────────────────────────

function sendImageToOwner(filePath, caption) {
  if (!bot || !ctx) return;
  const ownerId = ctx.getConfig().telegramOwnerId;
  if (!ownerId || !existsSync(filePath)) return;
  bot.sendPhoto(ownerId, filePath, {
    caption: caption || '🖼 New image generated',
    reply_markup: { inline_keyboard: [[{ text: '🏠 Menu', callback_data: 'm' }]] }
  }).catch(e => console.error('[Telegram] Send image error:', e.message));
}

// opts.plain: send without Markdown (safe for file names, underscores, emails).
function notifyOwner(text, opts = {}) {
  if (!bot || !ctx) return;
  const ownerId = ctx.getConfig().telegramOwnerId;
  if (!ownerId) return;
  const payload = { reply_markup: { inline_keyboard: [[{ text: '🏠 Menu', callback_data: 'm' }]] } };
  if (!opts.plain) payload.parse_mode = 'Markdown';
  bot.sendMessage(ownerId, String(text).slice(0, 4000), payload).catch(e => {
    if (opts.plain) return console.error('[Telegram] Notify error:', e.message);
    // Markdown parse failure → retry as plain text
    bot.sendMessage(ownerId, String(text).slice(0, 4000), { reply_markup: payload.reply_markup })
      .catch(e2 => console.error('[Telegram] Notify error:', e2.message));
  });
}

module.exports = { startBot, stopBot, sendImageToOwner, notifyOwner, newPairCode };
