import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';

// 在 Node 内模拟消息边界。只提供内存偏好和撤权接口，不启动浏览器。
const defaults = { theme: 'auto', mode: 'standard', tag: '', platform: 'auto', harden: true };
const id = 'test-extension';
const getURL = path => `chrome-extension://${id}/${path}`;
const popup = { id, url: getURL('panel/popup.html') };
const sidebar = { id, url: getURL('panel/sidepanel.html') };
const unused = { addListener() {} };
let receive;
let stored;
const local = {
  async get(key) { return { [key]: stored[key] }; },
  async set(values) { Object.assign(stored, values); },
  async remove(key) { delete stored[key]; }
};
const permissions = {};

globalThis.chrome = {
  runtime: {
    id, getURL, onInstalled: unused,
    onMessage: { addListener(fn) { receive = fn; } }
  },
  commands: { onCommand: unused },
  contextMenus: { onClicked: unused },
  storage: { local },
  permissions
};
try {
  await import('../extension/background.js');
} finally {
  delete globalThis.chrome;
}

function send(message, sender = popup) {
  return new Promise(resolve => receive(message, sender, resolve));
}

beforeEach(() => {
  stored = {};
  delete permissions.remove;
});

test('只接受本扩展的弹窗和侧边栏', async () => {
  const message = { action: 'prefs:get' };
  for (const sender of [popup, sidebar]) {
    assert.deepEqual(await send(message, sender), defaults);
  }
  for (const sender of [
    null, {}, { ...popup, id: 'other' }, { id, url: 'https://example.org/panel/popup.html' },
    { id, url: getURL('background.js') }, { id, url: popup.url + '?redirect' },
    { id, url: sidebar.url + '.html' }
  ]) {
    assert.deepEqual(await send(message, sender), { ok: false, error: 'UNTRUSTED_SENDER' });
  }
});

test('拒绝继承的指令、原型属性和错误类型，错误响应不回显输入', async () => {
  for (const message of [
    null, [], {}, Object.create({ action: 'prefs:get' }), { action: ['prefs:get'] },
    { action: 'constructor' }, { action: 'toString' }, { action: '__proto__' }, { action: 'private-value' }
  ]) {
    assert.deepEqual(await send(message), { ok: false, error: 'UNKNOWN_ACTION' });
  }
});

test('历史偏好和新写入都经过字段、类型与长度检查', async () => {
  stored.prefs = { extra: 'private-value', theme: 'invalid', mode: 1, tag: {}, platform: 'other', harden: 0 };
  assert.deepEqual(await send({ action: 'prefs:get' }), defaults);
  const patch = { extra: 'private-value', theme: 'dark', mode: 'multi', tag: 'a'.repeat(41), platform: 'win', harden: false };
  const clean = { theme: 'dark', mode: 'multi', tag: 'a'.repeat(40), platform: 'win', harden: false };
  assert.deepEqual(await send({ action: 'prefs:set', patch }), clean);
  assert.deepEqual(stored.prefs, clean);
  await send({ action: 'prefs:set', patch: { harden: 'false', tag: [], theme: 'invalid' } });
  assert.deepEqual(stored.prefs, { ...defaults, mode: 'multi', platform: 'win' });
});

test('相邻更新不会丢失，清空偏好不会被尚未完成的写入覆盖', async () => {
  stored.other = 'untouched';
  const set = patch => send({ action: 'prefs:set', patch });
  await Promise.all([set({ theme: 'dark' }), set({ mode: 'multi' })]);
  assert.deepEqual(stored.prefs, { ...defaults, theme: 'dark', mode: 'multi' });
  const [, reset, after] = await Promise.all([
    set({ tag: 'example' }), send({ action: 'prefs:clear' }, sidebar), send({ action: 'prefs:get' })
  ]);
  assert.deepEqual(reset, defaults);
  assert.deepEqual(after, defaults);
  assert.deepEqual(stored, { other: 'untouched' });
});

test('内部异常只返回固定错误码，之后可重试', async () => {
  const remove = local.remove;
  local.remove = async () => { throw new Error('private-value'); };
  try {
    assert.deepEqual(await send({ action: 'prefs:clear' }), { ok: false, error: 'HANDLER_THREW' });
  } finally {
    local.remove = remove;
  }
  assert.deepEqual(await send({ action: 'prefs:clear' }), defaults);
});

test('撤销操作仅针对可选 Cookie 权限，失败返回 false', async () => {
  const message = { action: 'permissions:removeCookies' };
  assert.equal(await send(message), false);
  let target;
  permissions.remove = async value => { target = value; return true; };
  assert.equal(await send(message, sidebar), true);
  assert.deepEqual(target, { permissions: ['cookies'] });
  permissions.remove = async () => false;
  assert.equal(await send(message), false);
  permissions.remove = async () => { throw new Error('private-value'); };
  assert.equal(await send(message), false);
});
