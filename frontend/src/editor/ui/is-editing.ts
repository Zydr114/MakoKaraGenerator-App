const NON_TEXT_INPUTS = new Set(['checkbox', 'radio', 'range', 'button', 'submit', 'reset', 'file', 'color']);

/** 这些角色的元素里按键归它们：对话框、侧面板（React Aria 的 Modal 都是 dialog）、菜单、原地注音浮窗。 */
const OVERLAY_ROLES = new Set(['dialog', 'alertdialog', 'menu', 'textbox', 'searchbox', 'combobox', 'spinbutton', 'listbox']);

const MODAL = '[role="dialog"]:not([aria-hidden="true"]), [role="alertdialog"], [role="menu"], dialog[open]';

/** 弹层出现和焦点移入之间也要拦截按键。挂载时扫描一次，避免每次按下和松开都遍历整首歌词。 */
export function watchShortcutOverlays(doc: Document) {
  const overlays = new Set(doc.querySelectorAll(MODAL));
  const update = (changes: MutationRecord[]) => {
    for (const change of changes) {
      if (change.type === 'attributes') {
        const node = change.target;
        if (node instanceof Element && node.matches(MODAL)) overlays.add(node);
        continue;
      }
      for (const node of change.addedNodes) {
        if (!(node instanceof Element)) continue;
        if (node.matches(MODAL)) overlays.add(node);
        if (node.firstElementChild) node.querySelectorAll(MODAL).forEach(el => overlays.add(el));
      }
    }
    for (const el of overlays) {
      if (!doc.contains(el) || !el.matches(MODAL)) overlays.delete(el);
    }
  };
  const observer = new MutationObserver(update);
  observer.observe(doc, { childList: true, subtree: true, attributeFilter: ['role', 'aria-hidden', 'open'] });
  return {
    active() {
      // 同一事件内弹窗可能刚被打开或移除，不能等到下一次微任务。
      const pending = observer.takeRecords();
      if (pending.length) update(pending);
      return overlays.size > 0;
    },
    dispose: () => observer.disconnect(),
  };
}

/** 部分输入法在组合开始和结束时仅上报旧的 229 或 Process。 */
export function isImeKey(event: Pick<KeyboardEvent, 'isComposing' | 'keyCode' | 'key'>): boolean {
  return event.isComposing || event.keyCode === 229 || event.key === 'Process';
}

/**
 * 事件是否来自文字输入控件（包括 shadow DOM 里的 input）；复选框、开关等不算。
 * 来自对话框、菜单和下拉列表里的也算：它们是模态的，空格、方向键留给里面的控件。
 */
export function isEditing(event: Event): boolean {
  if (event instanceof KeyboardEvent && isImeKey(event)) return true;
  return event.composedPath().some(
    (node) =>
      node instanceof HTMLElement &&
      ((node instanceof HTMLInputElement && !NON_TEXT_INPUTS.has(node.type)) ||
        node.tagName === 'TEXTAREA' || node.tagName === 'SELECT' || node.classList.contains('cm-editor') ||
        node.getAttribute('contenteditable') === 'plaintext-only' ||
        node.isContentEditable ||
        OVERLAY_ROLES.has(node.getAttribute('role') ?? '') ||
        node.hasAttribute('data-trigger') ||
        (node.tagName === 'MDUI-DIALOG' && (node as HTMLElement & { open?: boolean }).open === true)),
  );
}
