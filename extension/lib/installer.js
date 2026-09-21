/**
 * installer.js — 一键安装命令生成 + 多账号切换
 *
 * 上游只给了两行路径提示，用户得自己找目录、自己 cp、自己 chmod。
 * 这里把整条命令按系统生成好，复制到终端粘贴即可，并附带权限收紧
 * （unix: chmod 600 / windows: icacls 断开继承），避免凭证被同机其他用户读到。
 *
 * 纯字符串拼装，可在 Node 下单测。
 */

import { sanitizeTag } from './auth-builder.js';

export const CODEX_DIR_WIN = '%USERPROFILE%\\.codex';
export const CODEX_DIR_UNIX = '~/.codex';
export const ACCOUNTS_SUBDIR = 'accounts';

/** 归一化平台标识 */
export function normalizePlatform(value) {
  const text = String(value ?? '').toLowerCase();
  if (text.startsWith('win')) return 'win';
  if (text.startsWith('mac') || text.startsWith('darwin')) return 'mac';
  if (text.startsWith('linux')) return 'linux';
  return 'linux';
}

/** 是否为 PowerShell 风格（Windows） */
function isWindows(platform) {
  return normalizePlatform(platform) === 'win';
}

/** 配置文件落地的最终路径（用于界面展示） */
export function buildTargetPath({ platform, mode = 'standard', tag = '' } = {}) {
  const win = isWindows(platform);
  const base = win ? CODEX_DIR_WIN : CODEX_DIR_UNIX;
  if (mode !== 'multi') {
    return win ? `${base}\\auth.json` : `${base}/auth.json`;
  }
  const name = sanitizeTag(tag, 'account');
  return win
    ? `${base}\\${ACCOUNTS_SUBDIR}\\${name}.json`
    : `${base}/${ACCOUNTS_SUBDIR}/${name}.json`;
}

/** 多账号模式下，accounts 目录里的账号文件名 */
export function buildAccountFileName(tag) {
  return `${sanitizeTag(tag, 'account')}.json`;
}

/**
 * 生成"把下载好的 auth.json 安装到 Codex 配置目录"的命令。
 *
 * @param {object} options
 * @param {'win'|'mac'|'linux'} options.platform
 * @param {string} options.filename  浏览器下载下来的文件名
 * @param {'standard'|'multi'} [options.mode]
 * @param {string} [options.tag]     多账号标签
 * @param {boolean} [options.harden] 是否顺带收紧文件权限
 */
export function buildInstallCommand({
  platform,
  filename,
  mode = 'standard',
  tag = '',
  harden = true
} = {}) {
  const win = isWindows(platform);
  const file = sanitizeTag(String(filename ?? 'auth.json').replace(/\.json$/i, ''), 'auth');

  if (win) {
    const target = buildTargetPath({ platform, mode, tag });
    const parts = [
      'New-Item -ItemType Directory -Force -Path "$env:USERPROFILE\\.codex" | Out-Null'
    ];
    if (mode === 'multi') {
      parts.push('New-Item -ItemType Directory -Force -Path "$env:USERPROFILE\\.codex\\accounts" | Out-Null');
    }
    const remote = target.replace('%USERPROFILE%', '$env:USERPROFILE');
    parts.push(`Copy-Item "$env:USERPROFILE\\Downloads\\${file}.json" "${remote}" -Force`);
    if (harden) {
      // /inheritance:r 断开继承，再只把完全控制权授给当前用户
      parts.push(`icacls "${remote}" /inheritance:r /grant:r "$env:USERNAME:(F)" | Out-Null`);
    }
    return parts.join('; ');
  }

  const base = mode === 'multi'
    ? `${CODEX_DIR_UNIX}/${ACCOUNTS_SUBDIR}/${sanitizeTag(tag, 'account')}.json`
    : `${CODEX_DIR_UNIX}/auth.json`;
  const mkdir = mode === 'multi'
    ? `mkdir -p ${CODEX_DIR_UNIX}/${ACCOUNTS_SUBDIR}`
    : `mkdir -p ${CODEX_DIR_UNIX}`;
  const parts = [
    mkdir,
    `cp ~/Downloads/${file}.json ${base}`
  ];
  if (harden) parts.push(`chmod 600 ${base}`);
  return parts.join(' && ');
}

/** 多账号：切换当前生效账号 */
export function buildSwitchCommand({ platform, tag } = {}) {
  const name = sanitizeTag(tag, 'account');
  if (isWindows(platform)) {
    return `Copy-Item "$env:USERPROFILE\\.codex\\accounts\\${name}.json" `
      + '"$env:USERPROFILE\\.codex\\auth.json" -Force';
  }
  return `cp ${CODEX_DIR_UNIX}/${ACCOUNTS_SUBDIR}/${name}.json ${CODEX_DIR_UNIX}/auth.json`;
}

/** 多账号：列出已保存的账号 */
export function buildListCommand({ platform } = {}) {
  if (isWindows(platform)) {
    return 'Get-ChildItem "$env:USERPROFILE\\.codex\\accounts" -Filter *.json -Name';
  }
  return `ls -1 ${CODEX_DIR_UNIX}/${ACCOUNTS_SUBDIR}`;
}

/** 收尾提示：告诉用户下一步做什么 */
export function buildNextStepHint({ platform } = {}) {
  return isWindows(platform)
    ? '复制后在 PowerShell 中执行；然后完全退出 Codex（含托盘图标）再重新打开。'
    : '复制后在终端执行；然后完全退出 Codex（含菜单栏图标）再重新打开。';
}

/* ------------------------------------------------------------------ *
 * 一键安装脚本
 * ------------------------------------------------------------------ */

/**
 * 下载下来的脚本文件名。
 * 标准模式 install-auth.cmd，多账号 install-auth-work.cmd。
 */
export function buildScriptFileName({ platform, filename } = {}) {
  const win = isWindows(platform);
  const base = sanitizeTag(String(filename ?? 'auth.json').replace(/\.json$/i, ''), 'auth');
  return `install-${base.replace(/\./g, '-')}${win ? '.cmd' : '.sh'}`;
}

/**
 * 生成可直接运行的安装脚本。
 *
 * 与 buildInstallCommand 的分工：命令要用户开终端粘贴，脚本下载下来双击就跑。
 * 定位源文件时**先找脚本自身所在目录**，再回退到 Downloads —— 因为 auth.json 和
 * 脚本通常都躺在下载目录里，所以双击即可，不需要改任何路径。
 *
 * 输出为纯文本，可在 Node 下单测（Windows 用 CRLF，其余用 LF）。
 *
 * @returns {{ filename: string, content: string, sourceName: string }}
 */
export function buildInstallScript({
  platform,
  filename,
  mode = 'standard',
  tag = '',
  harden = true
} = {}) {
  const win = isWindows(platform);
  const base = sanitizeTag(String(filename ?? 'auth.json').replace(/\.json$/i, ''), 'auth');
  const sourceName = `${base}.json`;
  const accountName = sanitizeTag(tag, 'account');
  const multi = mode === 'multi';

  return {
    filename: buildScriptFileName({ platform, filename }),
    sourceName,
    content: win
      ? buildCmdScript({ sourceName, multi, accountName, harden })
      : buildShScript({ sourceName, multi, accountName, harden })
  };
}

/** Windows：.cmd 便于双击，结尾 pause 让结果留在窗口里 */
function buildCmdScript({ sourceName, multi, accountName, harden }) {
  const destDir = multi ? '%USERPROFILE%\\.codex\\accounts' : '%USERPROFILE%\\.codex';
  const destFile = multi ? `${accountName}.json` : 'auth.json';

  const lines = [
    '@echo off',
    'setlocal',
    'title Codex Auth Helper',
    '',
    'echo.',
    `echo  Codex Auth Helper - install ${sourceName}`,
    'echo  ----------------------------------------',
    'echo.',
    '',
    `set "DEST_DIR=${destDir}"`,
    `set "DEST=%DEST_DIR%\\${destFile}"`,
    '',
    `set "SRC=%~dp0${sourceName}"`,
    `if not exist "%SRC%" set "SRC=%USERPROFILE%\\Downloads\\${sourceName}"`,
    '',
    'if not exist "%SRC%" goto :nofile',
    '',
    'if not exist "%DEST_DIR%" mkdir "%DEST_DIR%" >nul 2>&1',
    '',
    'copy /Y "%SRC%" "%DEST%" >nul',
    'if errorlevel 1 goto :failed',
    '',
    'echo  [OK] source    : %SRC%',
    'echo  [OK] installed : %DEST%'
  ];

  if (harden) {
    lines.push(
      '',
      'icacls "%DEST%" /inheritance:r /grant:r "%USERNAME%:(F)" >nul 2>&1',
      'if errorlevel 1 (echo  [--] permission hardening skipped) else (echo  [OK] permissions restricted to %USERNAME%)'
    );
  }

  if (multi) {
    lines.push(
      '',
      'echo.',
      'echo  NOTE: saved as an account profile, not yet active.',
      'echo  To activate it:',
      'echo    copy /Y "%DEST%" "%USERPROFILE%\\.codex\\auth.json"'
    );
  }

  lines.push(
    '',
    'echo.',
    'echo  Next:',
    'echo    1. Fully quit Codex, including the tray icon.',
    'echo    2. Reopen it - the credential is picked up automatically.',
    'echo.',
    'pause',
    'exit /b 0',
    '',
    ':nofile',
    `echo  [X] ${sourceName} not found.`,
    'echo.',
    'echo  Put it next to this script, or keep it in Downloads.',
    'echo  Looked in:',
    `echo    %~dp0${sourceName}`,
    `echo    %USERPROFILE%\\Downloads\\${sourceName}`,
    'echo.',
    'pause',
    'exit /b 1',
    '',
    ':failed',
    'echo  [X] copy failed - is Codex still running and holding the file?',
    'echo.',
    'pause',
    'exit /b 1'
  );

  return `${lines.join('\r\n')}\r\n`;
}

/** macOS / Linux：脚本自身靠 bash 执行，不依赖可执行位 */
function buildShScript({ sourceName, multi, accountName, harden }) {
  const destDir = multi ? '$HOME/.codex/accounts' : '$HOME/.codex';
  const destFile = multi ? `${accountName}.json` : 'auth.json';

  const lines = [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    '',
    `echo " Codex Auth Helper - install ${sourceName}"`,
    'echo',
    '',
    `DEST_DIR="${destDir}"`,
    `DEST="$DEST_DIR/${destFile}"`,
    '',
    'SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]:-$0}")" && pwd)"',
    `SRC="$SCRIPT_DIR/${sourceName}"`,
    `[ -f "$SRC" ] || SRC="$HOME/Downloads/${sourceName}"`,
    '',
    'if [ ! -f "$SRC" ]; then',
    `  echo "[X] ${sourceName} not found."`,
    '  echo',
    '  echo "Put it next to this script, or keep it in ~/Downloads."',
    '  echo "Looked in:"',
    `  echo "  $SCRIPT_DIR/${sourceName}"`,
    `  echo "  $HOME/Downloads/${sourceName}"`,
    '  exit 1',
    'fi',
    '',
    'mkdir -p "$DEST_DIR"',
    'cp "$SRC" "$DEST"'
  ];

  if (harden) lines.push('chmod 600 "$DEST"');

  lines.push(
    '',
    'echo "[OK] source    : $SRC"',
    'echo "[OK] installed : $DEST"'
  );

  if (multi) {
    lines.push(
      '',
      'echo',
      'echo "NOTE: saved as an account profile, not yet active."',
      'echo "To activate it:"',
      'echo \'  cp "$DEST" "$HOME/.codex/auth.json"\''
    );
  }

  lines.push(
    '',
    'echo',
    'echo "Next:"',
    'echo "  1. Fully quit Codex, including the menu bar / tray icon."',
    'echo "  2. Reopen it - the credential is picked up automatically."',
    'echo'
  );

  return `${lines.join('\n')}\n`;
}
