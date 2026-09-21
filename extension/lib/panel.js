/**
 * panel.js — popup 与侧边栏共用的界面控制器
 *
 * 两个入口的 HTML 壳只有十几行，真正的结构与逻辑都在这里，
 * 避免同一套界面维护两份。两者靠 body 上的 ctx-popup / ctx-panel 类名区分布局。
 *
 * 安全约定：
 *   - 所有来自 ChatGPT 的字段（昵称、邮箱）只通过 textContent 写入，绝不拼接进 innerHTML
 *   - 头像 URL 必须通过 https 白名单校验才赋值给 img.src
 *   - 凭证本身永远不进 DOM，诊断区只展示脱敏后的形态描述
 */

import { api, applyI18n, detectPlatform, sendMessage, t } from './env.js';
import {
  buildFileName,
  formatDuration,
  formatLocalDateTime
} from './auth-builder.js';
import {
  buildInstallCommand,
  buildInstallScript,
  buildNextStepHint,
  buildSwitchCommand,
  buildTargetPath,
  normalizePlatform
} from './installer.js';
import { copyText, downloadViaBlob } from './transfer.js';

const VERSION = api?.runtime?.getManifest?.()?.version ?? '1.1.0';
const THEME_CYCLE = ['auto', 'light', 'dark'];
const THEME_LABEL = { auto: 'auto', light: 'light', dark: 'dark' };

const SHELL = `
<header class="topbar">
  <div class="brand">
    <span class="brand-mark" aria-hidden="true">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
        <circle cx="8.5" cy="12" r="4.2"></circle>
        <circle cx="8.5" cy="12" r="1.3"></circle>
        <path d="M12.7 12H20.6"></path>
        <path d="M17.9 12v3.1"></path>
        <path d="M15.2 12v2.2"></path>
      </svg>
    </span>
    <div class="brand-text">
      <h1 data-i18n="appName">Codex 认证助手 Edge 版</h1>
      <span class="brand-sub">Manifest V3 · v${VERSION}</span>
    </div>
  </div>
  <div class="topbar-actions">
    <button id="btn-theme" class="icon-btn" type="button" title="theme"></button>
    <button id="btn-panel" class="icon-btn ctx-popup-only" type="button" data-i18n-title="btnOpenSidePanel">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
        <rect x="3" y="4" width="18" height="16" rx="2.5"></rect>
        <path d="M15 4v16"></path>
      </svg>
    </button>
  </div>
</header>

<main class="main">
  <section id="state-loading" class="state">
    <div class="spinner" aria-hidden="true"></div>
    <p class="muted" data-i18n="stateLoading">正在读取本地登录态…</p>
  </section>

  <section id="state-unauthorized" class="state">
    <div class="state-icon">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
        <path d="M12 8.6v4.1"></path><path d="M12 16.3h.01"></path>
        <path d="M10.3 3.7 2.5 17.1A1.9 1.9 0 0 0 4.1 20h15.8a1.9 1.9 0 0 0 1.6-2.9L13.7 3.7a1.9 1.9 0 0 0-3.4 0Z"></path>
      </svg>
    </div>
    <h2 data-i18n="stateNoLoginTitle"></h2>
    <p class="muted small" data-i18n="stateNoLoginDesc"></p>
    <div class="row-actions">
      <button id="btn-login" class="btn btn-primary" type="button" data-i18n="btnGoLogin"></button>
      <button id="btn-retry-1" class="btn btn-ghost" type="button" data-i18n="btnRetry"></button>
    </div>
  </section>

  <section id="state-degraded" class="state">
    <div class="state-icon">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
        <path d="M12 8.6v4.1"></path><path d="M12 16.3h.01"></path>
        <circle cx="12" cy="12" r="9"></circle>
      </svg>
    </div>
    <h2 data-i18n="stateDegradedTitle"></h2>
    <p class="muted small" data-i18n="stateDegradedDesc"></p>
    <div class="row-actions">
      <button id="btn-retry-2" class="btn btn-primary" type="button" data-i18n="btnRetry"></button>
      <button id="btn-cookie" class="btn btn-ghost" type="button" data-i18n="btnEnableCookie"></button>
    </div>
  </section>

  <section id="state-authorized" class="state">
    <div class="card profile">
      <img id="p-avatar" class="avatar" alt="" width="40" height="40" hidden>
      <div class="profile-text">
        <strong id="p-name"></strong>
        <span id="p-email" class="muted small"></span>
      </div>
      <span id="p-plan" class="pill"></span>
    </div>

    <dl class="card kv">
      <div><dt data-i18n="labelStatus"></dt><dd id="k-status"></dd></div>
      <div><dt data-i18n="labelExpires"></dt><dd id="k-expires"></dd></div>
      <div><dt data-i18n="labelRemaining"></dt><dd id="k-remaining"></dd></div>
      <div><dt data-i18n="labelAccountId"></dt><dd id="k-account" class="mono"></dd></div>
      <div><dt data-i18n="labelSource"></dt><dd id="k-source"></dd></div>
    </dl>

    <section class="block">
      <h3 data-i18n="sectionHealth"></h3>
      <ul id="health" class="health"></ul>
    </section>

    <section class="block">
      <h3 data-i18n="sectionInstall"></h3>

      <div class="field">
        <label for="mode">Mode</label>
        <select id="mode">
          <option value="standard" data-i18n="exportModeStandard"></option>
          <option value="multi" data-i18n="exportModeMulti"></option>
        </select>
      </div>

      <div class="field" id="tag-field" hidden>
        <label for="tag" data-i18n="labelTag"></label>
        <input id="tag" type="text" autocomplete="off" spellcheck="false" data-i18n-placeholder="tagPlaceholder">
        <p class="hint" data-i18n="tagHint"></p>
      </div>

      <div class="row-actions">
        <button id="btn-export" class="btn btn-primary" type="button" data-i18n="btnExport"></button>
        <button id="btn-export-as" class="btn btn-ghost" type="button" data-i18n="btnExportAs"></button>
        <button id="btn-copy-json" class="btn btn-ghost" type="button" data-i18n="btnCopyJson"></button>
      </div>

      <div class="field">
        <label for="platform">Shell</label>
        <select id="platform">
          <option value="win">Windows · PowerShell</option>
          <option value="mac">macOS · zsh / bash</option>
          <option value="linux">Linux / Git Bash</option>
        </select>
      </div>

      <label class="toggle">
        <input id="harden" type="checkbox">
        <span>chmod 600 / icacls</span>
      </label>

      <p class="hint"><span data-i18n="installPathLabel"></span> · <code id="target-path" class="mono"></code></p>

      <div class="cmd">
        <code id="install-cmd" class="mono"></code>
        <button id="btn-copy-cmd" class="btn btn-tiny" type="button" data-i18n="btnCopyCmd"></button>
      </div>

      <div class="row-actions">
        <button id="btn-script" class="btn btn-ghost" type="button" data-i18n="btnDownloadScript"></button>
      </div>
      <p class="hint" data-i18n="scriptHint"></p>

      <div class="cmd" id="switch-wrap" hidden>
        <code id="switch-cmd" class="mono"></code>
        <button id="btn-copy-switch" class="btn btn-tiny" type="button" data-i18n="btnCopySwitch"></button>
      </div>

      <p class="hint" id="multi-hint" data-i18n="multiAccountHint" hidden></p>
      <p class="hint" id="next-step"></p>

      <details class="acc">
        <summary data-i18n="sectionPrivacy"></summary>
        <ul class="privacy">
          <li data-i18n="privacyItem1"></li>
          <li data-i18n="privacyItem2"></li>
          <li data-i18n="privacyItem3"></li>
          <li data-i18n="privacyItem4"></li>
        </ul>
      </details>

      <details class="acc">
        <summary data-i18n="sectionDiag"></summary>
        <p class="hint" data-i18n="diagNote"></p>
        <dl class="kv diag" id="diag"></dl>
      </details>
    </section>
  </section>
</main>

<footer class="footbar" data-i18n="privacyItem1"></footer>

<div id="manual" class="manual" hidden>
  <textarea id="manual-text" readonly spellcheck="false"></textarea>
</div>

<div id="toast" class="toast" hidden><span id="toast-text"></span></div>
`;

function $(id) {
  return document.getElementById(id);
}

/** 只接受 https 头像地址，挡掉 javascript: / data: 之类 */
function safeImageUrl(value) {
  const text = String(value ?? '').trim();
  return /^https:\/\//i.test(text) ? text : '';
}

export function mount({ context = 'popup' } = {}) {
  document.body.classList.add(context === 'panel' ? 'ctx-panel' : 'ctx-popup');
  document.body.insertAdjacentHTML('afterbegin', SHELL);
  applyI18n(document);

  const ui = { state: null, preview: null, prefs: null, countdownTimer: null, toastTimer: null };

  /* ---------------- 状态与提示 ---------------- */

  function setState(next) {
    ui.state = next;
    for (const name of ['loading', 'unauthorized', 'degraded', 'authorized']) {
      $(`state-${name}`).classList.toggle('active', name === next);
    }
    if (next !== 'authorized' && ui.countdownTimer) {
      clearInterval(ui.countdownTimer);
      ui.countdownTimer = null;
    }
  }

  function toast(key, substitutions) {
    const node = $('toast');
    $('toast-text').textContent = t(key, key, substitutions);
    node.hidden = false;
    requestAnimationFrame(() => node.classList.add('show'));
    if (ui.toastTimer) clearTimeout(ui.toastTimer);
    ui.toastTimer = setTimeout(() => {
      node.classList.remove('show');
      setTimeout(() => { node.hidden = true; }, 200);
    }, 2200);
  }

  /* ---------------- 倒计时 ---------------- */

  function startCountdown(expiresAtSeconds) {
    if (ui.countdownTimer) clearInterval(ui.countdownTimer);
    const node = $('k-remaining');

    const tick = () => {
      if (!expiresAtSeconds) {
        node.textContent = t('unlimited', '长期有效');
        node.dataset.level = 'ok';
        return;
      }
      const remaining = expiresAtSeconds - Math.floor(Date.now() / 1000);
      if (remaining <= 0) {
        node.textContent = t('expired', '已过期');
        node.dataset.level = 'err';
        clearInterval(ui.countdownTimer);
        ui.countdownTimer = null;
        return;
      }
      node.textContent = formatDuration(remaining) ?? '';
      node.dataset.level = remaining < 3600 ? 'warn' : 'ok';
    };

    tick();
    ui.countdownTimer = setInterval(tick, 1000);
  }

  /* ---------------- 渲染 ---------------- */

  function renderProfile(profile) {
    $('p-name').textContent = profile.name || 'ChatGPT';
    $('p-email').textContent = profile.email || '—';

    const avatar = safeImageUrl(profile.avatar);
    const img = $('p-avatar');
    if (avatar) {
      img.src = avatar;
      img.hidden = false;
    } else {
      img.removeAttribute('src');
      img.hidden = true;
    }

    const plan = String(profile.planType || 'free').toUpperCase();
    const planNode = $('p-plan');
    planNode.textContent = plan;
    planNode.dataset.plan = ['PLUS', 'PRO', 'TEAM', 'ENTERPRISE'].includes(plan) ? 'paid' : 'free';

    const degraded = profile.source === 'cookie';
    $('k-status').textContent = degraded ? t('loginDegraded', '部分可用') : t('loginOk', '登录成功');
    $('k-status').dataset.level = degraded ? 'warn' : 'ok';

    $('k-expires').textContent = profile.expiresAtSeconds
      ? (formatLocalDateTime(profile.expiresAtSeconds * 1000) ?? '—')
      : t('unlimited', '长期有效');

    $('k-account').textContent = profile.accountId || '—';
    $('k-source').textContent = degraded
      ? t('sourceCookieOnly', 'Cookie 兜底')
      : t('sourceApi', '官方会话接口');

    startCountdown(profile.expiresAtSeconds);
  }

  function renderHealth(health) {
    const list = $('health');
    list.textContent = '';
    for (const finding of health?.findings ?? []) {
      const params = finding.params ? Object.values(finding.params) : undefined;
      const item = document.createElement('li');
      item.dataset.level = finding.level;
      const mark = document.createElement('span');
      mark.className = 'mark';
      mark.textContent = finding.level === 'ok' ? 'OK' : finding.level === 'warn' ? '!' : 'X';
      const body = document.createElement('span');
      body.textContent = t(finding.key, finding.key, params);
      item.append(mark, body);
      list.appendChild(item);
    }
  }

  function renderDiag(diag) {
    const grid = $('diag');
    grid.textContent = '';
    if (!diag) return;

    const refreshLabel = diag.refreshTokenSource === 'placeholder'
      ? t('diagPlaceholder', '占位符')
      : diag.refreshTokenSource === 'cookie'
        ? t('diagFromCookie', '来自 Cookie')
        : t('diagFromSession', '来自会话数据');

    const rows = [
      [t('diagAccessToken', 'Access Token'), diag.accessToken.present ? diag.accessToken.shape : '—', false],
      [t('diagIdToken', 'ID Token'), diag.idToken === 'synthetic' ? t('diagSynthetic', '合成') : '—', false],
      [t('diagRefreshToken', 'Refresh Token'), refreshLabel, false],
      [
        t('diagCookiePerm', 'Cookie 权限'),
        diag.cookiePermission ? t('diagGranted', '已授予') : t('diagDenied', '未授予'),
        false
      ],
      ['endpoint', diag.endpointStatus ?? '—', false],
      [t('labelAccountId', '账户 ID'), diag.accountIdPreview || '—', true]
    ];

    for (const [label, value, mono] of rows) {
      const wrap = document.createElement('div');
      const dt = document.createElement('dt');
      dt.textContent = label;
      const dd = document.createElement('dd');
      dd.textContent = String(value);
      if (mono) dd.className = 'mono';
      wrap.append(dt, dd);
      grid.appendChild(wrap);
    }
  }

  /* ---------------- 安装命令 ---------------- */

  function currentPlatform() {
    const value = ui.prefs?.platform ?? 'auto';
    return value === 'auto' ? detectPlatform() : normalizePlatform(value);
  }

  function accountTag() {
    const explicit = String(ui.prefs?.tag ?? '').trim();
    if (explicit) return explicit;
    return String(ui.preview?.profile?.email ?? '').split('@')[0] || 'account';
  }

  function refreshCommands() {
    const platform = currentPlatform();
    const { mode, tag, harden } = ui.prefs;
    const email = ui.preview?.profile?.email ?? '';
    const filename = buildFileName({ mode, tag, email });

    $('target-path').textContent = buildTargetPath({ platform, mode, tag: accountTag() });
    $('install-cmd').textContent = buildInstallCommand({ platform, filename, mode, tag: accountTag(), harden });
    $('switch-cmd').textContent = buildSwitchCommand({ platform, tag: accountTag() });
    $('next-step').textContent = buildNextStepHint({ platform });
    $('switch-wrap').hidden = mode !== 'multi';
    $('multi-hint').hidden = mode !== 'multi';
    $('tag-field').hidden = mode !== 'multi';
  }

  /* ---------------- 主题 ---------------- */

  function applyTheme(theme) {
    document.documentElement.dataset.theme = theme;
    const button = $('btn-theme');
    button.textContent = theme === 'light' ? '☀' : theme === 'dark' ? '☾' : 'A';
    button.title = THEME_LABEL[theme] ?? 'auto';
  }

  /* ---------------- 加载 ---------------- */

  async function load() {
    setState('loading');
    try {
      const [prefs, preview] = await Promise.all([
        sendMessage({ action: 'prefs:get' }),
        sendMessage({ action: 'session:preview' })
      ]);

      ui.prefs = prefs;
      ui.preview = preview;

      applyTheme(prefs.theme);
      $('mode').value = prefs.mode;
      $('tag').value = prefs.tag;
      $('platform').value = prefs.platform;
      $('harden').checked = prefs.harden;

      if (preview.state === 'authorized') {
        renderProfile(preview.profile);
        renderHealth(preview.health);
        renderDiag(preview.diag);
        setState('authorized');
      } else if (preview.state === 'degraded') {
        setState('degraded');
      } else {
        setState('unauthorized');
      }

      refreshCommands();
    } catch (error) {
      console.error('[codex-auth] 初始化失败:', error);
      setState('unauthorized');
    }
  }

  /* ---------------- 导出 ---------------- */

  async function doExport({ saveAs = false } = {}) {
    let result;
    try {
      result = await sendMessage({
        action: 'auth:export',
        mode: ui.prefs.mode,
        tag: ui.prefs.tag,
        saveAs
      });
    } catch (error) {
      result = { ok: false, error: 'MESSAGE_FAILED', detail: String(error?.message ?? error) };
    }

    if (result.ok) {
      renderHealth(result.health);
      toast(saveAs ? 'toastSavedAs' : 'toastDownloaded', [result.filename]);
      return;
    }

    // 第一级（downloads API）失败：尝试页面内 Blob 下载
    if (result.json) {
      try {
        downloadViaBlob(result.json, result.filename ?? 'auth.json');
        renderHealth(result.health);
        toast('toastDownloaded', [result.filename ?? 'auth.json']);
        return;
      } catch {
        /* 落到第三级 */
      }
      // 第三级：摊到文本框里，让用户手动复制
      $('manual-text').value = result.json;
      $('manual').hidden = false;
      toast('toastFallbackManual');
      return;
    }

    toast('toastExportFail');
    if (result.state === 'degraded') setState('degraded');
    else if (result.state === 'unauthorized') setState('unauthorized');
  }

  async function copyJson() {
    const built = await sendMessage({ action: 'auth:build', mode: ui.prefs.mode, tag: ui.prefs.tag });
    if (!built?.ok || !built.json) {
      toast('toastExportFail');
      return;
    }
    toast((await copyText(built.json)) ? 'toastCopied' : 'toastCopyFail');
  }

  async function copyNode(id) {
    const ok = await copyText($(id).textContent ?? '');
    toast(ok ? 'toastCopied' : 'toastCopyFail');
  }

  /**
   * 下载一键安装脚本。
   * 脚本与 auth.json 通常都落在下载目录里，双击脚本即可完成安装 ——
   * 比"复制命令 → 开终端 → 粘贴"少两步，也不需要改任何路径。
   */
  async function downloadScript() {
    const platform = currentPlatform();
    const { mode, tag, harden } = ui.prefs;
    const email = ui.preview?.profile?.email ?? '';

    const script = buildInstallScript({
      platform,
      filename: buildFileName({ mode, tag, email }),
      mode,
      tag: accountTag(),
      harden
    });

    const result = await sendMessage({
      action: 'script:download',
      content: script.content,
      filename: script.filename
    });

    if (result?.ok) {
      toast('toastScriptSaved', [script.filename]);
      return;
    }

    // SW 侧下载失败时退回到页面内 Blob
    if (result?.content) {
      try {
        downloadViaBlob(result.content, result.filename, { mime: 'text/plain' });
        toast('toastScriptSaved', [script.filename]);
        return;
      } catch { /* 落到失败提示 */ }
    }

    toast('toastExportFail');
  }

  /* ---------------- 事件 ---------------- */

  function bind() {
    $('btn-retry-1').addEventListener('click', load);
    $('btn-retry-2').addEventListener('click', load);

    $('btn-login').addEventListener('click', async () => {
      try {
        await api.tabs.create({ url: 'https://chatgpt.com/' });
        window.close();
      } catch { /* 忽略 */ }
    });

    $('btn-theme').addEventListener('click', async () => {
      const next = THEME_CYCLE[(THEME_CYCLE.indexOf(ui.prefs.theme) + 1) % THEME_CYCLE.length];
      applyTheme(next);
      ui.prefs = await sendMessage({ action: 'prefs:set', patch: { theme: next } });
    });

    $('btn-panel').addEventListener('click', async () => {
      try {
        const win = await api.windows.getCurrent();
        await api.sidePanel.open({ windowId: win.id });
        window.close();
      } catch {
        toast('toastPanelFail');
      }
    });

    $('btn-cookie').addEventListener('click', async () => {
      const granted = await sendMessage({ action: 'permissions:requestCookies' });
      toast(granted ? 'toastCookieGranted' : 'toastCookieDenied');
      if (granted) load();
    });

    $('mode').addEventListener('change', async (event) => {
      ui.prefs = await sendMessage({ action: 'prefs:set', patch: { mode: event.target.value } });
      refreshCommands();
    });

    $('tag').addEventListener('input', async (event) => {
      ui.prefs = await sendMessage({ action: 'prefs:set', patch: { tag: event.target.value } });
      refreshCommands();
    });

    $('platform').addEventListener('change', async (event) => {
      ui.prefs = await sendMessage({ action: 'prefs:set', patch: { platform: event.target.value } });
      refreshCommands();
    });

    $('harden').addEventListener('change', async (event) => {
      ui.prefs = await sendMessage({ action: 'prefs:set', patch: { harden: event.target.checked } });
      refreshCommands();
    });

    $('btn-export').addEventListener('click', () => doExport({ saveAs: false }));
    $('btn-export-as').addEventListener('click', () => doExport({ saveAs: true }));
    $('btn-copy-json').addEventListener('click', copyJson);
    $('btn-copy-cmd').addEventListener('click', () => copyNode('install-cmd'));
    $('btn-copy-switch').addEventListener('click', () => copyNode('switch-cmd'));
    $('btn-script').addEventListener('click', downloadScript);
  }

  bind();
  applyTheme('auto');
  load();

  return { reload: load, toast };
}
