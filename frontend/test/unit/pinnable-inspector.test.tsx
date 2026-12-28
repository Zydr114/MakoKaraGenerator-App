// @vitest-environment happy-dom
import { act } from 'react';
import { createPortal } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SkinContext } from '../../src/editor/theme/SkinProvider';
import { skinLayout, type SkinId } from '../../src/editor/theme/skin';
import type { SkinLayout } from '../../src/editor/theme/layout';
import { parseLayout } from '../../src/editor/workspace/layout-prefs';
import { WorkLayout, useWorkSide, type WorkLayoutProps } from '../../src/editor/workspace/WorkLayout';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function Fields() {
  const panel = useWorkSide();
  return <><input /><button className="hide" onClick={panel?.hide}>隐藏</button></>;
}

const props: WorkLayoutProps = {
  page: 'appearance', className: 'appearance', stage: 'center',
  left: { label: '目标', content: '左栏' }, center: <canvas />,
  right: { label: '属性', content: <Fields /> }, dock: <footer />, status: null,
};

let root: Root;
let container: HTMLDivElement;
const get = (selector: string) => container.querySelector<HTMLElement>(selector)!;
const press = (selector: string) => act(async () => get(selector).click());
const key = (selector: string, key: string) => act(async () => {
  get(selector).dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
});
const width = (value: number) => act(async () => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value });
  window.dispatchEvent(new Event('resize'));
});
const render = (id: SkinId = 'fluent', changes: Partial<WorkLayoutProps> = {}, layout: SkinLayout = skinLayout(id)) =>
  act(async () => root.render(<SkinContext value={{ id, layout }}><WorkLayout {...props} {...changes} /></SkinContext>));

beforeEach(async () => {
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
  await width(1440);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  localStorage.clear();
});

describe('可固定检查器', () => {
  it('按声明解析偏好，忽略损坏、不支持或已启用浮窗的记录', () => {
    const saved = '{"pin":"rail"}';
    expect(parseLayout(saved).pin).toBeUndefined();
    expect(parseLayout(saved, 'appearance', { pinnableInspector: true, floatingInspector: 'docked' }).pin).toBeUndefined();
    expect(parseLayout('{"pin":"bad"}', 'appearance', { pinnableInspector: true }).pin).toBe('docked');
    expect(parseLayout(saved, 'appearance', { pinnableInspector: true }).pin).toBe('rail');
  });

  it('取消固定、收起、重新展开和固定时保留宽度、输入草稿和预览节点', async () => {
    await render();
    const input = get('input') as HTMLInputElement;
    input.value = '未提交';
    const canvas = get('canvas');
    expect(get('.splitter.right').getAttribute('aria-valuenow')).toBe('360');
    await key('.splitter.right', 'ArrowLeft');
    await press('[aria-label="取消固定属性"]');
    expect(get('.work-side.right.overlay')).toBeTruthy();
    expect(get('.splitter.right')).toBeNull();
    expect(get('.work').style.getPropertyValue('--right')).toBe('40px');
    expect(get('.work').style.getPropertyValue('--right-w')).toBe('368px');
    const rail = get('.work-rail.right');
    expect(rail.getAttribute('aria-expanded')).toBe('true');
    expect(rail.getAttribute('aria-controls')).toBe(get('.right.overlay').id);
    await press('[aria-label="收起属性"]');
    expect(get('.work-side.right').hidden).toBe(true);
    expect(rail.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(rail);
    await press('.work-rail.right');
    expect(document.activeElement).toBe(get('.right.overlay'));
    await press('[aria-label="固定属性"]');
    expect(get('.work-rail.right')).toBeNull();
    expect(get('.splitter.right').getAttribute('aria-valuenow')).toBe('368');
    expect(get('input')).toBe(input);
    expect(input.value).toBe('未提交');
    expect(get('canvas')).toBe(canvas);
  });

  it('点击内容保留覆盖栏，在工作区外侧点击自动收起，栏内隐藏操作仍有效', async () => {
    await render();
    await press('[aria-label="取消固定属性"]');
    const pointer = (selector: string) => act(async () => {
      get(selector).dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
    });
    await pointer('input');
    expect(get('.right.overlay')).toBeTruthy();
    await pointer('canvas');
    expect(get('.work-side.right').hidden).toBe(true);
    await press('.work-rail.right');
    await press('.hide');
    expect(get('.work-side.right').hidden).toBe(true);
    await press('.work-rail.right');
    await press('[aria-label="固定属性"]');
    await press('.hide');
    expect(get('.work-side.right.docked')).toBeTruthy();
  });

  it('另一个 React 树中的预览门户按物理位置收起覆盖栏，外部菜单不触发收起', async () => {
    const preview = document.createElement('div');
    const menu = container.appendChild(document.createElement('aside'));
    const host = createRoot(document.createElement('div'));
    try {
      await render();
      get('.work-center').append(preview);
      await act(async () => host.render(<>{createPortal(<img />, preview)}{createPortal(<button />, menu)}</>));
      await press('[aria-label="取消固定属性"]');
      const down = (el: Element) => act(async () => { el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); });
      await down(menu.firstElementChild!);
      expect(get('.right.overlay')).toBeTruthy();
      await down(preview.firstElementChild!);
      expect(get('.right.rail')).toBeTruthy();
    } finally {
      await act(async () => host.unmount());
    }
  });

  it('断点与换肤不会改写宽屏偏好，外观、编排各自记忆，定宽和受控右栏不启用', async () => {
    await render();
    await press('[aria-label="取消固定属性"]');
    await press('.work-rail.right');
    const saved = localStorage.getItem('mako.layout.fluent.appearance')!;
    expect(JSON.parse(saved).pin).toBe('rail');
    await width(1279);
    expect(get('.pin-bar')).toBeNull();
    expect(get('.right.overlay')).toBeTruthy();
    await width(1100);
    await press('.work-rail.right');
    await press('.work-rail.left');
    expect(get('.left.overlay')).toBeTruthy();
    expect(localStorage.getItem('mako.layout.fluent.appearance')).toBe(saved);
    await width(1280);
    expect(get('.right.rail')).toBeTruthy();
    await render('fluent', { page: 'orchestration' });
    expect(get('.right.docked .pin-bar')).toBeTruthy();
    await render('md3');
    expect(get('.pin-bar')).toBeNull();
    await render();
    expect(get('.right.rail')).toBeTruthy();
    for (const extra of [{ width: 550 }, { onCollapsedChange: () => {} }]) {
      await render('fluent', { right: { ...props.right!, ...extra } });
      expect(get('.pin-bar')).toBeNull();
      expect(get('.right.docked')).toBeTruthy();
    }
    await width(1440);
    await render('fluent', { page: 'library' });
    expect(get('.pin-bar')).toBeNull();
    expect(get('.splitter.right').getAttribute('aria-valuenow')).toBe('400');
  });

  it('标题栏和窄条拦截删除、播放和选择快捷键，输入框保留 Esc 撤回', async () => {
    await render();
    const received: string[] = [];
    const listen = (event: KeyboardEvent) => { received.push(event.key); };
    window.addEventListener('keydown', listen);
    try {
      await press('[aria-label="取消固定属性"]');
      for (const selector of ['.pin-bar .btn', '.work-rail.right', '.right.overlay']) {
        await key(selector, 'Delete');
        await key(selector, ' ');
        await key(selector, 'ArrowDown');
      }
      expect(received).toEqual([]);
      await key('.pin-bar .btn', 's');
      expect(received).toEqual(['s']);
      await key('input', 'Escape');
      expect(get('.right.overlay')).toBeTruthy();
      await key('.pin-bar .btn', 'Escape');
      expect(get('.work-side.right').hidden).toBe(true);
      expect(document.activeElement).toBe(get('.work-rail.right'));
    } finally {
      window.removeEventListener('keydown', listen);
    }
  });
});
