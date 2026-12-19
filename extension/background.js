/**
 * background.js — Service Worker / 编排层
 *
 * 职责边界：
 *   - 唯一知道 downloads API 与 permissions API 的模块
 *   - 把 session.js（取数）、auth-builder.js（组装）、transfer.js（落地）串起来
 *   - 响应 popup / 侧边栏 / 右键菜单 / 快捷键四类入口
 *
 * 不存储任何凭证。chrome.storage.local 里只放主题、导出模式这类偏好。
 */

import { api, callAsync, t } from './lib/env.js';
import {
  collectSession,
  hasCookiePermission,
  requestCookiePermission
} from './lib/session.js';
import {
  buildAuthFile,
  normalizeSession,
  redactId,
  runHealthCheck
} from './lib/auth-builder.js';
import { downloadViaApi } from './lib/transfer.js';

const PREF_KEY = 'prefs';
const PREF_DEFAULTS = Object.freeze({
  theme: 'auto',
  mode: 'standard',
  tag: '',
  platform: 'auto',
  harden: true
});

const MENU_EXPORT = 'codex-export-auth';
const MENU_PANEL = 'codex-open-panel';

/* ------------------------------------------------------------------ *
 * 偏好（不含任何凭证）
 * ------------------------------------------------------------------ */

// 存量偏好和消息都要验证。只接受自有字段，权限收紧开关异常时回到开启状态。
function cleanPrefs(value, defaults = PREF_DEFAULTS) {
  const next = value && typeof value === 'object' && !Array.isArray(value)
    ? { ...defaults, ...value }
    : defaults;
  return {
    theme: ['auto', 'light', 'dark'].includes(next.theme) ? next.theme : PREF_DEFAULTS.theme,
    mode: ['standard', 'multi'].includes(next.mode) ? next.mode : PREF_DEFAULTS.mode,
    tag: typeof next.tag === 'string' ? next.tag.slice(0, 40) : PREF_DEFAULTS.tag,
    platform: ['auto', 'win', 'mac', 'linux'].includes(next.platform) ? next.platform : PREF_DEFAULTS.platform,
    harden: typeof next.harden === 'boolean' ? next.harden : PREF_DEFAULTS.harden
  };
}

async function readPrefs() {
  try {
    const stored = await api.storage.local.get(PREF_KEY);
    return cleanPrefs(stored?.[PREF_KEY]);
  } catch {
    return { ...PREF_DEFAULTS };
  }
}

async function writePrefs(patch) {
  const clean = cleanPrefs(patch, await readPrefs());
  await api.storage.local.set({ [PREF_KEY]: clean });
  return clean;
}

async function clearPrefs() {
  await api.storage.local.remove(PREF_KEY);
  return { ...PREF_DEFAULTS };
}

// 防止清空时仍在途的输入事件把旧标签写回；写入失败后仍允许重试。
let pendingPrefs = Promise.resolve();
function queuePrefs(task) {
  const next = pendingPrefs.then(task);
  pendingPrefs = next.catch(() => {});
  return next;
}

/* ------------------------------------------------------------------ *
 * 核心流程
 * ------------------------------------------------------------------ */

/** 仅预览界面需要姓名和邮箱，不把远程头像地址传到页面。 */
function summarizeProfile(profile) {
  return {
    name: profile.name,
    email: profile.email,
    planType: profile.planType,
    accountId: redactId(profile.accountId),
    expiresAtSeconds: profile.expiresAtSeconds,
    source: profile.source
  };
}

/**
 * 环境描述：全部是形态与状态，不含任何凭证内容。
 * 合并进 preview 一起返回，避免面板打开时重复发一次请求。
 */
function describeEnvironment(collection, profile) {
  const claims = profile.accessTokenClaims;
  return {
    endpointStatus: collection.apiReason,
    cookiePermission: Boolean(collection.cookiePermission),
    accessToken: {
      present: profile.hasAccessToken,
      // 只报告形态，不报告内容
      shape: profile.hasAccessToken ? (claims ? 'jwt' : 'opaque') : 'absent'
    },
    idToken: profile.hasAccessToken ? 'synthetic' : 'absent',
    refreshTokenSource: profile.refreshTokenSource
  };
}

/**
 * 取数 → 归一化 → 组装 → 自检。导出与预览共用这一条链路，
 * 保证"界面上看到的自检结果"与"实际导出的文件"永远同源。
 */
async function buildBundle(options = {}) {
  const prefs = await readPrefs();
  const mode = options.mode ?? prefs.mode;
  const tag = options.tag ?? prefs.tag;

  const collection = await collectSession();
  const profile = normalizeSession(collection.payload ?? {}, {
    refreshTokenOverride: collection.refreshTokenOverride,
    source: collection.ok ? 'api' : 'cookie'
  });

  const bundle = profile.hasAccessToken ? buildAuthFile(profile, { mode, tag }) : null;
  const health = runHealthCheck({ profile, idToken: bundle ? bundle.idToken : null });

  return {
    state: collection.ok ? 'authorized' : (collection.degraded ? 'degraded' : 'unauthorized'),
    collection,
    profile,
    bundle,
    health,
    diag: describeEnvironment(collection, profile)
  };
}

async function exportAuth(options = {}) {
  const result = await buildBundle(options);

  if (!result.bundle) {
    return {
      ok: false,
      error: result.state === 'degraded' ? 'API_UNAVAILABLE' : 'NO_ACCESS_TOKEN',
      state: result.state,
      health: result.health
    };
  }

  try {
    const downloadId = await downloadViaApi(result.bundle.json, result.bundle.filename, {
      saveAs: Boolean(options.saveAs)
    });
    return {
      ok: true,
      state: result.state,
      filename: result.bundle.filename,
      downloadId,
      health: result.health
    };
  } catch {
    // 另存为被取消时也会报错。此时禁止面板降级为无提示下载。
    if (options.saveAs) return { ok: false, error: 'DOWNLOAD_FAILED' };
    return {
      ok: false,
      error: 'DOWNLOAD_FAILED',
      filename: result.bundle.filename,
      json: result.bundle.json,
      state: result.state,
      health: result.health
    };
  }
}

/* ------------------------------------------------------------------ *
 * 消息路由
 * ------------------------------------------------------------------ */

const handlers = {
  'session:preview': async () => {
    const result = await buildBundle();
    return {
      ok: true,
      state: result.state,
      profile: summarizeProfile(result.profile),
      health: result.health,
      diag: result.diag
    };
  },

  'auth:export': (message) => exportAuth({
    mode: message.mode,
    tag: message.tag,
    saveAs: message.saveAs
  }),

  /** 只组装不下载，供"复制 JSON"与界面预览使用 */
  'auth:build': async (message) => {
    const result = await buildBundle({ mode: message.mode, tag: message.tag });
    if (!result.bundle) {
      return { ok: false, state: result.state, health: result.health };
    }
    return {
      ok: true,
      state: result.state,
      filename: result.bundle.filename,
      json: result.bundle.json,
      health: result.health
    };
  },

  /**
   * 下载安装脚本。脚本内容由界面侧用纯函数生成，SW 只负责落地 ——
   * 它就是一段纯文本，不携带任何凭证。
   */
  'script:download': async (message) => {
    const content = String(message.content ?? '');
    const filename = String(message.filename ?? 'install-auth.cmd');
    if (!content) return { ok: false, error: 'EMPTY_SCRIPT' };

    try {
      const downloadId = await downloadViaApi(content, filename, {
        saveAs: Boolean(message.saveAs),
        mime: 'text/plain'
      });
      return { ok: true, filename, downloadId };
    } catch {
      if (message.saveAs) return { ok: false, error: 'DOWNLOAD_FAILED' };
      return {
        ok: false,
        error: 'DOWNLOAD_FAILED',
        filename,
        content
      };
    }
  },

  'prefs:get': () => queuePrefs(readPrefs),
  'prefs:set': (message) => queuePrefs(() => writePrefs(message.patch)),
  'prefs:clear': () => queuePrefs(clearPrefs),

  'permissions:hasCookies': () => hasCookiePermission(),
  'permissions:requestCookies': () => requestCookiePermission(),
  'permissions:removeCookies': async () => {
    try {
      return (await api.permissions.remove({ permissions: ['cookies'] })) === true;
    } catch {
      return false;
    }
  }
};

const panelUrls = new Set([
  api.runtime.getURL('panel/popup.html'),
  api.runtime.getURL('panel/sidepanel.html')
]);

api.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!api.runtime.id || sender?.id !== api.runtime.id || !panelUrls.has(sender.url)) {
    sendResponse({ ok: false, error: 'UNTRUSTED_SENDER' });
    return false;
  }

  if (!message || typeof message !== 'object' || Array.isArray(message)
      || !Object.hasOwn(message, 'action') || typeof message.action !== 'string'
      || !Object.hasOwn(handlers, message.action)) {
    sendResponse({ ok: false, error: 'UNKNOWN_ACTION' });
    return false;
  }

  const handler = handlers[message.action];
  Promise.resolve()
    .then(() => handler(message, sender))
    .then((data) => sendResponse(data === undefined ? { ok: true } : data))
    .catch(() => sendResponse({ ok: false, error: 'HANDLER_THREW' }));

  return true; // 保持异步通道开启
});

/* ------------------------------------------------------------------ *
 * 徽标反馈（右键菜单 / 快捷键这类没有 UI 的入口靠它给回执）
 * ------------------------------------------------------------------ */

let badgeTimer = null;

async function flashBadge(text, color) {
  try {
    await api.action.setBadgeBackgroundColor({ color });
    await api.action.setBadgeText({ text });
    if (badgeTimer) clearTimeout(badgeTimer);
    badgeTimer = setTimeout(async () => {
      try {
        await api.action.setBadgeText({ text: '' });
      } catch { /* 忽略 */ }
    }, 4000);
  } catch { /* 忽略 */ }
}

// 右键和快捷键没有面板可二次确认，要求用户显式选择保存位置。
async function confirmShortcutExport() {
  try {
    const result = await exportAuth({ saveAs: true });
    if (result.ok) return flashBadge('OK', '#0F6E56');
  } catch { /* 徽标只反馈结果，不输出可能包含隐私的异常。 */ }
  return flashBadge('!!', '#A32D2D');
}

/* ------------------------------------------------------------------ *
 * 菜单 / 命令
 * ------------------------------------------------------------------ */

async function createMenus() {
  try {
    const menus = api.contextMenus;
    await callAsync(menus.removeAll, menus);
    await callAsync(menus.create, menus, {
      id: MENU_EXPORT,
      title: t('btnExport', '导出 auth.json'),
      contexts: ['page', 'selection'],
      documentUrlPatterns: ['https://chatgpt.com/*']
    });
    await callAsync(menus.create, menus, {
      id: MENU_PANEL,
      title: t('btnOpenSidePanel', '在侧边栏中打开'),
      contexts: ['action']
    });
  } catch {
    console.warn('[codex-auth] MENU_SETUP_FAILED');
  }
}

api.runtime.onInstalled.addListener(async () => {
  createMenus();
  try {
    // 保持"点击图标 = 打开 popup"，侧边栏由面板内的按钮或浏览器侧边栏入口进入
    await api.sidePanel?.setPanelBehavior?.({ openPanelOnActionClick: false });
  } catch { /* 忽略：低版本不支持 */ }
});

api.runtime.onStartup?.addListener(() => {
  createMenus();
});

api.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId === MENU_EXPORT) {
    return confirmShortcutExport();
  }

  if (info.menuItemId === MENU_PANEL) {
    try {
      await api.sidePanel.open({ windowId: tab?.windowId });
    } catch {
      try {
        await api.action.openPopup?.();
      } catch {
        flashBadge('?', '#854F0B');
      }
    }
  }
});

api.commands.onCommand.addListener(async (command) => {
  if (command !== 'export-auth-json') return;
  return confirmShortcutExport();
});
