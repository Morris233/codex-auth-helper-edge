import assert from 'node:assert/strict';
import { test } from 'node:test';
import { privacyDialogs, REVEAL_MS } from '../extension/lib/privacy.js';
import { copyText } from '../extension/lib/transfer.js';

// 不启动浏览器。模拟模态框、定时器和临时文本框，禁止写入系统剪贴板。
function modal() {
  const nodes = new Map();
  return Object.assign(new EventTarget(), {
    open: false,
    showModal() { this.open = true; },
    close() { this.open = false; },
    querySelector(selector) {
      if (!nodes.has(selector)) nodes.set(selector, new EventTarget());
      return nodes.get(selector);
    }
  });
}

function fixture(t) {
  const confirm = modal();
  const manual = modal();
  let timeout;
  const doc = { hidden: false, hasFocus: () => true };
  globalThis.document = doc;
  const native = { setTimeout, clearTimeout };
  globalThis.setTimeout = (fn, delay) => {
    assert.equal(delay, 30_000);
    timeout = fn;
    return fn;
  };
  globalThis.clearTimeout = id => { if (id === timeout) timeout = null; };
  const dialogs = privacyDialogs(confirm, manual);
  t.after(() => {
    dialogs.clear();
    Object.assign(globalThis, native);
    delete globalThis.document;
  });
  return { confirm, manual, doc, dialogs, expire: () => timeout(), field: manual.querySelector('textarea') };
}

test('敏感操作必须明确确认，取消、Esc 和超时都不授权', async t => {
  const { confirm, dialogs, expire } = fixture(t);
  const ask = () => dialogs.ask('note', 'accept');
  const first = ask();
  confirm.querySelector('[data-cancel]').dispatchEvent(new Event('click'));
  assert.equal(await first, false);
  const second = ask();
  confirm.dispatchEvent(new Event('cancel'));
  assert.equal(await second, false);
  const third = ask();
  expire();
  assert.equal(await third, false);
  const fourth = ask();
  confirm.querySelector('[data-accept]').dispatchEvent(new Event('click'));
  assert.equal(await fourth, true);
  assert.equal(confirm.open, false);
});

test('手动文本在关闭、取消、超时和清理时从 DOM 清空', t => {
  const { manual, dialogs, field, expire } = fixture(t);
  assert.equal(REVEAL_MS, 30_000);
  for (const end of [
    () => manual.querySelector('button').dispatchEvent(new Event('click')),
    () => manual.dispatchEvent(new Event('cancel')),
    expire, dialogs.clear
  ]) {
    dialogs.display('sample text');
    assert.equal(manual.open, true);
    assert.equal(field.value, 'sample text');
    end();
    assert.equal(manual.open, false);
    assert.equal(field.value, '');
  }
});

test('后台或失焦面板不弹出确认，也不显示手动文本', async t => {
  const { doc, dialogs, manual, field } = fixture(t);
  for (const hidden of [true, false]) {
    doc.hidden = hidden;
    doc.hasFocus = () => hidden;
    assert.equal(await dialogs.ask('note', 'accept'), false);
    dialogs.display('sample text');
    assert.equal(manual.open, false);
    assert.equal(field.value, '');
  }
});

test('剪贴板操作抛错时清空并移除临时节点', async t => {
  let removed = false;
  const area = { style: {}, select() {}, setAttribute() {}, remove() { removed = true; } };
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {} });
  globalThis.document = {
    body: { appendChild() {} }, createElement: () => area,
    execCommand() { throw new Error('denied'); }
  };
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'navigator', previous);
    else delete globalThis.navigator;
    delete globalThis.document;
  });
  assert.equal(await copyText('sample text'), false);
  assert.equal(area.value, '');
  assert.equal(removed, true);
});
