const NON_TEXT_INPUTS = new Set(['checkbox', 'radio', 'range', 'button', 'submit', 'reset', 'file', 'color']);

/** 这些角色的元素里按键归它们：对话框、侧面板（React Aria 的 Modal 都是 dialog）、菜单、原地注音浮窗。 */
const OVERLAY_ROLES = new Set(['dialog', 'alertdialog', 'menu', 'textbox', 'searchbox', 'combobox', 'spinbutton', 'listbox']);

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
