/**
 * transfer.js — 导出通道（三级降级）
 *
 * 第一级：chrome.downloads + data: URL
 *   最稳的一条路：由 Service Worker 发起，完全不依赖页面生命周期，
 *   popup 关闭也不会中断下载。上游方案走的就是这条，实测可用。
 * 第二级：页面内 Blob + <a download>
 *   第一级报错时接管（例如某些环境下 downloads API 被策略禁用）。
 *   注意 blob URL 绑在页面上，所以这一级要求页面别马上关闭。
 * 第三级：把 JSON 显示到只读文本框，让用户手动复制。
 *   前两级全挂时的最后退路，保证功能不会彻底不可用。
 */

import { api } from './env.js';

/** 第一级：Service Worker 侧下载 */
export function downloadViaApi(content, filename, { saveAs = false, mime = 'application/json' } = {}) {
  const root = api;
  if (!root?.downloads) {
    return Promise.reject(new Error('DOWNLOADS_API_UNAVAILABLE'));
  }
  const url = `data:${mime};charset=utf-8,${encodeURIComponent(content)}`;
  return new Promise((resolve, reject) => {
    root.downloads.download(
      { url, filename, saveAs, conflictAction: 'uniquify' },
      (downloadId) => {
        const err = root.runtime.lastError;
        if (err) reject(new Error(err.message));
        else resolve(downloadId);
      }
    );
  });
}

/** 第二级：页面内 Blob 下载（仅扩展页面可用） */
export function downloadViaBlob(content, filename, { mime = 'application/json' } = {}) {
  if (typeof document === 'undefined') {
    throw new Error('DOM_UNAVAILABLE');
  }
  const blob = new Blob([content], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = 'noopener';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  // 60s 后再回收，给下载留足时间，避免刚点就失效
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

/** 复制到剪贴板，失败时退回到 execCommand */
export async function copyText(text) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* 落到下面的兜底实现 */
  }
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', 'readonly');
    area.style.position = 'fixed';
    area.style.top = '-1000px';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    return ok;
  } catch {
    return false;
  }
}
