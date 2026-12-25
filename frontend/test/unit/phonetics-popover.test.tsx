// @vitest-environment happy-dom

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DictionaryManagerDialog } from '../../src/editor/lyrics/DictionaryManagerDialog';
import { PhoneticsPopover, type PreviewTokenizer } from '../../src/editor/lyrics/PhoneticsPopover';
import type { EditorLine } from '../../src/editor/model/lyrics';
import { defaultJapaneseDictStore, type DictCacheStatus } from '../../src/editor/phonetics/dict-store';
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
  onPrepare?: (scope: 'line' | 'branch') => void;
  onSplitOnly?: (scope: 'line' | 'branch') => void;
  onFuriganaOnly?: (scope: 'line' | 'branch') => void;
}) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  mounted = { root, container };

  let currentProps = { ...opts };

  function Harness(props: typeof opts) {
    const [prefs, setPrefs] = useState<TimingPreferences>(props.initialPrefs ?? DEFAULT_TIMING_PREFERENCES);
    const [languages, setLanguages] = useState<Record<string, Language>>({});
    return (
      <PhoneticsPopover
        session={stubSession}
        state={props.state}
        mode="timing"
        selectedLine={props.selectedLine}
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
        onPrepare={props.onPrepare ?? (() => {})}
        onSplitOnly={props.onSplitOnly ?? (() => {})}
        onFuriganaOnly={props.onFuriganaOnly ?? (() => {})}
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
        state={stubState}
        mode="timing"
        selectedLine={stubState.lines[0]}
        dictStatus={{ installed: true, backend: 'opfs' }}
        busy={false}
        prefs={DEFAULT_TIMING_PREFERENCES}
        languages={{}}
        onUpdatePrefs={() => {}}
        onLanguage={() => {}}
        onPrepare={() => {}}
        onSplitOnly={() => {}}
        onFuriganaOnly={() => {}}
        onResplitLine={() => {}}
        onResplitBranch={() => {}}
        onOpenDictManager={() => {}}
      />,
    );
    expect(html).toContain('切分与注音');
    expect(html).toContain('lt-dict-dot ready');
  });

  it('does not attach the narrow scrollable dropdown .popover class or any scrollbar CSS', () => {
    const tsx = readFileSync(resolve(import.meta.dirname, '../../src/editor/lyrics/PhoneticsPopover.tsx'), 'utf8');
    const css = readFileSync(resolve(import.meta.dirname, '../../src/editor/lyrics/phonetics-popover.css'), 'utf8');

    // Must not inherit controls.css .popover (max-width: 360px; overflow: auto)
    expect(tsx).toContain('<Popover className="pp-popover"');
    expect(tsx).not.toMatch(/className="(?:[^"]*\s)?popover(?:\s|")/);

    // Pure panel: never allow horizontal or vertical scrollbars
    expect(css).not.toMatch(/overflow(?:-[xy])?\s*:\s*(?:auto|scroll)\b/);
    expect(css).toMatch(/\.pp-popover\s*\{[^}]*overflow:\s*visible;/s);
    expect(css).toMatch(/\.pp-dialog\s*\{[^}]*overflow:\s*visible;/s);
  });

  it('removes filler copy and models scope and split/ruby actions as orthogonal M3 controls', () => {
    const tsx = readFileSync(resolve(import.meta.dirname, '../../src/editor/lyrics/PhoneticsPopover.tsx'), 'utf8');

    expect(tsx).not.toContain('一键切换常用规则');
    expect(tsx).not.toContain('自动保存');
    expect(tsx).not.toContain('pp-preview-note');

    expect(tsx).toContain('<Segmented<ActionScope>');
    expect(tsx).toContain('variant="outlined"');
    expect(tsx).toContain('仅切分');
    expect(tsx).toContain('仅注音');
    expect(tsx).toContain('切分并注音');
    expect(tsx).toContain('手动重切当前行…');
    expect(tsx).toContain('按规则重切整个来源…');
  });
});

describe('PhoneticsPopover 交互、范围默认、双层预览与乱序防抖', () => {
  it('默认选中整个来源，保留用户切换到当前行，切换来源时重置为整个来源', async () => {
    const linesA = [makeLine('a1', '今日'), makeLine('a2', '世界'), makeLine('a3', '音楽')];
    const linesB = [makeLine('b1', '明日', { branchId: 'sub' })];
    const onPrepare = vi.fn();
    const onSplitOnly = vi.fn();
    const onFuriganaOnly = vi.fn();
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
      onPrepare,
      onSplitOnly,
      onFuriganaOnly,
    });
    await render();
    await click(container.querySelector('.lt-furigana-btn'));
    await flushMicrotasks();

    const dialog = getDialog();
    // 即使已有选中行（第 3 行），默认范围仍是「整个来源」
    expect(dialog.textContent).toContain('预览第 3 行 · 执行范围为整个来源（3 行）');
    expect(findButton(dialog, '对整个来源（3 行）切分并注音')).not.toBeNull();
    expect(findButton(dialog, '对整个来源（3 行）仅切分')).not.toBeNull();
    expect(findButton(dialog, '对整个来源（3 行）仅注音')).not.toBeNull();

    // 用户手动切到「当前行」后，点击预设仍保持「当前行」
    const lineRadio = [...dialog.querySelectorAll<HTMLElement>('[role="radio"]')].find((el) =>
      el.textContent?.trim() === '当前行',
    );
    await click(lineRadio ?? null);
    expect(dialog.textContent).toContain('预览第 3 行 · 执行范围为当前行');

    const compactPreset = [...dialog.querySelectorAll<HTMLButtonElement>('.pp-preset-card')].find((b) =>
      b.textContent?.includes('紧凑演唱拍'),
    );
    await click(compactPreset ?? null);
    expect(dialog.textContent).toContain('预览第 3 行 · 执行范围为当前行');

    // 点击执行按钮：传递 'line'
    await click(findButton(dialog, '对当前行仅切分'));
    expect(onSplitOnly).toHaveBeenCalledWith('line');

    // 切换来源后重新打开：范围重置为「整个来源」
    await render({ state: makeState(linesB, 'sub'), selectedLine: linesB[0] });
    await click(container.querySelector('.lt-furigana-btn'));
    await flushMicrotasks();
    const dialogB = getDialog();
    expect(dialogB.textContent).toContain('预览第 1 行 · 执行范围为整个来源（1 行）');
    await click(findButton(dialogB, '对整个来源（1 行）切分并注音'));
    expect(onPrepare).toHaveBeenCalledWith('branch');
  });

  it('纯汉字「今日」切换预设时复用分词结果，双层预览即时区分标准 2 拍与紧凑 1 拍，并可轻量切换三种预览操作', async () => {
    const line = makeLine('k1', '今日', { tokens: ['今', '日'] });
    const tokenizeMock = vi.fn(async (texts: readonly string[]) =>
      texts.map<RawLineFuriganaTokenization>(() => ({
        parts: [{ text: '今日', morphemes: [{ surface_form: '今日', reading: 'キョウ' }] }],
        readings: {},
      })),
    );
    const onPrepare = vi.fn();

    const { container, render } = mountInteractive({
      state: makeState([line]),
      selectedLine: line,
      previewTokenizer: { tokenizeLinesRaw: tokenizeMock },
      onPrepare,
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
    const compactPreset = [...dialog.querySelectorAll<HTMLButtonElement>('.pp-preset-card')].find((b) =>
      b.textContent?.includes('紧凑演唱拍'),
    );
    await click(compactPreset ?? null);
    expect(tokenizeMock).toHaveBeenCalledTimes(1);
    const cmpBeats = [...dialog.querySelectorAll('.pp-ruby-beat')].map((el) => el.textContent);
    expect(cmpBeats).toEqual(['きょう']);
    expect(dialog.textContent).toContain('正文 1 段 · 注音 1 拍');

    // 切换预览模式到「仅切分」：不生成注音拍，也不触发任何写入
    const splitTab = [...dialog.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(
      (b) => b.textContent?.trim() === '仅切分',
    );
    await click(splitTab ?? null);
    expect(dialog.querySelectorAll('.pp-ruby-beat')).toHaveLength(0);
    expect(onPrepare).not.toHaveBeenCalled();

    // 切换预览模式到「仅注音」：标出合并标记「合」
    const rubyTab = [...dialog.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(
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
    const splitTab = [...dialog.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(
      (b) => b.textContent?.trim() === '仅切分',
    );
    await click(splitTab ?? null);
    expect(dialog.textContent).toContain('仅切分跳过');

    // 3. 空来源：展示明确标识的示例预览，且禁用执行按钮
    await render({ state: makeState([]), selectedLine: undefined });
    dialog = getDialog();
    expect(dialog.textContent).toContain('示例预览（当前来源为空）');
    const prepareBtn = findButton(dialog, '对整个来源（0 行）切分并注音');
    expect(prepareBtn?.disabled).toBe(true);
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
