// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import type { AppearancePageProps } from '../../src/editor/appearance/AppearancePanels';
import { lineTarget, tokenTarget, type AppearanceTarget } from '../../src/editor/model/appearance-targets';
import { usePictureKeys } from '../../src/editor/picture/picture-keys';
import type { PictureSelection } from '../../src/editor/picture/picture-selection';
import { LINES } from '../support/appearance';

afterEach(() => vi.unstubAllGlobals());

async function mount(target: AppearanceTarget) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const actions = {
    onUndo: vi.fn(), onRedo: vi.fn(), onSave: vi.fn(), toggle: vi.fn(), remove: vi.fn(), pick: vi.fn(), endTrial: vi.fn(),
  };
  const props = {
    ...actions, audio: { toggle: actions.toggle }, session: { linesOf: () => LINES },
    orchestration: { state: { selectedId: 'node' } }, store: { state: { trial: {} }, endTrial: actions.endTrial },
  } as unknown as AppearancePageProps;
  const selection = { targets: [target], pick: actions.pick } as unknown as PictureSelection;
  function TestPage() {
    usePictureKeys(props, selection, actions.remove);
    return <><input /><div className="structure-tree" /><div className="canvas-overlay" /></>;
  }
  await act(async () => root.render(<TestPage />));
  return {
    ...actions, host,
    press(key: string, options: KeyboardEventInit = {}, selector?: string) {
      const el = selector ? host.querySelector(selector)! : host;
      el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options }));
    },
    async close() {
      await act(async () => root.unmount());
      host.remove();
    },
  };
}

it('播放、撤销、重做、保存及选句只分发一次，输入法和弹窗不触发全局操作', async () => {
  const page = await mount(lineTarget(LINES[0]!));
  try {
    page.press('z', { ctrlKey: true });
    page.press('z', { metaKey: true, shiftKey: true });
    page.press('s', { ctrlKey: true });
    page.press(' ');
    page.press(' ', { repeat: true });
    page.press('Escape');
    page.press('ArrowDown');
    page.press('ArrowRight');
    page.press('z', { ctrlKey: true }, 'input');
    page.press(' ', { isComposing: true });
    const modal = page.host.appendChild(document.createElement('div'));
    modal.setAttribute('role', 'dialog');
    page.press('z', { ctrlKey: true });
    page.press(' ');
    expect(page.onUndo).toHaveBeenCalledOnce();
    expect(page.onRedo).toHaveBeenCalledOnce();
    expect(page.onSave).toHaveBeenCalledOnce();
    expect(page.toggle).toHaveBeenCalledOnce();
    expect(page.endTrial).toHaveBeenCalledOnce();
    expect(page.pick.mock.calls.map(([target]) => target)).toEqual([lineTarget(LINES[1]!), tokenTarget(LINES[0]!, 'l1-t0')]);
  } finally { await page.close(); }
});

it('空格优先于树、页签和普通按钮的局部按键，输入、组合键和弹窗仍由控件处理', async () => {
  const page = await mount(lineTarget(LINES[0]!));
  try {
    const tree = page.host.querySelector('.structure-tree')!;
    tree.setAttribute('role', 'treegrid');
    tree.innerHTML = '<button>操作</button><button role="tab">布局</button><input type="checkbox" role="switch">';
    const local = vi.fn();
    tree.addEventListener('keydown', local);
    for (const selector of ['button', '[role=tab]', '[role=switch]']) {
      page.press(' ', {}, selector);
      page.press(' ', { repeat: true }, selector);
    }
    expect(local).not.toHaveBeenCalled();
    page.press(' ', {}, 'input');
    page.press(' ', { ctrlKey: true }, 'button');
    page.press(' ', { isComposing: true }, 'button');
    page.press('Enter', {}, 'button');
    tree.setAttribute('role', 'dialog');
    page.press(' ', {}, 'button');
    expect(local).toHaveBeenCalledTimes(4);
    expect(page.toggle).toHaveBeenCalledTimes(3);
  } finally { await page.close(); }
});

it('Delete 只删除结构树或画布上明确选中的节点，关联容器不响应', async () => {
  for (const target of [{ kind: 'node', nodeId: 'node', includeDescendants: true } as const, lineTarget(LINES[1]!)]) {
    const page = await mount(target);
    try {
      page.press('Delete');
      page.press('Delete', {}, '.structure-tree');
      page.press('Delete', {}, '.canvas-overlay');
      page.press('Delete', { repeat: true }, '.canvas-overlay');
      expect(page.remove).toHaveBeenCalledTimes(target.kind === 'node' ? 2 : 0);
    } finally { await page.close(); }
  }
});

it('检查器折叠控件接收空格和 Enter，离开后空格仍控制播放', async () => {
  const page = await mount(lineTarget(LINES[0]!));
  try {
    const section = page.host.appendChild(document.createElement('div'));
    section.className = 'picture-inspector';
    section.innerHTML = '<details><summary>旋转与缩放</summary></details><button aria-expanded="false">模板</button>';
    const local = vi.fn();
    section.addEventListener('keydown', local);
    for (const selector of ['summary', 'button']) {
      page.press(' ', {}, selector);
      page.press('Enter', {}, selector);
    }
    expect(local).toHaveBeenCalledTimes(4);
    expect(page.toggle).not.toHaveBeenCalled();
    page.press(' ');
    expect(page.toggle).toHaveBeenCalledOnce();
  } finally { await page.close(); }
});
