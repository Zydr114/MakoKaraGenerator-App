// @vitest-environment happy-dom
import { act, type ComponentProps, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MakoClient } from '../../src/client';
import { TemplateLibraryStore } from '../../src/editor/library/template-library-store';
import type { EditorSession } from '../../src/editor/session/editor-session';
import { AddTextMenu } from '../../src/editor/text-blocks/AddTextMenu';
import { TextBlocksDialog } from '../../src/editor/text-blocks/TextBlocksDialog';
import { revision } from '../../src/protocol';

let root: Root;
let host: HTMLElement;
type Props = ComponentProps<typeof TextBlocksDialog>;
const get = (selector: string) => document.querySelector<HTMLElement>(selector)!;
const click = (selector: string) => act(async () => get(selector).click());
const save = '.text-blocks-dialog .dfoot button.filled';
async function render(element: ReactNode) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => root.render(element));
}
async function open(options: Partial<Props> = {}) {
  const onSave = vi.fn<Props['onSave']>().mockResolvedValue(true);
  const onClose = vi.fn();
  const library = new TemplateLibraryStore({
    templates: { listAll: async () => ({ revision: '1', templates: [] }) },
  } as unknown as MakoClient);
  const session = { state: { summary: {} }, latestRevision: revision('1') } as EditorSession;
  await render(<TextBlocksDialog session={session} nodes={[]} songFields={[]} library={library}
    onSave={onSave} onClose={onClose} {...options} />);
  return { onSave, onClose };
}
async function typeText(value: string) {
  const element = get('.text-blocks-dialog [placeholder="输入文字"]');
  const prototype = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(element, value);
    element.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe('按用途添加文字', () => {
  it('主入口提供四个直接创建选项和单独的批量生成入口', async () => {
    const onOpen = vi.fn();
    await render(<AddTextMenu onOpen={onOpen} />);
    await click('.song-info-action');
    const items = document.querySelectorAll('[role="menuitem"]');
    expect(Array.from(items, item => item.getAttribute('data-key'))).toEqual(['corner', 'intro', 'credits', 'blank', 'song']);
    await click('[role="menuitem"][data-key="corner"]');
    expect(onOpen).toHaveBeenCalledExactlyOnceWith('corner');
  });

  it('新建角标直达输入区，空白不可保存，输入后只保存一条普通字幕和原有歌曲信息', async () => {
    const songFields = [{ id: 'mix', name: '混音', value: '青禾' }];
    const { onSave } = await open({ initialPreset: 'corner', songFields });
    expect(get('.tb-generation')).toBeNull();
    expect(Array.from(document.querySelectorAll<HTMLTextAreaElement>('.it-text'), el => el.value)).toEqual(['', ' / ', '']);
    expect(get(save)).toHaveProperty('disabled', true);
    expect(get('.dnote').textContent).toContain('请先输入文字');
    await typeText('　 ');
    expect(get(save)).toHaveProperty('disabled', true);
    await typeText('LIVE');
    expect(get('.tb-sample').textContent).toBe('LIVE / ');
    await click(save);
    expect(onSave).toHaveBeenCalledTimes(1);
    const [fields, edits, selected] = onSave.mock.calls[0]!;
    expect(fields).toEqual(songFields);
    expect(edits).toHaveLength(1);
    expect(edits[0]).toMatchObject({ name: '角标', id: selected, parentId: null, placement: { x: .02, y: .02, anchor: 'TopLeft' },
      textBlock: { timing: { mode: 'FullDuration' }, rows: [{ hideWhenEmpty: false, spans: [{ text: 'LIVE' }, { text: ' / ' }, { text: '' }] }] } });
  });

  it('在组内添加文字，切换歌曲信息后保留正文和父级', async () => {
    const { onSave } = await open({ initialPreset: 'blank', initialParentId: 'stack' });
    await typeText('LIVE');
    await click('.tb-nav > button:first-child');
    await click('.tb-nav > button:nth-of-type(2)');
    await click(save);
    const [fields, edits] = onSave.mock.calls[0]!;
    expect(fields).toEqual([]);
    expect(edits).toMatchObject([{ name: '自由文字', parentId: 'stack', textBlock: { rows: [{ spans: [{ text: 'LIVE' }] }] } }]);
  });

  it('刚打开单建入口可直接取消', async () => {
    const { onSave, onClose } = await open({ initialPreset: 'intro' });
    await click('.text-blocks-dialog .dfoot button.text');
    expect(onSave).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('默认不生成字幕，显式勾选片尾后只保存其引用的字段', async () => {
    const { onSave } = await open();
    expect(document.querySelectorAll('.tb-preset input:checked')).toHaveLength(0);
    expect(get(save)).toHaveProperty('disabled', true);
    await click('.tb-preset:last-of-type input');
    await click(save);
    const [fields, edits] = onSave.mock.calls[0]!;
    expect(fields.map(field => field.id)).toEqual(['artist', 'album', 'lyricist', 'composer', 'arranger']);
    expect(edits).toMatchObject([{ name: '片尾署名', textBlock: { timing: { mode: 'AfterLastSung' } } }]);
  });
});
