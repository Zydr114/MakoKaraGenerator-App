// @vitest-environment happy-dom
import { act, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MakoClient } from '../../src/client';
import { micros, revision } from '../../src/protocol';
import { TemplateLibraryStore } from '../../src/editor/library/template-library-store';
import type { EditorSession } from '../../src/editor/session/editor-session';
import { createBlock, draftFields } from '../../src/editor/text-blocks/draft';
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
  const library = new TemplateLibraryStore({
    templates: { listAll: async () => ({ revision: '1', templates: [] }) },
  } as unknown as MakoClient);
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root.render(<TextBlocksDialog session={session as unknown as EditorSession} nodes={[]} songFields={[]} library={library}
    timingDefaults={{ beforeFirstVisible: { ...range, warning: '主歌词尚无可用时间' }, beforeFirstSung: range, fullDuration: range, afterLastSung: range }}
    onSave={onSave} onClose={onClose} {...options} />));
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
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(current, value);
  current.dispatchEvent(new Event('input', { bubbles: true }));
});

describe('歌曲信息与字幕对话框', () => {
  it('草稿显示预显时间问题，手填信息后按勾选生成，单次保存', async () => {
    const { onSave, onClose } = await mount();
    expect(find('.tb-generation').textContent).toContain('主歌词尚无可用时间');
    expect(find('.tb-generation').textContent).toContain('暂按音频时长预览');
    await input('.tb-field-list input', '月光');
    expect(find('.tb-sample').textContent).toContain('月光');
    await click('.tb-preset input[type=checkbox]');
    await click('.dfoot button.filled');
    expect(onSave).toHaveBeenCalledTimes(1);
    const [fields, blocks, selected] = onSave.mock.calls[0]!;
    expect(fields[0]).toMatchObject({ id: 'title', value: '月光' });
    expect(blocks).toHaveLength(1);
    expect(blocks[0]?.textBlock.timing.mode).toBe('FullDuration');
    expect(selected).toBe(blocks[0]?.id);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('先排版能跨块修改，拖动之外也能用按钮调整行序', async () => {
    const { onSave } = await mount();
    await click('.tb-generation > button');
    await click('[aria-label="下移第 1 行"]');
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
    expect(find('.tb-options').textContent).toContain('暂按音频时长预览');
    await input('.tb-span:nth-child(2) input', ' / ');
    await click('.dfoot button.filled');
    const [, blocks, selected] = onSave.mock.calls[0]!;
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({ id: corner.id, placement: corner.placement });
    expect(blocks[0]?.textBlock.rows[0]?.spans[1]?.text).toBe(' / ');
    expect(selected).toBe(corner.id);
  });

  it('从行进入字段片段的外观，字号只写在当前片段上', async () => {
    const block = createBlock('intro', 1080);
    const { onSave } = await mount({ initialNodeId: block.id, nodes: [block] });
    await click('[aria-label="编辑第 2 行"]');
    await click('[aria-label="片段 2外观"]');
    expect(find('.tb-options .grp-title').textContent).toContain('第 2 行 · 片段 2');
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

  it('拒绝覆盖后续工程修订，保留未提交的草稿', async () => {
    const { session, onSave, onClose } = await mount();
    await input('.tb-field-list input', '山风');
    session.latestRevision = revision('2');
    await click('.dfoot button.filled');
    expect(onSave).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(find('.dfoot [role=alert]').textContent).toContain('更改');
    expect(find('.tb-sample').textContent).toContain('山风');
  });
});
