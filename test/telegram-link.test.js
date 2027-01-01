// The Telegram bot can start projects and run agents, so it must obey nobody until the
// person at the computer links it with the code shown in Settings.

const test = require('node:test');
const assert = require('node:assert/strict');

// A stand-in for the Telegram library: it records what the bot sends and lets the test
// deliver messages, so nothing is sent over the network.
const sent = [];
const handlers = { text: [], on: {} };
class FakeBot {
  on(event, fn) { (handlers.on[event] ||= []).push(fn); }
  onText(pattern, fn) { handlers.text.push([pattern, fn]); }
  sendMessage(chatId, text) { sent.push(String(text)); return Promise.resolve({}); }
  answerCallbackQuery(id, opts) { sent.push(`button: ${opts?.text || ''}`); return Promise.resolve(); }
  editMessageText() { return Promise.resolve({}); }
  stopPolling() {}
}
require.cache[require.resolve('node-telegram-bot-api')] = { id: 'fake-telegram', filename: 'fake-telegram', loaded: true, exports: FakeBot };

const { startBot, stopBot, newPairCode } = require('../telegram-bot');

const OWNER = 111, STRANGER = 666;
let cfg;

function message(text, from, chatType = 'private') {
  sent.length = 0;
  const msg = { text, from: { id: from }, chat: { id: from, type: chatType } };
  for (const [pattern, fn] of handlers.text) { const m = pattern.exec(text); if (m) fn(msg, m); }
  for (const fn of handlers.on.message || []) fn(msg);
  return sent.join('\n');
}

function pressButton(from) {
  sent.length = 0;
  for (const fn of handlers.on.callback_query || []) fn({ id: 'q', data: 'menu', from: { id: from }, message: { chat: { id: from }, message_id: 1 } });
  return sent.join('\n');
}

test.before(() => {
  cfg = { telegramPairCode: newPairCode() };
  const quiet = console.log;
  console.log = () => {};
  startBot('test-token', {
    getConfig: () => cfg,
    saveConfig: next => { cfg = next; },
    ALL_PROJECTS: [], runningProjects: {}, externalProjects: {}, agentJobs: {},
    getInstalledAgents: () => [], loadCeoTasks: () => [], getSocialStats: () => ({}),
    LAN_IP: null,
  });
  console.log = quiet;
});
test.after(() => stopBot());

test('a code is 8 characters with no look-alike letters or digits', () => {
  for (let i = 0; i < 50; i++) assert.match(newPairCode(), /^[A-HJ-NP-Z2-9]{8}$/);
});

test('an unlinked bot obeys nobody', () => {
  assert.match(message('/start', STRANGER), /not linked/);
  assert.match(message('launch everything', STRANGER), /not linked/);
  assert.match(pressButton(STRANGER), /Unauthorized/);
  assert.equal(cfg.telegramOwnerId, undefined);
});

test('a wrong code does not link, and neither does the right code in a group chat', () => {
  assert.match(message('/start AAAAAAAA', STRANGER), /not right/);
  assert.match(message(`/start ${cfg.telegramPairCode}`, OWNER, 'group'), /private chat/);
  assert.equal(cfg.telegramOwnerId, undefined);
});

test('five wrong codes replace the code, so the old one stops working', () => {
  const oldCode = cfg.telegramPairCode;
  let reply = '';
  for (let i = 0; i < 5 && !/Too many/.test(reply); i++) reply = message('/start WRONGWRO', STRANGER);
  assert.match(reply, /Too many wrong codes/);
  assert.notEqual(cfg.telegramPairCode, oldCode);
  assert.match(message(`/start ${oldCode}`, STRANGER), /not right/);
  assert.equal(cfg.telegramOwnerId, undefined);
});

test('the right code links the sender, in capitals or not, and uses the code up', () => {
  assert.match(message(`/start ${cfg.telegramPairCode.toLowerCase()}`, OWNER), /Linked to your account/);
  assert.equal(cfg.telegramOwnerId, String(OWNER));
  assert.equal(cfg.telegramPairCode, undefined);
});

test('once linked, everyone else is refused and the owner is let in', () => {
  assert.match(message('/start', STRANGER), /Unauthorized/);
  assert.match(message('hello', STRANGER), /Unauthorized/);
  assert.match(pressButton(STRANGER), /Unauthorized/);
  assert.doesNotMatch(message('/start', OWNER), /Unauthorized|not linked/);
});
