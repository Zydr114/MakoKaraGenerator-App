// @vitest-environment happy-dom
import { act, createRef, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BranchTrackLine } from '../../src/editor/model/branch-tracks';
import type { ContentTrack } from '../../src/editor/model/unified-tracks';
import { buildTimelinePalette } from '../../src/editor/theme/timeline';
import { BranchContextTracks } from '../../src/editor/timeline/BranchContextTracks';
import { packContent } from '../../src/editor/timeline/track-layout';

const line: BranchTrackLine = {
  lineId: 'L1', text: '朝日', startUs: 10_000, endUs: 120_000, follow: false,
  tokens: [
    { lineId: 'L1', id: 'T1', text: '朝', startUs: 10_000, endUs: 80_000, estimated: false },
    { lineId: 'L1', id: 'T2', text: '日', startUs: 80_000, endUs: 120_000, estimated: true },
  ],
  ruby: [
    { lineId: 'L1', id: 'R1', tokenId: 'T1', rubyId: 'R', segmentId: 'R1', text: 'あ', startUs: 10_000, endUs: 50_000, follow: false },
    { lineId: 'L1', id: 'R2', tokenId: 'T1', rubyId: 'R', segmentId: 'R2', text: 'さ', startUs: 50_000, endUs: 80_000, follow: false },
  ],
};

const main: ContentTrack = {
  id: 'branch:jp', name: '主歌词', kind: 'branch', empty: '', branchId: 'jp', bands: [],
  branch: {
    branchId: 'jp', name: '主歌词', isPrimary: true, timingMode: 'independent', role: 'primary', editable: true,
    hasTimedRuby: true, hasTimedTokens: true, empty: '',
    lines: [line, { ...line, lineId: 'L2', text: '雲', startUs: 240_000, endUs: 242_000, tokens: [], ruby: [] }],
  },
};
const follow: ContentTrack = {
  id: 'branch:zh', name: '译文', kind: 'branch', empty: '', branchId: 'zh', bands: [],
  branch: {
    branchId: 'zh', name: '译文', isPrimary: false, timingMode: 'followPrimary', role: 'translation', editable: false,
    hasTimedRuby: false, hasTimedTokens: false, empty: '',
    lines: [{ ...line, lineId: 'C1', text: '朝阳', follow: true, tokens: [], ruby: [] }],
  },
};
const text: ContentTrack = {
  id: 'textBlock', name: '文本块', kind: 'textBlock', empty: '',
  bands: [
    { id: 'A', label: '角标', startUs: 0, endUs: 400_000, color: 2, selected: true },
    { id: 'B', label: '片头', startUs: 0, endUs: 150_000, color: 2, selected: false },
    { id: 'C', label: '署名', startUs: 100_000, endUs: 200_000, color: 2, selected: false },
    { id: 'D', label: '尾注', startUs: 200_000, endUs: 300_000, color: 2, selected: false },
  ],
};

const cleanups: (() => void)[] = [];
afterEach(() => {
  cleanups.splice(0).forEach(fn => fn());
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function mount(overrides?: Partial<ComponentProps<typeof BranchContextTracks>>) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  cleanups.push(() => { act(() => root.unmount()); host.remove(); });
  const props = {
    content: packContent([main, follow, text], 12_000),
    viewport: { startUs: 0, usPerPx: 1000, widthPx: 400 },
    playheadUs: 30_000, playing: false, readPlayheadUs: () => 30_000, rowHeight: 20,
    palette: buildTimelinePalette(() => '', { spectrogramBackdrop: false }),
    snapMode: 'off' as const, scrollRef: createRef<HTMLDivElement>(),
    onActivate: vi.fn(), onExpand: vi.fn(), onPick: vi.fn(), onOpenItem: vi.fn(), onBox: vi.fn(),
    onShiftBranchLine: vi.fn(), onCommitBranchLine: vi.fn(), onCommitBranchTokens: vi.fn(), onCommitBranchRuby: vi.fn(),
    onPan: vi.fn(), onReveal: vi.fn(), ...overrides,
  };
  act(() => root.render(<BranchContextTracks {...props} />));
  const row = (id: string, lane = 0) =>
    host.querySelector<HTMLDivElement>('[data-track-id="' + id + '"][data-lane-index="' + lane + '"]')!;
  function canvasOf(id: string, lane = 0) {
    const canvas = row(id, lane).querySelector('canvas')!;
    canvas.getBoundingClientRect = () => new DOMRect(112, 120, 400, parseInt(canvas.style.height));
    canvas.setPointerCapture = vi.fn();
    canvas.releasePointerCapture = vi.fn();
    canvas.hasPointerCapture = vi.fn(() => true);
    return canvas;
  }
  return { host, row, canvasOf, ...props };
}

function pointer(canvas: HTMLCanvasElement, type: string, x: number, y = 10, init: PointerEventInit = {}) {
  act(() => {
    canvas.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, button: 0, pointerId: 1, clientX: x + 112, clientY: y + 120, ...init,
    }));
  });
}

function drag(canvas: HTMLCanvasElement, from: number, to: number, y = 10, init: PointerEventInit = {}) {
  pointer(canvas, 'pointerdown', from, y, init);
  pointer(canvas, 'pointermove', to, y, init);
  pointer(canvas, 'pointerup', to, y, init);
}

describe('统一时间轴参考区', () => {
  it('按实测滚动距离和紧凑行高报告还有多少行，滚到底时不多报半个像素', () => {
    const onRemainingRows = vi.fn();
    const ui = mount({ onRemainingRows });
    const el = ui.scrollRef!.current!;
    Object.defineProperties(el, { scrollHeight: { value: 120 }, clientHeight: { value: 60 } });
    for (const [offset, count] of [[0, 3], [20, 2], [59.75, 0]] as const) {
      Object.defineProperty(el, 'scrollTop', { configurable: true, value: offset });
      el.dispatchEvent(new Event('scroll'));
      expect(onRemainingRows).toHaveBeenLastCalledWith(count);
    }
  });

  it('共用滚动区，0 秒和重叠的三个文本块都能独立点选，点轨名才切轨', () => {
    const ui = mount();
    expect(ui.scrollRef?.current?.children).toHaveLength(5);
    expect(ui.row('textBlock').querySelector('.timeline-reference-key')?.getAttribute('aria-pressed')).toBe('true');
    for (const [index, id] of ['A', 'B', 'C'].entries()) {
      const canvas = ui.canvasOf('textBlock', index);
      drag(canvas, 125, 125);
      expect(ui.onPick).toHaveBeenLastCalledWith('textBlock', id, { additive: false }, undefined);
    }
    drag(ui.canvasOf('textBlock', 1), 0, 0);
    expect(ui.onPick).toHaveBeenLastCalledWith('textBlock', 'B', { additive: false }, undefined);
    expect(ui.onActivate).not.toHaveBeenCalled();
    expect(ui.onOpenItem).not.toHaveBeenCalled();
    ui.row('textBlock', 2).querySelector<HTMLButtonElement>('.timeline-branch-name')!.click();
    expect(ui.onActivate).toHaveBeenCalledWith('textBlock');
    pointer(ui.canvasOf('textBlock', 1), 'dblclick', 225);
    expect(ui.onOpenItem).toHaveBeenCalledWith('textBlock', 'D', 200_000, undefined);
  });

  it('歌词右键菜单保留参考轨来源，文本块不能触发', () => {
    const onLineMenu = vi.fn();
    const ui = mount({ onLineMenu });
    pointer(ui.canvasOf('branch:zh'), 'contextmenu', 16);
    pointer(ui.canvasOf('textBlock', 1), 'contextmenu', 225);
    expect(onLineMenu.mock.calls).toEqual([['zh', 'C1', { x: 128, y: 130 }]]);
    expect(ui.onOpenItem).not.toHaveBeenCalled();
  });

  it('最左侧译文可选，跟随计时禁止整行平移及边界编辑', () => {
    const ui = mount();
    const canvas = ui.canvasOf('branch:zh');
    expect(ui.row('branch:zh').textContent).toContain('跟随');
    drag(canvas, 16, 16, 10, { shiftKey: true });
    expect(ui.onPick).toHaveBeenCalledWith('branch:zh', 'C1', { additive: true, extend: true }, { lineId: 'C1' });
    pointer(canvas, 'dblclick', 16);
    expect(ui.onOpenItem).toHaveBeenCalledWith('branch:zh', 'C1', 10_000, { lineId: 'C1' });
    drag(canvas, 10, 50);
    drag(canvas, 70, 85);
    expect(ui.onCommitBranchLine).not.toHaveBeenCalled();
    expect(ui.onShiftBranchLine).not.toHaveBeenCalled();
  });

  it('来源不同但行、字、段 ID 一致时，只有指定来源高亮', () => {
    const other: ContentTrack = {
      ...main, id: 'branch:other', name: '副声部', branchId: 'other',
      branch: { ...main.branch!, branchId: 'other', name: '副声部', isPrimary: false },
    };
    const ui = mount({
      content: packContent([main, other], 12_000), expanded: new Set([main.id, other.id]),
      markedTrackId: other.id, marked: new Set(['L1', 'T1', 'R1']),
    });
    const marks = (id: string) => Array.from(ui.row(id).querySelectorAll('.timeline-reference-key'),
      button => button.getAttribute('aria-pressed'));
    expect(marks(main.id)).toEqual(['false', 'false', 'false']);
    expect(marks(other.id)).toEqual(['true', 'true', 'true']);
  });

  it('展开后按同一行高定位字和注音，保留来源和完整选择，联动提交注音边界', () => {
    const ui = mount({ expanded: new Set([main.id]) });
    const canvas = ui.canvasOf(main.id);
    expect(canvas.style.height).toBe('60px');
    ui.row(main.id).querySelector<HTMLButtonElement>('.timeline-branch-toggle')!.click();
    expect(ui.onExpand).toHaveBeenCalledWith(main.id);
    expect(ui.onActivate).not.toHaveBeenCalled();
    drag(canvas, 25, 25, 30);
    expect(ui.onPick).toHaveBeenCalledWith(main.id, 'L1', { additive: false }, { lineId: 'L1', tokenId: 'T1' });
    pointer(canvas, 'dblclick', 25, 50);
    expect(ui.onOpenItem).toHaveBeenCalledWith(main.id, 'L1', 10_000, { lineId: 'L1', tokenId: 'T1', segmentId: 'R1' });
    drag(canvas, 50, 60, 50);
    expect(ui.onCommitBranchRuby).toHaveBeenCalledWith('jp', [
      { lineId: 'L1', tokenId: 'T1', rubyId: 'R', segmentId: 'R2', startUs: 60_000, endUs: 80_000 },
      { lineId: 'L1', tokenId: 'T1', rubyId: 'R', segmentId: 'R1', startUs: 10_000, endUs: 60_000 },
    ]);
    drag(canvas, 79, 100, 30);
    expect(ui.onCommitBranchTokens).not.toHaveBeenCalled();
    drag(canvas, 79, 60, 30);
    expect(ui.onCommitBranchTokens).toHaveBeenCalledWith('jp', [{ lineId: 'L1', tokenId: 'T1', startUs: 10_000, endUs: 60_000 }]);
  });

  it('短块热区只点选，空白处框选只触及该来源，中键平移独立处理', () => {
    const ui = mount();
    const canvas = ui.canvasOf(main.id);
    drag(canvas, 248, 248);
    expect(ui.onPick).toHaveBeenCalledWith(main.id, 'L2', { additive: false }, { lineId: 'L2' });
    drag(canvas, 244, 260);
    expect(ui.onCommitBranchLine).not.toHaveBeenCalled();
    expect(ui.onShiftBranchLine).not.toHaveBeenCalled();
    drag(canvas, 300, 100, 10, { ctrlKey: true });
    expect(ui.onBox).toHaveBeenCalledWith('jp', ['L1', 'L2'], { additive: true });
    drag(canvas, 75, 40, 10, { button: 1 });
    expect(ui.onPan).toHaveBeenCalledWith(35);
  });

  it('可写轨支持整行平移，失焦、Esc、取消指针和失效修订都不写回', () => {
    const validate = vi.fn(() => true);
    const ui = mount({ validateTimeDrag: validate });
    const canvas = ui.canvasOf(main.id);
    drag(canvas, 60, 70);
    expect(ui.onShiftBranchLine).toHaveBeenCalledWith('jp', 'L1', 10_000);
    for (const cancel of [
      () => window.dispatchEvent(new Event('blur')),
      () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })),
      () => pointer(canvas, 'pointercancel', 20),
      () => validate.mockReturnValue(false),
    ]) {
      pointer(canvas, 'pointerdown', 10);
      pointer(canvas, 'pointermove', 20);
      cancel();
      pointer(canvas, 'pointerup', 20);
    }
    expect(ui.onCommitBranchLine).not.toHaveBeenCalled();
    validate.mockReturnValue(true);
    drag(canvas, 10, 24);
    expect(ui.onCommitBranchLine).toHaveBeenCalledWith('jp', 'L1', 24_000, 120_000);
  });

  it('键盘按时间浏览视野外的块，分别选择与切轨定位', () => {
    const ui = mount({ viewport: { startUs: 0, usPerPx: 1000, widthPx: 150 } });
    const key = ui.row('textBlock', 1).querySelector<HTMLButtonElement>('.timeline-reference-key')!;
    act(() => key.focus());
    const press = (value: string) => act(() => { key.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: value })); });
    press('ArrowRight');
    expect(ui.onReveal).toHaveBeenCalledWith(200_000, 300_000);
    expect(key.getAttribute('aria-label')).toContain('尾注');
    press(' ');
    expect(ui.onPick).toHaveBeenCalledWith('textBlock', 'D', { additive: false }, undefined);
    expect(ui.onOpenItem).not.toHaveBeenCalled();
    press('Enter');
    expect(ui.onOpenItem).toHaveBeenCalledWith('textBlock', 'D', 200_000, undefined);
  });
});
