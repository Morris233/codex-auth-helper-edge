/** 敏感操作必须显式确认。关闭对话框、超时或页面离开都视为取消。 */
import { t } from './env.js';

export const REVEAL_MS = 30_000;

export function privacyDialogs(dialog, manual) {
  const field = manual.querySelector('textarea');
  let pending;
  let timer;

  function clear() {
    clearTimeout(timer);
    field.value = '';
    if (manual.open) manual.close();
    if (dialog.open) dialog.close();
    pending?.(false);
    pending = null;
  }

  dialog.querySelector('[data-cancel]').addEventListener('click', clear);
  manual.querySelector('button').addEventListener('click', clear);
  dialog.querySelector('[data-accept]').addEventListener('click', () => {
    const accept = pending;
    pending = null;
    clear();
    accept?.(true);
  });
  for (const node of [dialog, manual]) {
    node.addEventListener('cancel', (event) => {
      event.preventDefault();
      clear();
    });
  }

  function ask(messageKey, actionKey) {
    clear();
    if (document.hidden || !document.hasFocus()) return Promise.resolve(false);
    dialog.querySelector('p').textContent = t(messageKey);
    dialog.querySelector('[data-accept]').textContent = t(actionKey);
    dialog.showModal();
    timer = setTimeout(clear, REVEAL_MS);
    return new Promise((resolve) => { pending = resolve; });
  }

  function display(text) {
    clear();
    if (document.hidden || !document.hasFocus()) return;
    manual.showModal();
    timer = setTimeout(clear, REVEAL_MS);
    field.value = text;
  }

  return { ask, display, clear };
}
