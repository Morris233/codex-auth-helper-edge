/** 静态检查只读项目源码，不加载扩展、读取浏览器配置或访问网络。 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = (path) => readFileSync(resolve(root, path), 'utf8');
const json = (path) => JSON.parse(read(path));
const scripts = () => readdirSync(resolve(root, 'scripts'), { withFileTypes: true })
  .filter((entry) => entry.isFile() && entry.name.endsWith('.mjs'))
  .map((entry) => 'scripts/' + entry.name).sort();

export function checkManifest(manifest, version) {
  assert.equal(manifest.version, version, 'manifest.json 和 package.json 版本不一致');
  assert.equal(manifest.manifest_version, 3);
  const limits = {
    permissions: ['downloads', 'storage', 'sidePanel', 'contextMenus', 'clipboardWrite'],
    optional_permissions: ['cookies'],
    host_permissions: ['https://chatgpt.com/*'],
    optional_host_permissions: [],
    content_scripts: [],
    web_accessible_resources: []
  };
  for (const [name, allowed] of Object.entries(limits)) {
    const list = manifest[name] ?? [];
    assert(Array.isArray(list) && list.every((item) => allowed.includes(item)),
      `manifest.json 的 ${name} 超出允许范围`);
  }
  assert(!Object.hasOwn(manifest, 'externally_connectable'), '不应开放外部消息入口');
  const csp = manifest.content_security_policy?.extension_pages ?? '';
  const rules = csp.split(';').map((rule) => rule.trim().replace(/\s+/g, ' ')).filter(Boolean);
  assert.deepEqual(rules.sort(), [
    "default-src 'self'", "script-src 'self'", "object-src 'none'", "img-src 'self'",
    'connect-src https://chatgpt.com/api/auth/session',
    "base-uri 'none'", "form-action 'none'", "frame-src 'none'"
  ].sort(), '扩展页面 CSP 与安全基线不一致');
}

// 按目录和文件类型限制发布内容。发现额外文件时不读取内容，也不打印可能包含账号的文件名。
const directories = new Set(['icons', 'panel', 'lib', '_locales', '_locales/zh_CN', '_locales/en']);
const assets = [
  /^(?:manifest\.json|background\.js)$/,
  /^icons\/icon-\d+\.png$/,
  /^_locales\/(?:zh_CN|en)\/messages\.json$/,
  /^lib\/[\w-]+\.js$/,
  /^panel\/[\w-]+\.(?:js|css|html)$/
];

export function isPackagedAsset(path) {
  return assets.some((pattern) => pattern.test(path));
}

function extensionFiles(directory, prefix = '') {
  const paths = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = prefix + entry.name;
    if (entry.isDirectory() && directories.has(path)) {
      paths.push(...extensionFiles(resolve(directory, entry.name), path + '/'));
    } else {
      assert(entry.isFile() && isPackagedAsset(path),
        `请检查 extension/${prefix} 下的额外文件、目录或符号链接`);
      paths.push(path);
    }
  }
  return paths;
}

function placeholders(message) {
  return (message.replaceAll('$$', '').match(/\$\d+|\$\w+\$/g) ?? []).sort();
}

export function checkLocales(zh, en, source) {
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort(), '双语词条未对齐');
  for (const [key, entry] of Object.entries(zh)) {
    const a = entry?.message;
    const b = en[key]?.message;
    assert(typeof a === 'string' && a.trim() && typeof b === 'string' && b.trim(), `词条为空：${key}`);
    assert.deepEqual(placeholders(a), placeholders(b), `占位符不一致：${key}`);
  }

  // 匹配直接引用以及通过条件分支、检查项传递的通知键。
  const refs = [
    /"__MSG_(\w+)__"/g,
    /\bdata-i18n(?:-[\w-]+)?\s*=\s*["'](\w+)["']/g,
    /\b(?:t|toast|getMessage)\(\s*["'](\w+)["']/g,
    /["']((?:hc|toast|confirm|theme|btn)[A-Z]\w*)["']/g,
    /\bdialogs\.ask\(\s*["'](\w+)["']\s*,\s*["'](\w+)["']/g
  ];
  const missing = new Set();
  for (const pattern of refs) {
    for (const [, ...keys] of source.matchAll(pattern)) {
      for (const key of keys) if (!Object.hasOwn(zh, key)) missing.add(key);
    }
  }
  assert(!missing.size, `缺少词条：${[...missing].sort().join(', ')}`);
}

function check() {
  const files = extensionFiles(resolve(root, 'extension'));
  const manifest = json('extension/manifest.json');
  checkManifest(manifest, json('package.json').version);
  for (const file of [
    manifest.background?.service_worker, manifest.action?.default_popup, manifest.side_panel?.default_path,
    ...Object.values(manifest.icons ?? {}), ...Object.values(manifest.action?.default_icon ?? {})
  ]) {
    assert(files.includes(file), 'manifest.json 引用了发布目录中不存在的文件');
  }
  const source = files.filter((file) => /\.(?:js|html)$/.test(file));
  checkLocales(
    json('extension/_locales/zh_CN/messages.json'),
    json('extension/_locales/en/messages.json'),
    [JSON.stringify(manifest), ...source.map((file) => read('extension/' + file))].join('\n')
  );
  const js = files.filter((file) => file.endsWith('.js')).map((file) => 'extension/' + file);
  for (const file of [...js, ...scripts()]) {
    execFileSync(process.execPath, ['--check', file], { cwd: root, stdio: 'inherit' });
  }
  console.log('静态检查通过（版本、权限、发布目录、双语词条与脚本语法）');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === '--test') {
    // 由 Node 枚举文件，兼容不展开通配符的 Windows shell 和 Node 18。
    const tests = scripts().filter((file) => file.endsWith('.test.mjs'));
    assert(tests.length, '找不到 *.test.mjs');
    execFileSync(process.execPath, ['--test', ...tests], { cwd: root, stdio: 'inherit' });
  } else {
    check();
  }
}
