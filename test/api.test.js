// Runs the real server in a sandbox and checks the rules that protect the user: who may call
// it, what it may read, and what it may overwrite or delete.

const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync } = require('fs');
const path = require('path');
const { startServer, freePort, waitFor } = require('./helpers/server');

let server;
let shopDir;

test.before(async () => {
  server = await startServer();
  // A project to work on, and a folder beside it whose name starts the same way
  shopDir = path.join(server.dirs.projects, 'shop');
  mkdirSync(shopDir, { recursive: true });
  mkdirSync(path.join(server.dirs.projects, 'shop-backup'));
  writeFileSync(path.join(shopDir, 'package.json'), JSON.stringify({ name: 'shop', scripts: { start: 'node index.js' } }));
  writeFileSync(path.join(shopDir, 'notes.md'), 'inside the project\n');
  writeFileSync(path.join(server.dirs.projects, 'shop-backup', 'secret.md'), 'outside the project\n');
  const added = await server.api('/api/projects/import', { method: 'POST', body: { dirs: [shopDir] } });
  assert.equal(added.json.added[0].id, 'shop');
});
test.after(() => server?.stop());

// ── Who may call the API ──

test('pages on this computer may call the API; everything else is refused', async () => {
  const status = async options => (await server.api('/api/projects', options)).status;
  assert.equal(await status({}), 200, 'no Origin (a local program)');
  assert.equal(await status({ origin: 'http://localhost:4011' }), 200);
  assert.equal(await status({ origin: 'http://127.0.0.1:4011' }), 200);
  assert.equal(await status({ origin: 'https://evil.example.com' }), 403, 'a website');
  assert.equal(await status({ origin: 'http://192.168.1.50' }), 403, 'a device on the network');
  assert.equal(await status({ origin: 'http://some-pc:8080' }), 403, 'a machine name');
  assert.equal(await status({ origin: 'https://pc.tail1234.ts.net' }), 403, 'a Tailscale address');
});

test('a request that names another host is refused (DNS rebinding)', async () => {
  assert.equal((await server.api('/api/projects', { host: 'evil.example.com' })).status, 403);
  assert.equal((await server.api('/api/projects', { host: '192.168.1.50:5330' })).status, 403);
});

test('remote access is off at first, cannot be switched on from the network, and works when on', async () => {
  const config = async () => (await server.api('/api/config')).json;
  assert.equal((await config()).remoteAccess, false);
  assert.equal((await config()).shareProjectsOnNetwork, false);

  const fromNetwork = await server.api('/api/config', { method: 'POST', body: { remoteAccess: true }, origin: 'http://192.168.1.50' });
  assert.equal(fromNetwork.status, 403);
  assert.equal((await config()).remoteAccess, false);

  await server.api('/api/config', { method: 'POST', body: { remoteAccess: true }, origin: 'http://localhost:4011' });
  const allowed = await waitFor(async () => (await server.api('/api/projects', { origin: 'http://192.168.1.50' })).status === 200, 5000, 200);
  assert.ok(allowed, 'a network address is accepted once remote access is on');
  assert.equal((await server.api('/api/projects', { origin: 'https://evil.example.com' })).status, 403, 'a website is still refused');

  await server.api('/api/config', { method: 'POST', body: { remoteAccess: false } });
  const refused = await waitFor(async () => (await server.api('/api/projects', { origin: 'http://192.168.1.50' })).status === 403, 5000, 200);
  assert.ok(refused, 'and refused again once it is off');
});

// ── Settings ──

test('the settings never return a saved key in full', async () => {
  const key = 'gsk_test_0123456789abcdefghijklmnop';
  await server.api('/api/config', { method: 'POST', body: { groqApiKey: key } });
  const config = (await server.api('/api/config')).json;
  assert.equal(config.hasGroqKey, true);
  assert.ok(!JSON.stringify(config).includes(key));
  await server.api('/api/config', { method: 'POST', body: { groqApiKey: '' } });
});

// ── Project files ──

test('the file viewer reads inside the project folder only', async () => {
  const read = async file => (await server.api(`/api/projects/shop/files/content?path=${encodeURIComponent(file)}`)).status;
  assert.equal(await read('notes.md'), 200);
  assert.equal(await read('../shop-backup/secret.md'), 403, 'a folder beside it with a longer name');
  assert.equal(await read('../../config/config.json'), 403, 'a folder above it');
});

test('saving keys changes only the edited lines of .env', async () => {
  const envFile = path.join(shopDir, '.env');
  const original = '# my keys\nSTRIPE_KEY="sk test"   # sandbox\n\nexport PORT=3000\n';
  writeFileSync(envFile, original);

  const vars = (await server.api('/api/projects/shop/env')).json.vars;
  assert.deepEqual(vars, [{ key: 'STRIPE_KEY', value: 'sk test' }, { key: 'PORT', value: '3000' }]);

  await server.api('/api/projects/shop/env', { method: 'POST', body: { vars, replace: true } });
  assert.equal(readFileSync(envFile, 'utf8'), original, 'saving with no changes');

  const edited = [{ key: 'STRIPE_KEY', value: 'sk live' }, { key: 'PORT', value: '3000' }, { key: 'NEW_KEY', value: 'abc' }];
  assert.equal((await server.api('/api/projects/shop/env', { method: 'POST', body: { vars: edited, replace: true } })).status, 200);
  assert.equal(readFileSync(envFile, 'utf8'), "# my keys\nSTRIPE_KEY='sk live'   # sandbox\n\nexport PORT=3000\nNEW_KEY=abc\n");

  assert.equal((await server.api('/api/projects/shop/env', { method: 'POST', body: { vars: [{ key: 'bad key', value: '1' }], replace: true } })).status, 400);
});

// ── Agents ──

test('an agent is never installed over, or deleted with, the user\'s own skill without asking', async () => {
  const id = (await server.api('/api/agents/templates')).json[0].id;
  const skillDir = path.join(server.dirs.home, '.claude', 'skills', id);
  const skillFile = path.join(skillDir, 'SKILL.md');
  const install = body => server.api('/api/agents/install', { method: 'POST', body: { id, ...body } });
  const uninstall = (query = '') => server.api(`/api/agents/uninstall/${id}${query}`, { method: 'DELETE' });

  // The user already has their own skill under the same name
  mkdirSync(skillDir, { recursive: true });
  writeFileSync(skillFile, 'MY OWN SKILL\n');

  const refused = await install({});
  assert.equal(refused.status, 409);
  assert.equal(refused.json.error, 'skill_exists');
  assert.equal(readFileSync(skillFile, 'utf8'), 'MY OWN SKILL\n');

  assert.equal((await uninstall()).status, 409, 'deleting it is refused too');
  assert.ok(existsSync(skillFile));

  // After the user agrees, it is replaced and their version is kept as a backup
  assert.equal((await install({ replace: true })).status, 200);
  assert.notEqual(readFileSync(skillFile, 'utf8'), 'MY OWN SKILL\n');
  const backup = readdirSync(skillDir).find(name => name.startsWith('SKILL.md.backup-'));
  assert.ok(backup, 'a backup file was made');
  assert.equal(readFileSync(path.join(skillDir, backup), 'utf8'), 'MY OWN SKILL\n');

  // The dashboard's own untouched copy can be reinstalled and removed freely
  assert.equal((await install({})).status, 200);
  assert.equal((await uninstall('?force=1')).status, 200); // the backup file makes this folder "changed"
  assert.ok(!existsSync(skillDir));
  assert.equal((await install({})).status, 200);
  assert.equal((await uninstall()).status, 200);
  assert.ok(!existsSync(skillDir));

  // An agent the user edited needs a confirmation before it is deleted
  assert.equal((await install({})).status, 200);
  writeFileSync(path.join(skillDir, 'SOUL.md'), 'my edits\n');
  assert.equal((await uninstall()).status, 409);
  assert.ok(existsSync(skillDir));
  assert.equal((await uninstall('?force=1')).status, 200);
  assert.ok(!existsSync(skillDir));
});

// ── Launching ──

test('a launched project stays on this computer unless sharing is switched on', async () => {
  // A stand-in dev server: it prints the flags it was started with, then listens
  const port = await freePort();
  const siteDir = path.join(server.dirs.projects, 'demo-site');
  mkdirSync(siteDir);
  writeFileSync(path.join(siteDir, 'package.json'), JSON.stringify({ name: 'demo-site', scripts: { dev: 'node vite-fake.js' }, devDependencies: { vite: '^6.0.0' } }));
  writeFileSync(path.join(siteDir, 'vite-fake.js'), [
    "console.log('FLAGS=' + JSON.stringify(process.argv.slice(2)));",
    `require('http').createServer((req, res) => res.end('ok')).listen(${port}, '127.0.0.1', () => console.log('Local: http://localhost:${port}/'));`,
  ].join('\n'));
  await server.api('/api/projects/import', { method: 'POST', body: { dirs: [siteDir] } });

  async function launchAndReadFlags() {
    assert.equal((await server.api('/api/projects/demo-site/launch', { method: 'POST' })).status, 200);
    let last = null;
    const running = await waitFor(async () => {
      const { json } = await server.api('/api/projects/demo-site/logs');
      if (json.logs.length || !last) last = json; // kept for the failure message below
      const text = JSON.stringify(json.logs);
      const flags = /FLAGS=(\[.*?\])/.exec(text.replace(/\\"/g, '"'));
      return flags && json.status === 'running' ? JSON.parse(flags[1]) : null;
    });
    assert.ok(running, `the project did not start. What it printed: ${JSON.stringify(last)}\n${server.output()}`);
    const card = (await server.api('/api/projects')).json.find(p => p.id === 'demo-site');
    await server.api('/api/projects/demo-site/stop', { method: 'POST' });
    await waitFor(async () => !(await server.api('/api/projects')).json.find(p => p.id === 'demo-site').running, 15000);
    return { flags: running, lanUrl: card.lanUrl, url: card.url };
  }

  const kept = await launchAndReadFlags();
  assert.deepEqual(kept.flags, [], 'no network flag is added');
  assert.equal(kept.lanUrl, null);
  assert.equal(kept.url, `http://localhost:${port}`);

  await server.api('/api/config', { method: 'POST', body: { shareProjectsOnNetwork: true } });
  const shared = await launchAndReadFlags();
  assert.deepEqual(shared.flags, ['--host']);
  await server.api('/api/config', { method: 'POST', body: { shareProjectsOnNetwork: false } });
});
