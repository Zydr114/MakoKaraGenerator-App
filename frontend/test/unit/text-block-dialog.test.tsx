// @vitest-environment happy-dom
import { act, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { STYLE } from '../support/appearance';
import { emptySong } from '../support/empty-song';
import { micros, revision } from '../../src/protocol';
import type { EditorSession } from '../../src/editor/session/editor-session';
import { createBlock, createRow, draftFields, fieldSpan, textSpan } from '../../src/editor/text-blocks/draft';
import { TextBlocksDialog } from '../../src/editor/text-blocks/TextBlocksDialog';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Props = ComponentProps<typeof TextBlocksDialog>;
let root: Root;
let host: HTMLDivElement;
const range = { startUs: micros(0), endUs: micros(8_000_000) };
async function mount(options: Partial<Props> = {}) {
  const onSave = vi.fn<Props['onSave']>().mockResolvedValue(true);
  const onClose = vi.fn();
  const session = { state: { summary: {}, settings: { canvasHeight: 1080, audioDurationUs: micros(8_000_000) } }, latestRevision: revision('1') };
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const { nodes = [], ...rest } = options;
  const scene = nodes.map(node => node.textBlock ? { textBlockBaseStyle: STYLE, ...node } : node);
  await act(async () => root.render(<TextBlocksDialog session={session as unknown as EditorSession} nodes={scene} songFields={[]} presetStyles={emptySong().textBlockPresetStyles}
    timingDefaults={{ beforeFirstVisible: { ...range, warning: '主歌词尚无可用时间' }, beforeFirstSung: range, fullDuration: range, afterLastSung: range }}
    onSave={onSave} onClose={onClose} {...rest} />));
  return { onSave, onClose, session };
}

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const find = (selector: string) => document.querySelector<HTMLElement>('.text-blocks-dialog ' + selector)!;
const click = (selector: string) => act(async () => find(selector).click());
const input = (selector: string, value: string) => act(async () => {
  const current = find(selector);
  const prototype = current instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(current, value);
  current.dispatchEvent(new Event('input', { bubbles: true }));
});
const press = (text: string) => act(async () => {
  [...document.querySelectorAll<HTMLElement>('button, [role="menuitem"]')].find(item => item.textContent === text)!.click();
});
const toggle = (index: number) => click('.tb-preset:nth-of-type(' + index + ') input[type=checkbox]');

describe('歌曲信息与字幕对话框', () => {
  it('共享字段展开超过 20 万才提示内存风险，禁用字幕不计入，警告不影响保存或覆盖输入错误', async () => {
    const title = 'x'.repeat(3998) + '𠀀';
    const nodes = Array.from({ length: 5 }, (_, i) => {
      const block = createBlock('blank', 1080);
      block.textBlock.enabled = i !== 4;
      block.textBlock.rows = [createRow(...Array.from({ length: 12 }, () => fieldSpan('title')), textSpan('a'.repeat(2000)))];
      return block;
    });
    const { onSave, onClose } = await mount({ nodes, songFields: [{ id: 'title', name: '歌名', value: title }] });
    expect(find('.dnote').textContent).not.toContain('内存');
    await input('.tb-field-list input', title + 'A');
    expect(find('.dnote[role="status"]').textContent).toContain('内存');
    expect(find('.dfoot button.filled')).toHaveProperty('disabled', false);
    await input('.tb-field-list input', 'x'.repeat(4097));
    expect(find('.dnote[role="alert"]').textContent).toContain('4096');
    expect(find('.dfoot button.filled')).toHaveProperty('disabled', true);
    await input('.tb-field-list input', title + 'B');
    await click('.dfoot button.filled');
    expect(onSave).toHaveBeenCalledWith([{ id: 'title', name: '歌名', value: title + 'B' }], [], undefined);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('草稿显示预显时间问题，手填信息后按勾选生成，单次保存', async () => {
    const { onSave, onClose } = await mount();
    await toggle(1);
    expect(find('.tb-generation').textContent).toContain('主歌词尚无可用时间');
    expect(find('.tb-generation').textContent).toContain('暂按音频时长预览');
    await input('.tb-field-list input', '月光');
    expect(find('.tb-sample').textContent).toContain('月光');
    await toggle(1);
    await toggle(2);
    await click('.dfoot button.filled');
    expect(onSave).toHaveBeenCalledTimes(1);
    const [fields, blocks, selected] = onSave.mock.calls[0]!;
    expect(fields[0]).toMatchObject({ id: 'title', value: '月光' });
    expect(blocks).toHaveLength(1);
    expect(blocks[0]?.initialPreset).toBe('corner');
    expect(blocks[0]?.textBlock.style).toEqual([]);
    expect(blocks[0]?.textBlock.timing.mode).toBe('FullDuration');
    expect(selected).toBe(blocks[0]?.id);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('先排版能跨块修改，拖动之外也能用按钮调整行序', async () => {
    const { onSave } = await mount();
    await toggle(1);
    await toggle(2);
    await click('.tb-generation > button');
    await click('[aria-label="第 1 行外观"]');
    await click('[aria-label="更多文字操作"]');
    await press('下移第 1 行');
    await input('.tb-content > .tb-line input', '片头署名');
    await click('.dfoot button.filled');
    const [, blocks] = onSave.mock.calls[0]!;
    expect(blocks).toHaveLength(2);
    expect(blocks[0]?.name).toBe('片头署名');
    expect(blocks[0]?.textBlock.rows[1]?.spans[0]?.fieldId).toBe('title');
  });

  it('从画布打开原有块，编辑片段后只保存当前块，标识和原位置不变', async () => {
    const corner = createBlock('corner', 1080);
    const { onSave } = await mount({ initialNodeId: corner.id, nodes: [createBlock('intro', 1080), corner], songFields: draftFields([]) });
    await press('排版与时间');
    expect(find('.tb-options').textContent).toContain('暂按音频时长预览');
    await input('.it-text', ' · ');
    await click('.dfoot button.filled');
    const [, blocks, selected] = onSave.mock.calls[0]!;
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({ id: corner.id, placement: corner.placement });
    expect(blocks[0]?.textBlock.rows[0]?.spans[1]?.text).toBe(' · ');
    expect(selected).toBe(corner.id);
  });

  it('新建片头可直接填写歌名和各项署名，未填的标签不进入预览和保存结果', async () => {
    const { onSave } = await mount({ initialPreset: 'intro' });
    expect(find('.it-text').getAttribute('placeholder')).toBe('歌名');
    expect(document.querySelectorAll('.it-row')).toHaveLength(6);
    expect(find('.tb-sample').textContent).toBe('');
    expect(find('.dfoot button.filled')).toHaveProperty('disabled', true);
    await input('.it-text', '云海来信');
    await input('[aria-label="第 2 行第 2 块文字"]', '林汐');
    await input('[aria-label="第 5 行第 2 块文字"]', '明月');
    expect(find('.tb-sample').textContent).toBe('云海来信演唱：林汐作曲：明月');
    await click('[aria-label="撤销字幕编辑"]');
    expect(find('.tb-sample').textContent).toBe('云海来信演唱：林汐');
    await click('.dfoot button.filled');
    const [fields, edits] = onSave.mock.calls[0]!;
    expect(fields).toEqual([]);
    expect(edits[0]!.textBlock.rows.map(row => row.spans.map(span => span.text))).toEqual([['云海来信'], ['演唱：', '林汐']]);
  });

  it('角标块间连续输入一次撤销回到原插入点，重做恢复新块及其内容', async () => {
    await mount({ initialPreset: 'corner' });
    const gap = '[aria-label="第 1 行第 1 块后插入文字"]';
    const second = '[aria-label="第 1 行第 2 块文字"]';
    const shortcut = (key: string) => act(async () => {
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, ctrlKey: true, cancelable: true, bubbles: true }));
    });
    await act(async () => find(gap).focus());
    await input(gap, '现场');
    expect(document.activeElement).toBe(find(second));
    await input(second, '现场版');
    expect(find('.tb-sample').textContent).toBe('现场版 / ');
    await shortcut('z');
    expect(document.activeElement).toBe(find(gap));
    expect(find(second)).toHaveProperty('value', ' / ');
    expect(document.querySelectorAll('.it-piece')).toHaveLength(3);
    await shortcut('y');
    expect(document.activeElement).toBe(find(second));
    expect(find(second)).toHaveProperty('value', '现场版');
  });

  it('侧栏添加的模板允许改写标签和移除斜线，切换字幕后保留手写内容', async () => {
    const { onSave } = await mount();
    await click('[aria-label="添加片头"]');
    await input('[aria-label="第 3 行第 1 块文字"]', '制作人：');
    await input('[aria-label="第 3 行第 2 块文字"]', '林汐');
    await click('[aria-label="添加角标"]');
    expect(find('.dfoot button.filled')).toHaveProperty('disabled', true);
    await input('[aria-label="第 1 行第 3 块文字"]', 'LIVE');
    expect(find('.tb-sample').textContent).toBe(' / LIVE');
    await input('[aria-label="第 1 行第 2 块文字"]', '');
    expect(find('.tb-sample').textContent).toBe('LIVE');
    await press('片头');
    expect(find('.tb-sample').textContent).toBe('制作人：林汐');
    await click('.dfoot button.filled');
    const [fields, edits] = onSave.mock.calls[0]!;
    expect(fields).toEqual([]);
    expect(edits[1]!.textBlock.rows[0]!.spans.map(span => span.text)).toEqual(['', '', 'LIVE']);
  });

  it('现有字幕采用服务端继承值，恢复字号不固化包材质和模板，也不重新绑定预设', async () => {
    const block = createBlock('intro', 1080);
    const base = structuredClone(STYLE);
    base.typography.fontSizePx = 65;
    base.unsung.fill = { kind: 'package', packageId: 'fx', revision: '1', exportId: 'a', parametersJson: '{}' };
    base.unsung.strokes = [{ material: base.unsung.fill, join: 'round', widthPx: 3 }];
    block.textBlock.style = [{ property: 'typography.fontSizePx', value: 80 }];
    const { onSave } = await mount({ initialNodeId: block.id, nodes: [{ ...block, textBlockBaseStyle: base }] });
    const fontSize = () => (find('.tb-options .lead-in-appearance-group .num input') as HTMLInputElement).value;
    expect(fontSize()).toBe('80');
    expect(find('.tb-options').textContent).toContain('填充使用包材质');
    expect(find('.tb-options').textContent).toContain('描边使用包材质');
    await click('.tb-overrides summary');
    await click('[aria-label="恢复字号"]');
    expect(fontSize()).toBe('65');
    await click('[aria-label="第 2 行外观"]');
    expect(fontSize()).toBe('65');
    await click('.dfoot button.filled');
    const [, blocks] = onSave.mock.calls[0]!;
    expect(blocks[0]).not.toHaveProperty('initialPreset');
    expect(blocks[0]).not.toHaveProperty('textBlockBaseStyle');
    expect(blocks[0]!.textBlock.style).toEqual([]);
  });

  it('从行进入字段片段的外观，字号只写在当前片段上', async () => {
    const block = createBlock('intro', 1080);
    const { onSave } = await mount({ initialNodeId: block.id, nodes: [block] });
    await click('[aria-label="第 2 行外观"]');
    expect(find('.tb-options').textContent).toContain('行后加距');
    await click('[aria-label="第 2 行第 2 块字段 演唱"]');
    expect(find('.tb-options').textContent).toContain('当前文字外观');
    const selector = '.tb-options .lead-in-appearance-group .num input';
    await act(async () => find(selector).focus());
    await input(selector, '54');
    await act(async () => find(selector).blur());
    await click('.dfoot button.filled');
    const [, blocks] = onSave.mock.calls[0]!;
    const row = blocks[0]!.textBlock.rows[1]!;
    expect(row.style).toHaveLength(0);
    expect(row.spans[0]?.style).toHaveLength(0);
    expect(row.spans[1]?.style).toEqual([{ property: 'typography.fontSizePx', value: 54 }]);
  });

  it('常用样式直接可用，展开检查区才出现辅助输入框', async () => {
    await mount({ initialPreset: 'corner' });
    const checks = find('.tb-font-check') as HTMLDetailsElement;
    expect(checks.open).toBe(false);
    expect(checks.contains(find('.tb-font-face'))).toBe(false);
    expect(checks.contains(find('.tb-colors'))).toBe(false);
    await click('.tb-font-check summary');
    expect(checks.open).toBe(true);
    expect(checks.querySelector('.font-check input')).toBeTruthy();
    expect(checks.querySelector('.font-fallbacks')).toBeTruthy();
  });

  it('独立成块后只改变选中块，切换字幕保留历史，撤销重做后保存样式', async () => {
    const { onSave } = await mount({ initialPreset: 'corner' });
    await input('.it-text', '演唱：林汐');
    await act(async () => {
      const el = find('.it-text') as HTMLTextAreaElement;
      el.focus();
      el.setSelectionRange(3, 5);
      document.dispatchEvent(new Event('selectionchange'));
    });
    await press('独立成块');
    await click('.tb-font-face button');
    await click('[aria-label="浅蓝"]');
    await click('.tb-nav button');
    await press('角标');
    await click('[aria-label="撤销字幕编辑"]');
    expect(find('[aria-label="浅蓝"]').getAttribute('aria-pressed')).toBe('false');
    await act(async () => {
      find('.it-piece[data-selected=true] textarea').dispatchEvent(new KeyboardEvent('keydown', { ctrlKey: true, key: 'y', bubbles: true }));
    });
    expect(find('[aria-label="浅蓝"]').getAttribute('aria-pressed')).toBe('true');
    await click('.dfoot button.filled');
    const [fields, blocks] = onSave.mock.calls[0]!;
    expect(fields).toEqual([]);
    const row = blocks[0]!.textBlock.rows[0]!;
    expect(row.spans[0]).toMatchObject({ text: '演唱：', style: [] });
    expect(row.spans[1]).toMatchObject({ text: '林汐', style: [
      { property: 'typography.isBold', value: true }, { property: 'unsung.fill', value: { color: { red: 153, green: 222, blue: 255 } } },
    ] });
  });

  it('普通组中按上级参考框尺寸为旋转角标设置右上角位置', async () => {
    const corner = createBlock('corner', 1080);
    corner.parentId = 'nested';
    corner.placement.rotationDegrees = 90;
    const group = { placement: corner.placement, referenceRect: { widthRatio: .5, heightRatio: 1 } };
    const { onSave } = await mount({ initialNodeId: corner.id,
      nodes: [{ ...group, id: 'outer' }, { ...group, id: 'nested', parentId: 'outer' }, corner] });
    await press('排版与时间');
    await click('[aria-label="右上角"]');
    await click('.dfoot button.filled');
    const moved = onSave.mock.calls[0]![1][0]!;
    expect(moved.placement.x).toBeCloseTo(.98 - 1080 * .14 / 2 / 480);
    expect(moved.placement.y).toBeCloseTo(.02 + 480 * .5 / 2 / 1080);
    expect(moved.textBlock.layout).toMatchObject({ mainAlign: 'Start', crossAlign: 'End' });
  });

  it('修改共享值后可转为普通文字，保留原始 ID 和样式', async () => {
    const block = createBlock('intro', 1080);
    const original = block.textBlock.rows[0]!.spans[0]!;
    original.style = [{ property: 'typography.isItalic', value: true }];
    const { onSave } = await mount({ initialNodeId: block.id, nodes: [block] });
    await click('.it-link button');
    await input('.tb-options .tb-line input', '夜航');
    await press('转为普通文字');
    expect(find('.tb-sample').textContent).toContain('夜航');
    await click('.dfoot button.filled');
    const [fields, edits] = onSave.mock.calls[0]!;
    expect(fields.find(field => field.id === 'title')?.value).toBe('夜航');
    expect(edits[0]!.textBlock.rows[0]!.spans[0]).toEqual({ id: original.id, style: original.style, text: '夜航' });
  });

  it('角标只填写歌名时转成普通文字不消失，撤销能恢复引用和空行规则', async () => {
    const block = createBlock('corner', 1080);
    const { onSave } = await mount({ initialNodeId: block.id, nodes: [block],
      songFields: [{ id: 'title', name: '歌名', value: '晚风电台' }] });
    await click('[aria-label="第 1 行第 3 块字段 歌名"]');
    await press('转为普通文字');
    expect(find('.tb-sample').textContent).toContain('晚风电台');
    await click('[aria-label="撤销字幕编辑"]');
    expect(find('[aria-label="第 1 行第 3 块字段 歌名"]')).toBeTruthy();
    await click('[aria-label="第 1 行外观"]');
    expect((find('.tb-options [role=switch]') as HTMLInputElement).checked).toBe(true);
    await click('[aria-label="重做字幕编辑"]');
    await click('.dfoot button.filled');
    const row = onSave.mock.calls[0]![1][0]!.textBlock.rows[0]!;
    expect(row.hideWhenEmpty).toBe(false);
    expect(row.spans[0]?.fieldId).toBe('artist');
    expect(row.spans[2]?.text).toBe('晚风电台');
  });

  it('拒绝覆盖后续工程修订，保留未提交的草稿', async () => {
    const { session, onSave, onClose } = await mount();
    await toggle(1);
    await input('.tb-field-list input', '山风');
    session.latestRevision = revision('2');
    await click('.dfoot button.filled');
    expect(onSave).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(find('.dfoot [role=alert]').textContent).toContain('更改');
    expect(find('.tb-sample').textContent).toContain('山风');
  });
});
