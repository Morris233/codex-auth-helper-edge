/**
 * boot.js — popup / 侧边栏共用的启动入口
 *
 * 两个 HTML 壳完全一样，靠脚本路径区分上下文，这样界面结构只维护一份。
 */

import { t } from '../lib/env.js';
import { mount } from '../lib/panel.js';

const context = /sidepanel\.html$/i.test(location.pathname) ? 'panel' : 'popup';

try {
  mount({ context });
} catch {
  document.body.textContent = t('startupFailed', 'Could not start the panel. Reopen the extension.');
}
