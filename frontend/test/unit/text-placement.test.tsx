// @vitest-environment happy-dom
import { resolveStyle } from '../../src/editor/text-blocks/styles';
import { emptySong } from '../support/empty-song';
import { buildOrchestration } from '../../src/editor/model/orchestration';
import { TextBlockSection } from '../../src/editor/orchestration/TextBlockSection';
import { STYLE } from '../support/appearance';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { micros, revision, PLACEMENT_ANCHORS, type TextBlockEdit } from '../../src/protocol';
import { BlockPreview } from '../../src/editor/text-blocks/BlockPreview';
import { createBlock, createPlainBlock, createRow, textSpan } from '../../src/editor/text-blocks/draft';
import { LayoutTiming } from '../../src/editor/text-blocks/LayoutTiming';
import { textFrame } from '../../src/editor/text-blocks/placement';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('文字在父级参考框内的位置', () => {
  it('直接添加和批量生成的角标默认左上锚点，水平垂直各留 2%，不改写旧位置', () => {
    for (const block of [createPlainBlock('corner', 1080), createBlock('corner', 1080)]) {
      expect(block.placement).toMatchObject({ anchor: 'TopLeft', x: .02, y: .02 });
      const old = { ...block, placement: { ...block.placement, x: .04, y: .04 } };
      expect(textFrame(old, 1920, 1080)).toMatchObject({ horizontal: undefined, vertical: undefined });
      expect(old.placement).toMatchObject({ anchor: 'TopLeft', x: .04, y: .04 });
    }
  });

  it('横竖画面九宫格使用已有锚点，按真实参考框尺寸定位并同步对齐', () => {
    for (const [w, h] of [[1920, 1080], [720, 1280]] as const) {
      const corner = createBlock('corner', h);
      corner.referenceRect = { widthRatio: .38, heightRatio: .16 };
      const frame = textFrame(corner, w, h);
      expect(frame).toMatchObject({ horizontal: 'Start', vertical: 'Start' });
      const axis = ['Start', 'Center', 'End'] as const;
      for (const horizontal of axis) for (const vertical of axis) {
        const moved = frame.snap(horizontal, vertical);
        expect(PLACEMENT_ANCHORS).toContain(moved.placement.anchor);
        expect(moved.textBlock.layout).toEqual({ ...corner.textBlock.layout, mainAlign: vertical, crossAlign: horizontal });
        expect(moved.textBlock.rows).toBe(corner.textBlock.rows);
        expect(moved.textBlock.timing).toBe(corner.textBlock.timing);
        const result = textFrame(moved, w, h);
        expect(result).toMatchObject({ horizontal, vertical });
        expect(result.cx / w).toBeCloseTo({ Start: .21, Center: .5, End: .79 }[horizontal]);
        expect(result.cy / h).toBeCloseTo({ Start: .1, Center: .5, End: .9 }[vertical]);
      }
    }
  });

  it('非中心锚点的旋转缩放按外接框贴边，保留原变换', () => {
    const corner = createBlock('corner', 500);
    corner.placement = { ...corner.placement, rotationDegrees: 90, scale: .5 };
    const frame = textFrame(corner, 1000, 500);
    expect(frame.cx).toBeCloseTo(20 - 17.5);
    expect(frame.cy).toBeCloseTo(10 + 125);
    const moved = frame.snap('End', 'Start');
    expect(moved.placement).toMatchObject({ rotationDegrees: 90, scale: .5 });
    expect(moved.referenceRect).toBe(corner.referenceRect);
    const target = textFrame(moved, 1000, 500);
    expect(target.cx).toBeCloseTo(980 - 17.5);
    expect(target.cy).toBeCloseTo(10 + 125);
  });
});

describe('预览、位置与显示时间', () => {
  let host: HTMLElement;
  let root: Root;
  beforeEach(() => {
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });
  it('编排检查器直接打开当前字幕的模板和效果，不发送编排修改', async () => {
    const node = createBlock('intro', 1080);
    const model = buildOrchestration({
      ...emptySong(), projectSessionId: 's1', projectRevision: revision('0'), protocolVersion: '1', programs: [], nodes: [node],
    });
    const open = vi.fn(), run = vi.fn();
    await act(async () => root.render(<TextBlockSection node={node} model={model} onEdit={vi.fn()} onOpenAppearance={open}
      actions={{ block: undefined, supportsParagraphs: false, busy: false, run }} />));
    await act(async () => [...host.querySelectorAll('button')].find(button => button.textContent === '模板与效果…')!.click());
    expect(open).toHaveBeenCalledWith(node.id);
    expect(run).not.toHaveBeenCalled();
  });

  async function render(block: TextBlockEdit, stacked = false) {
    const onChange = vi.fn<(next: TextBlockEdit) => void>();
    await act(async () => root.render(<LayoutTiming block={block} canvasWidth={720} canvasHeight={1280}
      stacked={stacked} timingDefaults={undefined} previewUsesAudio onChange={onChange} />));
    return onChange;
  }
  it('放大示意保留局部特粗字重，多行居中和底部对齐允许滚动到开头', async () => {
    const { textBlock } = createBlock('corner', 1080);
    textBlock.rows = [createRow(textSpan('云海'), textSpan(' LIVE'))];
    textBlock.style.push({ property: 'typography.isBold', value: true });
    textBlock.rows[0]!.spans[1]!.style.push({ property: 'typography.fontWeight', value: 900 });
    textBlock.layout = { ...textBlock.layout, crossAlign: 'Center', mainAlign: 'End' };
    await act(async () => root.render(<BlockPreview style={resolveStyle(STYLE, textBlock.style)} block={textBlock} fields={[]} canvasHeight={1080} />));
    const sample = host.querySelector<HTMLElement>('.tb-sample')!;
    const spans = sample.querySelectorAll('span');
    expect(sample.textContent).toBe('云海 LIVE');
    expect(Number.parseFloat(spans[0]!.style.fontSize)).toBeGreaterThanOrEqual(15);
    expect(spans[0]!.style.fontWeight).toBe('700');
    expect(spans[1]!.style.fontWeight).toBe('900');
    expect(sample.style.alignItems).toBe('safe center');
    expect(sample.style.justifyContent).toBe('safe flex-end');
  });
  it('自定位置打开时不吸附。一次点选改变位置与对齐，重新点选可恢复框内对齐', async () => {
    const block = createBlock('corner', 1280);
    block.placement.x = .23;
    const change = await render(block);
    expect(host.querySelector('.tb-position [aria-pressed=true]')).toBeNull();
    expect(host.querySelector('.tb-position svg')?.getAttribute('viewBox')).toBe('0 0 720 1280');
    const right = () => host.querySelector<HTMLButtonElement>('.tb-position [aria-label="右上角"]')!;
    await act(async () => right().click());
    expect(change).toHaveBeenCalledTimes(1);
    const moved = change.mock.calls[0]![0];
    expect(moved.textBlock.layout).toMatchObject({ mainAlign: 'Start', crossAlign: 'End' });
    const again = await render({ ...moved, textBlock: block.textBlock });
    expect(right().getAttribute('aria-pressed')).toBe('true');
    await act(async () => right().click());
    expect(again).toHaveBeenCalledWith(moved);
  });
  it('堆叠内不展示自由位置，修改时间保留位置、父级、文字和布局', async () => {
    const block = { ...createBlock('blank', 1280), parentId: 'group' };
    const change = await render(block, true);
    expect(host.querySelector('.tb-position')).toBeNull();
    expect(host.textContent).toContain('上级堆叠容器');
    expect(host.textContent).toContain('暂按音频时长预览');
    const input = host.querySelectorAll<HTMLInputElement>('[aria-label="显示时间"] input')[2]!;
    await act(async () => input.focus());
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '-0.125');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => input.blur());
    expect(change).toHaveBeenCalledWith({ ...block, textBlock: {
      ...block.textBlock, timing: { ...block.textBlock.timing, startOffsetUs: micros(-125000) },
    } });
  });
});
