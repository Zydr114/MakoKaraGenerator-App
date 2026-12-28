// @vitest-environment happy-dom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CommitDraftProvider } from '../../src/editor/ui/commit-drafts';
import { CommitField, NumberField } from '../../src/editor/ui/fields';

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const render = (field: ReactNode) => act(async () => root.render(field));
const input = () => container.querySelector('input')!;
const pointer = (type: string, clientX: number, shiftKey = false) => act(async () => {
  input().dispatchEvent(new PointerEvent(type, { clientX, pointerId: 7, bubbles: true, cancelable: true, button: 0, shiftKey }));
});
const start = async (delta: number, fine = false) => {
  await pointer('pointerdown', 100);
  await pointer('pointermove', 100 + delta, fine);
};
const type = (text: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(), text);
  input().dispatchEvent(new Event('input', { bubbles: true }));
});

describe('数值横拖', () => {
  it('预览只改读数，Shift 精调不跳变，沿用字段上下限，松手只提交一次', async () => {
    const submit = vi.fn();
    await render(<NumberField label="字号" value={1.1} min={1} max={2} scrub={{ step: 0.1 }} onCommit={submit} />);
    await start(8);
    expect(input().value).toBe('1.3');
    await pointer('pointermove', 124, true);
    expect(input().value).toBe('1.4');
    await pointer('pointermove', 24);
    expect(input().value).toBe('1');
    await pointer('pointermove', 240);
    expect(input().value).toBe('2');
    expect(submit).not.toHaveBeenCalled();
    await pointer('pointerup', 240);
    await pointer('lostpointercapture', 240);
    await act(async () => { input().focus(); input().blur(); });
    expect(submit).toHaveBeenCalledExactlyOnceWith(2);
  });

  it('单击进入文本编辑，聚焦后可原生选文，无效草稿失焦后不被横拖覆盖', async () => {
    const submit = vi.fn();
    await render(<NumberField label="字重" value={500} integer scrub={{ step: 10 }} onCommit={submit} />);
    await start(1);
    await pointer('pointerup', 101);
    expect(document.activeElement).toBe(input());
    await start(8);
    await pointer('pointerup', 108);
    expect(input().value).toBe('500');
    await type('1.2');
    await act(async () => input().blur());
    await start(8);
    await pointer('pointerup', 108);
    expect(input().value).toBe('1.2');
    expect(container.textContent).toContain('请输入整数');
    expect(submit).not.toHaveBeenCalled();
  });

  it('Esc、失去捕获、系统取消、禁用或权威值变化都撤回预览并隔离页面快捷键', async () => {
    const submit = vi.fn();
    const view = (value: number, disabled = false) => render(<NumberField label="位置" value={value} disabled={disabled} scrub={{ step: 1 }} onCommit={submit} />);
    await view(10);
    for (const event of ['pointercancel', 'lostpointercapture']) {
      await start(8);
      expect(input().value).toBe('12');
      await pointer(event, 108);
      await pointer('pointerup', 108);
      expect(input().value).toBe('10');
    }
    await start(8);
    const listener = vi.fn();
    window.addEventListener('keydown', listener);
    try {
      for (const key of ['Delete', 'Escape']) {
        await act(async () => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })); });
      }
      expect(listener).not.toHaveBeenCalled();
      expect(input().value).toBe('10');
      await pointer('pointerup', 108);
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'x', bubbles: true }));
      expect(listener).toHaveBeenCalledOnce();
    } finally {
      window.removeEventListener('keydown', listener);
    }
    await start(8);
    await view(10, true);
    await pointer('pointerup', 108);
    expect(input().value).toBe('10');
    await view(10);
    await start(8);
    await view(20);
    await pointer('pointerup', 108);
    expect(input().value).toBe('20');
    expect(submit).not.toHaveBeenCalled();
  });

  it('严格下限保留一个步长，比步长更小的原值向左拖不反增', async () => {
    const submit = vi.fn();
    for (const value of [0.25, 16]) {
      await render(<NumberField label="字号" value={value} greaterThan={0} scrub={{ step: 1 }} onCommit={submit} />);
      await start(-120);
      expect(input().value).toBe(String(Math.min(1, value)));
      await pointer('pointerup', -20);
    }
    expect(submit).toHaveBeenCalledExactlyOnceWith(1);
  });

  it('往返到起点保留原文，违反自定义检查时不提交', async () => {
    const submit = vi.fn();
    await render(<CommitField label="比例" value="1.20" scrub={{ step: 0.1 }} onCommit={submit} />);
    await start(8);
    await pointer('pointermove', 100);
    await pointer('pointerup', 100);
    expect(input().value).toBe('1.20');
    await render(<NumberField label="宽度" value={1} greaterThan={0} check={n => n > 3 ? '超出右侧' : undefined}
      scrub={{ step: 1 }} onCommit={submit} />);
    for (const dx of [-4, 12]) {
      await start(dx);
      await pointer('pointerup', 100 + dx);
      expect(input().value).toBe('1');
    }
    expect(submit).not.toHaveBeenCalled();
  });

  it('不改写超出精度的 Int64、高精度小数或外部保管的输入原文', async () => {
    const submit = vi.fn();
    const set = vi.fn();
    for (const value of ['9007199254740993', '1.234567890123456789', '2']) {
      await render(<CommitDraftProvider entries={value === '2' ? { 'configuration/值': { text: '3', base: '2' } } : {}} set={set} clear={vi.fn()}>
        <CommitField label="值" value={value} scrub={{ step: 1 }} onCommit={submit} />
      </CommitDraftProvider>);
      expect(input().hasAttribute('data-scrub')).toBe(false);
      await start(8);
      await pointer('pointerup', 108);
      expect(input().value).toBe(value === '2' ? '3' : value);
    }
    expect(submit).not.toHaveBeenCalled();
    expect(set).not.toHaveBeenCalled();
  });
});
