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

import { api, t } from './lib/env.js';
import {
  collectSession,
  hasCookiePermission,
  requestCookiePermission,
  SESSION_ENDPOINT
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

async function readPrefs() {
  try {
    const stored = await api.storage.local.get(PREF_KEY);
    const value = stored?.[PREF_KEY];
    return { ...PREF_DEFAULTS, ...(value && typeof value === 'object' ? value : {}) };
  } catch {
    return { ...PREF_DEFAULTS };
  }
}

async function writePrefs(patch) {
  const next = { ...(await readPrefs()), ...(patch ?? {}) };
  // 白名单过滤，杜绝调用方顺手把别的字段塞进来
  const clean = {
    theme: ['auto', 'light', 'dark'].includes(next.theme) ? next.theme : PREF_DEFAULTS.theme,
    mode: ['standard', 'multi'].includes(next.mode) ? next.mode : PREF_DEFAULTS.mode,
    tag: String(next.tag ?? '').slice(0, 40),
    platform: ['auto', 'win', 'mac', 'linux'].includes(next.platform) ? next.platform : 'auto',
    harden: Boolean(next.harden)
  };
  await api.storage.local.set({ [PREF_KEY]: clean });
  return clean;
}

/* ------------------------------------------------------------------ *
 * 核心流程
 * ------------------------------------------------------------------ */

/** 只暴露非敏感字段给界面 */
function summarizeProfile(profile) {
  return {
    hasAccessToken: profile.hasAccessToken,
    name: profile.name,
    email: profile.email,
    avatar: profile.avatar,
    planType: profile.planType,
    accountId: redactId(profile.accountId),
    hasAccountId: Boolean(profile.accountId),
    expiresAtSeconds: profile.expiresAtSeconds,
    expiresSource: profile.expiresSource,
    refreshTokenSource: profile.refreshTokenSource,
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
    endpoint: SESSION_ENDPOINT,
    endpointStatus: collection.apiReason,
    endpointHttpStatus: collection.apiStatus,
    cookiePermission: Boolean(collection.cookiePermission),
    cookieReason: collection.cookieReason,
    cookieAvailable: collection.cookieAvailable,
    accessToken: {
      present: profile.hasAccessToken,
      // 只报告形态，不报告内容
      shape: profile.hasAccessToken ? (claims ? 'jwt' : 'opaque') : 'absent',
      exp: claims?.exp ?? null
    },
    idToken: profile.hasAccessToken ? 'synthetic' : 'absent',
    refreshTokenSource: profile.refreshTokenSource,
    accountIdPreview: redactId(profile.accountId),
    planType: profile.planType,
    expiresSource: profile.expiresSource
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
  const summary = summarizeProfile(result.profile);

  if (!result.bundle) {
    return {
      ok: false,
      error: result.state === 'degraded' ? 'API_UNAVAILABLE' : 'NO_ACCESS_TOKEN',
      state: result.state,
      profile: summary,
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
      profile: summary,
      health: result.health
    };
  } catch (error) {
    return {
      ok: false,
      error: 'DOWNLOAD_FAILED',
      detail: String(error?.message ?? error),
      filename: result.bundle.filename,
      json: result.bundle.json,
      state: result.state,
      profile: summary,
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
      health: result.health,
      profile: summarizeProfile(result.profile)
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
    } catch (error) {
      return {
        ok: false,
        error: 'DOWNLOAD_FAILED',
        detail: String(error?.message ?? error),
        filename,
        content
      };
    }
  },

  'prefs:get': () => readPrefs(),
  'prefs:set': (message) => writePrefs(message.patch),

  'permissions:hasCookies': () => hasCookiePermission(),
  'permissions:requestCookies': () => requestCookiePermission()
};

api.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const action = message?.action;
  const handler = handlers[action];

  if (!handler) {
    sendResponse({ ok: false, error: 'UNKNOWN_ACTION', action });
    return false;
  }

  Promise.resolve()
    .then(() => handler(message, sender))
    .then((data) => sendResponse(data === undefined ? { ok: true } : data))
    .catch((error) => {
      console.error(`[codex-auth] ${action} 失败:`, error);
      sendResponse({ ok: false, error: 'HANDLER_THREW', detail: String(error?.message ?? error) });
    });

  return true; // 保持异步通道开启
});

/* ------------------------------------------------------------------ *
 * 徽标反馈（右键菜单 / 快捷键这类没有 UI 的入口靠它给回执）
 * ------------------------------------------------------------------ */

let badgeTimer = null;

function flashBadge(text, color) {
  try {
    api.action.setBadgeBackgroundColor({ color });
    api.action.setBadgeText({ text });
    if (badgeTimer) clearTimeout(badgeTimer);
    badgeTimer = setTimeout(() => {
      try {
        api.action.setBadgeText({ text: '' });
      } catch { /* 忽略 */ }
    }, 4000);
  } catch { /* 忽略 */ }
}

/* ------------------------------------------------------------------ *
 * 菜单 / 命令
 * ------------------------------------------------------------------ */

function createMenus() {
  try {
    api.contextMenus.removeAll(() => {
      api.contextMenus.create({
        id: MENU_EXPORT,
        title: t('btnExport', '导出 auth.json'),
        contexts: ['page', 'selection'],
        documentUrlPatterns: ['https://chatgpt.com/*']
      });
      api.contextMenus.create({
        id: MENU_PANEL,
        title: t('btnOpenSidePanel', '在侧边栏中打开'),
        contexts: ['action']
      });
    });
  } catch (error) {
    console.warn('[codex-auth] 创建右键菜单失败:', error);
  }
}

api.runtime.onInstalled.addListener(() => {
  createMenus();
  try {
    // 保持"点击图标 = 打开 popup"，侧边栏由面板内的按钮或浏览器侧边栏入口进入
    api.sidePanel?.setPanelBehavior?.({ openPanelOnActionClick: false });
  } catch { /* 忽略：低版本不支持 */ }
});

api.runtime.onStartup?.addListener(() => {
  createMenus();
});

api.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId === MENU_EXPORT) {
    const result = await exportAuth();
    if (result.ok) flashBadge('OK', '#0F6E56');
    else flashBadge('!!', '#A32D2D');
    return;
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
  const result = await exportAuth();
  if (result.ok) flashBadge('OK', '#0F6E56');
  else flashBadge('!!', '#A32D2D');
});
