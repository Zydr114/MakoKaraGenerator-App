// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LineList } from '../../src/editor/lyrics/LineList';
import type { PerformerMarkers } from '../../src/editor/model/performers';
import { LINES } from '../support/appearance';

vi.mock('../../src/editor/ui/collections', async () => {
  const { createElement } = await import('react');
  return {
    List: (props: any) => createElement('div', { className: 'list' }, props.items.map((item: { id: string }) =>
      createElement('div', {
        className: `row ${props.rowClassName(item)}`,
        'data-selected': props.selectedKeys.includes(item.id) ? '' : undefined,
        key: item.id,
      }, props.children(item, { isSelected: props.selectedKeys.includes(item.id), isFocusVisible: false })))),
  };
});

let cleanup: (() => void) | undefined;
afterEach(() => {
  cleanup?.();
  cleanup = undefined;
  vi.restoreAllMocks();
});

function pointer(type: string, x: number, y: number) {
  const event = new MouseEvent(type, { bubbles: true, button: 0, clientX: x, clientY: y });
  Object.defineProperty(event, 'pointerId', { value: 1 });
  Object.defineProperty(event, 'pointerType', { value: 'mouse' });
  return event;
}

describe('歌词行拖动选择', () => {
  it('从首行拖到第三行时生成连续行选区', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    const onMark = vi.fn();
    const markers: PerformerMarkers = { lines: new Map(), tokenColors: new Map(), lineColors: new Map() };
    await act(async () => {
      root.render(<LineList lines={LINES} marked={new Set()} multi={false} dragSelect performerMarkers={markers}
        onSelect={vi.fn()} onMark={onMark} />);
    });
    cleanup = () => { act(() => root.unmount()); container.remove(); };

    const list = container.querySelector<HTMLElement>('.line-list')!;
    const viewport = container.querySelector<HTMLElement>('.list')!;
    const first = container.querySelector<HTMLElement>('[data-line-id="l1"] .ll-text')!;
    const third = container.querySelector<HTMLElement>('[data-line-id="l3"]')!;
    vi.spyOn(document, 'elementFromPoint').mockReturnValue(third);
    vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue({ top: 0, bottom: 200, left: 0, right: 300, width: 300, height: 200, x: 0, y: 0, toJSON() {} });
    Object.defineProperty(list, 'setPointerCapture', { value: vi.fn() });
    Object.defineProperty(list, 'hasPointerCapture', { value: () => false });

    await act(async () => { first.dispatchEvent(pointer('pointerdown', 20, 10)); });
    await act(async () => { list.dispatchEvent(pointer('pointermove', 20, 90)); });
    expect([...onMark.mock.lastCall?.[0] as ReadonlySet<string>]).toEqual(['l1', 'l2', 'l3']);
    await act(async () => { list.dispatchEvent(pointer('pointerup', 20, 90)); });
  });

  it('编辑模式隐藏当前行突出状态，但保留行选择操作', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    const onMark = vi.fn();
    const markers: PerformerMarkers = { lines: new Map(), tokenColors: new Map(), lineColors: new Map() };
    await act(async () => {
      root.render(<LineList lines={LINES} selectedLineId="l1" marked={new Set()} multi={false}
        dragSelect highlightCurrentLine={false} performerMarkers={markers} onSelect={vi.fn()} onMark={onMark} />);
    });
    cleanup = () => { act(() => root.unmount()); container.remove(); };

    const row = container.querySelector('[data-line-id="l1"]')?.closest('.row');
    expect(row?.classList.contains('editing')).toBe(false);
    expect(row?.hasAttribute('data-selected')).toBe(false);
    expect(container.querySelector('[data-line-id="l2"] .ll-text')).toBeTruthy();
  });
});
