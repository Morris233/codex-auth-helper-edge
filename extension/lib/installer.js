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
    ? 'PowerShell 中执行；若提示找不到 codex，先重开一个终端。'
    : '在终端执行；如提示找不到 codex，先执行 hash -r 或重开终端。';
}
