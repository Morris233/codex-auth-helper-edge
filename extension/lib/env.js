/**
 * env.js — 运行环境适配层
 *
 * Edge 与 Chrome 都基于 Chromium，扩展 API 走 chrome.* 命名空间，
 * 所以这里不需要做"两套实现"，只需要：
 *   1. 统一取到 API 根对象（顺带兼容少数只暴露 browser.* 的环境）
 *   2. 把回调式 API 包成 Promise，避免嵌套金字塔
 *   3. 提供 i18n 取词与页面文案批量替换
 */

export const api = globalThis.chrome ?? globalThis.browser ?? null;

export function requireApi() {
  if (!api || !api.runtime) {
    throw new Error('EXTENSION_API_UNAVAILABLE');
  }
  return api;
}

/** 回调式 → Promise。读 lastError 必须同步，所以放在回调内部第一行。 */
export function callAsync(fn, thisArg, ...args) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    try {
      fn.call(thisArg, ...args, (...callbackArgs) => {
        const err = api?.runtime?.lastError;
        if (err) {
          settled = true;
          reject(new Error(err.message));
          return;
        }
        done(callbackArgs.length > 1 ? callbackArgs : callbackArgs[0]);
      });
    } catch (error) {
      reject(error);
    }
  });
}

export function sendMessage(message) {
  const root = requireApi();
  return callAsync(root.runtime.sendMessage, root.runtime, message);
}

/* ------------------------------------------------------------------ *
 * i18n
 * ------------------------------------------------------------------ */

/** 取词，取不到时回落到调用方给的默认文案（避免整块界面变空白） */
export function t(key, fallback = '', substitutions = undefined) {
  try {
    const message = api?.i18n?.getMessage(key, substitutions);
    if (message) return message;
  } catch {
    /* 忽略：无 i18n 环境（单测）时直接走 fallback */
  }
  return fallback;
}

/**
 * 批量替换页面文案。
 * Chrome / Edge 的扩展页面不支持 HTML 里直接写 __MSG_key__，必须在 JS 侧填。
 */
export function applyI18n(root = document) {
  root.querySelectorAll('[data-i18n]').forEach((el) => {
    const key = el.dataset.i18n;
    const text = t(key, el.textContent ?? '');
    if (text) el.textContent = text;
  });
  root.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
    const key = el.dataset.i18nPlaceholder;
    const text = t(key, el.getAttribute('placeholder') ?? '');
    if (text) el.setAttribute('placeholder', text);
  });
  root.querySelectorAll('[data-i18n-title]').forEach((el) => {
    const key = el.dataset.i18nTitle;
    const text = t(key, el.getAttribute('title') ?? '');
    if (text) el.setAttribute('title', text);
  });
}

/* ------------------------------------------------------------------ *
 * 平台
 * ------------------------------------------------------------------ */

/** 判断当前系统：'win' | 'mac' | 'linux'。用于生成安装命令。 */
export function detectPlatform() {
  const ua = String(globalThis.navigator?.userAgent ?? '');
  if (/Windows|Win32|Win64/i.test(ua)) return 'win';
  if (/Macintosh|Mac OS X/i.test(ua)) return 'mac';
  return 'linux';
}
