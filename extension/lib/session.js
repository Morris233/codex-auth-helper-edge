/**
 * session.js — 双通道取数
 *
 * 通道 A（主）：chatgpt.com/api/auth/session
 *   Manifest 里声明了 host_permissions，Service Worker 可以在后台发起该请求，
 *   不受页面同源策略限制；显式带 credentials:'include' 以确保会话 Cookie 一起发出。
 *
 * 通道 B（兜底）：__Secure-next-auth.session-token Cookie
 *   用途有两个，都是"补漏"而不是"替代"：
 *     1. 当接口没有返回 sessionToken 时，用它把 refresh_token 从占位符补成真实值；
 *     2. 当接口整体不可用（改版 / 被墙 / 返回非 200）时，用它区分
 *        "用户根本没登录" 和 "登录了但接口挂了" —— 这两种情况给用户的提示完全不同。
 *   Cookie 权限是 optional_permissions，未授权时通道 B 静默关闭。
 */

import { api } from './env.js';

export const SESSION_ENDPOINT = 'https://chatgpt.com/api/auth/session';
export const SESSION_ORIGIN = 'https://chatgpt.com/';
export const SESSION_COOKIE_BASE = '__Secure-next-auth.session-token';

/** NextAuth 对超长会话 Cookie 会切成 base.0 / base.1 ...，最多探测这么多片 */
const MAX_COOKIE_CHUNKS = 4;

/* ------------------------------------------------------------------ *
 * 通道 A
 * ------------------------------------------------------------------ */

export async function fetchSessionPayload() {
  let response;
  try {
    response = await fetch(SESSION_ENDPOINT, {
      method: 'GET',
      credentials: 'include',
      cache: 'no-store',
      headers: { 'Cache-Control': 'no-cache', Pragma: 'no-cache' }
    });
  } catch (error) {
    return { ok: false, reason: 'network', detail: String(error?.message ?? error) };
  }

  if (response.status === 401 || response.status === 403) {
    return { ok: false, reason: 'unauthorized', status: response.status };
  }
  if (!response.ok) {
    return { ok: false, reason: `http_${response.status}`, status: response.status };
  }

  let data;
  try {
    data = await response.json();
  } catch {
    return { ok: false, reason: 'bad_json' };
  }
  if (!data || typeof data !== 'object') {
    return { ok: false, reason: 'bad_payload' };
  }
  return { ok: true, data };
}

/* ------------------------------------------------------------------ *
 * 通道 B
 * ------------------------------------------------------------------ */

export async function hasCookiePermission() {
  try {
    const root = api;
    if (!root?.permissions) return false;
    const granted = await new Promise((resolve) => {
      root.permissions.contains({ permissions: ['cookies'] }, (value) => {
        resolve(root.runtime.lastError ? false : Boolean(value));
      });
    });
    return granted;
  } catch {
    return false;
  }
}

/** 请求 Cookie 权限。必须在用户手势（按钮点击）里调用。 */
export async function requestCookiePermission() {
  const root = api;
  if (!root?.permissions) return false;
  return new Promise((resolve) => {
    root.permissions.request({ permissions: ['cookies'] }, (granted) => {
      resolve(root.runtime.lastError ? false : Boolean(granted));
    });
  });
}

function readCookie(name) {
  const root = api;
  if (!root?.cookies) return Promise.resolve(null);
  return new Promise((resolve) => {
    root.cookies.get({ url: SESSION_ORIGIN, name }, (cookie) => {
      if (root.runtime.lastError) {
        resolve(null);
        return;
      }
      resolve(cookie?.value || null);
    });
  });
}

/**
 * 读取会话令牌，含分片拼接。
 * @returns {{ token: string|null, reason: string, permitted: boolean }}
 */
export async function readSessionToken() {
  if (!(await hasCookiePermission())) {
    return { token: null, reason: 'no_permission', permitted: false };
  }

  const direct = await readCookie(SESSION_COOKIE_BASE);
  if (direct) return { token: direct, reason: 'direct', permitted: true };

  const chunks = [];
  for (let i = 0; i < MAX_COOKIE_CHUNKS; i += 1) {
    const chunk = await readCookie(`${SESSION_COOKIE_BASE}.${i}`);
    if (!chunk) break;
    chunks.push(chunk);
  }
  if (chunks.length > 0) return { token: chunks.join(''), reason: 'chunked', permitted: true };

  return { token: null, reason: 'missing', permitted: true };
}

/* ------------------------------------------------------------------ *
 * 合并
 * ------------------------------------------------------------------ */

/**
 * 一次性把两条通道都走一遍，返回给 background 做归一化。
 * 注意：只有在接口确实没给出 sessionToken 时才用 Cookie 顶上 ——
 * 能少用一次 Cookie 权限就少用一次。
 */
export async function collectSession() {
  const [payloadResult, cookie] = await Promise.all([
    fetchSessionPayload(),
    readSessionToken()
  ]);

  const payload = payloadResult.ok ? payloadResult.data : null;
  const hasAccessToken = Boolean(payload?.accessToken);
  const hasSessionTokenInPayload = Boolean(payload?.sessionToken);

  return {
    ok: hasAccessToken,
    /** 接口不可用但 Cookie 仍有效 —— 这是"已登录但拿不到完整凭证"的状态 */
    degraded: !hasAccessToken && Boolean(cookie.token),
    reason: hasAccessToken ? 'ok' : (cookie.token ? 'api_unavailable' : 'unauthorized'),
    apiReason: payloadResult.reason ?? null,
    apiStatus: payloadResult.status ?? null,
    payload,
    cookieAvailable: Boolean(cookie.token),
    cookieReason: cookie.reason,
    cookiePermission: cookie.permitted,
    refreshTokenOverride: (!hasSessionTokenInPayload && cookie.token) ? cookie.token : undefined
  };
}
