// @vitest-environment happy-dom

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DictionaryManagerDialog } from '../../src/editor/lyrics/DictionaryManagerDialog';
import { ObservableValue } from '../../src/client/observable';
import { revision } from '../../src/protocol';
import { PhoneticsPopover } from '../../src/editor/lyrics/PhoneticsPopover';
import type { PreviewTokenizer } from '../../src/editor/lyrics/use-phonetics-preview';
import type { PhoneticsPreview } from '../../src/editor/phonetics/pipeline';
import type { EditorLine } from '../../src/editor/model/lyrics';
import { defaultJapaneseDictStore, type DictCacheStatus } from '../../src/editor/phonetics/dict-store';
import * as englishDict from '../../src/editor/phonetics/english';
import type { RawLineFuriganaTokenization } from '../../src/editor/phonetics/japanese-furigana';
import type { Language } from '../../src/editor/phonetics/singing';
import { DEFAULT_TIMING_PREFERENCES, type TimingPreferences } from '../../src/editor/phonetics/timing-preferences';
import type { EditorSession, EditorState } from '../../src/editor/session/editor-session';

const stubSession = {
  supportsCommand: () => true,
} as unknown as EditorSession;

function makeLine(id: string, text: string, options?: { branchId?: string; timed?: boolean; tokens?: string[] }): EditorLine {
  const branchId = options?.branchId ?? 'main';
  const parts = options?.tokens ?? [text];
  return {
    id,
    branchId,
    text,
    tokens: parts.map((t, i) => ({
      id: `${id}-t${i}`,
      lineId: id,
      text: t,
      ...(options?.timed ? { startUs: i * 500, endUs: (i + 1) * 500 } : {}),
    })),
    ruby: [],
  };
}

function makeState(lines: EditorLine[], branchId = 'main', branches = [{ id: branchId, name: '主歌词', language: 'ja' }]): EditorState {
  return {
    branchId,
    summary: { projectSessionId: 'test-session', isReadOnly: false },
    linesRevision: revision('1'),
    pendingCommands: 0,
    syncing: false,
    branches,
    lines,
    linesByBranch: { [branchId]: lines },
  } as unknown as EditorState;
}

const stubState = makeState([makeLine('l1', 'その手かざし触れればほら')]);

let mounted: { root: Root; container: HTMLDivElement } | undefined;

afterEach(async () => {
  if (mounted) {
    const { root, container } = mounted;
    await act(async () => {
      root.unmount();
    });
    container.remove();
    mounted = undefined;
  }
});

async function click(el: Element | null) {
  expect(el).not.toBeNull();
  await act(async () => {
    (el as HTMLElement).click();
  });
}

async function flushMicrotasks() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

function mountInteractive(opts: {
  state: EditorState;
  selectedLine?: EditorLine | undefined;
  dictStatus?: DictCacheStatus;
  initialPrefs?: TimingPreferences;
  previewTokenizer?: PreviewTokenizer;
  onApply?: (preview: PhoneticsPreview) => void;
  openRequest?: number;
  latestRevision?: EditorState['linesRevision'];
  refresh?: () => Promise<EditorState>;
}) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  mounted = { root, container };

  let currentProps = { ...opts };
  const state$ = new ObservableValue(opts.state);
  const session = {
    supportsCommand: () => true,
    state$,
    get state() { return state$.get(); },
    get latestRevision() { return currentProps.latestRevision ?? state$.get().linesRevision; },
    async refresh() {
      if (currentProps.refresh) state$.set(await currentProps.refresh());
    },
  } as unknown as EditorSession;

  function Harness(props: typeof opts) {
    const [prefs, setPrefs] = useState<TimingPreferences>(props.initialPrefs ?? DEFAULT_TIMING_PREFERENCES);
    const [languages, setLanguages] = useState<Record<string, Language>>({});
    return (
      <PhoneticsPopover
        key={props.state.branchId}
        session={session}
        openRequest={props.openRequest ?? 0}
        mode="timing"
        dictStatus={props.dictStatus ?? { installed: true, backend: 'opfs' }}
        busy={false}
        prefs={prefs}
        languages={languages}
        onUpdatePrefs={(patch) => setPrefs((p) => ({ ...p, ...patch }))}
        onLanguage={(k, v) =>
          setLanguages((prev) => {
            const next = { ...prev };
            if (v === 'auto') delete next[k];
            else next[k] = v;
            return next;
          })
        }
        onApply={props.onApply ?? (() => {})}
        onResplitLine={() => {}}
        onResplitBranch={() => {}}
        onOpenDictManager={() => {}}
        {...(props.previewTokenizer ? { previewTokenizer: props.previewTokenizer } : {})}
        englishDictLoader={async () => undefined}
        userDictionaryLoader={() => []}
      />
    );
  }

  const render = async (next?: Partial<typeof opts>) => {
    currentProps = { ...currentProps, ...next };
    await act(async () => {
      state$.set({
        ...currentProps.state,
        ...(currentProps.selectedLine ? { selection: { lineId: currentProps.selectedLine.id } } : {}),
      });
      root.render(<Harness {...currentProps} />);
    });
  };

  return { container, render };
}

function getDialog(): HTMLElement {
  const dialog = document.querySelector<HTMLElement>('.pp-dialog');
  expect(dialog).not.toBeNull();
  return dialog!;
}

function findButton(root: ParentNode, textOrLabel: string): HTMLButtonElement | null {
  return (
    [...root.querySelectorAll<HTMLButtonElement>('button')].find(
      (btn) => btn.getAttribute('aria-label') === textOrLabel || btn.textContent?.trim() === textOrLabel,
    ) ?? null
  );
}

describe('PhoneticsPopover pure panel layout', () => {
  it('renders unified trigger button with dictionary readiness indicator', () => {
    const html = renderToStaticMarkup(
      <PhoneticsPopover
        session={stubSession}
        mode="timing"
        dictStatus={{ installed: true, backend: 'opfs' }}
        busy={false}
        prefs={DEFAULT_TIMING_PREFERENCES}
        languages={{}}
        onUpdatePrefs={() => {}}
        onLanguage={() => {}}
        onApply={() => {}}
        onResplitLine={() => {}}
        onResplitBranch={() => {}}
        onOpenDictManager={() => {}}
      />,
    );
    expect(html).toContain('aria-label="切分与注音"');
    expect(html).toContain('lt-dict-dot ready');
  });

  it('小窗口向下滚动正文可达高级操作，主按钮固定在滚动区外', async () => {
    const css = readFileSync(resolve(import.meta.dirname, '../../src/editor/theme/layout/timing.css'), 'utf8');
    expect(css).toMatch(/\.pp-scroll\s*\{[^}]*overflow-y:\s*auto;/s);
    expect(css).not.toMatch(/max-height:\s*none\s*!important/);
    const { container, render } = mountInteractive({ state: stubState, dictStatus: { installed: false, backend: 'none' } });
    await render();
    await click(container.querySelector('.lt-furigana-btn'));
    const dialog = getDialog();
    expect(dialog.querySelector('.pp-scroll .pp-footer')).toBeNull();
    expect(dialog.querySelectorAll('.pp-footer button')).toHaveLength(1);
    const advanced = dialog.querySelector<HTMLDetailsElement>('.pp-scroll details')!;
    expect(advanced.open).toBe(false);
    await click(advanced.querySelector('summary'));
    expect(advanced.open).toBe(true);
    expect(advanced.textContent).toContain('英文按音节切分');
    expect(advanced.textContent).toContain('语言识别覆盖');
    expect(advanced.textContent).toContain('按规则重切');
    expect(dialog.textContent).toContain('词典与自定义读音');
    await click([...advanced.querySelectorAll('[role=tab]')].find((tab) => tab.textContent?.includes('日语合拍细则')) ?? null);
    expect(advanced.querySelectorAll('.pp-rule-row')).toHaveLength(7);
  });
});

describe('PhoneticsPopover 交互、范围默认、双层预览与乱序防抖', () => {
  it('预览仅注音后，主动作必须执行同一范围的仅注音，不能退回切分并注音', async () => {
    const line = makeLine('only', '今日', { tokens: ['今', '日'] });
    const onApply = vi.fn();
    const { container, render } = mountInteractive({
      state: makeState([line]),
      selectedLine: line,
      previewTokenizer: {
        tokenizeLinesRaw: async () => [{
          parts: [{ text: '今日', morphemes: [{ surface_form: '今日', reading: 'キョウ' }] }],
          readings: {},
        }],
      },
      onApply,
    });
    await render();
    await click(container.querySelector('.lt-furigana-btn'));
    const dialog = getDialog();
    await click(findButton(dialog, '仅注音'));
    await flushMicrotasks();
    const actions = dialog.querySelectorAll<HTMLButtonElement>('.pp-action-group button');
    expect(actions).toHaveLength(1);
    expect(actions[0]?.textContent).toContain('仅注音 · 主歌词 1 行');
    expect(onApply).not.toHaveBeenCalled();
    await act(async () => { actions[0]!.click(); actions[0]!.click(); });
    expect(onApply).toHaveBeenCalledOnce();
    expect(onApply.mock.calls[0]?.[0]).toMatchObject({
      scope: 'branch',
      targetLineIds: ['only'],
      plan: {
        action: 'furigana',
        snapshot: { lineId: 'only', revision: '1' },
        tokens: [{ text: '今日', rubySegments: ['きょ', 'う'] }],
      },
    });
  });

  it('编排变更后歌词修订可能落后，只在展开时补读一次，不提交旧计划', async () => {
    const line = makeLine('one', '你好');
    const state = { ...makeState([line], 'main', [{ id: 'main', name: '主歌词', language: 'zh' }]), selection: { lineId: line.id } };
    const latestRevision = revision('2');
    const refresh = vi.fn(async () => ({ ...state, linesRevision: latestRevision }));
    const onApply = vi.fn();
    const { container, render } = mountInteractive({ state, latestRevision, refresh, onApply });
    await render();
    expect(refresh).not.toHaveBeenCalled();
    await click(container.querySelector('.lt-furigana-btn'));
    await flushMicrotasks();
    expect(refresh).toHaveBeenCalledOnce();
    const dialog = getDialog();
    expect(dialog.textContent).not.toContain('正在同步歌词');
    await click(findButton(dialog, '切分并注音 · 主歌词 1 行'));
    expect(onApply.mock.calls[0]?.[0].plan.snapshot.revision).toBe(latestRevision);
  });

  it('重读失败后允许显式重试，不自动轮询，也不显示过期词条', async () => {
    const state = makeState([makeLine('l1', '你好')], 'main', [{ id: 'main', name: '主歌词', language: 'zh' }]);
    const latestRevision = revision('3');
    const refresh = vi.fn<() => Promise<EditorState>>(async () => ({ ...state, linesRevision: latestRevision })).mockResolvedValueOnce(state);
    const { container, render } = mountInteractive({ state, latestRevision, refresh });
    await render();
    await click(container.querySelector('.lt-furigana-btn'));
    await flushMicrotasks();
    const dialog = getDialog();
    expect(refresh).toHaveBeenCalledOnce();
    expect(dialog.querySelector('.pp-chip')).toBeNull();
    expect(dialog.textContent).toContain('未能同步到最新歌词');
    await click(findButton(dialog, '更新预览'));
    await flushMicrotasks();
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(findButton(dialog, '切分并注音 · 主歌词 1 行')?.disabled).toBe(false);
  });

  it('长轨名保留首尾和完整名称提示，整轨提交显示实际非空行数', async () => {
    const trackName = '现场版 · 副歌与和声分轨录制系列测试 · 第三声部';
    const state = makeState([makeLine('l1', '你好'), makeLine('l2', '  ')], 'main',
      [{ id: 'main', name: trackName, language: 'zh' }]);
    const onApply = vi.fn();
    const { container, render } = mountInteractive({ state, onApply });
    await render();
    await click(container.querySelector('.lt-furigana-btn'));
    await flushMicrotasks();
    const actionGroup = getDialog().querySelector('.pp-action-group')!;
    expect(actionGroup.getAttribute('title')).toBe(trackName);
    expect(actionGroup.textContent).toMatch(/现场版.*….*第三声部 1 行（跳过空行）/);
    await click(actionGroup.querySelector('button'));
    expect(onApply.mock.calls[0]?.[0].targetLineIds).toEqual(['l1']);
  });

  it('默认选中整个来源，保留用户切换到当前行，切换来源时重置为整个来源', async () => {
    const linesA = [makeLine('a1', '今日'), makeLine('a2', '世界'), makeLine('a3', '音楽')];
    const linesB = [makeLine('b1', '明日', { branchId: 'sub' })];
    const onApply = vi.fn();
    const tokenizer: PreviewTokenizer = {
      tokenizeLinesRaw: vi.fn(async (texts: readonly string[]) =>
        texts.map<RawLineFuriganaTokenization>((t) => ({
          parts: [{ text: t, morphemes: [{ surface_form: t, reading: t === '今日' ? 'キョウ' : 'セカイ' }] }],
          readings: {},
        })),
      ),
    };

    const { container, render } = mountInteractive({
      state: makeState(linesA, 'main'),
      selectedLine: linesA[2],
      previewTokenizer: tokenizer,
      onApply,
    });
    await render();
    await click(container.querySelector('.lt-furigana-btn'));
    await flushMicrotasks();

    const dialog = getDialog();
    expect(dialog.textContent).toContain('第 3 句预览（仅统计本句）');
    expect(findButton(dialog, '切分并注音 · 主歌词 3 行')).not.toBeNull();
    await click(findButton(dialog, '第 3 句'));
    expect(dialog.textContent).toContain('第 3 句预览');
    await click(dialog.querySelector('.pp-advanced summary'));
    await click([...dialog.querySelectorAll('.pp-presets .radio-btn')].find((b) => b.textContent?.includes('紧凑演唱拍')) ?? null);
    expect(dialog.textContent).toContain('第 3 句预览');
    await click(findButton(dialog, '仅切分'));
    expect(onApply).not.toHaveBeenCalled();
    await click(findButton(dialog, '仅切分第 3 句'));
    expect(onApply.mock.calls[0]?.[0]).toMatchObject({
      scope: 'line', targetLineIds: ['a3'], plan: { action: 'split', snapshot: { lineId: 'a3' } },
    });

    await render({ state: makeState(linesB, 'sub', [{ id: 'sub', name: '和声', language: 'ja' }]), selectedLine: linesB[0] });
    await click(container.querySelector('.lt-furigana-btn'));
    await flushMicrotasks();
    const dialogB = getDialog();
    expect(dialogB.textContent).toContain('第 1 句预览（仅统计本句）');
    await click(findButton(dialogB, '切分并注音 · 和声 1 行'));
    expect(onApply.mock.calls[1]?.[0]).toMatchObject({
      scope: 'branch', targetLineIds: ['b1'], plan: { action: 'prepare', snapshot: { branchId: 'sub' } },
    });
  });

  it('纯汉字「今日」切换预设时复用分词结果，双层预览即时区分标准 2 拍与紧凑 1 拍，并可轻量切换三种预览操作', async () => {
    const line = makeLine('k1', '今日', { tokens: ['今', '日'] });
    const tokenizeMock = vi.fn(async (texts: readonly string[]) =>
      texts.map<RawLineFuriganaTokenization>(() => ({
        parts: [{ text: '今日', morphemes: [{ surface_form: '今日', reading: 'キョウ' }] }],
        readings: {},
      })),
    );
    const onApply = vi.fn();

    const { container, render } = mountInteractive({
      state: makeState([line]),
      selectedLine: line,
      previewTokenizer: { tokenizeLinesRaw: tokenizeMock },
      onApply,
    });
    await render();
    await click(container.querySelector('.lt-furigana-btn'));
    await flushMicrotasks();

    const dialog = getDialog();
    // 标准模式：1 个正文块「今日」+ 2 个注音拍「きょ」「う」
    expect(tokenizeMock).toHaveBeenCalledTimes(1);
    const stdBeats = [...dialog.querySelectorAll('.pp-ruby-beat')].map((el) => el.textContent);
    expect(stdBeats).toEqual(['きょ', 'う']);
    expect(dialog.textContent).toContain('正文 1 段 · 注音 2 拍');

    // 切换紧凑预设：不重新请求 Worker（仍为 1 次），注音拍变为 ['きょう']
    await click(dialog.querySelector('.pp-advanced summary'));
    const compactPreset = [...dialog.querySelectorAll<HTMLButtonElement>('.pp-presets .radio-btn')].find((b) =>
      b.textContent?.includes('紧凑演唱拍'),
    );
    await click(compactPreset ?? null);
    expect(tokenizeMock).toHaveBeenCalledTimes(1);
    const cmpBeats = [...dialog.querySelectorAll('.pp-ruby-beat')].map((el) => el.textContent);
    expect(cmpBeats).toEqual(['きょう']);
    expect(dialog.textContent).toContain('正文 1 段 · 注音 1 拍');

    // 切换预览模式到「仅切分」：不生成注音拍，也不触发任何写入
    const splitTab = [...dialog.querySelectorAll<HTMLButtonElement>('.pp-target button')].find(
      (b) => b.textContent?.trim() === '仅切分',
    );
    await click(splitTab ?? null);
    expect(dialog.querySelectorAll('.pp-ruby-beat')).toHaveLength(0);
    expect(onApply).not.toHaveBeenCalled();

    // 切换预览模式到「仅注音」：标出合并标记「合」
    const rubyTab = [...dialog.querySelectorAll<HTMLButtonElement>('.pp-target button')].find(
      (b) => b.textContent?.trim() === '仅注音',
    );
    await click(rubyTab ?? null);
    expect(dialog.querySelector('.pp-boundary-badge')?.textContent).toBe('合');
  });

  it('慢请求乱序返回时丢弃旧行结果，只展示最新选中行预览', async () => {
    const line1 = makeLine('l1', '今日');
    const line2 = makeLine('l2', '明日');
    const resolvers: Array<(value: RawLineFuriganaTokenization[]) => void> = [];
    const tokenizer: PreviewTokenizer = {
      tokenizeLinesRaw: vi.fn(
        () =>
          new Promise<RawLineFuriganaTokenization[]>((resolve) => {
            resolvers.push(resolve);
          }),
      ),
    };

    const state = makeState([line1, line2]);
    const { container, render } = mountInteractive({
      state,
      selectedLine: line1,
      previewTokenizer: tokenizer,
    });
    await render();
    await click(container.querySelector('.lt-furigana-btn'));
    expect(resolvers).toHaveLength(1);

    // 切到第 2 行，发起第 2 个请求
    await render({ state, selectedLine: line2 });
    expect(resolvers).toHaveLength(2);

    // 第 2 个请求先返回
    await act(async () => {
      resolvers[1]!([{ parts: [{ text: '明日', morphemes: [{ surface_form: '明日', reading: 'アシタ' }] }], readings: {} }]);
    });
    const dialog = getDialog();
    expect([...dialog.querySelectorAll('.pp-ruby-beat')].map((el) => el.textContent)).toEqual(['あ', 'し', 'た']);

    // 第 1 个慢请求迟到返回，必须被丢弃，不能覆盖第 2 行的「あした」
    await act(async () => {
      resolvers[0]!([{ parts: [{ text: '今日', morphemes: [{ surface_form: '今日', reading: 'キョウ' }] }], readings: {} }]);
    });
    expect([...dialog.querySelectorAll('.pp-ruby-beat')].map((el) => el.textContent)).toEqual(['あ', 'し', 'た']);
  });

  it('尚未收到匹配的分词时禁止提交，失败可重试，关闭后迟到的请求不写入也不复用', async () => {
    const line = makeLine('slow', '今日');
    const onApply = vi.fn();
    const raw = [{ parts: [{ text: '今日', morphemes: [{ surface_form: '今日', reading: 'キョウ' }] }], readings: {} }];
    let complete: (data: RawLineFuriganaTokenization[]) => void;
    const analyze = vi.fn<PreviewTokenizer['tokenizeLinesRaw']>()
      .mockImplementationOnce(() => new Promise((resolve) => { complete = resolve; }))
      .mockRejectedValueOnce(new Error('worker offline'))
      .mockResolvedValueOnce(raw);
    const { container, render } = mountInteractive({
      state: makeState([line]), selectedLine: line, onApply, previewTokenizer: { tokenizeLinesRaw: analyze },
    });
    await render();
    await click(container.querySelector('.lt-furigana-btn'));
    const primary = getDialog().querySelector<HTMLButtonElement>('.pp-footer button')!;
    expect(primary.disabled).toBe(true);
    await click(primary);
    await click(findButton(getDialog(), '关闭切分与注音'));
    await act(async () => { complete(raw); });
    expect(onApply).not.toHaveBeenCalled();
    await click(container.querySelector('.lt-furigana-btn'));
    expect(getDialog().textContent).toContain('分析失败');
    await click(findButton(getDialog(), '重新分析'));
    expect(getDialog().textContent).toContain('注音 2 拍');
    expect(analyze).toHaveBeenCalledTimes(3);
    expect(onApply).not.toHaveBeenCalled();
  });

  it('选中句消失或修订变化后不会扩大为整轨，更新预览后仍须明确指定范围', async () => {
    const line = makeLine('sel', '第一句');
    const other = makeLine('rest', '第二句');
    const onApply = vi.fn();
    const { container, render } = mountInteractive({
      state: makeState([line, other]), selectedLine: line, onApply, dictStatus: { installed: false, backend: 'none' },
    });
    await render();
    await click(container.querySelector('.lt-furigana-btn'));
    await click(findButton(getDialog(), '第 1 句'));
    await click(findButton(getDialog(), '仅切分'));
    await render({ state: { ...makeState([other]), linesRevision: revision('2') }, selectedLine: undefined });
    expect(findButton(getDialog(), '仅切分 · 主歌词 1 行')).toBeNull();
    await click(findButton(getDialog(), '更新预览'));
    expect(getDialog().querySelector<HTMLButtonElement>('.pp-footer button')?.disabled).toBe(true);
    expect(getDialog().textContent).toContain('请重新选择');
    await click(findButton(getDialog(), '主歌词 1 行'));
    expect(onApply).not.toHaveBeenCalled();
    await click(findButton(getDialog(), '仅切分 · 主歌词 1 行'));
    expect(onApply.mock.calls[0]?.[0]).toMatchObject({
      scope: 'branch', targetLineIds: ['rest'], plan: { action: 'split', snapshot: { lineId: 'rest', revision: '2' } },
    });
  });

  it('词典准备后返回原操作、本句和新的预览，只有再次明确点击才提交', async () => {
    const line = makeLine('d', '今日');
    const onApply = vi.fn();
    const { container, render } = mountInteractive({
      state: makeState([line]), selectedLine: line, onApply, dictStatus: { installed: false, backend: 'none' },
      previewTokenizer: { tokenizeLinesRaw: async () => [{
        parts: [{ text: '今日', morphemes: [{ surface_form: '今日', reading: 'キョウ' }] }], readings: {},
      }] },
    });
    await render();
    await click(container.querySelector('.lt-furigana-btn'));
    await click(findButton(getDialog(), '第 1 句'));
    await click(findButton(getDialog(), '仅注音'));
    expect(getDialog().textContent).toContain('歌词未改动');
    expect(getDialog().textContent).toContain('词典用于日语汉字注音');
    await click(findButton(getDialog(), '准备词典…'));
    expect(onApply.mock.calls[0]?.[0]).toMatchObject({ plan: { missingDictionaries: ['japanese'] } });
    await render({ dictStatus: { installed: true, backend: 'opfs' }, openRequest: 1 });
    expect(getDialog().textContent).toContain('注音 2 拍');
    expect(onApply).toHaveBeenCalledOnce();
    await click(findButton(getDialog(), '仅给第 1 句注音'));
    expect(onApply.mock.calls[1]?.[0]).toMatchObject({
      scope: 'line', targetLineIds: ['d'], plan: { action: 'furigana', missingDictionaries: [] },
    });
  });

  it('只读或仍在同步时允许查看预览，不允许提交或手动重切', async () => {
    const line = makeLine('locked', 'test');
    const state = makeState([line]);
    const onApply = vi.fn();
    const { container, render } = mountInteractive({
      state: { ...state, pendingCommands: 1 }, selectedLine: line, onApply,
    });
    await render();
    await click(container.querySelector('.lt-furigana-btn'));
    expect(getDialog().textContent).toContain('正在同步歌词');
    expect(getDialog().querySelector<HTMLButtonElement>('.pp-footer button')?.disabled).toBe(true);
    await render({ state: { ...state, summary: { ...state.summary, isReadOnly: true } } });
    expect(getDialog().textContent).toContain('只读工程');
    await click(getDialog().querySelector('.pp-advanced summary'));
    expect([...getDialog().querySelectorAll<HTMLButtonElement>('.pp-util-row button, .pp-footer button')].every((button) => button.disabled)).toBe(true);
    expect(onApply).not.toHaveBeenCalled();
  });

  it('无词典时标为估算并指明缺失词典；空来源禁用执行并展示示例预览；已计时行在仅切分预览中提示跳过', async () => {
    // 1. 无词典
    const kanjiLine = makeLine('l1', '世界');
    const { container, render } = mountInteractive({
      state: makeState([kanjiLine]),
      selectedLine: kanjiLine,
      dictStatus: { installed: false, backend: 'none' },
    });
    await render();
    await click(container.querySelector('.lt-furigana-btn'));
    await flushMicrotasks();
    let dialog = getDialog();
    expect(dialog.textContent).toContain('估算');
    expect(dialog.textContent).toContain('缺少日语词典 NAIST-jdic');

    // 2. 已计时行在「仅切分」预览下提示跳过
    const timedLine = makeLine('t1', '世界', { timed: true });
    await render({ state: makeState([timedLine]), selectedLine: timedLine, dictStatus: { installed: true, backend: 'opfs' } });
    const splitTab = [...dialog.querySelectorAll<HTMLButtonElement>('.pp-target button')].find(
      (b) => b.textContent?.trim() === '仅切分',
    );
    await click(splitTab ?? null);
    expect(dialog.textContent).toContain('仅切分跳过');

    // 3. 空来源：展示明确标识的示例预览，且禁用执行按钮
    await render({ state: makeState([]), selectedLine: undefined });
    dialog = getDialog();
    expect(dialog.textContent).toContain('示例预览（当前歌词轨为空）');
    await click(findButton(dialog, '更新预览'));
    expect(dialog.querySelector<HTMLButtonElement>('.pp-footer button')?.disabled).toBe(true);
  });

  it('语言标签与实际处理范围一致：Hello world 标英语，日英混合标日英混合，孤立汉字标待确认', async () => {
    const enLine = makeLine('en1', 'Hello world');
    const { container, render } = mountInteractive({
      state: makeState([enLine], 'main', [{ id: 'main', name: '主歌词', language: '' }]),
      selectedLine: enLine,
      dictStatus: { installed: false, backend: 'none' },
    });
    await render();
    await click(container.querySelector('.lt-furigana-btn'));
    await flushMicrotasks();
    let dialog = getDialog();
    expect(dialog.textContent).toContain('英语 · 自动');
    expect(dialog.textContent).not.toContain('缺少日语词典');

    const mixedLine = makeLine('mix1', '君の声 Beautiful Music');
    await render({
      state: makeState([mixedLine], 'main', [{ id: 'main', name: '主歌词', language: '' }]),
      selectedLine: mixedLine,
      dictStatus: { installed: false, backend: 'none' },
    });
    dialog = getDialog();
    expect(dialog.textContent).toContain('日英混合 · 自动');
    expect(dialog.textContent).toContain('缺少日语词典 NAIST-jdic');

    const ambigLine = makeLine('amb1', '世界');
    await render({
      state: makeState([ambigLine], 'main', [{ id: 'main', name: '主歌词', language: '' }]),
      selectedLine: ambigLine,
      dictStatus: { installed: false, backend: 'none' },
    });
    dialog = getDialog();
    expect(dialog.textContent).toContain('待确认 · 自动');
    expect(dialog.textContent).toContain('存在待确认汉字');
    expect(dialog.textContent).not.toContain('缺少日语词典');
  });

  it('从管理自定义读音可直接返回预览，未安装所需词典时不允许继续执行', async () => {
    const status = vi.spyOn(defaultJapaneseDictStore, 'getStatus').mockResolvedValue({ installed: false, backend: 'none' });
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    mounted = { root, container };
    const onClose = vi.fn();
    const onReturnToPreview = vi.fn();
    const props = { open: true, englishPrompt: false, onClose, onReturnToPreview };
    try {
      await act(async () => root.render(<DictionaryManagerDialog {...props} requiredDicts={['japanese']} />));
      expect(findButton(document, '返回预览')).toBeNull();
      expect(findButton(document, '暂不下载')).not.toBeNull();
      await act(async () => root.render(<DictionaryManagerDialog {...props} />));
      await click(findButton(document, '返回预览'));
      expect(onClose).toHaveBeenCalledOnce();
      expect(onReturnToPreview).toHaveBeenCalledOnce();
    } finally {
      status.mockRestore();
    }
  });

  it('打开词典管理弹窗时即使传入非记忆化状态回调也不触发无限重渲染循环', async () => {
    const getStatusSpy = vi
      .spyOn(defaultJapaneseDictStore, 'getStatus')
      .mockResolvedValue({ installed: true, backend: 'opfs', totalBytes: 1024 });

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    mounted = { root, container };

    let renderCount = 0;
    function Parent() {
      renderCount++;
      const [, setTick] = useState(0);
      return (
        <DictionaryManagerDialog
          open
          englishPrompt={false}
          onClose={() => {}}
          onStatusChange={() => setTick((t) => t + 1)}
          onEnglishStatusChange={() => setTick((t) => t + 1)}
        />
      );
    }

    await act(async () => {
      root.render(<Parent />);
    });
    await flushMicrotasks();
    await flushMicrotasks();

    expect(getStatusSpy).toHaveBeenCalledTimes(1);
    expect(renderCount).toBeLessThan(6);
    getStatusSpy.mockRestore();
  });

  it('以 englishPrompt=true 打开词典管理弹窗时仅执行一次轻量 hasEnglish 检查，不触发 getEnglish 全量解析', async () => {
    const getStatusSpy = vi
      .spyOn(defaultJapaneseDictStore, 'getStatus')
      .mockResolvedValue({ installed: false, backend: 'none' });
    const hasEnglishSpy = vi.spyOn(englishDict, 'hasEnglish').mockResolvedValue(true);
    const getEnglishSpy = vi.spyOn(englishDict, 'getEnglish');
    const onEnglishStatusChange = vi.fn();

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    mounted = { root, container };

    try {
      await act(async () => {
        root.render(
          <DictionaryManagerDialog
            open
            englishPrompt={true}
            onClose={() => {}}
            onEnglishStatusChange={onEnglishStatusChange}
          />,
        );
      });
      await flushMicrotasks();

      expect(hasEnglishSpy).toHaveBeenCalledTimes(1);
      expect(getEnglishSpy).not.toHaveBeenCalled();
      expect(onEnglishStatusChange).toHaveBeenCalledWith(true);
    } finally {
      getStatusSpy.mockRestore();
      hasEnglishSpy.mockRestore();
      getEnglishSpy.mockRestore();
    }
  });

  it('读音冲突直接对照保留值和建议，展开其余冲突无须悬停且不写入', async () => {
    const line = makeLine('conflicts', '光の星', { tokens: ['光', 'の', '星'] });
    line.ruby = [0, 2].map((i) => ({
      id: `r${i}`, baseTokenId: line.tokens[i]!.id, text: i ? 'せい' : 'こう',
      relativeScale: 0.5, gapPx: 0, alignment: 'center',
      segments: [...(i ? 'せい' : 'こう')].map((text, j) => ({
        id: `r${i}s${j}`, text, time: {}, timingStatus: 'missing',
      })),
    }));
    const onApply = vi.fn();
    const { container, render } = mountInteractive({
      state: makeState([line]), selectedLine: line, onApply,
      previewTokenizer: { tokenizeLinesRaw: async () => [{
        parts: [{ text: line.text, morphemes: [
          { surface_form: '光', reading: 'ヒカリ' }, { surface_form: 'の', reading: 'ノ' }, { surface_form: '星', reading: 'ホシ' },
        ] }], readings: {},
      }] },
    });
    await render();
    await click(container.querySelector('.lt-furigana-btn'));
    await click(findButton(getDialog(), '第 1 句'));
    await click(findButton(getDialog(), '仅注音'));
    const dialog = getDialog();
    expect(dialog.textContent).toContain('冲突保留 2 处');
    expect(dialog.querySelector('.pp-preview-conflicts')?.textContent).toContain('「光」保留「こ・う」，建议「ひ・か・り」');
    const rest = dialog.querySelector<HTMLDetailsElement>('.pp-preview-conflicts details')!;
    expect(rest.open).toBe(false);
    await click(rest.querySelector('summary'));
    expect(rest.open).toBe(true);
    expect(rest.textContent).toContain('「星」保留「せ・い」，建议「ほ・し」');
    expect(dialog.textContent).toContain('查看冲突');
    expect(onApply).not.toHaveBeenCalled();
  });

  it('预览界面展示待核对日语读音歧义，并支持点击含候选读音的词元查看备选来源与切分信息', async () => {
    const line = makeLine('cand-ui', '桜君が愛の光が');
    const tokenizer: PreviewTokenizer = {
      tokenizeLinesRaw: vi.fn(async () => [
        {
          parts: [
            {
              text: '桜君が愛の光が',
              morphemes: [
                { surface_form: '桜', reading: 'サクラ', pos: '名詞' },
                { surface_form: '君', reading: 'クン', pos: '名詞' },
                { surface_form: 'が', reading: 'ガ', pos: '助詞' },
                { surface_form: '愛', reading: 'アイ', pos: '名詞' },
                { surface_form: 'の', reading: 'ノ', pos: '助詞' },
                {
                  surface_form: '光',
                  reading: 'ヒカリ',
                  pos: '名詞',
                  candidates: ['ヒカリ', 'コウ'],
                  candidateInfos: [
                    { reading: 'ヒカリ', source: 'reanalysis' as const, note: '名词+助词重分析' },
                    { reading: 'コウ', source: 'whole-word-alt' as const, surface: '光が', note: '原词典整词「光が」' },
                  ],
                },
                { surface_form: 'が', reading: 'ガ', pos: '助詞' },
              ],
            },
          ],
          readings: {},
        },
      ]),
    };

    const { container, render } = mountInteractive({
      state: makeState([line]),
      selectedLine: line,
      previewTokenizer: tokenizer,
    });
    await render();
    await click(container.querySelector('.lt-furigana-btn'));
    await flushMicrotasks();

    const dialog = getDialog();
    // 1. 待核对读音摘要自动展示「君」的歧义（不把「光」误标为待核对）
    expect(dialog.textContent).toContain('待核对读音 1 处');
    expect(dialog.textContent).toContain('存在 1 处待核对日语读音歧义');
    expect(dialog.querySelector('.pp-preview-candidates')?.textContent).toContain('君');

    // 2. 点击「光」词元芯片，可轻量展开查看首选与备选来源（含原词典整词「光が」）
    const hikariBtn = [...dialog.querySelectorAll<HTMLButtonElement>('button.pp-chip.has-candidates')].find((b) =>
      b.textContent?.includes('光'),
    );
    expect(hikariBtn).toBeDefined();
    await click(hikariBtn!);
    const candBar = dialog.querySelector('.pp-preview-candidates');
    expect(candBar?.textContent).toContain('ひ・か・り');
    expect(candBar?.textContent).toContain('こ・う');
    expect(candBar?.textContent).toContain('光が');
  });

  it('受保护区间预览一致性：已挂载人工注音的 music 在开启英文音节切分且未装 CMUdict 时不提示缺少英文词典', async () => {
    const protectedMusic: EditorLine = {
      id: 'pm-ui',
      branchId: 'main',
      text: 'music',
      tokens: [{ id: 'pm-t0', lineId: 'pm-ui', text: 'music' }],
      ruby: [
        {
          id: 'r-pm-t0',
          baseTokenId: 'pm-t0',
          text: 'みゅーじっく',
          relativeScale: 0.5,
          gapPx: 0,
          alignment: 'center',
          segments: [{ id: 's0', text: 'みゅーじっく', time: {}, timingStatus: 'missing' }],
        },
      ],
    };

    const { container, render } = mountInteractive({
      state: makeState([protectedMusic], 'main', [{ id: 'main', name: '主歌词', language: 'en' }]),
      selectedLine: protectedMusic,
      dictStatus: { installed: false, backend: 'none' },
      initialPrefs: { ...DEFAULT_TIMING_PREFERENCES, englishSyllables: true },
    });
    await render();
    await click(container.querySelector('.lt-furigana-btn'));
    await flushMicrotasks();

    const dialog = getDialog();
    expect(dialog.textContent).not.toContain('缺少英文词典 CMUdict');
    expect(dialog.textContent).not.toContain('估算');
  });
});
