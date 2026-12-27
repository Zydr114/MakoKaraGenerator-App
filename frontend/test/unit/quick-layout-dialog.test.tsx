// @vitest-environment happy-dom
import { act, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { revision } from '../../src/protocol';
import { LAYOUT_PRESETS, lineRange, linesBetween, type LayoutPresetInfo } from '../../src/editor/model/orchestration';
import { QuickLayoutDialog } from '../../src/editor/orchestration/QuickLayoutDialog';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const lines = Array.from({ length: 6 }, (_, i) => ({ id: 'l' + (i + 1) }));
type Props = ComponentProps<typeof QuickLayoutDialog>;
let root: Root;
let container: HTMLDivElement;

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

async function mount(lineIds: string[], rangeWarning?: string) {
  const onPreview = vi.fn<Props['onPreview']>();
  const onApply = vi.fn();
  const onClose = vi.fn();
  const onReselect = vi.fn();
  const selection = lineRange(lines, lineIds);
  const target = {
    projectSessionId: 'p1', branchId: 'primary', branchName: '主歌词', revision: revision('3'), lineCount: lines.length,
    selectedIds: lineIds,
    ...(rangeWarning ? { rangeWarning } : {}),
    range: selection && lineRange(lines, linesBetween(lines, selection.first, selection.last)!),
  };
  const props: Props = { target, hasTimeline: true, program: undefined, stale: false, preview: undefined, busy: false, onPreview, onApply, onClose, onReselect };
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  const render = async (next: Partial<Props> = {}) => {
    Object.assign(props, next);
    await act(async () => root.render(<QuickLayoutDialog {...props} />));
  };
  await render();
  const double = LAYOUT_PRESETS.find((item) => item.preset === 'DoubleCentered')!;
  const receipt = (scope: 'source' | 'range', preset: LayoutPresetInfo = double, wouldChange?: boolean): NonNullable<Props['preview']> => ({
    target, scope, preset, status: 'ready',
    result: {
      branchId: target.branchId, preset: preset.preset, scope, affectedLines: scope === 'source' ? target.lineCount : target.range!.count,
      existingClips: 0, preservedNodes: 0, splitClips: 0, changed: false, clipIds: scope === 'range' ? ['new-clip'] : [],
      ...(wouldChange !== undefined ? { wouldChange } : {}),
    },
  });
  return { onPreview, onApply, onClose, onReselect, render, receipt, double };
}

const dialog = () => document.querySelector<HTMLElement>('.quick-layout')!;
const submit = () => dialog().querySelector<HTMLButtonElement>('.dfoot button:last-child')!;
async function choose(label: string) {
  const radio = [...dialog().querySelectorAll<HTMLElement>('.radio-btn')].find((el) => el.textContent?.includes(label));
  expect(radio, label).toBeDefined();
  await act(async () => radio!.click());
}

describe('快速布局范围保护', () => {
  it('仅卡拉 OK 双行默认勾选智能布局，切换后须以新预演为准', async () => {
    const { onPreview, onApply, render, receipt } = await mount(['l2', 'l3']);
    const checkbox = () => dialog().querySelector<HTMLInputElement>('input[type=checkbox]');
    await choose('双行居中');
    expect(checkbox()).toBeNull();
    await choose('卡拉 OK 双行');
    const smart = LAYOUT_PRESETS.find((preset) => preset.preset === 'KaraokeDouble')!;
    expect(onPreview).toHaveBeenLastCalledWith(smart, 'range');
    expect(checkbox()?.checked).toBe(true);
    expect(dialog().textContent).toContain('按行宽重算水平偏移');
    await render({ preview: receipt('range', smart, true) });
    expect(submit().disabled).toBe(false);
    await act(async () => checkbox()!.click());
    expect(checkbox()?.checked).toBe(false);
    expect(dialog().textContent).toContain('水平偏移归零');
    expect(dialog().textContent).toContain('保留垂直偏移、旋转和缩放');
    expect(submit().disabled).toBe(true);
    const classic = onPreview.mock.calls.at(-1)![0];
    expect(classic).toEqual({ ...smart, smartAlignment: false });
    expect(onPreview).toHaveBeenLastCalledWith(classic, 'range');
    await render({ preview: receipt('range', classic, false) });
    expect(dialog().textContent).toContain('应用不会有变化');
    expect(submit().disabled).toBe(true);
    await act(async () => checkbox()!.click());
    const approved = receipt('range', onPreview.mock.calls.at(-1)![0], true);
    await render({ preview: approved });
    await act(async () => submit().click());
    expect(onApply).toHaveBeenCalledWith(approved);
    await choose('单行居中');
    expect(checkbox()).toBeNull();
  });

  it.each([[], ['l2']].map(ids => ({ ids })))('原选区缩减到 $ids 时先重选再预演', async ({ ids }) => {
    const { onPreview, double } = await mount(ids, '请重新确认布局范围。');
    await choose('双行居中');
    expect(onPreview).not.toHaveBeenCalled();
    expect(submit().disabled).toBe(true);
    expect(dialog().textContent).toContain('请重新确认布局范围。');
    await choose('整个主歌词');
    expect(onPreview).toHaveBeenCalledWith(double, 'source');
  });

  it('第 2、5 句不连续，选择双行后等待明确范围，不能预演整轨', async () => {
    const { onPreview, onApply } = await mount(['l2', 'l5']);
    await choose('双行居中');
    expect(onPreview).not.toHaveBeenCalled();
    expect(submit().disabled).toBe(true);
    expect(dialog().textContent).toContain('已选 2 句，布局需要连续段');
    expect(dialog().textContent).toContain('扩展到第 2–5 句，含中间 2 句');
    expect(dialog().textContent).toContain('重新选择');
    expect(dialog().textContent).toContain('整个主歌词');
    expect(onApply).not.toHaveBeenCalled();
  });

  it('未选范围或预设也能通过 Tab 进入两组，聚焦本身不扩大范围', async () => {
    const { onPreview } = await mount(['l2', 'l5']);
    for (const name of ['layout-scope', 'layout-presets']) {
      const radios = [...dialog().querySelectorAll<HTMLInputElement>(`.${name} input[type=radio]`)];
      const entry = radios.find((radio) => radio.tabIndex === 0);
      expect(entry, name).toBeDefined();
      await act(async () => entry!.focus());
      expect(radios.every((radio) => !radio.checked)).toBe(true);
    }
    expect(onPreview).not.toHaveBeenCalled();
    expect(submit().disabled).toBe(true);
  });

  it('主动扩展后只预演这段，新的范围未返回时不允许套用上一次整轨结果', async () => {
    const { onPreview, onApply, render, receipt, double } = await mount(['l2', 'l5']);
    await choose('整个主歌词');
    await choose('双行居中');
    expect(onPreview).toHaveBeenCalledWith(double, 'source');
    await render({ preview: receipt('source') });
    expect(submit().textContent).toBe('套用到主歌词（6 句）');
    expect(dialog().textContent).toContain('包含未选中的 4 句');
    expect(submit().disabled).toBe(false);
    await choose('扩展到第 2–5 句');
    expect(onPreview).toHaveBeenLastCalledWith(double, 'range');
    expect(submit().textContent).toBe('套用到第 2～5 句');
    expect(dialog().textContent).toContain('已扩展为连续的 4 句');
    expect(dialog().textContent).toContain('歌词和外观仍保留原选的 2 句');
    expect(submit().disabled).toBe(true);
    await act(async () => submit().click());
    expect(onApply).not.toHaveBeenCalled();
    const approved = receipt('range');
    await render({ preview: approved });
    expect(submit().disabled).toBe(false);
    expect(dialog().textContent).toContain('将影响第 2～5 句（4 句）');
    await act(async () => submit().click());
    expect(onApply).toHaveBeenCalledWith(approved);
  });

  it('选区消失或修订更新时保留原范围但使套用失效，支持重新选择', async () => {
    const { onPreview, onApply, onReselect, render, receipt, double } = await mount(['l2', 'l3']);
    await choose('双行居中');
    expect(onPreview).toHaveBeenCalledWith(double, 'range');
    await render({ preview: receipt('range') });
    expect(submit().disabled).toBe(false);
    await render({ stale: true });
    expect(submit().disabled).toBe(true);
    expect(dialog().textContent).toContain('原预演已失效');
    expect(dialog().textContent).not.toContain('将影响');
    await act(async () => dialog().querySelector<HTMLButtonElement>('.layout-alert button')!.click());
    expect(onReselect).toHaveBeenCalledOnce();
    expect(onApply).not.toHaveBeenCalled();
    expect(onPreview).toHaveBeenCalledOnce();
  });

  it('没有时间轴时不提示在布局参考中双击无真实时间的代表句', async () => {
    const { render } = await mount([]);
    await render({ hasTimeline: false });
    expect(dialog().textContent).not.toContain('布局参考中双击');
  });

  it('没有选区时仍然一步预演整条主歌词，未授权或无效的回执不能启用按钮', async () => {
    const { onPreview, render, receipt, double } = await mount([]);
    await choose('双行居中');
    expect(onPreview).toHaveBeenCalledWith(double, 'source');
    const other = receipt('source');
    await render({ preview: { ...other, target: { ...other.target } } });
    expect(submit().disabled).toBe(true);
    await render({ preview: { target: other.target, preset: double, scope: 'source', status: 'error', error: '上次请求失败' } });
    expect(submit().disabled).toBe(true);
    await act(async () => dialog().querySelector<HTMLButtonElement>('.layout-impact button')!.click());
    expect(onPreview).toHaveBeenCalledTimes(2);
    await render({ preview: receipt('source') });
    expect(submit().disabled).toBe(false);
  });
});
