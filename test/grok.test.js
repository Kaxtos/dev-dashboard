// Grok as the default assistant. The real `grok` program is not needed: a stand-in is put on
// the PATH of a sandboxed server. It answers the way Grok's documentation describes and
// writes down how it was called, so the tests can check what the dashboard sent it.

const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdirSync, writeFileSync, readFileSync, existsSync, chmodSync, realpathSync } = require('fs');
const path = require('path');
const { startServer, waitFor } = require('./helpers/server');

const SESSION = '11111111-2222-4333-8444-555555555555';

// The stand-in. `grok --version`, `grok models`, and a headless run (`-p`, request on stdin).
const FAKE_GROK = `
const fs = require('fs');
const path = require('path');
const args = process.argv.slice(2);
const here = __dirname;
if (args.includes('--version')) { console.log('grok 9.9.9 (stand-in)'); process.exit(0); }
if (args[0] === 'models') {
  if (!fs.existsSync(path.join(here, 'signed-in'))) console.log('You are not authenticated.\\n');
  console.log('Default model: stand-in\\n\\nAvailable models:\\n  * stand-in (default)');
  process.exit(0);
}
if (!args.includes('-p')) { console.error('Error: the stand-in only runs headless'); process.exit(1); }
let prompt = '';
process.stdin.on('data', d => { prompt += d; });
process.stdin.on('end', () => {
  fs.appendFileSync(path.join(here, 'calls.jsonl'), JSON.stringify({ args, prompt, cwd: process.cwd() }) + '\\n');
  const format = args[args.indexOf('--output-format') + 1];
  if (format === 'streaming-json') {
    const say = event => console.log(JSON.stringify(event));
    say({ type: 'thought', data: 'Thinking it over.' });
    say({ type: 'text', data: 'I changed ' });
    say({ type: 'text', data: 'the title.' });
    say({ type: 'tool_call', toolCallId: 'call_1', title: 'Edit', kind: 'edit', status: 'in_progress', toolName: 'search_replace', rawInput: { path: path.join(process.cwd(), 'index.html') }, content: [], locations: [] });
    // Like Grok, a headless run refuses what needs approval unless a rule or always-approve allows it
    const always = args.includes('--always-approve');
    const mayEdit = always || args.includes('Edit(./**)');
    if (!mayEdit) console.error('permission required: Edit index.html was not run, as a headless run cannot ask for approval');
    say({ type: 'tool_call_update', toolCallId: 'call_1', status: mayEdit ? 'completed' : 'failed', content: [], locations: [] });
    say({ type: 'tool_call', toolCallId: 'call_2', title: 'Shell', kind: 'execute', status: 'in_progress', toolName: 'run_terminal_cmd', rawInput: { command: 'npm test' }, content: [], locations: [] });
    if (!always) console.error('permission required: Bash npm test was not run, as a headless run cannot ask for approval');
    say({ type: 'tool_call_update', toolCallId: 'call_2', status: always ? 'completed' : 'failed', content: [], locations: [] });
    say({ type: 'text', data: 'Have a look.' });
    say({ type: 'end', stopReason: 'end_turn', sessionId: '${SESSION}', requestId: 'req_1' });
  } else if (format === 'json') {
    console.log(JSON.stringify({ text: 'A reply from the stand-in', stopReason: 'end_turn', sessionId: '${SESSION}' }));
  } else {
    console.log('OK');
  }
});
`;

let server;
let fakeDir;
let siteDir;

const calls = () => (existsSync(path.join(fakeDir, 'calls.jsonl'))
  ? readFileSync(path.join(fakeDir, 'calls.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line))
  : []);

test.before(async () => {
  server = await startServer({
    prepare(dirs) {
      fakeDir = path.join(dirs.home, 'fake-bin');
      mkdirSync(fakeDir, { recursive: true });
      writeFileSync(path.join(fakeDir, 'grok-fake.js'), FAKE_GROK);
      writeFileSync(path.join(fakeDir, 'grok.cmd'), `@"${process.execPath}" "%~dp0grok-fake.js" %*\r\n`);
      writeFileSync(path.join(fakeDir, 'grok'), `#!/bin/sh\nexec "${process.execPath}" "$(dirname "$0")/grok-fake.js" "$@"\n`);
      chmodSync(path.join(fakeDir, 'grok'), 0o755);
      const pathKey = Object.keys(process.env).find(key => key.toLowerCase() === 'path') || 'PATH';
      return { [pathKey]: `${fakeDir}${path.delimiter}${process.env[pathKey] || ''}` };
    },
  });
  siteDir = path.join(server.dirs.projects, 'site');
  mkdirSync(siteDir, { recursive: true });
  writeFileSync(path.join(siteDir, 'package.json'), JSON.stringify({ name: 'site', scripts: { start: 'node index.js' } }));
  writeFileSync(path.join(siteDir, 'index.html'), '<h1>Hello</h1>\n');
  const added = await server.api('/api/projects/import', { method: 'POST', body: { dirs: [siteDir] } });
  assert.equal(added.json.added[0].id, 'site');
});
test.after(() => server?.stop());

const config = async () => (await server.api('/api/config')).json;
const setConfig = body => server.api('/api/config', { method: 'POST', body });

test('Grok can be chosen as the default assistant, and an unknown choice falls back to Claude Code', async () => {
  assert.equal((await config()).defaultCli, 'claude', 'Claude Code at first');

  await setConfig({ defaultCli: 'grok' });
  const chosen = await config();
  assert.equal(chosen.defaultCli, 'grok');
  assert.equal(chosen.assistantName, 'Grok');
  assert.equal(chosen.instructionFile, 'AGENTS.md');

  await setConfig({ defaultCli: 'codex' });
  assert.equal((await config()).defaultCli, 'codex', 'Codex still works');
  assert.equal((await config()).instructionFile, 'AGENTS.md');

  await setConfig({ defaultCli: 'something-else' });
  const fallback = await config();
  assert.equal(fallback.defaultCli, 'claude');
  assert.equal(fallback.assistantName, 'Claude Code');
  assert.equal(fallback.instructionFile, 'CLAUDE.md');

  // The setup guide saves the same choice
  const done = await server.api('/api/setup/complete', { method: 'POST', body: { defaultCli: 'grok' } });
  assert.equal(done.json.defaultCli, 'grok');
  assert.equal((await config()).defaultCli, 'grok');
});

test('setup finds Grok and tells signed out from signed in', { timeout: 120000 }, async () => {
  const grok = async () => (await server.api('/api/setup/status')).json.tools.grok;
  const signedOut = await grok();
  assert.equal(signedOut.name, 'Grok');
  assert.equal(signedOut.installed, true);
  assert.equal(signedOut.version, '9.9.9');
  assert.equal(signedOut.signedIn, false);

  writeFileSync(path.join(fakeDir, 'signed-in'), '');
  assert.equal((await grok()).signedIn, true);

  // Only the three known assistants can be installed or signed in to from the page
  const unknown = await server.api('/api/setup/terminal', { method: 'POST', body: { tool: 'constructor', action: 'install' } });
  assert.equal(unknown.status, 400);
});

test('agents are installed for Grok in its own skills folder and called with a slash', async () => {
  await setConfig({ defaultCli: 'grok' });
  const template = (await server.api('/api/agents/templates')).json[0];
  const grokSkill = path.join(server.dirs.home, '.grok', 'skills', template.id);
  const claudeSkill = path.join(server.dirs.home, '.claude', 'skills', template.id);

  const installed = await server.api('/api/agents/install', { method: 'POST', body: { id: template.id } });
  assert.equal(installed.status, 200);
  assert.equal(installed.json.invoke, `/${template.id}`);
  assert.ok(installed.json.installedFor.includes('Grok'));
  assert.ok(installed.json.installedFor.includes('Claude Code'), 'other assistants on the computer still get it');

  // Grok lists a skill by the name and description at the top of SKILL.md
  const skill = readFileSync(path.join(grokSkill, 'SKILL.md'), 'utf8');
  assert.match(skill, /^---\nname: /);
  assert.match(skill, /\ndescription: /);
  assert.ok(existsSync(path.join(grokSkill, 'SOUL.md')));
  assert.ok(existsSync(path.join(claudeSkill, 'SKILL.md')));

  assert.equal((await server.api(`/api/agents/uninstall/${template.id}`, { method: 'DELETE' })).status, 200);
  assert.ok(!existsSync(grokSkill));
  assert.ok(!existsSync(claudeSkill));
});

test('the Build chat runs Grok, keeps the request off the command line, and respects Full access', { timeout: 120000 }, async () => {
  await setConfig({ defaultCli: 'grok', skipPermissions: false });

  async function send(message) {
    const before = (await server.api('/api/projects/site/chat')).json.messages.length;
    const sent = await server.api('/api/projects/site/chat', { method: 'POST', body: { message } });
    assert.equal(sent.status, 200, JSON.stringify(sent.json));
    const chat = await waitFor(async () => {
      const { json } = await server.api('/api/projects/site/chat');
      return !json.busy && json.messages.length === before + 2 ? json : null;
    }, 60000);
    assert.ok(chat, `Grok did not answer.\n${server.output()}`);
    return { chat, reply: chat.messages[chat.messages.length - 1], call: calls().pop() };
  }

  // A request that would be dangerous if it ever reached a shell
  const request = 'Make the title blue "; echo $HOME && rm -rf x | `whoami`';
  const first = await send(request);
  assert.equal(first.chat.assistant, 'Grok');
  assert.equal(first.reply.assistant, 'Grok');
  assert.equal(first.reply.error, undefined);
  // Grok reports a refused step on a separate channel, so where that line lands can vary
  const blocked = part => /^Blocked: /.test(part.label || '');
  assert.deepEqual(first.reply.parts.filter(part => !blocked(part)), [
    { type: 'text', text: 'I changed the title.' },
    { type: 'step', label: 'Edited index.html' },
    { type: 'step', label: 'Did not run: npm test' },
    { type: 'text', text: 'Have a look.' },
  ]);
  assert.equal(first.reply.parts.filter(blocked).length, 1, 'the refused step is shown once');

  assert.ok(first.call.prompt.endsWith(request), 'the request arrives on stdin, unchanged');
  assert.ok(!first.call.args.join(' ').includes('title blue'), 'and is not on the command line');
  // realpath: on macOS the temporary folder is reached through a link (/var -> /private/var)
  assert.equal(realpathSync(first.call.cwd), realpathSync(siteDir), 'Grok runs in the project folder');
  // Edits inside the project folder are allowed by a rule; nothing else is
  assert.deepEqual(first.call.args, ['--output-format', 'streaming-json', '--permission-mode', 'acceptEdits', '--allow', 'Edit(./**)', '-p']);

  // The second message continues the same Grok session
  const second = await send('Now make it bigger');
  assert.deepEqual(second.call.args, ['--output-format', 'streaming-json', '--permission-mode', 'acceptEdits', '--allow', 'Edit(./**)', '--resume', SESSION, '-p']);
  assert.equal(second.call.prompt, 'Now make it bigger');

  // Full access is passed on only when the user has switched it on
  await setConfig({ skipPermissions: true });
  const third = await send('Run the tests');
  assert.ok(third.call.args.includes('--always-approve'));
  assert.ok(!third.call.args.includes('--permission-mode'));
  assert.ok(!third.call.args.includes('--allow'));
  assert.ok(!third.reply.parts.some(part => /Blocked/.test(part.label || '')));
  assert.ok(third.reply.parts.some(part => part.label === 'Ran: npm test'), 'the command is shown as run');
  await setConfig({ skipPermissions: false });

  // Starting over forgets the Grok session too
  await server.api('/api/projects/site/chat/reset', { method: 'POST' });
  const fresh = await send('Hello again');
  assert.ok(!fresh.call.args.includes('--resume'));
});
