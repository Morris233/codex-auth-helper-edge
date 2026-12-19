import assert from 'node:assert/strict';
import test from 'node:test';
import { checkLocales, checkManifest, isPackagedAsset } from './check.mjs';

test('静态检查拒绝版本不一致、权限扩大或宽松的 CSP', () => {
  const base = { manifest_version: 3, version: '1.0.0' };
  assert.throws(() => checkManifest(base, '1.0.1'), /版本/);
  for (const patch of [
    { permissions: ['cookies'] }, { optional_permissions: ['tabs'] },
    { host_permissions: ['https://*.chatgpt.com/*'] }, { optional_host_permissions: ['<all_urls>'] },
    { content_scripts: [{}] }, { web_accessible_resources: [{}] }, { externally_connectable: {} }
  ]) {
    assert.throws(() => checkManifest({ ...base, ...patch }, base.version), /允许范围|外部消息/);
  }
  const wide = { ...base, content_security_policy: { extension_pages: 'default-src *' } };
  assert.throws(() => checkManifest(wide, base.version), /CSP/);
});

test('发布目录允许扩展源码和资源，拦截本地文件及目录穿越', () => {
  for (const file of ['manifest.json', 'panel/popup.html', 'lib/env.js', '_locales/en/messages.json']) {
    assert(isPackagedAsset(file));
  }
  for (const file of ['auth.json', 'panel/auth.sample.json', '.env', 'install-auth.cmd',
    'icons/screenshot.png', 'lib/debug.log', '../background.js']) {
    assert(!isPackagedAsset(file));
  }
});

test('双语词条允许参数换序，拒绝空值与缺少的占位符', () => {
  const zh = { item: { message: '$1 和 $2' } };
  const en = { item: { message: '$2 and $1' } };
  checkLocales(zh, en, 'data-i18n="item"');
  assert.throws(() => checkLocales(zh, {}, ''), /未对齐/);
  assert.throws(() => checkLocales(zh, { item: { message: ' ' } }, ''), /词条为空/);
  assert.throws(() => checkLocales(zh, { item: { message: '$1' } }, ''), /占位符/);
});

test('清单、面板及通知必须引用已定义的词条', () => {
  for (const source of ['"__MSG_missing__"', 'data-i18n-title="missing"', "t('missing')",
    "toast(ok ? 'toastMissing' : 'toastOther')", "push('warn', 'hcMissing')"]) {
    assert.throws(() => checkLocales({}, {}, source), /缺少词条/);
  }
});
