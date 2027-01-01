// "Add Existing" works out how to start a project from the files in its folder.

const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = require('fs');
const os = require('os');
const path = require('path');
const { detectProject } = require('../project-import');

let root;
function project(name, files) {
  const dir = path.join(root, name);
  mkdirSync(dir, { recursive: true });
  for (const [file, content] of Object.entries(files)) writeFileSync(path.join(dir, file), typeof content === 'string' ? content : JSON.stringify(content));
  return dir;
}

test.before(() => { root = mkdtempSync(path.join(os.tmpdir(), 'dev-dashboard-import-')); });
test.after(() => rmSync(root, { recursive: true, force: true }));

test('a Vite project starts with "npm run dev" on port 5173', () => {
  const info = detectProject(project('online-shop', { 'package.json': { name: 'online-shop', scripts: { dev: 'vite' }, devDependencies: { vite: '^6.0.0' } } }));
  assert.equal(info.startCmd, 'npm run dev');
  assert.equal(info.defaultPort, 5173);
  assert.equal(info.name, 'Online Shop');
});

test('a Next.js project starts with "npm run dev" on port 3000', () => {
  const info = detectProject(project('company-website', { 'package.json': { scripts: { dev: 'next dev' }, dependencies: { next: '15.0.0', react: '19.0.0' } } }));
  assert.equal(info.startCmd, 'npm run dev');
  assert.equal(info.defaultPort, 3000);
});

test('a port pinned in the start script is used', () => {
  const info = detectProject(project('pinned', { 'package.json': { scripts: { dev: 'vite --port 5999' }, devDependencies: { vite: '^6.0.0' } } }));
  assert.equal(info.defaultPort, 5999);
});

test('a folder with no start command is still accepted, without one', () => {
  const info = detectProject(project('invoice-tool', { 'main.py': 'print("hello")\n' }));
  assert.ok(!info.startCmd);
  assert.ok(!info.defaultPort);
});

test('detecting a project changes nothing inside its folder', () => {
  const dir = project('untouched', { 'package.json': { scripts: { dev: 'vite' } } });
  const before = require('fs').readdirSync(dir);
  detectProject(dir);
  assert.deepEqual(require('fs').readdirSync(dir), before);
});
