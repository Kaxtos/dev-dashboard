// ─── Project chat ─────────────────────────────────────────────────────────────
// The chat panel of the Build view: the user types a request, the default assistant
// (Claude Code, Codex or Grok) carries it out in the project folder, and the reply is streamed
// back as it is written. Each project keeps one conversation, saved in the data folder, and
// the assistant's own session is resumed on every message so it remembers what came before.

const { spawn } = require('child_process');
const path = require('path');
const { existsSync, mkdirSync, readFileSync, writeFileSync, unlinkSync } = require('fs');
const { killTree } = require('./platform');

const MAX_MESSAGES = 200;        // per project, oldest dropped first
const MAX_MESSAGE_CHARS = 20000; // one request from the user
const SESSION_ID = /^[\w-]{8,80}$/;
const CLI_NAMES = { claude: 'Claude Code', codex: 'Codex', grok: 'Grok' };
// What Grok may do when Full access is off: create and edit files inside the project folder.
// A single-task Grok run refuses every step that needs approval, and its acceptEdits mode does
// not cover such runs, so the edits are allowed by a rule. The quotes are for the shell.
const GROK_EDIT_ONLY = ['--permission-mode', 'acceptEdits', '--allow', '"Edit(./**)"'];

function attachChat(app, { getProject, getConfig, defaultCli, dataDir }) {
  const dir = path.join(dataDir, 'chats');
  mkdirSync(dir, { recursive: true });

  // projectId -> { messages, sessions: { claude, codex, grok }, proc, current, clients:Set, stopped }
  const chats = new Map();

  const fileFor = id => path.join(dir, `${id.replace(/[^\w.-]/g, '_')}.json`);

  function chatFor(id) {
    let chat = chats.get(id);
    if (chat) return chat;
    chat = { messages: [], sessions: {}, proc: null, current: null, clients: new Set(), stopped: false };
    try {
      const saved = JSON.parse(readFileSync(fileFor(id), 'utf8'));
      if (Array.isArray(saved.messages)) chat.messages = saved.messages;
      if (saved.sessions && typeof saved.sessions === 'object') chat.sessions = saved.sessions;
    } catch { /* no conversation yet */ }
    chats.set(id, chat);
    return chat;
  }

  function save(id, chat) {
    if (chat.messages.length > MAX_MESSAGES) chat.messages = chat.messages.slice(-MAX_MESSAGES);
    try { writeFileSync(fileFor(id), JSON.stringify({ sessions: chat.sessions, messages: chat.messages }, null, 2)); }
    catch (err) { console.error('[Chat] Could not save the conversation:', err.message); }
  }

  function emit(chat, event) {
    const line = `data: ${JSON.stringify(event)}\n\n`;
    for (const res of chat.clients) res.write(line);
  }

  // Add to the reply being written: text joins the last text part, a step is its own part.
  function addText(chat, text) {
    if (!text || !chat.current) return;
    const parts = chat.current.parts;
    const last = parts[parts.length - 1];
    if (last && last.type === 'text') last.text += text; else parts.push({ type: 'text', text });
    emit(chat, { type: 'text', text });
  }
  function addStep(chat, label) {
    if (!label || !chat.current) return;
    chat.current.parts.push({ type: 'step', label });
    emit(chat, { type: 'step', label });
  }

  const shortPath = (file, root) => {
    const rel = path.relative(root, String(file || ''));
    return (rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel : path.basename(String(file || ''))).replace(/\\/g, '/');
  };
  const clip = (text, max = 90) => { const flat = String(text || '').replace(/\s+/g, ' ').trim(); return flat.length > max ? `${flat.slice(0, max)}…` : flat; };

  // One line of what the assistant just did, in plain words. Returns null for housekeeping tools.
  function claudeStep(name, input, root) {
    switch (name) {
      case 'Write': return { label: `Wrote ${shortPath(input.file_path, root)}`, changed: true };
      case 'Edit':
      case 'MultiEdit': return { label: `Edited ${shortPath(input.file_path, root)}`, changed: true };
      case 'NotebookEdit': return { label: `Edited ${shortPath(input.notebook_path, root)}`, changed: true };
      case 'Read': return { label: `Read ${shortPath(input.file_path, root)}` };
      case 'Bash':
      case 'PowerShell': return { label: `Ran: ${clip(input.command)}`, changed: true };
      case 'Glob':
      case 'Grep': return { label: 'Looked through the project files' };
      case 'WebSearch': return { label: `Searched the web for ${clip(input.query, 60)}` };
      case 'WebFetch': return { label: `Read ${clip(input.url, 70)}` };
      case 'Task':
      case 'Agent': return { label: 'Asked a helper agent' };
      default: return null;
    }
  }

  function handleClaudeEvent(chat, ev, root) {
    if (ev.session_id && SESSION_ID.test(ev.session_id)) chat.sessions.claude = ev.session_id;
    if (ev.type === 'stream_event' && ev.event?.type === 'content_block_delta' && ev.event.delta?.type === 'text_delta') {
      chat.sawDeltas = true;
      addText(chat, ev.event.delta.text);
    } else if (ev.type === 'stream_event' && ev.event?.type === 'content_block_start' && ev.event.content_block?.type === 'text') {
      // A new paragraph of text after some steps: keep it apart from the text before
      const parts = chat.current?.parts || [];
      if (parts.length && parts[parts.length - 1].type === 'text') addText(chat, '\n\n');
    } else if (ev.type === 'assistant' && Array.isArray(ev.message?.content)) {
      for (const block of ev.message.content) {
        if (block.type === 'text' && !chat.sawDeltas) addText(chat, block.text);
        if (block.type === 'tool_use') {
          const step = claudeStep(block.name, block.input || {}, root);
          if (step) { addStep(chat, step.label); if (step.changed) chat.changed = true; }
        }
      }
    } else if (ev.type === 'user' && Array.isArray(ev.message?.content)) {
      for (const block of ev.message.content) {
        const text = typeof block.content === 'string' ? block.content : JSON.stringify(block.content || '');
        if (block.type === 'tool_result' && block.is_error && /permission|not allowed|requires approval|haven't granted/i.test(text)) {
          addStep(chat, 'Blocked: that step needs "Full access", which is off (see Settings)');
        }
      }
    } else if (ev.type === 'result') {
      if (ev.is_error && !chat.current.parts.some(p => p.type === 'text')) chat.failure = clip(ev.result || 'The assistant stopped with an error.', 300);
    }
  }

  // Codex prints one JSON event per line with --json.
  function handleCodexEvent(chat, ev, root) {
    const id = ev.thread_id || ev.session_id;
    if (id && SESSION_ID.test(id)) chat.sessions.codex = id;
    const item = ev.item;
    if (ev.type === 'item.completed' && item) {
      if (item.type === 'agent_message' && item.text) addText(chat, (chat.current.parts.some(p => p.type === 'text') ? '\n\n' : '') + item.text);
      if (item.type === 'file_change') {
        for (const change of item.changes || []) addStep(chat, `Edited ${shortPath(change.path, root)}`);
        chat.changed = true;
      }
    } else if (ev.type === 'item.started' && item?.type === 'command_execution') {
      addStep(chat, `Ran: ${clip(item.command)}`);
      chat.changed = true;
    } else if (ev.type === 'error' || ev.type === 'turn.failed') {
      chat.failure = clip(ev.message || ev.error?.message || 'Codex stopped with an error.', 300);
    }
  }

  // Grok prints one JSON event per line with --output-format streaming-json:
  //   {"type":"text","data":"..."}   {"type":"tool_call","toolName":"read_file","kind":"read","rawInput":{...}}
  //   {"type":"end","sessionId":"..."}   {"type":"error","message":"..."}
  function grokStep(ev, root) {
    const input = ev.rawInput && typeof ev.rawInput === 'object' ? ev.rawInput : {};
    const file = ev.locations?.[0]?.path || input.path || input.file_path || input.target_file;
    const name = String(ev.toolName || '');
    const kind = String(ev.kind || '');
    if (kind === 'execute' || name === 'run_terminal_cmd') {
      const command = clip(input.command || ev.title);
      return { label: `Ran: ${command}`, refused: `Did not run: ${command}`, changed: true };
    }
    if (['edit', 'delete', 'move'].includes(kind) || ['search_replace', 'write', 'hashline_edit'].includes(name)) {
      const what = file ? shortPath(file, root) : 'a file';
      return { label: `Edited ${what}`, refused: `Could not edit ${what}`, changed: true };
    }
    if (kind === 'read' || name === 'read_file') return { label: file ? `Read ${shortPath(file, root)}` : 'Read a file' };
    if (name === 'web_search') return { label: input.query ? `Searched the web for ${clip(input.query, 60)}` : 'Searched the web' };
    if (kind === 'fetch' || name === 'web_fetch') return { label: input.url ? `Read ${clip(input.url, 70)}` : 'Read a web page' };
    if (kind === 'search' || ['grep', 'list_dir', 'glob'].includes(name)) return { label: 'Looked through the project files' };
    if (name === 'task') return { label: 'Asked a helper agent' };
    return null;
  }

  // An edit or a command is shown once Grok says how it ended, so a refused step is never
  // reported as done.
  function settleGrokStep(chat, step, done) {
    addStep(chat, done ? step.label : step.refused);
    if (done) chat.changed = true;
  }
  // Steps Grok never reported the end of: done, unless it said a step was refused
  function flushGrokSteps(chat) {
    for (const step of chat.pendingSteps.values()) settleGrokStep(chat, step, !chat.blockedNoted);
    chat.pendingSteps.clear();
  }

  function handleGrokEvent(chat, ev, root) {
    if (ev.type === 'text' && typeof ev.data === 'string') {
      addText(chat, ev.data);
    } else if (ev.type === 'tool_call') {
      if (ev.toolCallId && chat.seenCalls.has(ev.toolCallId)) return;
      if (ev.toolCallId) chat.seenCalls.add(ev.toolCallId);
      const step = grokStep(ev, root);
      if (!step) return;
      if (step.changed && ev.toolCallId && !['completed', 'failed'].includes(ev.status)) chat.pendingSteps.set(ev.toolCallId, step);
      else if (step.changed) settleGrokStep(chat, step, ev.status !== 'failed');
      else addStep(chat, step.label);
    } else if (ev.type === 'tool_call_update') {
      const step = chat.pendingSteps.get(ev.toolCallId);
      if (!step || !['completed', 'failed'].includes(ev.status)) return;
      chat.pendingSteps.delete(ev.toolCallId);
      settleGrokStep(chat, step, ev.status === 'completed');
    } else if (ev.type === 'end') {
      flushGrokSteps(chat);
      const id = ev.sessionId || ev.session_id;
      if (id && SESSION_ID.test(id)) chat.sessions.grok = id;
    } else if (ev.type === 'error') {
      chat.failure = clip(ev.message || 'Grok stopped with an error.', 300);
    }
  }

  const HANDLERS = { claude: handleClaudeEvent, codex: handleCodexEvent, grok: handleGrokEvent };
  const currentCli = () => (Object.hasOwn(CLI_NAMES, defaultCli()) ? defaultCli() : 'claude');

  function run(projectId, project, chat, text) {
    const cli = currentCli();
    const cliName = CLI_NAMES[cli];
    const fullAccess = !!getConfig().skipPermissions;
    const session = SESSION_ID.test(chat.sessions[cli] || '') ? chat.sessions[cli] : null;

    // The request goes in through stdin, so nothing the user types reaches the command line.
    const preview = project.defaultPort ? ` at http://localhost:${project.defaultPort}` : '';
    const prompt = session ? text : [
      `[Note from the dashboard: you are talking with this project's owner in a chat panel beside a live preview of the project${preview}.`,
      'Make the changes they ask for directly in this folder. Keep replies short and in plain language: say what you changed and what to look at.',
      'The preview reloads by itself after you change files, so there is no need to tell them to refresh.',
      'Do not start, stop or restart the dev server yourself; the dashboard does that.]',
      '',
      text,
    ].join('\n');

    const args = cli === 'grok'
      // Edits are allowed, anything else that needs approval is refused, unless Full access is on.
      // `-p` comes last with no value, so the request is read from stdin.
      ? ['--output-format', 'streaming-json',
        ...(fullAccess ? ['--always-approve'] : GROK_EDIT_ONLY),
        ...(session ? ['--resume', session] : []), '-p']
      : cli === 'codex'
      ? ['exec', ...(session ? ['resume', session] : []), '--json', '--skip-git-repo-check',
        ...(fullAccess ? ['--dangerously-bypass-approvals-and-sandbox'] : session ? ['-c', 'sandbox_mode=workspace-write'] : ['-s', 'workspace-write']), '-']
      : ['-p', '-', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
        ...(fullAccess ? ['--dangerously-skip-permissions'] : ['--permission-mode', 'acceptEdits']),
        ...(session ? ['--resume', session] : [])];

    chat.current = { id: `a-${Date.now()}`, role: 'assistant', assistant: cliName, parts: [], ts: new Date().toISOString() };
    chat.sawDeltas = false; chat.changed = false; chat.failure = null; chat.stopped = false;
    chat.seenCalls = new Set(); chat.pendingSteps = new Map(); chat.blockedNoted = false;
    emit(chat, { type: 'start', message: chat.current });

    const proc = spawn(cli, args, { cwd: project.dir, env: { ...process.env }, windowsHide: true, shell: true });
    chat.proc = proc;
    proc.stdin.on('error', () => {});
    proc.stdin.write(prompt);
    proc.stdin.end();

    let buffer = '', stderr = '';
    proc.stdout.on('data', data => {
      buffer += data.toString();
      let nl;
      while ((nl = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line) continue;
        let ev;
        try { ev = JSON.parse(line); } catch { continue; } // not an event: banners, warnings
        try { HANDLERS[cli](chat, ev, project.dir); }
        catch (err) { console.error('[Chat] Could not read an event:', err.message); }
      }
    });
    proc.stderr.on('data', data => {
      stderr = (stderr + data.toString()).slice(-2000);
      // Grok reports a step it was not allowed to take on stderr: "permission required: ... was not run"
      if (cli === 'grok' && !chat.blockedNoted && /permission required:/i.test(stderr)) {
        chat.blockedNoted = true;
        addStep(chat, 'Blocked: that step needs "Full access", which is off (see Settings)');
      }
    });

    const finish = (failure) => {
      if (chat.proc !== proc) return;
      chat.proc = null;
      const message = chat.current;
      chat.current = null;
      const wroteSomething = message.parts.length > 0;
      if (chat.stopped) message.parts.push({ type: 'step', label: 'Stopped' });
      else if (failure && !wroteSomething) message.error = failure;
      chat.messages.push(message);
      save(projectId, chat);
      emit(chat, { type: 'done', message, changed: chat.changed });
    };

    proc.on('error', err => finish(`${cliName} could not be started (${err.message}). Open Settings and check that it is installed and signed in.`));
    proc.on('close', code => {
      if (chat.proc === proc && chat.current) flushGrokSteps(chat);
      if (chat.failure) return finish(chat.failure);
      if (code !== 0) {
        const lines = stderr.replace(/\x1b\[[0-9;]*m/g, '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
        // Grok follows its "Error: ..." line with advice, so the last line is not the reason there
        const lastLine = (cli === 'grok' && lines.filter(l => /^error:/i.test(l)).pop()) || lines.pop();
        // A session the assistant no longer has: forget it so the next message starts fresh
        if (session && /session|conversation|thread/i.test(lastLine || '')) delete chat.sessions[cli];
        return finish(`${cliName} stopped without an answer${lastLine ? `: ${clip(lastLine, 200)}` : ''}. Open Settings and use "Send a test message" to check the sign-in.`);
      }
      finish(null);
    });
  }

  const withProject = (req, res) => {
    const project = getProject(req.params.id);
    if (!project) { res.status(404).json({ error: 'Project not found' }); return null; }
    return project;
  };

  // The conversation so far, and the reply being written if there is one
  app.get('/api/projects/:id/chat', (req, res) => {
    const project = withProject(req, res); if (!project) return;
    const chat = chatFor(project.id);
    const cli = currentCli();
    res.json({
      messages: chat.messages,
      current: chat.current,
      busy: !!chat.proc,
      assistant: CLI_NAMES[cli],
      fullAccess: !!getConfig().skipPermissions,
    });
  });

  app.get('/api/projects/:id/chat/stream', (req, res) => {
    const project = withProject(req, res); if (!project) return;
    const chat = chatFor(project.id);
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();
    res.write(': connected\n\n');
    chat.clients.add(res);
    const ping = setInterval(() => res.write(': ping\n\n'), 25000);
    req.on('close', () => { clearInterval(ping); chat.clients.delete(res); });
  });

  app.post('/api/projects/:id/chat', (req, res) => {
    const project = withProject(req, res); if (!project) return;
    const text = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
    if (!text) return res.status(400).json({ error: 'Type a message first.' });
    if (text.length > MAX_MESSAGE_CHARS) return res.status(400).json({ error: 'That message is too long. Split it into smaller requests.' });
    if (!existsSync(project.dir)) return res.status(400).json({ error: `The project folder is missing: ${project.dir}` });
    const chat = chatFor(project.id);
    if (chat.proc) return res.status(409).json({ error: 'The assistant is still working on the last message. Wait for it, or press Stop.' });

    const message = { id: `u-${Date.now()}`, role: 'user', parts: [{ type: 'text', text }], ts: new Date().toISOString() };
    chat.messages.push(message);
    save(project.id, chat);
    emit(chat, { type: 'user', message });
    try { run(project.id, project, chat, text); }
    catch (err) { return res.status(500).json({ error: `The assistant could not be started: ${err.message}` }); }
    res.json({ ok: true, message });
  });

  app.post('/api/projects/:id/chat/stop', (req, res) => {
    const project = withProject(req, res); if (!project) return;
    const chat = chatFor(project.id);
    if (!chat.proc) return res.json({ ok: true, stopped: false });
    chat.stopped = true;
    killTree(chat.proc.pid, () => {});
    res.json({ ok: true, stopped: true });
  });

  // Start over: forgets the conversation here and the assistant's memory of it
  app.post('/api/projects/:id/chat/reset', (req, res) => {
    const project = withProject(req, res); if (!project) return;
    const chat = chatFor(project.id);
    if (chat.proc) return res.status(409).json({ error: 'Stop the assistant first.' });
    chat.messages = []; chat.sessions = {};
    try { unlinkSync(fileFor(project.id)); } catch { /* nothing saved */ }
    emit(chat, { type: 'reset' });
    res.json({ ok: true });
  });
}

module.exports = { attachChat };
