/**
 * boot.js — popup / 侧边栏共用的启动入口
 *
 * 两个 HTML 壳完全一样，靠脚本路径区分上下文，这样界面结构只维护一份。
 */

import { mount } from '../lib/panel.js';

const context = /sidepanel\.html$/i.test(location.pathname) ? 'panel' : 'popup';

try {
  mount({ context });
} catch (error) {
  console.error('[codex-auth] 面板启动失败:', error);
  document.body.textContent = `Codex Auth Helper failed to start: ${error?.message ?? error}`;
}
