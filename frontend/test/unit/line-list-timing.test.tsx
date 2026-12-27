// @vitest-environment happy-dom
import { act, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { LineList } from '../../src/editor/lyrics/LineList';
import { EMPTY_PERFORMER_MARKERS } from '../../src/editor/model/performers';
import type { ListProps } from '../../src/editor/ui/collections';

let collection: readonly object[];
vi.mock('../../src/editor/ui/collections', () => ({
  List: (props: ListProps<{ id: string }>) => {
    collection = props.items;
    return props.items.slice(0, 3).map(row =>
      <div key={row.id} className={props.rowClassName?.(row)}>
        {props.children(row, { isSelected: false, isFocusVisible: false })}
      </div>);
  },
}));

it('收尾和换句只更新相关列表项，翻译、演唱者和多选状态不会过期', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  const root = createRoot(host);
  const lines = Array.from({ length: 1800 }, (_, i) => ({
    id: String(i), branchId: 'main', text: '风', tokens: [{ id: 't', lineId: String(i), text: '风' }], ruby: [],
  }));
  const render = (props: Partial<ComponentProps<typeof LineList>>) => {
    act(() => root.render(<LineList lines={lines} selectedLineId="0" performerMarkers={EMPTY_PERFORMER_MARKERS}
      multi={false} marked={new Set()} onMark={vi.fn()} onSelect={vi.fn()} {...props} />));
    return collection;
  };
  try {
    const timing = { needsWordTimes: true, openId: '0' };
    const recording = render({ timing });
    expect(host.textContent).toContain('打轴中');
    const ending = render({ timing: { ...timing, atLineEnd: true }, selectedLineId: '1' });
    expect(ending.filter((item, i) => item !== recording[i])).toHaveLength(2);
    expect(host.textContent).toContain('待收尾');
    expect(host.querySelector('.editing [data-line-id]')?.getAttribute('data-line-id')).toBe('1');
    const singer = { id: 'p1', name: '主唱', color: { red: 10, green: 20, blue: 30, alpha: 255 } };
    const withNotes = render({ selectedLineId: '1', notes: new Map([['2', { extra: 'Wind' }]]),
      performerMarkers: { ...EMPTY_PERFORMER_MARKERS, lines: new Map([['2', [singer]]]) } });
    expect(withNotes[2]).not.toBe(ending[2]);
    expect(host.textContent).toContain('Wind');
    expect(host.querySelector('.performer-dots[aria-label]')?.getAttribute('aria-label')).toBe('主唱');
    expect(render({ multi: true })[1]).not.toBe(withNotes[1]);
    expect(host.querySelectorAll('.ll-check')).toHaveLength(3);
    expect(host.textContent).not.toContain('Wind');
    expect(host.querySelector('.performer-dots[aria-label]')).toBeNull();
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
