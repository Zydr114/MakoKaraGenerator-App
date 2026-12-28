// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DialField } from '../../src/editor/ui/DialField';

let root: Root;
let container: HTMLDivElement;
const onCommit = vi.fn();
const get = (name = '透明度') => container.querySelector<HTMLElement>(`[role="slider"][aria-label="${name}"]`)!;
const read = () => get().getAttribute('aria-valuenow');
const render = async (value = 0.2, disabled = false) => {
  const props = { value, min: 0, max: 1, step: 0.01, disabled, onCommit, format: (n: number) => Math.round(n * 100) + '%' };
  await act(async () => root.render(<>
    <DialField label="透明度" {...props} />
    <DialField label="字重" {...props} value={400} min={100} max={900} step={1} format={String} />
  </>));
};
const pointer = async (type: string, y: number, extra: PointerEventInit = {}) => act(async () => {
  get().dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 3, clientY: y, ...extra }));
});
const key = async (key: string, target = get()) => act(async () => {
  target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
});

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
  await render();
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  onCommit.mockClear();
});

describe('旋钮', () => {
  it('垂直拖动只预览，Shift 精调不中断手势，松手一次提交', async () => {
    await pointer('pointerdown', 170);
    expect(document.activeElement).toBe(get());
    await pointer('pointermove', 100);
    expect(read()).toBe('0.7');
    await pointer('pointermove', 30, { shiftKey: true });
    expect(get().getAttribute('aria-valuetext')).toBe('75%');
    expect(get().textContent).toBe('75%');
    expect(get('字重').textContent).toBe('400');
    expect(onCommit).not.toHaveBeenCalled();
    await pointer('pointerup', 30);
    await pointer('lostpointercapture', 30);
    expect(onCommit.mock.calls).toEqual([[0.75]]);
    await render(0.75);
    expect(read()).toBe('0.75');
  });

  it('忽略其他指针，碰边后反向拖动立即生效，取消时恢复读数', async () => {
    for (const end of ['Escape', 'pointercancel', 'lostpointercapture']) {
      await pointer('pointerdown', 20);
      await pointer('pointermove', 500);
      expect(read()).toBe('0');
      await pointer('pointerup', 500, { pointerId: 4 });
      await pointer('pointermove', 486);
      expect(read()).toBe('0.1');
      if (end === 'Escape') await key(end);
      else await pointer(end, 486);
      expect(read()).toBe('0.2');
      await pointer('pointerup', 486);
    }
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('权威值变化或被禁用时取消，禁用状态不响应后续输入', async () => {
    await pointer('pointerdown', 100);
    await pointer('pointermove', 0);
    await render(0.4);
    expect(read()).toBe('0.4');
    await pointer('pointerup', 0);
    await pointer('pointerdown', 100);
    await pointer('pointermove', 0);
    await render(0.4, true);
    await pointer('pointerup', 0);
    expect(get().tabIndex).toBe(-1);
    expect(get().getAttribute('aria-disabled')).toBe('true');
    await key('End');
    await pointer('pointerdown', 100);
    await pointer('pointermove', 0);
    await pointer('pointerup', 0);
    expect(read()).toBe('0.4');
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('方向键按步进调节，支持翻页和首尾，避免把快捷键传给工作区', async () => {
    const received: string[] = [];
    const listener = (event: KeyboardEvent) => { received.push(event.key); };
    window.addEventListener('keydown', listener);
    try {
      for (const command of ['ArrowUp', 'PageUp', 'ArrowLeft', 'End', 'Home', 'Delete', ' ']) await key(command);
      await key('PageDown', get('字重'));
      await render(1);
      await key('ArrowUp');
      await key('s');
      expect(onCommit.mock.calls).toEqual([[0.21], [0.3], [0.19], [1], [0], [390]]);
      expect(received).toEqual(['s']);
    } finally {
      window.removeEventListener('keydown', listener);
    }
  });
});
