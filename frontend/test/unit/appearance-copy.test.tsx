// @vitest-environment happy-dom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MakoClient } from '../../src/client';
import type { FullTemplateDefinition, TemplateSummary } from '../../src/protocol';
import { ReturnBar } from '../../src/editor/library/LibraryPage';
import { TemplateLibraryStore } from '../../src/editor/library/template-library-store';
import { useObservable } from '../../src/editor/ui/hooks';
import { STYLE } from '../support/appearance';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let mounted: { root: Root; host: HTMLDivElement } | undefined;
async function render(element: ReactNode) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  mounted = { host, root };
  await act(async () => root.render(element));
}
afterEach(async () => {
  if (!mounted) return;
  const { host, root } = mounted;
  await act(async () => root.unmount());
  host.remove();
  mounted = undefined;
});

function button(text: string) {
  return [...document.querySelectorAll('button')].find(el => el.textContent?.trim() === text);
}
async function click(text: string) {
  const el = button(text);
  expect(el, text).toBeDefined();
  await act(async () => el!.click());
}

const definition: FullTemplateDefinition = { name: '原模板', kind: 'line', style: STYLE, properties: ['sung.fill'], effectRecipes: [], packages: [] };
const source: TemplateSummary = {
  templateId: 'original', name: definition.name, kind: 'line', templateRevision: 'old',
  properties: ['sung.fill'], hasEffectRecipes: false, hasPackageMaterials: false, hasPackages: false,
};
const copy = { ...source, templateId: 'copy', name: '个人副本' };
async function testLibrary() {
  const templates = {
    listAll: async (id: string) => ({ revision: 'r1', templates: id === 'personal' ? [source, copy] : [] }),
    fullDetail: async (libraryId: string, templateId: string) => {
      const summary = templateId === copy.templateId ? copy : source;
      return { libraryId, summary, revision: 'r1', definition: { ...definition, name: summary.name }, packageClosureDetails: [] };
    },
    command: vi.fn(),
  };
  const library = new TemplateLibraryStore({ templates } as unknown as MakoClient);
  await library.load();
  return { templates, library };
}

describe('样式库副本返回栏', () => {
  it('查看其他个人模板时只能回到原副本，不能借返回覆盖当前草稿', async () => {
    const { templates, library } = await testLibrary();
    await library.select({ libraryId: 'personal', templateId: source.templateId });
    library.edit({ ...definition, name: '其他草稿' });
    const onReturn = vi.fn();
    const onChoose = vi.fn();
    function Panel() {
      const state = useObservable(library.state$);
      return <ReturnBar store={library} state={state} bar={{ templateId: 'copy', text: '主歌词 / 第 2 行', onReturn, onDismiss: vi.fn() }} onChoose={onChoose} />;
    }
    await render(<Panel />);
    expect(button('保存并返回试看')).toBeUndefined();
    await click('回到副本');
    expect(onChoose).toHaveBeenCalledWith('copy');
    expect(templates.command).not.toHaveBeenCalled();
    expect(onReturn).not.toHaveBeenCalled();
    expect(library.state.draft?.definition.name).toBe('其他草稿');
    await act(async () => library.select({ libraryId: 'personal', templateId: copy.templateId }));
    await click('保存并返回试看');
    expect(onReturn).toHaveBeenCalledOnce();
    expect(templates.command).not.toHaveBeenCalled();
  });

  it('连点返回只检查一次，离开样式库后迟到的保存结果不导航', async () => {
    const { library } = await testLibrary();
    await library.select({ libraryId: 'personal', templateId: copy.templateId });
    let finish!: () => void;
    const pending = vi.spyOn(library, 'saveCopyForTrial').mockReturnValue(new Promise(resolve => { finish = () => resolve(true); }));
    const onReturn = vi.fn();
    await render(<ReturnBar store={library} state={library.state} bar={{ templateId: 'copy', text: '第 2 行', onReturn, onDismiss: vi.fn() }} onChoose={vi.fn()} />);
    const submit = button('保存并返回试看')!;
    await act(async () => { submit.click(); submit.click(); });
    expect(pending).toHaveBeenCalledOnce();
    await act(async () => mounted!.root.render(null));
    await act(async () => finish());
    expect(onReturn).not.toHaveBeenCalled();
  });
});
