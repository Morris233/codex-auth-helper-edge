/**
 * panel.js — popup 与侧边栏共用的界面控制器
 *
 * 两个入口的 HTML 壳只有十几行，真正的结构与逻辑都在这里，
 * 避免同一套界面维护两份。两者靠 body 上的 ctx-popup / ctx-panel 类名区分布局。
 *
 * 预览需用户主动发起。身份字段默认不写入 DOM，手动复制需单独确认。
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
  buildSwitchCommand,
  buildTargetPath,
  normalizePlatform
} from './installer.js';
import { copyText, downloadViaBlob } from './transfer.js';
import { privacyDialogs, REVEAL_MS } from './privacy.js';

const VERSION = api?.runtime?.getManifest?.()?.version ?? '';
const THEME_CYCLE = ['auto', 'light', 'dark'];
const THEME_LABEL = { auto: 'themeAuto', light: 'themeLight', dark: 'themeDark' };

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
      <span class="brand-sub">v${VERSION}</span>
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
  <section id="state-idle" class="state intro">
    <div class="state-icon" aria-hidden="true">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round">
        <path d="M12 2 3.8 5.4v6.1c0 4.8 4.6 8.7 8.2 10.5 3.6-1.8 8.2-5.7 8.2-10.5V5.4Z"/>
        <path d="m8.5 12 2.3 2.3 4.9-5"/>
      </svg>
    </div>
    <h2 data-i18n="idleTitle"></h2>
    <p class="muted" data-i18n="idleNote"></p>
    <button id="btn-preview" type="button" class="btn btn-primary" data-i18n="previewAction"></button>
  </section>

  <section id="state-error" class="state intro">
    <h2 data-i18n="errorTitle"></h2>
    <p class="muted" data-i18n="startupFailed"></p>
  </section>

  <section id="state-loading" class="state" role="status">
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
      <button type="button" id="btn-identity" class="icon-btn" aria-pressed="false">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true">
          <path d="M2 12Q12 -3 22 12 12 27 2 12Z"/><circle cx="12" cy="12" r="3"/>
          <path class="slash" d="M3 3 21 21"/>
        </svg>
      </button>
      <div class="profile-text">
        <strong id="p-name"></strong>
        <span id="p-email" class="muted small"></span>
      </div>
      <span id="p-plan" class="pill"></span>
      <button type="button" id="btn-lock" class="btn btn-tiny" data-i18n="lockPanel"></button>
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
        <label for="mode" data-i18n="labelMode"></label>
        <select id="mode">
          <option value="standard" data-i18n="exportModeStandard"></option>
          <option value="multi" data-i18n="exportModeMulti"></option>
        </select>
      </div>

      <p class="hint notice" id="tag-locked" data-i18n="tagLocked" hidden></p>
      <div id="account-options">
        <div class="field" id="tag-field" hidden>
          <label for="tag" data-i18n="labelTag"></label>
          <input id="tag" type="text" maxlength="40" autocomplete="off" spellcheck="false" data-i18n-placeholder="tagPlaceholder">
          <p class="hint" data-i18n="tagHint"></p>
        </div>

        <p class="hint notice" data-i18n="fileNotice"></p>
        <div class="row-actions">
          <button id="btn-export" class="btn btn-primary" type="button" data-i18n="btnExport"></button>
          <button id="btn-export-as" class="btn btn-ghost" type="button" data-i18n="btnExportAs"></button>
          <button id="btn-copy-json" class="btn btn-ghost" type="button" data-i18n="btnCopyJson"></button>
        </div>

        <div class="field">
          <label for="platform" data-i18n="labelShell"></label>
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
      </div>

      <details class="acc">
        <summary data-i18n="sectionDiag"></summary>
        <p class="hint" data-i18n="diagNote"></p>
        <dl class="kv diag" id="diag"></dl>
      </details>
    </section>
  </section>

  <details class="acc privacy-settings">
    <summary data-i18n="sectionPrivacy"></summary>
    <div class="permission-row">
      <span data-i18n="diagCookiePerm"></span>
      <strong id="cookie-status"></strong>
      <button id="btn-revoke" type="button" class="btn btn-tiny" data-i18n="revokeCookies" hidden></button>
    </div>
    <ul class="privacy">
      <li data-i18n="privacyItem1"></li>
      <li data-i18n="privacyItem2"></li>
      <li data-i18n="privacyItem3"></li>
      <li data-i18n="privacyItem4"></li>
    </ul>
    <button id="btn-clear" type="button" class="btn btn-tiny" data-i18n="btnClearPrefs"></button>
  </details>
</main>

<dialog id="confirm" aria-labelledby="confirm-title" aria-describedby="confirm-note">
  <h2 id="confirm-title" data-i18n="confirmTitle"></h2>
  <p id="confirm-note"></p>
  <div class="row-actions">
    <button class="btn" type="button" data-cancel autofocus data-i18n="cancel"></button>
    <button class="btn btn-primary" type="button" data-accept></button>
  </div>
</dialog>

<dialog id="manual" class="manual" aria-labelledby="manual-title">
  <h2 id="manual-title" data-i18n="manualTitle"></h2>
  <p id="manual-note" data-i18n="manualNote"></p>
  <textarea id="manual-text" aria-labelledby="manual-title" aria-describedby="manual-note" readonly autocomplete="off" spellcheck="false"></textarea>
  <button class="btn" type="button" autofocus data-i18n="closeManual"></button>
</dialog>

<div id="toast" class="toast" role="status" aria-live="polite" hidden><span id="toast-text"></span></div>
`;

function $(id) {
  return document.getElementById(id);
}

export function mount({ context = 'popup' } = {}) {
  document.body.classList.add(context === 'panel' ? 'ctx-panel' : 'ctx-popup');
  document.body.insertAdjacentHTML('afterbegin', SHELL);
  applyI18n(document);
  document.title = t('appName', document.title);
  document.documentElement.lang = t('uiLanguage', 'zh-CN');

  const dialogs = privacyDialogs($('confirm'), $('manual'));
  const ui = {
    state: null, preview: null, prefs: null, revealed: false,
    epoch: 0, focusRevision: 0, pendingWrites: 0,
    countdownTimer: null, toastTimer: null, revealTimer: null
  };

  /* ---------------- 状态与提示 ---------------- */

  function setState(next) {
    ui.state = next;
    for (const name of ['idle', 'error', 'loading', 'unauthorized', 'degraded', 'authorized']) {
      $(`state-${name}`).classList.toggle('active', name === next);
    }
    if (next !== 'authorized') {
      ++ui.epoch;
      dialogs.clear();
      ui.preview = null;
      ui.revealed = false;
      clearTimeout(ui.revealTimer);
      clearInterval(ui.countdownTimer);
      ui.countdownTimer = null;
      $('tag').value = '';
      for (const id of ['p-name', 'p-email', 'p-plan', 'k-account', 'k-status', 'k-source',
        'k-expires', 'k-remaining', 'diag', 'health', 'target-path', 'install-cmd', 'switch-cmd']) {
        $(id).textContent = '';
      }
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
      node.hidden = true;
    }, 2200);
  }

  /* ---------------- 倒计时 ---------------- */

  function startCountdown(expiresAtSeconds) {
    if (ui.countdownTimer) clearInterval(ui.countdownTimer);
    const node = $('k-remaining');

    const tick = () => {
      if (!Number.isFinite(expiresAtSeconds)) {
        node.textContent = t('unknown');
        node.dataset.level = 'warn';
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
    if (Number.isFinite(expiresAtSeconds) && expiresAtSeconds > Date.now() / 1000) {
      ui.countdownTimer = setInterval(tick, 1000);
    }
  }

  /* ---------------- 渲染 ---------------- */

  function showIdentity(visible) {
    if (!ui.preview) return;
    const { profile } = ui.preview;
    clearTimeout(ui.revealTimer);
    ui.revealed = visible;
    const button = $('btn-identity');
    button.title = visible ? t('hideIdentity') : t('showIdentity');
    button.setAttribute('aria-label', button.title);
    button.setAttribute('aria-pressed', String(visible));
    $('p-name').textContent = visible ? (profile.name || 'ChatGPT') : t('identityHidden');
    $('p-email').textContent = visible ? (profile.email || '—') : t('showIdentity');
    $('k-account').textContent = visible ? (profile.accountId || '—') : '••••••';
    $('tag').value = visible ? ui.prefs.tag : '';
    if (visible) ui.revealTimer = setTimeout(() => showIdentity(false), REVEAL_MS);
    refreshCommands();
  }

  function renderProfile(profile) {
    showIdentity(false);
    const plan = String(profile.planType || 'free').toUpperCase();
    const planNode = $('p-plan');
    planNode.textContent = plan;
    planNode.dataset.plan = ['PLUS', 'PRO', 'TEAM', 'ENTERPRISE'].includes(plan) ? 'paid' : 'free';

    const degraded = profile.source === 'cookie';
    $('k-status').textContent = degraded ? t('loginDegraded', '部分可用') : t('loginOk', '登录成功');
    $('k-status').dataset.level = degraded ? 'warn' : 'ok';

    $('k-expires').textContent = Number.isFinite(profile.expiresAtSeconds)
      ? (formatLocalDateTime(profile.expiresAtSeconds * 1000) ?? '—')
      : t('unknown');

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
      [t('diagAccessToken'), diag.accessToken.present ? diag.accessToken.shape : '—'],
      [t('diagIdToken'), diag.idToken === 'synthetic' ? t('diagSynthetic') : '—'],
      [t('diagRefreshToken'), refreshLabel],
      [t('diagCookiePerm'), diag.cookiePermission ? t('diagGranted') : t('diagDenied')],
      [t('endpointStatus'), diag.endpointStatus ?? '—']
    ];

    for (const [label, value] of rows) {
      const wrap = document.createElement('div');
      const dt = document.createElement('dt');
      dt.textContent = label;
      const dd = document.createElement('dd');
      dd.textContent = String(value);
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
    if (!ui.preview) return;
    const platform = currentPlatform();
    const { mode, tag, harden } = ui.prefs;
    // 多账号文件名和命令可能包含邮箱前缀或私有标签。隐藏时清掉 DOM 中的值。
    const locked = mode === 'multi' && !ui.revealed;
    $('tag-locked').hidden = !locked;
    $('account-options').hidden = locked;
    if (locked) {
      for (const id of ['target-path', 'install-cmd', 'switch-cmd']) $(id).textContent = '';
      return;
    }
    const email = ui.preview?.profile?.email ?? '';
    const filename = buildFileName({ mode, tag, email });

    $('target-path').textContent = buildTargetPath({ platform, mode, tag: accountTag() });
    $('install-cmd').textContent = buildInstallCommand({ platform, filename, mode, tag: accountTag(), harden });
    $('switch-cmd').textContent = mode === 'multi' ? buildSwitchCommand({ platform, tag: accountTag() }) : '';
    $('switch-wrap').hidden = mode !== 'multi';
    $('multi-hint').hidden = mode !== 'multi';
    $('tag-field').hidden = mode !== 'multi';
  }

  /* ---------------- 主题 ---------------- */

  function applyTheme(theme) {
    document.documentElement.dataset.theme = theme;
    const button = $('btn-theme');
    button.textContent = theme === 'light' ? '☀' : theme === 'dark' ? '☾' : 'A';
    button.title = t(THEME_LABEL[theme]);
    button.setAttribute('aria-label', button.title);
  }

  /* ---------------- 加载 ---------------- */

  function applyPrefs(prefs) {
    if (!prefs || prefs.ok === false) throw new Error('PREFS_UNAVAILABLE');
    ui.prefs = prefs;
    applyTheme(prefs.theme);
    $('mode').value = prefs.mode;
    $('platform').value = currentPlatform();
    $('harden').checked = prefs.harden;
    refreshCommands();
  }

  function showPermission(granted) {
    $('cookie-status').textContent = granted === true ? t('diagGranted')
      : granted === false ? t('diagDenied') : t('unknown');
    $('btn-revoke').hidden = granted !== true;
    $('btn-cookie').hidden = granted !== false;
  }

  async function reset() {
    setState('idle');
    const epoch = ui.epoch;
    ui.prefs = null;
    $('btn-theme').disabled = $('btn-preview').disabled = true;
    showPermission(null);
    try {
      const [prefs, granted] = await Promise.all([
        sendMessage({ action: 'prefs:get' }),
        sendMessage({ action: 'permissions:hasCookies' })
      ]);
      if (epoch !== ui.epoch) return;
      applyPrefs(prefs);
      showPermission(granted);
      $('btn-theme').disabled = $('btn-preview').disabled = false;
    } catch {
      if (epoch === ui.epoch) setState('error');
    }
  }

  async function load() {
    setState('loading');
    const epoch = ui.epoch;
    try {
      const preview = await sendMessage({ action: 'session:preview' });
      if (epoch !== ui.epoch) return;
      if (!preview?.ok) return setState('error');
      showPermission(preview.diag?.cookiePermission);
      if (preview.state === 'authorized') {
        ui.preview = preview;
        renderProfile(preview.profile);
        renderHealth(preview.health);
        renderDiag(preview.diag);
        setState('authorized');
      } else {
        setState(preview.state === 'degraded' ? 'degraded' : 'unauthorized');
      }
    } catch {
      if (epoch === ui.epoch) setState('error');
    }
  }

  /* ---------------- 导出 ---------------- */

  async function doExport({ saveAs = false } = {}) {
    const epoch = ui.epoch;
    const result = await sendMessage({
      action: 'auth:export',
      mode: ui.prefs.mode,
      tag: ui.prefs.tag,
      saveAs
    });
    if (epoch !== ui.epoch) return;

    if (result.ok) {
      renderHealth(result.health);
      toast('toastDownloaded');
      return;
    }

    // 只有普通下载失败且用户再次确认时才允许回退。取消另存为绝不重试。
    if (!saveAs && result.json && await dialogs.ask('confirmFallback', 'btnExport')) {
      try {
        downloadViaBlob(result.json, result.filename ?? 'auth.json');
        renderHealth(result.health);
        toast('toastDownloaded');
        return;
      } catch {
        /* 落到第三级 */
      }
      if (await dialogs.ask('confirmManual', 'showManual')) dialogs.display(result.json);
      return;
    }

    if (saveAs || !result.json) toast(saveAs ? 'toastSaveCancelled' : 'toastExportFail');
    if (result.state === 'degraded') setState('degraded');
    else if (result.state === 'unauthorized') setState('unauthorized');
  }

  async function copyJson() {
    const epoch = ui.epoch;
    const focusRevision = ui.focusRevision;
    const built = await sendMessage({ action: 'auth:build', mode: ui.prefs.mode, tag: ui.prefs.tag });
    if (epoch !== ui.epoch || focusRevision !== ui.focusRevision || document.hidden || !document.hasFocus()) return;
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

  async function downloadScript() {
    const epoch = ui.epoch;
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

    if (epoch !== ui.epoch) return;
    if (result?.ok) {
      toast('toastScriptSaved');
      return;
    }

    // SW 侧下载失败时退回到页面内 Blob
    if (result?.content && await dialogs.ask('confirmScript', 'btnDownloadScript')) {
      try {
        downloadViaBlob(result.content, result.filename, { mime: 'text/plain' });
        toast('toastScriptSaved');
        return;
      } catch { /* 落到失败提示 */ }
    }

    toast('toastExportFail');
  }

  /* ---------------- 事件 ---------------- */

  // 统一捕获异步异常。禁止把原始错误、路径或响应体写入页面或控制台。
  function listen(id, handler, event = 'click') {
    $(id).addEventListener(event, async (e) => {
      try {
        await handler(e);
      } catch {
        toast('toastActionFailed');
      }
    });
  }

  async function changePrefs(patch) {
    const epoch = ui.epoch;
    // 写入完成前，不能让界面新选项和实际操作使用的旧偏好混在一起。
    const actions = $('account-options').querySelectorAll('button');
    ui.pendingWrites++;
    actions.forEach(button => { button.disabled = true; });
    try {
      const prefs = await sendMessage({ action: 'prefs:set', patch });
      if (epoch === ui.epoch) applyPrefs(prefs);
    } catch {
      if (epoch === ui.epoch) setState('error');
    } finally {
      ui.pendingWrites--;
      if (!ui.pendingWrites) actions.forEach(button => { button.disabled = false; });
    }
  }

  function sensitive(id, message, action, handler) {
    listen(id, async () => {
      if (ui.state !== 'authorized' || $('account-options').hidden) return;
      if (await dialogs.ask(message, action) && !$('account-options').hidden) await handler();
    });
  }

  function conceal() {
    ++ui.focusRevision;
    dialogs.clear();
    if (ui.revealed) showIdentity(false);
  }

  function bind() {
    listen('btn-preview', load);
    listen('btn-retry-1', load);
    listen('btn-retry-2', load);
    listen('btn-identity', () => showIdentity(!ui.revealed));
    listen('btn-lock', reset);
    window.addEventListener('blur', conceal);
    window.addEventListener('pagehide', () => setState('idle'));
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) conceal();
    });

    listen('btn-login', async () => {
      await api.tabs.create({ url: 'https://chatgpt.com/' });
      window.close();
    });

    listen('btn-theme', () => {
      const next = THEME_CYCLE[(THEME_CYCLE.indexOf(ui.prefs.theme) + 1) % THEME_CYCLE.length];
      return changePrefs({ theme: next });
    });

    listen('btn-panel', async () => {
      try {
        const win = await api.windows.getCurrent();
        await api.sidePanel.open({ windowId: win.id });
        window.close();
      } catch {
        toast('toastPanelFail');
      }
    });

    listen('btn-cookie', async () => {
      if (!await dialogs.ask('confirmCookies', 'btnEnableCookie')) return;
      const granted = await sendMessage({ action: 'permissions:requestCookies' });
      toast(granted === true ? 'toastCookieGranted' : 'toastCookieDenied');
      if (granted === true) await reset();
    });

    listen('btn-revoke', async () => {
      const removed = await sendMessage({ action: 'permissions:removeCookies' });
      await reset();
      toast(removed === true ? 'toastRevoked' : 'toastActionFailed');
    });

    listen('btn-clear', async () => {
      if (!await dialogs.ask('confirmClear', 'btnClearPrefs')) return;
      const prefs = await sendMessage({ action: 'prefs:clear' });
      await reset();
      toast(prefs?.ok === false || !prefs ? 'toastActionFailed' : 'toastPrefsCleared');
    });

    // 同步其他窗口中发生的撤权与清空，避免侧边栏保留旧信息。
    api.permissions?.onRemoved?.addListener((change) => {
      if (change.permissions?.includes('cookies')) reset();
    });
    api.storage?.onChanged?.addListener((changes, area) => {
      if (area === 'local' && changes.prefs && changes.prefs.newValue === undefined) reset();
    });

    for (const key of ['mode', 'platform', 'harden', 'tag']) {
      listen(key, ({ target }) => changePrefs({
        [key]: key === 'harden' ? target.checked : target.value
      }), key === 'tag' ? 'input' : 'change');
    }

    sensitive('btn-export', 'confirmDownload', 'btnExport', () => doExport());
    sensitive('btn-export-as', 'confirmDownload', 'btnExportAs', () => doExport({ saveAs: true }));
    sensitive('btn-copy-json', 'confirmClipboard', 'btnCopyJson', copyJson);
    sensitive('btn-script', 'confirmScript', 'btnDownloadScript', downloadScript);
    listen('btn-copy-cmd', () => copyNode('install-cmd'));
    listen('btn-copy-switch', () => copyNode('switch-cmd'));
  }

  bind();
  applyTheme('auto');
  reset();
}
