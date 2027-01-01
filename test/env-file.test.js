// The Keys (.env) tab must change only what the user edited in a project's .env file.

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseEnvFile, updateEnvContent } = require('../env-file');

const FILE = [
  '# Database',
  'DB_URL=postgres://u:p@localhost/db   # local only',
  '',
  'export API_KEY="abc 123"',
  "NAME='My App'",
  'EMPTY=',
  'PRIVATE_KEY="-----BEGIN KEY-----',
  'line2',
  '-----END KEY-----"',
  '',
  '# trailing comment',
  'HASH="a#b"',
  'a line that is not a variable',
  '',
].join('\n');

// What the page sends back: every variable, with line breaks lost in the form field
const fromPage = () => parseEnvFile(FILE).map(v => ({ key: v.key, value: v.value.replace(/\n/g, '') }));

test('reads values, quotes, inline comments and multi-line values', () => {
  assert.deepEqual(parseEnvFile(FILE), [
    { key: 'DB_URL', value: 'postgres://u:p@localhost/db' },
    { key: 'API_KEY', value: 'abc 123' },
    { key: 'NAME', value: 'My App' },
    { key: 'EMPTY', value: '' },
    { key: 'PRIVATE_KEY', value: '-----BEGIN KEY-----\nline2\n-----END KEY-----' },
    { key: 'HASH', value: 'a#b' },
  ]);
});

test('saving without changes leaves the file exactly as it was', () => {
  assert.equal(updateEnvContent(FILE, fromPage(), true), FILE);
});

test('editing a value changes only its line and keeps the comment after it', () => {
  const vars = fromPage().map(v => (v.key === 'NAME' ? { ...v, value: 'New Shop' } : v.key === 'DB_URL' ? { ...v, value: 'postgres://prod/db' } : v));
  const expected = FILE
    .replace("NAME='My App'", "NAME='New Shop'")
    .replace('DB_URL=postgres://u:p@localhost/db   # local only', 'DB_URL=postgres://prod/db   # local only');
  assert.equal(updateEnvContent(FILE, vars, true), expected);
});

test('removing a multi-line variable removes all of its lines, and new ones go at the end', () => {
  const vars = [...fromPage().filter(v => v.key !== 'PRIVATE_KEY'), { key: 'NEW_ONE', value: 'x y' }, { key: 'PLAIN', value: 'v1' }];
  const expected = FILE.replace('PRIVATE_KEY="-----BEGIN KEY-----\nline2\n-----END KEY-----"\n', '') + "NEW_ONE='x y'\nPLAIN=v1\n";
  assert.equal(updateEnvContent(FILE, vars, true), expected);
});

test('without replace, variables that were not sent are kept', () => {
  assert.equal(updateEnvContent(FILE, [{ key: 'EMPTY', value: 'now-set' }], false), FILE.replace('EMPTY=', 'EMPTY=now-set'));
});

test('a new file gets only the variables, with no header', () => {
  assert.equal(updateEnvContent('', [{ key: 'A', value: '1' }, { key: 'B', value: 'has space' }], true), "A=1\nB='has space'\n");
});

test('Windows line endings are kept', () => {
  const out = updateEnvContent('A=1\r\n# c\r\nB=2', [{ key: 'A', value: '1' }, { key: 'B', value: '3' }, { key: 'C', value: '4' }], true);
  assert.equal(out, 'A=1\r\n# c\r\nB=3\r\nC=4\r\n');
});

test('values that need quotes read back the same after being written', () => {
  const vars = [{ key: 'A', value: 'x #y' }, { key: 'B', value: "it's" }, { key: 'C', value: '"q"' }, { key: 'D', value: ' padded ' }];
  assert.deepEqual(parseEnvFile(updateEnvContent('', vars, true)), vars);
});

test('a name with spaces or symbols is refused', () => {
  assert.throws(() => updateEnvContent('', [{ key: 'bad key', value: '1' }], true), /not a valid name/);
  assert.throws(() => updateEnvContent('', [{ key: 'A=B', value: '1' }], true), /not a valid name/);
});
