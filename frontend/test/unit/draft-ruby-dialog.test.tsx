// @vitest-environment happy-dom

import { act, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DraftRubyDialog } from '../../src/editor/lyrics/DraftRubyDialog';
import { defaultJapaneseDictStore, type DictCacheStatus } from '../../src/editor/phonetics/dict-store';
import { defaultJapaneseFuriganaService, type LineFuriganaAnalysis } from '../../src/editor/phonetics/japanese-furigana';
import { singingDefaults } from '../../src/editor/phonetics/mora-splitter';
import { saveUserDictionary } from '../../src/editor/phonetics/user-dictionary';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const status: DictCacheStatus = { installed: true, backend: 'memory', version: '1' };
const entries = [{ surface: '声', segments: ['こ', 'え'] }];
let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  saveUserDictionary(entries);
  vi.spyOn(defaultJapaneseDictStore, 'getStatus').mockResolvedValue(status);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  saveUserDictionary([]);
  vi.restoreAllMocks();
});

function dialog() {
  const props: ComponentProps<typeof DraftRubyDialog> = {
    branchId: 'choir', branchName: '和声', text: '声\n声', language: 'ja', from: 0, to: 2,
    singing: singingDefaults, onClose: vi.fn(), onDictionary: vi.fn(), onApply: vi.fn(),
  };
  return {
    ...props,
    render: (patch?: Partial<typeof props>) => act(async () => root.render(<DraftRubyDialog {...props} {...patch} />)),
  };
}

function button(name: string) {
  const button = [...document.querySelectorAll('button')].find(el => el.textContent?.includes(name));
  if (!button) throw new Error('找不到按钮 ' + name);
  return button;
}
const click = (name: string) => act(async () => button(name).click());

describe('快编自动注音弹窗', () => {
  it('显示目标分支，默认预览选中行，仅确认时将对应编辑交给草稿', async () => {
    const ui = dialog();
    await ui.render();
    expect(document.querySelector('[aria-label="和声的新增注音"]')?.children.length).toBe(1);
    expect(ui.onApply).not.toHaveBeenCalled();
    await click('当前分支');
    expect(document.querySelectorAll('mark')).toHaveLength(2);
    await click('所选行');
    await click('应用到草稿');
    expect(ui.onApply).toHaveBeenCalledExactlyOnceWith('{声|こえ}\n声');
  });

  it('无词典时提供词典入口，仍可保留手工注音并用自定义词条补读音', async () => {
    vi.mocked(defaultJapaneseDictStore.getStatus).mockResolvedValue({ ...status, installed: false });
    const ui = dialog();
    await ui.render({ text: '空{君|き・み}声', to: 0 });
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('尚未安装');
    await click('管理词典');
    expect(ui.onDictionary).toHaveBeenCalledOnce();
    expect(ui.onApply).not.toHaveBeenCalled();
    await click('应用到草稿');
    expect(ui.onApply).toHaveBeenCalledExactlyOnceWith('空{君|き・み}{声|こえ}');
  });

  it.each(['用户词典', '日语词典'])('%s 在预览后改变则拦截，确认新结果才应用', async kind => {
    const ui = dialog();
    await ui.render();
    if (kind === '用户词典') saveUserDictionary([{ surface: '声', segments: ['こ', 'わ'] }]);
    else vi.mocked(defaultJapaneseDictStore.getStatus).mockResolvedValue({ ...status, installedAt: 'later' });
    await click('应用到草稿');
    expect(ui.onApply).not.toHaveBeenCalled();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('词典已变化');
    await click('重新预览');
    await click('应用到草稿');
    expect(ui.onApply).toHaveBeenCalledExactlyOnceWith(kind === '用户词典' ? '{声|こわ}\n声' : '{声|こえ}\n声');
  });

  it('切换分支后忽略迟到的分析，禁止旧结果覆盖后来草稿', async () => {
    let finish!: (x: LineFuriganaAnalysis[]) => void;
    vi.spyOn(defaultJapaneseFuriganaService, 'analyzeLinesDetailed')
      .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const ui = dialog();
    await ui.render({ text: '空', to: 1 });
    expect(button('应用到草稿').disabled).toBe(true);
    await ui.render({ branchId: 'solo', branchName: '独唱' });
    await act(async () => finish([{
      spans: [{ surface: '空', isKanji: true, source: 'kuromoji', rubySegments: ['そ', 'ら'] }], morphemeSurfaces: ['空'],
    }]));
    expect(document.querySelector('[aria-label="独唱的新增注音"]')?.textContent).toContain('{声|こえ}');
    await click('应用到草稿');
    expect(ui.onApply).toHaveBeenCalledExactlyOnceWith('{声|こえ}\n声');
  });

  it.each([
    { from: 2, to: 3 }, { text: '声声' }, { singing: { ...singingDefaults, long: true } }, { languages: { project: 'zh' as const } },
  ])('确认期间范围、草稿或规则变化时禁止写入 %j', async patch => {
    const ui = dialog();
    await ui.render();
    let finish!: (status: DictCacheStatus) => void;
    vi.mocked(defaultJapaneseDictStore.getStatus).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await click('应用到草稿');
    await ui.render(patch);
    await act(async () => finish(status));
    expect(ui.onApply).not.toHaveBeenCalled();
  });
});
