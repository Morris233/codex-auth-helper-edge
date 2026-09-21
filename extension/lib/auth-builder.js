/**
 * auth-builder.js — Codex auth.json 组装核心
 *
 * 设计约束（重要）：
 *   1. 本模块是纯函数模块，不引用任何 chrome.* API、不碰 DOM，
 *      因此可以在 Service Worker、扩展页面、Node 单测三种环境下共用同一份代码。
 *   2. 网络与权限相关的东西一律不在这里做（见 session.js）。
 *   3. 生成的 id_token 声明集合与上游方案保持完全一致，不额外发明字段——
 *      兼容性优先于表现力，多一个自造的 claim 就多一分被客户端校验拒绝的风险。
 */

/** Codex 从 id_token 里读取的声明命名空间 */
export const AUTH_NAMESPACE = 'https://api.openai.com/auth';

/** 合成 JWT 的签名段占位值 */
export const SYNTHETIC_SEGMENT = 'synthetic';

/** 拿不到任何 refresh_token 时写入的占位字符串 */
export const PLACEHOLDER_REFRESH_TOKEN = 'placeholder';

/** 剩余时间低于此阈值时发出预警（秒） */
export const EXPIRY_WARN_SECONDS = 60 * 60;

const UTF8_CHUNK = 0x8000;

/* ------------------------------------------------------------------ *
 * base64url / JWT
 * ------------------------------------------------------------------ */

/**
 * UTF-8 安全的 base64url 编码。
 * 不使用已废弃的 unescape()，改用 TextEncoder 逐字节处理，非 ASCII 邮箱也不会编坏。
 */
export function utf8ToBase64Url(input) {
  const bytes = new TextEncoder().encode(String(input));
  let binary = '';
  for (let i = 0; i < bytes.length; i += UTF8_CHUNK) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + UTF8_CHUNK));
  }
  return btoa(binary).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
}

/** base64url → UTF-8 字符串，还原补位后交给 atob */
export function base64UrlToUtf8(input) {
  const normalized = String(input).replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

/** 解码 JWT 三段结构；任何一段损坏都返回 null 而不是抛异常 */
export function decodeJwt(token) {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length < 2) return null;
  try {
    return {
      header: JSON.parse(base64UrlToUtf8(parts[0])),
      payload: JSON.parse(base64UrlToUtf8(parts[1])),
      signature: parts[2] ?? '',
      segments: parts.length
    };
  } catch {
    return null;
  }
}

/** 从 JWT payload 中取出命名空间下的 auth 声明，取不到返回空对象 */
function readAuthClaims(payload) {
  const scoped = payload && payload[AUTH_NAMESPACE];
  if (scoped && typeof scoped === 'object') return scoped;
  return payload && typeof payload === 'object' ? payload : {};
}

/* ------------------------------------------------------------------ *
 * 展示格式化
 * ------------------------------------------------------------------ */

/** 秒 → "3天4时5分" 可读时长；<=0 返回 null */
export function formatDuration(totalSeconds) {
  const seconds = Math.floor(Number(totalSeconds));
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = seconds % 60;
  let out = '';
  if (days > 0) out += `${days}天`;
  if (days > 0 || hours > 0) out += `${hours}时`;
  out += `${minutes}分${rest}秒`;
  return out;
}

/** 本地时间 "YYYY-MM-DD HH:mm" */
export function formatLocalDateTime(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} `
    + `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** 账户 ID 脱敏：只保留前 8 位 */
export function redactId(value, keep = 8) {
  const text = String(value ?? '');
  if (!text) return '';
  return text.length <= keep ? text : `${text.slice(0, keep)}…`;
}

/* ------------------------------------------------------------------ *
 * 文件名
 * ------------------------------------------------------------------ */

/**
 * 净化账号标签，用于拼进下载文件名。
 * 采用白名单而不是黑名单：只允许 [a-zA-Z0-9._-]，
 * 从根上挡掉 "../"、"\\"、":" 之类的路径穿越与非法字符。
 */
export function sanitizeTag(input, fallback = 'account', maxLength = 40) {
  const cleaned = String(input ?? '')
    .normalize('NFKD')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/\.{2,}/g, '.')
    .replace(/^[.\-_]+/, '')
    .replace(/[.\-_]+$/, '')
    .slice(0, maxLength)
    .replace(/[.\-_]+$/, '');
  return cleaned || fallback;
}

/** 根据导出模式决定落盘文件名 */
export function buildFileName({ mode = 'standard', tag = '', email = '' } = {}) {
  if (mode !== 'multi') return 'auth.json';
  const source = String(tag ?? '').trim() || String(email ?? '').split('@')[0];
  return `auth.${sanitizeTag(source, 'account')}.json`;
}

/* ------------------------------------------------------------------ *
 * Session 归一化
 * ------------------------------------------------------------------ */

/**
 * 把 chatgpt.com 会话接口的原始响应（或降级通道拼出来的残缺对象）
 * 归一化成内部统一的 profile。
 *
 * @param {object} raw                原始会话对象
 * @param {object} [options]
 * @param {string} [options.refreshTokenOverride] 从 Cookie 兜底拿到的会话令牌
 * @param {'api'|'cookie'} [options.source]      数据来自哪条通道
 * @param {number} [options.now]                 注入当前时间，便于测试
 */
export function normalizeSession(raw, options = {}) {
  const session = raw && typeof raw === 'object' ? raw : {};
  const user = session.user && typeof session.user === 'object' ? session.user : {};
  const account = session.account && typeof session.account === 'object' ? session.account : {};

  const accessToken = typeof session.accessToken === 'string' && session.accessToken
    ? session.accessToken
    : null;

  const accessClaims = accessToken ? decodeJwt(accessToken) : null;
  const authClaims = readAuthClaims(accessClaims?.payload);

  // 过期时间优先取 accessToken 自身的 exp —— Codex 消费的就是它；
  // 拿不到才回落到会话接口给出的 expires。
  let expiresAtSeconds = null;
  let expiresSource = null;
  if (accessClaims?.payload?.exp) {
    const exp = Number(accessClaims.payload.exp);
    if (Number.isFinite(exp)) {
      expiresAtSeconds = exp;
      expiresSource = 'jwt';
    }
  }
  if (expiresAtSeconds === null && session.expires) {
    const parsed = Date.parse(session.expires);
    if (!Number.isNaN(parsed)) {
      expiresAtSeconds = Math.floor(parsed / 1000);
      expiresSource = 'session';
    }
  }

  // refresh_token：Cookie 兜底优先，其次是会话数据自带的 sessionToken。
  // 两者都没有才退化成占位符（并在自检里告警）。
  let refreshToken = PLACEHOLDER_REFRESH_TOKEN;
  let refreshTokenSource = 'placeholder';
  const override = options.refreshTokenOverride;
  if (typeof override === 'string' && override) {
    refreshToken = override;
    refreshTokenSource = 'cookie';
  } else if (typeof session.sessionToken === 'string' && session.sessionToken) {
    refreshToken = session.sessionToken;
    refreshTokenSource = 'session';
  }

  // account_id 三处兜底：会话 account 对象 → accessToken 的 auth 声明 → 顶层声明
  const accountId = String(
    account.id
    || authClaims.chatgpt_account_id
    || authClaims.chatgpt_accountId
    || ''
  );

  const planType = String(
    account.planType
    || authClaims.chatgpt_plan_type
    || 'free'
  ).toLowerCase();

  const userId = String(user.id || authClaims.chatgpt_user_id || authClaims.user_id || '');

  return {
    hasAccessToken: Boolean(accessToken),
    accessToken: accessToken ?? '',
    accessTokenHeader: accessClaims?.header ?? null,
    accessTokenClaims: accessClaims?.payload ?? null,
    refreshToken,
    refreshTokenSource,
    accountId,
    planType,
    userId,
    email: String(user.email || accessClaims?.payload?.email || ''),
    name: String(user.name || ''),
    avatar: String(user.image || ''),
    expiresAtSeconds,
    expiresSource,
    sessionExpires: session.expires ? String(session.expires) : null,
    source: options.source === 'cookie' ? 'cookie' : 'api',
    now: Number.isFinite(options.now) ? options.now : Date.now()
  };
}

/* ------------------------------------------------------------------ *
 * 构造
 * ------------------------------------------------------------------ */

/**
 * 构造合成 id_token。
 *
 * 声明集合刻意与上游保持一致：Codex 只从中读取 account_id / plan_type / user_id，
 * 额外添加 iss / aud 之类"看起来更真"的字段并不会提升通过率，反而引入不确定性。
 */
export function buildSyntheticIdToken(profile, nowSeconds) {
  const iat = Math.floor(nowSeconds);
  const exp = profile.expiresAtSeconds && profile.expiresAtSeconds > iat
    ? Math.floor(profile.expiresAtSeconds)
    : iat + 30 * 24 * 3600;

  const header = { alg: 'none', typ: 'JWT', cpa_synthetic: true };
  const payload = {
    iat,
    exp,
    [AUTH_NAMESPACE]: {
      chatgpt_account_id: profile.accountId,
      chatgpt_plan_type: profile.planType,
      chatgpt_user_id: profile.userId,
      user_id: profile.userId
    },
    email: profile.email
  };

  return `${utf8ToBase64Url(JSON.stringify(header))}`
    + `.${utf8ToBase64Url(JSON.stringify(payload))}`
    + `.${SYNTHETIC_SEGMENT}`;
}

/**
 * 组装最终的 auth.json 内容与文件名。
 * @returns {{ object: object, json: string, filename: string, idToken: string }}
 */
export function buildAuthFile(profile, { mode = 'standard', tag = '', now } = {}) {
  const nowMs = Number.isFinite(now) ? now : profile.now ?? Date.now();
  const idToken = buildSyntheticIdToken(profile, nowMs / 1000);

  const object = {
    auth_mode: 'chatgpt',
    OPENAI_API_KEY: null,
    tokens: {
      id_token: idToken,
      access_token: profile.accessToken,
      refresh_token: profile.refreshToken,
      account_id: profile.accountId
    },
    last_refresh: new Date(nowMs).toISOString()
  };

  return {
    object,
    json: JSON.stringify(object, null, 2),
    filename: buildFileName({ mode, tag, email: profile.email }),
    idToken
  };
}

/* ------------------------------------------------------------------ *
 * 健康自检
 * ------------------------------------------------------------------ */

/**
 * 导出前自检，把"拿去跑 Codex 才发现不行"提前暴露成界面上的红字。
 * @returns {{ level: 'ok'|'warn'|'error', findings: Array<{id:string,level:string,key:string,params?:object}> }}
 */
export function runHealthCheck({ profile, idToken = null, now } = {}) {
  const nowMs = Number.isFinite(now) ? now : profile?.now ?? Date.now();
  const findings = [];
  const push = (level, key, params) => findings.push({ id: key, level, key, params });

  if (!profile || !profile.hasAccessToken) {
    push('error', 'hcTokenMissing');
  } else {
    const remaining = profile.expiresAtSeconds
      ? profile.expiresAtSeconds - Math.floor(nowMs / 1000)
      : null;
    if (remaining === null) {
      push('warn', 'hcTokenNoExpiry');
    } else if (remaining <= 0) {
      push('error', 'hcTokenExpired');
    } else if (remaining < EXPIRY_WARN_SECONDS) {
      push('warn', 'hcTokenSoon', { TIME: formatDuration(remaining) ?? '' });
    } else {
      push('ok', 'hcTokenOk', { TIME: formatDuration(remaining) ?? '' });
    }
  }

  if (!profile?.accountId) {
    push('error', 'hcAccountIdMissing');
  } else {
    push('ok', 'hcAccountIdOk', { ID: redactId(profile.accountId) });
  }

  if (profile?.refreshTokenSource === 'placeholder') {
    push('warn', 'hcRefreshFallback');
  } else {
    push('ok', 'hcRefreshOk', { SOURCE: profile.refreshTokenSource });
  }

  if (profile?.source === 'cookie') {
    push('warn', 'hcDegraded');
  }

  if (idToken) {
    push('warn', 'hcSynthetic');
  }

  const level = findings.some((f) => f.level === 'error')
    ? 'error'
    : findings.some((f) => f.level === 'warn')
      ? 'warn'
      : 'ok';

  return { level, findings };
}
