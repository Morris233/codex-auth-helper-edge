/**
 * test.mjs — 零依赖单测
 *
 * 覆盖三块：
 *   1. 纯函数核心（JWT 编码 / auth.json 结构 / 自检 / 文件名净化）
 *   2. 安装命令生成（跨平台、多账号、权限收紧）
 *   3. 工程完整性（manifest 引用是否都真实存在、双语文案键是否对齐）
 *
 *   node scripts/test.mjs
 */

import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  AUTH_NAMESPACE,
  buildAuthFile,
  buildFileName,
  decodeJwt,
  formatDuration,
  base64UrlToUtf8,
  normalizeSession,
  redactId,
  runHealthCheck,
  sanitizeTag,
  utf8ToBase64Url
} from '../extension/lib/auth-builder.js';

import {
  buildInstallCommand,
  buildListCommand,
  buildNextStepHint,
  buildSwitchCommand,
  buildTargetPath,
  normalizePlatform
} from '../extension/lib/installer.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');

let passed = 0;
const failures = [];

function check(name, condition, detail = '') {
  if (condition) {
    passed += 1;
  } else {
    failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
  }
}

function eq(name, actual, expected) {
  check(name, actual === expected, `期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`);
}

function section(title) {
  console.log(`\n${title}`);
}

/** 造一个结构合法的 JWT，用于喂给 decodeJwt（header 必须是合法 base64url） */
const JWT_HEADER = utf8ToBase64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
function makeToken(payload) {
  return `${JWT_HEADER}.${utf8ToBase64Url(JSON.stringify(payload))}.signature`;
}

/** 去掉注释，避免"文档里提到 chrome.*"被误判成"代码里用了 chrome.*" */
function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

/* ------------------------------------------------------------------ *
 * 1. base64url / JWT
 * ------------------------------------------------------------------ */

section('[1] base64url 与 JWT 编码');

{
  const value = '中文+emoji 🐾 / 空格';
  const encoded = utf8ToBase64Url(value);
  check('base64url 无填充', !encoded.includes('='), encoded);
  check('base64url 无 +', !encoded.includes('+'), encoded);
  check('base64url 无 /', !encoded.includes('/'), encoded);
  eq('base64url 往返一致', base64UrlToUtf8(encoded), value);
}

{
  const now = 1_700_000_000_000;
  const profile = normalizeSession({
    accessToken: 'x.y.z',
    user: { email: 'a@b.com', id: 'u1' },
    account: { id: 'acc_1234567890', planType: 'plus' },
    expires: new Date(now + 86_400_000).toISOString()
  }, { now });

  const bundle = buildAuthFile(profile, { now });
  const parts = bundle.idToken.split('.');
  eq('id_token 三段', parts.length, 3);
  eq('签名段为 synthetic', parts[2], 'synthetic');

  const decoded = decodeJwt(bundle.idToken);
  eq('header.alg = none', decoded.header.alg, 'none');
  eq('header.cpa_synthetic', decoded.header.cpa_synthetic, true);
  eq('payload 命名空间 account_id', decoded.payload[AUTH_NAMESPACE].chatgpt_account_id, 'acc_1234567890');
  eq('payload 命名空间 plan_type', decoded.payload[AUTH_NAMESPACE].chatgpt_plan_type, 'plus');
  eq('payload email', decoded.payload.email, 'a@b.com');
  check('payload iat 为秒级', decoded.payload.iat === Math.floor(now / 1000), String(decoded.payload.iat));
}

{
  // 非 ASCII 邮箱在 Base64url 段里不能编坏
  const profile = normalizeSession({
    accessToken: 'a.b.c',
    user: { email: '张三@例子.中国', id: 'u' },
    account: { id: 'acc', planType: 'free' }
  }, { now: 1_700_000_000_000 });
  const bundle = buildAuthFile(profile, { now: 1_700_000_000_000 });
  const decoded = decodeJwt(bundle.idToken);
  eq('非 ASCII 邮箱往返正确', decoded.payload.email, '张三@例子.中国');
}

/* ------------------------------------------------------------------ *
 * 2. auth.json 结构
 * ------------------------------------------------------------------ */

section('[2] auth.json 结构');

{
  const now = 1_700_000_000_000;
  const profile = normalizeSession({
    accessToken: 'access.token.here',
    sessionToken: 'session-token-value',
    user: { email: 'me@example.com', id: 'user_1' },
    account: { id: 'acc_1', planType: 'pro' }
  }, { now });

  const bundle = buildAuthFile(profile, { now });
  const object = bundle.object;

  eq('auth_mode', object.auth_mode, 'chatgpt');
  eq('OPENAI_API_KEY 为 null', object.OPENAI_API_KEY, null);
  eq('tokens.access_token 原样透传', object.tokens.access_token, 'access.token.here');
  eq('tokens.refresh_token 取会话令牌', object.tokens.refresh_token, 'session-token-value');
  eq('tokens.account_id', object.tokens.account_id, 'acc_1');
  eq('tokens 只有四个字段', Object.keys(object.tokens).length, 4);
  check('last_refresh 为 ISO', /^\d{4}-\d{2}-\d{2}T/.test(object.last_refresh), object.last_refresh);
  check('json 可被重新解析', JSON.parse(bundle.json).tokens.id_token === bundle.idToken);
}

/* ------------------------------------------------------------------ *
 * 3. refresh_token 三级来源
 * ------------------------------------------------------------------ */

section('[3] refresh_token 来源优先级');

{
  const base = { accessToken: 'a.b.c', user: { email: 'e@x.com' }, account: { id: 'acc' } };
  const now = 1_700_000_000_000;

  const none = normalizeSession(base, { now });
  eq('无来源 → 占位符', none.refreshTokenSource, 'placeholder');

  const fromSession = normalizeSession({ ...base, sessionToken: 'sess' }, { now });
  eq('会话数据 → session', fromSession.refreshTokenSource, 'session');
  eq('会话数据取值', fromSession.refreshToken, 'sess');

  const fromCookie = normalizeSession({ ...base, sessionToken: 'sess' }, { now, refreshTokenOverride: 'cookie-val' });
  eq('Cookie 覆盖优先', fromCookie.refreshTokenSource, 'cookie');
  eq('Cookie 覆盖取值', fromCookie.refreshToken, 'cookie-val');
}

/* ------------------------------------------------------------------ *
 * 4. 过期时间解析
 * ------------------------------------------------------------------ */

section('[4] 过期时间解析');

{
  const now = 1_700_000_000_000;
  const expSeconds = Math.floor(now / 1000) + 7200;
  const token = makeToken({ exp: expSeconds, iss: 'https://auth.openai.com' });

  const fromJwt = normalizeSession({ accessToken: token }, { now });
  eq('优先取 accessToken 的 exp', fromJwt.expiresAtSeconds, expSeconds);
  eq('来源标记为 jwt', fromJwt.expiresSource, 'jwt');

  const onlySession = normalizeSession({
    accessToken: 'not-a-jwt',
    expires: new Date(now + 3600_000).toISOString()
  }, { now });
  eq('JWT 不可解析时回落到 expires', onlySession.expiresAtSeconds, Math.floor((now + 3600_000) / 1000));
  eq('来源标记为 session', onlySession.expiresSource, 'session');

  const broken = normalizeSession({ accessToken: 'a.b' }, { now });
  eq('完全取不到时为 null', broken.expiresAtSeconds, null);
  eq('accessToken 存在', broken.hasAccessToken, true);
}

/* ------------------------------------------------------------------ *
 * 5. 自检
 * ------------------------------------------------------------------ */

section('[5] 凭证自检');

function keysOf(health) {
  return health.findings.map((f) => f.key);
}

{
  const now = 1_700_000_000_000;
  const empty = normalizeSession({}, { now });
  const health = runHealthCheck({ profile: empty, now });
  eq('未登录 → error', health.level, 'error');
  check('报出缺 token', keysOf(health).includes('hcTokenMissing'), keysOf(health).join(','));
  check('报出缺 account_id', keysOf(health).includes('hcAccountIdMissing'), keysOf(health).join(','));
}

{
  const now = 1_700_000_000_000;
  const expSeconds = Math.floor(now / 1000) - 10;
  const profile = normalizeSession({
    accessToken: makeToken({ exp: expSeconds }),
    account: { id: 'acc_x', planType: 'plus' }
  }, { now });
  const health = runHealthCheck({ profile, now });
  eq('已过期 → error', health.level, 'error');
  check('报出已过期', keysOf(health).includes('hcTokenExpired'), keysOf(health).join(','));
  check('account_id 正常', keysOf(health).includes('hcAccountIdOk'), keysOf(health).join(','));
  check('refresh 为占位符告警', keysOf(health).includes('hcRefreshFallback'), keysOf(health).join(','));
}

{
  const now = 1_700_000_000_000;
  const expSeconds = Math.floor(now / 1000) + 600;
  const profile = normalizeSession({
    accessToken: makeToken({ exp: expSeconds }),
    sessionToken: 'sess',
    account: { id: 'acc_x', planType: 'plus' }
  }, { now });
  const health = runHealthCheck({ profile, now });
  eq('临近过期 → warn', health.level, 'warn');
  check('报出即将过期', keysOf(health).includes('hcTokenSoon'), keysOf(health).join(','));
  check('refresh 正常', keysOf(health).includes('hcRefreshOk'), keysOf(health).join(','));
}

{
  const now = 1_700_000_000_000;
  const expSeconds = Math.floor(now / 1000) + 86_400;
  const profile = normalizeSession({
    accessToken: makeToken({ exp: expSeconds }),
    sessionToken: 'sess',
    account: { id: 'acc_x', planType: 'plus' }
  }, { now });
  const health = runHealthCheck({ profile, now });
  const healthWithToken = runHealthCheck({ profile, idToken: 'a.b.synthetic', now });
  // 不带 id_token 时没有额外结论；带上之后才会追加"合成 token"这条固有告警
  eq('长期有效且未组装时 → ok', health.level, 'ok');
  check('报出 token 有效', keysOf(health).includes('hcTokenOk'), keysOf(health).join(','));
  check('无 error 级结论', !health.findings.some((f) => f.level === 'error'));
  eq('组装后追加合成告警 → warn', healthWithToken.level, 'warn');
  check('报出合成 id_token', keysOf(healthWithToken).includes('hcSynthetic'), keysOf(healthWithToken).join(','));
}

{
  // accessToken 不是可解析 JWT —— 应报"无法判断过期"而不是"缺少 token"
  const now = 1_700_000_000_000;
  const profile = normalizeSession({
    accessToken: 'opaque-token-value',
    account: { id: 'acc_1', planType: 'free' }
  }, { now });
  const health = runHealthCheck({ profile, now });
  check('报出无法判断过期', keysOf(health).includes('hcTokenNoExpiry'), keysOf(health).join(','));
  check('不再误报缺 token', !keysOf(health).includes('hcTokenMissing'), keysOf(health).join(','));
}

/* ------------------------------------------------------------------ *
 * 6. 文件名净化
 * ------------------------------------------------------------------ */

section('[6] 文件名与标签净化');

eq('路径穿越被消除', sanitizeTag('../etc/passwd'), 'etc-passwd');
eq('反斜杠被替换', sanitizeTag('a\\b/c'), 'a-b-c');
eq('纯点号回落', sanitizeTag('..'), 'account');
eq('空串回落', sanitizeTag(''), 'account');
eq('大写保留', sanitizeTag('Work-Account'), 'Work-Account');
eq('超长截断', sanitizeTag('x'.repeat(120)).length, 40);
eq('前导点被剥离', sanitizeTag('.hidden'), 'hidden');

eq('标准模式文件名', buildFileName({ mode: 'standard' }), 'auth.json');
eq('多账号模式文件名', buildFileName({ mode: 'multi', tag: 'work' }), 'auth.work.json');
eq('多账号无标签时取邮箱前缀',
  buildFileName({ mode: 'multi', email: 'foo@bar.com' }), 'auth.foo.json');
eq('多账号标签优先于邮箱',
  buildFileName({ mode: 'multi', tag: 'zz', email: 'foo@bar.com' }), 'auth.zz.json');
eq('多账号空标签走邮箱',
  buildFileName({ mode: 'multi', tag: '   ', email: 'foo@bar.com' }), 'auth.foo.json');

/* ------------------------------------------------------------------ *
 * 7. 安装命令
 * ------------------------------------------------------------------ */

section('[7] 安装命令生成');

{
  const win = buildInstallCommand({
    platform: 'win', filename: 'auth.json', mode: 'standard', harden: true
  });
  check('win 建目录', win.includes('New-Item -ItemType Directory -Force'), win);
  check('win 复制到 .codex\\auth.json', win.includes('.codex\\auth.json') && win.includes('Copy-Item'), win);
  check('win 收紧权限', win.includes('icacls') && win.includes('/inheritance:r'), win);
  check('win 无 unix 命令', !win.includes('chmod'), win);

  const unix = buildInstallCommand({
    platform: 'mac', filename: 'auth.json', mode: 'standard', harden: true
  });
  check('mac 命令', unix.includes('mkdir -p ~/.codex'), unix);
  check('mac 复制', unix.includes('cp ~/Downloads/auth.json ~/.codex/auth.json'), unix);
  check('mac chmod 600', unix.includes('chmod 600 ~/.codex/auth.json'), unix);

  const noHarden = buildInstallCommand({
    platform: 'linux', filename: 'auth.json', mode: 'standard', harden: false
  });
  check('关闭收紧则无 chmod', !noHarden.includes('chmod'), noHarden);

  const multiWin = buildInstallCommand({
    platform: 'win', filename: 'auth.work.json', mode: 'multi', tag: 'work', harden: false
  });
  check('win 多账号建 accounts 目录', multiWin.includes('\\.codex\\accounts'), multiWin);
  check('win 多账号目标路径', multiWin.includes('accounts\\work.json'), multiWin);
  check('win 下载文件名被净化', multiWin.includes('auth.work.json'), multiWin);

  const multiUnix = buildInstallCommand({
    platform: 'linux', filename: 'auth.work.json', mode: 'multi', tag: 'work', harden: true
  });
  check('unix 多账号路径', multiUnix.includes('~/.codex/accounts/work.json'), multiUnix);

  // 恶意标签不得逃出 accounts 目录
  const evil = buildInstallCommand({
    platform: 'linux', filename: 'auth.x.json', mode: 'multi', tag: '../../.ssh/authorized_keys', harden: false
  });
  check('恶意标签无法穿越目录', !evil.includes('..'), evil);

  eq('切换命令 unix',
    buildSwitchCommand({ platform: 'linux', tag: 'work' }),
    'cp ~/.codex/accounts/work.json ~/.codex/auth.json');
  check('切换命令 win',
    buildSwitchCommand({ platform: 'win', tag: 'work' }).includes('accounts\\work.json'));
  check('列举命令 unix', buildListCommand({ platform: 'mac' }).includes('ls -1 ~/.codex/accounts'));
  check('收尾提示 win', buildNextStepHint({ platform: 'win' }).includes('PowerShell'));

  eq('目标路径 win 标准', buildTargetPath({ platform: 'win' }), '%USERPROFILE%\\.codex\\auth.json');
  eq('目标路径 mac 多账号',
    buildTargetPath({ platform: 'mac', mode: 'multi', tag: 'p' }), '~/.codex/accounts/p.json');

  eq('平台归一化 win32', normalizePlatform('win32'), 'win');
  eq('平台归一化 darwin', normalizePlatform('darwin'), 'mac');
  eq('平台归一化未知值', normalizePlatform('weird'), 'linux');
}

/* ------------------------------------------------------------------ *
 * 8. 小工具
 * ------------------------------------------------------------------ */

section('[8] 展示格式化');

eq('formatDuration 天时分', formatDuration(90061), '1天1时1分1秒');
eq('formatDuration 纯秒', formatDuration(45), '0分45秒');
eq('formatDuration 零', formatDuration(0), null);
eq('formatDuration 负数', formatDuration(-5), null);
eq('redactId 截断', redactId('acc_1234567890'), 'acc_1234…');
eq('redactId 短值原样', redactId('abc'), 'abc');
eq('redactId 空值', redactId(''), '');

/* ------------------------------------------------------------------ *
 * 9. 工程完整性
 * ------------------------------------------------------------------ */

section('[9] 工程完整性');

const manifestPath = resolve(ROOT, 'extension/manifest.json');
check('manifest.json 存在', existsSync(manifestPath));

let manifest = null;
try {
  manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
} catch (error) {
  failures.push(`manifest.json 解析失败 — ${error.message}`);
}

if (manifest) {
  eq('manifest_version 为 3', manifest.manifest_version, 3);
  eq('有 background.type = module', manifest.background?.type, 'module');

  const referenced = [
    manifest.background?.service_worker,
    manifest.action?.default_popup,
    manifest.side_panel?.default_path,
    ...Object.values(manifest.icons ?? {}),
    ...Object.values(manifest.action?.default_icon ?? {})
  ].filter(Boolean);

  for (const relative of new Set(referenced)) {
    check(`manifest 引用存在：${relative}`, existsSync(resolve(ROOT, 'extension', relative)));
  }

  check('声明了 optional cookies 权限',
    (manifest.optional_permissions ?? []).includes('cookies'));
  check('未把 cookies 放进必需权限',
    !(manifest.permissions ?? []).includes('cookies'));
  check('声明了 sidePanel 权限', (manifest.permissions ?? []).includes('sidePanel'));
  check('host_permissions 限定 chatgpt.com',
    (manifest.host_permissions ?? []).every((p) => p.startsWith('https://chatgpt.com/')));
  check('无 remote 脚本引用', !JSON.stringify(manifest).includes('http://'));
}

{
  const localeDir = resolve(ROOT, 'extension/_locales', manifest?.default_locale ?? 'zh_CN');
  check('默认语言目录存在', existsSync(localeDir));

  const read = (name) => JSON.parse(readFileSync(resolve(ROOT, 'extension/_locales', name, 'messages.json'), 'utf8'));
  const zh = read('zh_CN');
  const en = read('en');

  const zhKeys = Object.keys(zh).sort();
  const enKeys = Object.keys(en).sort();
  const missingInEn = zhKeys.filter((k) => !enKeys.includes(k));
  const missingInZh = enKeys.filter((k) => !zhKeys.includes(k));

  check('中文词条无遗漏英文', missingInEn.length === 0, `缺少: ${missingInEn.join(', ')}`);
  check('英文词条无遗漏中文', missingInZh.length === 0, `缺少: ${missingInZh.join(', ')}`);

  for (const [name, dict] of [['zh_CN', zh], ['en', en]]) {
    const bogus = Object.entries(dict)
      .filter(([, v]) => /\$\{?[A-Za-z_]/.test(String(v.message)))
      .map(([k]) => k);
    check(`${name} 没有非数字占位符（Chrome 只支持 $1…$9）`, bogus.length === 0, bogus.join(', '));
  }

  const referencedKeys = new Set();
  const collect = (file) => {
    const source = stripComments(readFileSync(resolve(ROOT, file), 'utf8'));
    for (const m of source.matchAll(/data-i18n(?:-placeholder|-title)?="([^"]+)"/g)) {
      referencedKeys.add(m[1]);
    }
    for (const m of source.matchAll(/\bt\(\s*'([A-Za-z][A-Za-z0-9_]*)'/g)) {
      referencedKeys.add(m[1]);
    }
    for (const m of source.matchAll(/\btoast\(\s*'([A-Za-z][A-Za-z0-9_]*)'/g)) {
      referencedKeys.add(m[1]);
    }
  };
  collect('extension/lib/panel.js');
  collect('extension/background.js');

  const unknown = [...referencedKeys].filter((k) => !zhKeys.includes(k));
  check('界面引用的词条都存在', unknown.length === 0, `未定义: ${unknown.join(', ')}`);
  check('至少校验了 20 个界面词条', referencedKeys.size >= 20, `实际 ${referencedKeys.size}`);

  for (const key of ['appName', 'appDesc']) {
    const raw = readFileSync(manifestPath, 'utf8');
    check(`manifest 的 __MSG_${key}__ 有定义`,
      raw.includes(`__MSG_${key}__`) && Boolean(zh[key]?.message));
  }
}

{
  const generator = readFileSync(resolve(ROOT, 'scripts/make-icons.mjs'), 'utf8');
  check('图标脚本不依赖第三方包', !/from ['"](?!node:)/.test(generator));
}

{
  const builder = stripComments(readFileSync(resolve(ROOT, 'extension/lib/auth-builder.js'), 'utf8'));
  check('核心层不引用 chrome API', !/\bchrome\./.test(builder));
  check('核心层不引用 DOM', !/\bdocument\./.test(builder));
  check('核心层不引用 storage', !/\bstorage\./.test(builder));
}

/* ------------------------------------------------------------------ *
 * 结果
 * ------------------------------------------------------------------ */

console.log('\n' + '-'.repeat(52));
if (failures.length === 0) {
  console.log(`全部通过：${passed} 项断言`);
  process.exit(0);
}
console.log(`通过 ${passed} 项，失败 ${failures.length} 项：`);
for (const failure of failures) console.log(`  ✗ ${failure}`);
process.exit(1);
