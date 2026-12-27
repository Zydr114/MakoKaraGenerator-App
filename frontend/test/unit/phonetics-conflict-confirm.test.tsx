// @vitest-environment happy-dom

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EditorLine, Selection } from '../../src/editor/model/lyrics';
import { annotateDetailed } from '../../src/editor/phonetics/annotate';
import { parseCmu } from '../../src/editor/phonetics/english';
import type { FuriganaSpan } from '../../src/editor/phonetics/japanese-furigana';
import {
  executeConfirmedConflictOverwrite,
  executePhoneticsPipeline,
  validateLiveConflictContext,
  type FuriganaAnalyzerService,
  type PhoneticsPipelineDeps,
  type PhoneticsPreview,
} from '../../src/editor/phonetics/pipeline';
import { phoneticsPrefsFingerprint, planLinePhonetics, type PhoneticsAction, type PhoneticsScope } from '../../src/editor/phonetics/planner';
import { AnalysisRun, type Language } from '../../src/editor/phonetics/singing';
import { DEFAULT_TIMING_PREFERENCES, type TimingPreferences } from '../../src/editor/phonetics/timing-preferences';
import type { UserDictionaryEntry } from '../../src/editor/phonetics/user-dictionary';
import type { EditorSession } from '../../src/editor/session/editor-session';
import { confirmAction, DialogHost } from '../../src/editor/ui/dialogs';
import { micros, revision, type ProjectEditCommand, type Revision } from '../../src/protocol';

function makeLine(
  id: string,
  tokens: string[],
  options?: {
    branchId?: string;
    timed?: boolean;
    ruby?: Array<{ tokenIndex: number; segments: string[]; timed?: boolean }>;
  },
): EditorLine {
  const branchId = options?.branchId ?? 'main';
  const builtTokens = tokens.map((text, i) => ({
    id: `${id}-t${i}`,
    lineId: id,
    text,
    ...(options?.timed ? { startUs: i * 1000, endUs: (i + 1) * 1000 } : {}),
  }));
  const ruby = (options?.ruby ?? []).map((r) => {
    const tok = builtTokens[r.tokenIndex]!;
    return {
      id: `r-${tok.id}`,
      baseTokenId: tok.id,
      text: r.segments.join(''),
      relativeScale: 0.5,
      gapPx: 0,
      alignment: 'center' as const,
      segments: r.segments.map((text, si) => ({
        id: `${tok.id}-s${si}`,
        text,
        time: r.timed ? { startUs: micros(String(si * 200)), endUs: micros(String((si + 1) * 200)) } : {},
        timingStatus: r.timed ? ('edited' as const) : ('missing' as const),
      })),
    };
  });
  return {
    id,
    branchId,
    text: tokens.join(''),
    tokens: builtTokens,
    ruby,
  };
}

class FakeEditorSession {
  readonly projectSessionId = 'phonetics-test';
  private revNum = 1;
  private tokenSeq = 1;
  readonly appliedBatches: ProjectEditCommand[][] = [];
  readonly state: {
    summary: { isReadOnly: boolean };
    branchId: string;
    branches: Array<{ id: string; name: string; language: string }>;
    lines: EditorLine[];
    linesByBranch: Record<string, EditorLine[]>;
    linesRevision: Revision;
    selection: Selection | undefined;
  };

  constructor(
    branches: Record<string, { language?: string; lines: EditorLine[] }>,
    initialBranchId: string,
    selection?: Selection,
  ) {
    const linesByBranch: Record<string, EditorLine[]> = {};
    const branchList: Array<{ id: string; name: string; language: string }> = [];
    for (const [id, info] of Object.entries(branches)) {
      linesByBranch[id] = info.lines.map((l) => structuredClone(l));
      branchList.push({ id, name: id, language: info.language ?? 'ja' });
    }
    this.state = {
      summary: { isReadOnly: false },
      branchId: initialBranchId,
      branches: branchList,
      lines: linesByBranch[initialBranchId] ?? [],
      linesByBranch,
      linesRevision: revision(String(this.revNum)),
      selection,
    };
  }

  get latestRevision(): Revision {
    return revision(String(this.revNum));
  }

  linesOf(branchId: string): EditorLine[] {
    return this.state.linesByBranch[branchId] ?? [];
  }

  select(selection: Selection | undefined) {
    this.state.selection = selection;
  }

  switchBranch(branchId: string) {
    this.state.branchId = branchId;
    this.state.lines = this.state.linesByBranch[branchId] ?? [];
    this.state.selection = undefined;
  }

  mutateLineText(branchId: string, lineId: string, nextText: string) {
    const list = this.state.linesByBranch[branchId]!;
    const idx = list.findIndex((l) => l.id === lineId);
    list[idx] = makeLine(lineId, [nextText], { branchId });
    this.revNum++;
    this.state.linesRevision = this.latestRevision;
  }

  async refresh() {
    this.state.lines = this.state.linesByBranch[this.state.branchId] ?? [];
    this.state.linesRevision = this.latestRevision;
  }

  async applyEdits(
    edits: ProjectEditCommand[],
    options?: { guard?: (rev: Revision) => boolean; onReceipt?: (res: { previousRevision: Revision; projectRevision: Revision }) => void },
  ) {
    let applied = 0;
    const appliedThisCall: ProjectEditCommand[] = [];
    for (const edit of edits) {
      const prevRev = this.latestRevision;
      if (options?.guard && !options.guard(prevRev)) break;
      if (edit.type !== 'lyrics.resplitLine' && edit.type !== 'lyrics.setRubySegments') continue;
      const list = this.state.linesByBranch[edit.target.branchId];
      if (!list) break;
      const idx = list.findIndex((l) => l.id === edit.target.lineId);
      if (idx < 0) break;
      const cur = list[idx]!;
      if (edit.type === 'lyrics.resplitLine') {
        const nextTokens = edit.segments.map((text) => ({
          id: `${cur.id}-n${this.tokenSeq++}`,
          lineId: cur.id,
          text,
        }));
        list[idx] = { ...cur, tokens: nextTokens, ruby: [] };
      } else {
        const nextRuby = cur.ruby.filter((r) => r.baseTokenId !== edit.target.tokenId);
        nextRuby.push({
          id: `r-${edit.target.tokenId}`,
          baseTokenId: edit.target.tokenId,
          text: edit.segments.join(''),
          relativeScale: 0.5,
          gapPx: 0,
          alignment: 'center',
          segments: edit.segments.map((text, si) => ({
            id: `${edit.target.tokenId}-s${si}`,
            text,
            time: {},
            timingStatus: 'missing',
          })),
        });
        list[idx] = { ...cur, ruby: nextRuby };
      }
      this.revNum++;
      const nextRev = this.latestRevision;
      this.state.linesRevision = nextRev;
      this.state.lines = this.state.linesByBranch[this.state.branchId] ?? [];
      options?.onReceipt?.({ previousRevision: prevRev, projectRevision: nextRev });
      applied++;
      appliedThisCall.push(edit);
    }
    if (appliedThisCall.length) this.appliedBatches.push(appliedThisCall);
    return { applied };
  }
}

function makeFakeFuriganaService(
  byText: Record<string, FuriganaSpan[]>,
): FuriganaAnalyzerService {
  return {
    async analyzeLinesDetailed(lines) {
      return lines.map((text) => {
        const spans = byText[text] ?? [{ surface: text, isKanji: false, source: 'none' as const }];
        return {
          spans,
          morphemeSurfaces: spans.map((s) => s.surface),
        };
      });
    },
  };
}

function rubySummary(line: EditorLine): Array<[string, string | undefined]> {
  return line.tokens.map((t) => [
    t.text,
    line.ruby.find((r) => r.baseTokenId === t.id)?.segments.map((s) => s.text).join('・'),
  ]);
}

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

describe('冲突确认目标绑定与快照校验（P1）', () => {
  it('真实交互：对第 3 行注音后切换选中第 5 行再点击「替换冲突读音」，仅替换第 3 行，绝不波及第 5 行，且重复确认自动失效', async () => {
    const l1 = makeLine('l1', ['あ']);
    const l2 = makeLine('l2', ['い']);
    // 第 3 行：包含非冲突汉字「今」「日」（首次会重切并写入）+ 冲突汉字「君[く・ん]」
    const l3 = makeLine('l3', ['今', '日', '君'], {
      ruby: [{ tokenIndex: 2, segments: ['く', 'ん'] }],
    });
    const l4 = makeLine('l4', ['う']);
    // 第 5 行：同样存在「君[く・ん]」冲突，必须绝不被误改
    const l5 = makeLine('l5', ['君'], {
      ruby: [{ tokenIndex: 0, segments: ['く', 'ん'] }],
    });

    const fakeSession = new FakeEditorSession(
      { main: { language: 'ja', lines: [l1, l2, l3, l4, l5] } },
      'main',
      { lineId: 'l3' },
    );

    const furiganaService = makeFakeFuriganaService({
      '今日君': [
        { surface: '今日', rubySegments: ['きょ', 'う'], isKanji: true, source: 'kuromoji' },
        { surface: '君', rubySegments: ['き', 'み'], isKanji: true, source: 'kuromoji' },
      ],
      '君': [{ surface: '君', rubySegments: ['き', 'み'], isKanji: true, source: 'kuromoji' }],
    });

    let prefs: TimingPreferences = { ...DEFAULT_TIMING_PREFERENCES };
    let languages: Record<string, Language> = {};
    let userDict: UserDictionaryEntry[] = [];

    const deps: PhoneticsPipelineDeps = {
      session: fakeSession as unknown as EditorSession,
      getPrefs: () => prefs,
      getLanguages: () => languages,
      loadUserDictionary: () => userDict,
      getJapaneseDictStatus: async () => ({ installed: true, backend: 'opfs' }),
      getEnglishDict: async () => undefined,
      furiganaService,
    };

    // 1. 对第 3 行执行「切分并注音」：写入非冲突的「今日[きょ・う]」，保留冲突「君[く・ん]」
    const first = await executePhoneticsPipeline('prepare', 'line', deps);
    expect(first.status).toBe('completed');
    if (first.status !== 'completed') throw new Error('expected completed');
    expect(first.conflictContext).toBeDefined();
    const ctx = first.conflictContext!;
    expect(ctx.targetLineIds).toEqual(['l3']);
    // 首次已写入非冲突部分，修订号和词元 ID 已更新，快照捕获的必须是首次执行后的有效状态
    expect(ctx.revision).toBe(fakeSession.latestRevision);
    expect(rubySummary(fakeSession.linesOf('main')[2]!)).toEqual([
      ['今日', 'きょ・う'],
      ['君', 'く・ん'],
    ]);

    // 2. 用户切换选中第 5 行
    fakeSession.select({ lineId: 'l5' });

    // 3. 挂载真实 DialogHost，模拟点击提示条「查看冲突」→ 弹窗确认「替换冲突读音」
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    mounted = { root, container };
    await act(async () => {
      root.render(<DialogHost />);
    });

    const preCheck = validateLiveConflictContext(ctx, {
      session: fakeSession as unknown as EditorSession,
      prefs,
      languages,
      userDictionary: userDict,
      dictAvailability: { japanese: true, english: false },
    });
    expect(preCheck.ok).toBe(true);

    let confirmPromise!: Promise<boolean>;
    await act(async () => {
      confirmPromise = confirmAction({
        headline: `发现 ${ctx.confirmedConflicts.length} 处已有不同读音`,
        description: '确认替换',
        confirmText: '替换冲突读音',
      });
    });

    const confirmBtn = [...document.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === '替换冲突读音',
    );
    expect(confirmBtn).toBeDefined();
    await act(async () => {
      confirmBtn!.click();
    });
    expect(await confirmPromise).toBe(true);

    const second = await executeConfirmedConflictOverwrite(ctx, deps);
    expect(second.status).toBe('completed');

    // 验证：第 3 行的「君」被替换为「き・み」，且第 5 行完全未被触碰！
    expect(rubySummary(fakeSession.linesOf('main')[2]!)).toEqual([
      ['今日', 'きょ・う'],
      ['君', 'き・み'],
    ]);
    expect(rubySummary(fakeSession.linesOf('main')[4]!)).toEqual([['君', 'く・ん']]);

    // 4. 重复使用同一份 conflictContext 确认：因修订号和已有读音均已变化，必须中止且零写入
    const writesBefore = fakeSession.appliedBatches.length;
    const replay = await executeConfirmedConflictOverwrite(ctx, deps);
    expect(replay.status).toBe('stale');
    expect(fakeSession.appliedBatches.length).toBe(writesBefore);
  });

  async function conflictSetup(english?: ReturnType<typeof parseCmu>) {
    const l1 = makeLine('l1', ['君'], { ruby: [{ tokenIndex: 0, segments: ['く', 'ん'] }] });
    const l2 = makeLine('b2-l1', ['君'], { branchId: 'sub', ruby: [{ tokenIndex: 0, segments: ['く', 'ん'] }] });
    const fakeSession = new FakeEditorSession(
      {
        main: { language: 'ja', lines: [l1] },
        sub: { language: 'ja', lines: [l2] },
      },
      'main',
      { lineId: 'l1' },
    );
    let prefs: TimingPreferences = { ...DEFAULT_TIMING_PREFERENCES };
    let languages: Record<string, Language> = {};
    let userDict: UserDictionaryEntry[] = [];
    let jaInstalled = true;
    const deps: PhoneticsPipelineDeps = {
      session: fakeSession as unknown as EditorSession,
      getPrefs: () => prefs,
      getLanguages: () => languages,
      loadUserDictionary: () => userDict,
      getJapaneseDictStatus: async () => ({ installed: jaInstalled, backend: jaInstalled ? 'opfs' : 'none' }),
      getEnglishDict: async () => english,
      furiganaService: makeFakeFuriganaService({
        '君': [{ surface: '君', rubySegments: ['き', 'み'], isKanji: true, source: 'kuromoji' }],
      }),
    };
    const first = await executePhoneticsPipeline('furigana', 'branch', deps);
    if (first.status !== 'completed' || !first.conflictContext) throw new Error('expected conflictContext');
    return {
      fakeSession,
      deps,
      ctx: first.conflictContext,
      setPrefs: (p: TimingPreferences) => { prefs = p; },
      setLanguages: (l: Record<string, Language>) => { languages = l; },
      setUserDict: (d: UserDictionaryEntry[]) => { userDict = d; },
      setJaInstalled: (v: boolean) => { jaInstalled = v; },
    };
  }

  it.each(['session', 'readonly', 'unmount', 'dictionary', 'version', 'english', 'incomplete', 'queued'] as const)(
    '确认冲突时 %s 变化，不能替换已经保留的读音',
    async (change) => {
      const english = change === 'english' ? parseCmu('BLUE  B L UW1') : undefined;
      const { fakeSession, deps, ctx, setJaInstalled, setLanguages } = await conflictSetup(english);
      if (change === 'session') Object.assign(fakeSession, { projectSessionId: 'another' });
      if (change === 'readonly') fakeSession.state.summary.isReadOnly = true;
      if (change === 'version') deps.getJapaneseDictStatus = async () => ({ installed: true, backend: 'opfs', version: 'new' });
      const analyze = deps.furiganaService.analyzeLinesDetailed;
      vi.spyOn(deps.furiganaService, 'analyzeLinesDetailed').mockImplementation(async (...args) => {
        const result = await analyze(...args);
        if (change === 'unmount') deps.isActive = () => false;
        if (change === 'dictionary') setJaInstalled(false);
        if (change === 'english') deps.getEnglishDict = async () => undefined;
        if (change === 'incomplete') return [];
        return result;
      });
      if (change === 'queued') {
        const apply = fakeSession.applyEdits.bind(fakeSession);
        vi.spyOn(fakeSession, 'applyEdits').mockImplementation((edits, options) => {
          setLanguages({ project: 'zh' });
          return apply(edits, options);
        });
      }
      const result = await executeConfirmedConflictOverwrite(ctx, deps);
      expect(result.status).toBe('stale');
      expect(fakeSession.appliedBatches).toHaveLength(0);
      expect(rubySummary(fakeSession.state.lines[0]!)).toEqual([['君', 'く・ん']]);
    },
  );

  it('目标或任意分析输入变化（切来源、改歌词、改偏好、改词典、改语言覆盖、卸载词典）时中止替换且零写入', async () => {
    // 1. 切换来源
    {
      const s = await conflictSetup();
      s.fakeSession.switchBranch('sub');
      const res = await executeConfirmedConflictOverwrite(s.ctx, s.deps);
      expect(res.status).toBe('stale');
      expect(s.fakeSession.appliedBatches).toHaveLength(0);
      expect(rubySummary(s.fakeSession.linesOf('sub')[0]!)).toEqual([['君', 'く・ん']]);
    }

    // 2. 编辑歌词（修订号变化）
    {
      const s = await conflictSetup();
      s.fakeSession.mutateLineText('main', 'l1', '君の声');
      const res = await executeConfirmedConflictOverwrite(s.ctx, s.deps);
      expect(res.status).toBe('stale');
      expect(s.fakeSession.appliedBatches).toHaveLength(0);
    }

    // 3. 修改分拍偏好
    {
      const s = await conflictSetup();
      s.setPrefs({ ...DEFAULT_TIMING_PREFERENCES, groupKana: false });
      const res = await executeConfirmedConflictOverwrite(s.ctx, s.deps);
      expect(res.status).toBe('stale');
      expect(s.fakeSession.appliedBatches).toHaveLength(0);
    }

    // 4. 修改用户自定义词典
    {
      const s = await conflictSetup();
      s.setUserDict([{ surface: '君', segments: ['き', 'み'] }]);
      const res = await executeConfirmedConflictOverwrite(s.ctx, s.deps);
      expect(res.status).toBe('stale');
      expect(s.fakeSession.appliedBatches).toHaveLength(0);
    }

    // 5. 修改语言识别覆盖
    {
      const s = await conflictSetup();
      s.setLanguages({ 'line:main:l1': 'zh' });
      const res = await executeConfirmedConflictOverwrite(s.ctx, s.deps);
      expect(res.status).toBe('stale');
      expect(s.fakeSession.appliedBatches).toHaveLength(0);
    }

    // 6. 词典状态变化
    {
      const s = await conflictSetup();
      s.setJaInstalled(false);
      const res = await executeConfirmedConflictOverwrite(s.ctx, s.deps);
      expect(res.status).toBe('stale');
      expect(s.fakeSession.appliedBatches).toHaveLength(0);
    }
  });

  it('仅覆盖用户实际确认的冲突子集，并始终保护已计时注音与支持 boundary-loss 冲突确认', async () => {
    // 场景 A：两个未计时冲突 + 一个已计时冲突；若只确认其中一个未计时冲突，其余全部保持原状
    const l1 = makeLine('l1', ['今日', '君', '世界'], {
      ruby: [
        { tokenIndex: 0, segments: ['こ', 'ん', 'に', 'ち'] },
        { tokenIndex: 1, segments: ['く', 'ん'] },
        { tokenIndex: 2, segments: ['せ', 'か', 'い'], timed: true },
      ],
    });
    const fakeSession = new FakeEditorSession(
      { main: { language: 'ja', lines: [l1] } },
      'main',
      { lineId: 'l1' },
    );
    const deps: PhoneticsPipelineDeps = {
      session: fakeSession as unknown as EditorSession,
      getPrefs: () => DEFAULT_TIMING_PREFERENCES,
      getLanguages: () => ({}),
      loadUserDictionary: () => [],
      getJapaneseDictStatus: async () => ({ installed: true, backend: 'opfs' }),
      getEnglishDict: async () => undefined,
      furiganaService: makeFakeFuriganaService({
        '今日君世界': [
          { surface: '今日', rubySegments: ['きょ', 'う'], isKanji: true, source: 'kuromoji' },
          { surface: '君', rubySegments: ['き', 'み'], isKanji: true, source: 'kuromoji' },
          { surface: '世界', rubySegments: ['わ', 'ー', 'る', 'ど'], isKanji: true, source: 'kuromoji' },
        ],
      }),
    };
    const first = await executePhoneticsPipeline('furigana', 'line', deps);
    if (first.status !== 'completed' || !first.conflictContext) throw new Error('expected conflictContext');
    // 已计时冲突不应出现在可替换列表中
    expect(first.conflictContext.confirmedConflicts.map((c) => c.surface)).toEqual(['今日', '君']);

    // 只确认「君」这一条冲突
    const subsetCtx = {
      ...first.conflictContext,
      confirmedConflicts: first.conflictContext.confirmedConflicts.filter((c) => c.surface === '君'),
    };
    const res = await executeConfirmedConflictOverwrite(subsetCtx, deps);
    expect(res.status).toBe('completed');
    expect(rubySummary(fakeSession.linesOf('main')[0]!)).toEqual([
      ['今日', 'こ・ん・に・ち'], // 未确认冲突保持原状
      ['君', 'き・み'], // 已确认冲突被替换
      ['世界', 'せ・か・い'], // 已计时注音始终受保护
    ]);

    // 场景 B：boundary-loss 冲突（原单 token「今君」挂「い・ま・く・ん」，建议拆成「今[い・ま]」「君[き・み]」）
    const blLine = makeLine('bl', ['今君'], {
      ruby: [{ tokenIndex: 0, segments: ['い', 'ま', 'く', 'ん'] }],
    });
    const blSession = new FakeEditorSession({ main: { language: 'ja', lines: [blLine] } }, 'main', { lineId: 'bl' });
    const blDeps: PhoneticsPipelineDeps = {
      ...deps,
      session: blSession as unknown as EditorSession,
      furiganaService: makeFakeFuriganaService({
        '今君': [
          { surface: '今', rubySegments: ['い', 'ま'], isKanji: true, source: 'kuromoji' },
          { surface: '君', rubySegments: ['き', 'み'], isKanji: true, source: 'kuromoji' },
        ],
      }),
    };
    const blFirst = await executePhoneticsPipeline('prepare', 'line', blDeps);
    if (blFirst.status !== 'completed' || !blFirst.conflictContext) throw new Error('expected boundary-loss conflict');
    expect(blFirst.conflictContext.confirmedConflicts).toHaveLength(1);
    expect(blFirst.conflictContext.confirmedConflicts[0]).toMatchObject({
      surface: '今君',
      reason: 'boundary-loss',
      existing: ['い', 'ま', 'く', 'ん'],
      proposed: ['い', 'ま', 'き', 'み'],
    });
    const blSecond = await executeConfirmedConflictOverwrite(blFirst.conflictContext, blDeps);
    expect(blSecond.status).toBe('completed');
    expect(rubySummary(blSession.linesOf('main')[0]!)).toEqual([
      ['今', 'い・ま'],
      ['君', 'き・み'],
    ]);
  });

  it('annotateDetailed 真实执行 snapshotMatchesLine 校验：预计算方案快照过期时立即抛错且不写入', async () => {
    const line = makeLine('l1', ['今日']);
    const fakeSession = new FakeEditorSession({ main: { language: 'ja', lines: [line] } }, 'main', { lineId: 'l1' });
    const stalePlan = planLinePhonetics({
      line,
      lineIndex: 0,
      action: 'furigana',
      prefs: DEFAULT_TIMING_PREFERENCES,
      overrides: [],
      userDictionary: [],
      dictAvailability: { japanese: true, english: false },
      furiganaSpans: [{ surface: '今日', rubySegments: ['きょ', 'う'], isKanji: true, source: 'kuromoji' }],
      revision: revision('999'), // 陈旧修订号
    });
    const applySpy = vi.spyOn(fakeSession, 'applyEdits');
    const run = new AnalysisRun(fakeSession as unknown as EditorSession, 'branch');
    await expect(
      annotateDetailed(run, [[{ surface: '今日', rubySegments: ['きょ', 'う'], isKanji: true, source: 'kuromoji' }]], {
        linePlans: new Map([['l1', stalePlan]]),
      }),
    ).rejects.toThrow(/已变化/);
    expect(applySpy).not.toHaveBeenCalled();
  });

  it('日英混合全链路：确认替换日语冲突读音时保留英文人工切点 ton / ight，且重复执行幂等、批量统计完整', async () => {
    const cmu = parseCmu([
      'tonight T AH0 N AY1 T',
      'music M Y UW1 Z IH0 K',
    ].join('\n'));
    const l1 = makeLine('mix1', ['君', 'の', '声', ' ', 'ton', 'ight'], {
      ruby: [{ tokenIndex: 0, segments: ['く', 'ん'] }],
    });
    const l2 = makeLine('mix2', ['声', ' ', 'music']);
    const fakeSession = new FakeEditorSession(
      { main: { language: 'ja', lines: [l1, l2] } },
      'main',
      { lineId: 'mix1' },
    );
    const prefs: TimingPreferences = { ...DEFAULT_TIMING_PREFERENCES, englishSyllables: true };
    const deps: PhoneticsPipelineDeps = {
      session: fakeSession as unknown as EditorSession,
      getPrefs: () => prefs,
      getLanguages: () => ({}),
      loadUserDictionary: () => [],
      getJapaneseDictStatus: async () => ({ installed: true, backend: 'opfs' }),
      getEnglishDict: async () => cmu,
      furiganaService: makeFakeFuriganaService({
        '君の声 tonight': [
          { surface: '君', rubySegments: ['き', 'み'], isKanji: true, source: 'kuromoji' },
          { surface: 'の', isKanji: false, source: 'none' },
          { surface: '声', rubySegments: ['こ', 'え'], isKanji: true, source: 'kuromoji' },
          { surface: ' tonight', isKanji: false, source: 'none' },
        ],
        '声 music': [
          { surface: '声', rubySegments: ['こ', 'え'], isKanji: true, source: 'kuromoji' },
          { surface: ' music', isKanji: false, source: 'none' },
        ],
      }),
    };

    // 首次整个来源执行「切分并注音」
    const first = await executePhoneticsPipeline('prepare', 'branch', deps);
    expect(first.status).toBe('completed');
    if (first.status !== 'completed' || !first.conflictContext) throw new Error('expected conflictContext');
    expect(first.report.englishStats).toEqual({ splitWords: 1, preservedWords: 0, pendingWords: 1 });
    expect(first.report.englishConflicts).toHaveLength(1);
    expect(first.report.summary).toContain('英文切分 1');
    expect(rubySummary(fakeSession.linesOf('main')[0]!)).toEqual([
      ['君', 'く・ん'],
      ['の', undefined],
      ['声', 'こ・え'],
      [' ', undefined],
      ['ton', undefined],
      ['ight', undefined],
    ]);
    expect(rubySummary(fakeSession.linesOf('main')[1]!)).toEqual([
      ['声', 'こ・え'],
      [' ', undefined],
      ['mu', undefined],
      ['sic', undefined],
    ]);

    // 确认替换日语读音冲突：君 变为 き・み，但英文人工切点 ton / ight 绝不被改成 to / night
    const confirmed = await executeConfirmedConflictOverwrite(first.conflictContext, deps);
    expect(confirmed.status).toBe('completed');
    expect(rubySummary(fakeSession.linesOf('main')[0]!)).toEqual([
      ['君', 'き・み'],
      ['の', undefined],
      ['声', 'こ・え'],
      [' ', undefined],
      ['ton', undefined],
      ['ight', undefined],
    ]);

    // 重复执行幂等性：再次执行「切分并注音」产生 0 写入，ton / ight 仍被保留
    const writesBefore = fakeSession.appliedBatches.length;
    const second = await executePhoneticsPipeline('prepare', 'branch', deps);
    expect(second.status).toBe('completed');
    expect(fakeSession.appliedBatches.length).toBe(writesBefore);
    expect(rubySummary(fakeSession.linesOf('main')[0]!)).toEqual([
      ['君', 'き・み'],
      ['の', undefined],
      ['声', 'こ・え'],
      [' ', undefined],
      ['ton', undefined],
      ['ight', undefined],
    ]);
  });

  it('受保护区间与用户词典全覆盖在真实执行管线中不触发多余词典下载提示', async () => {
    const enPrefs: TimingPreferences = { ...DEFAULT_TIMING_PREFERENCES, englishSyllables: true };

    // 1. 已挂人工注音的 music（未装 CMUdict）：不应返回 missing-dicts
    const musicLine = makeLine('m1', ['music'], {
      ruby: [{ tokenIndex: 0, segments: ['みゅ', 'ー', 'じ', 'っ', 'く'] }],
    });
    const session1 = new FakeEditorSession({ main: { language: 'en', lines: [musicLine] } }, 'main', { lineId: 'm1' });
    const res1 = await executePhoneticsPipeline('prepare', 'line', {
      session: session1 as unknown as EditorSession,
      getPrefs: () => enPrefs,
      getLanguages: () => ({}),
      loadUserDictionary: () => [],
      getJapaneseDictStatus: async () => ({ installed: false, backend: 'none' }),
      getEnglishDict: async () => undefined,
      furiganaService: makeFakeFuriganaService({}),
    });
    expect(res1.status).toBe('prepare-no-ja-dict');
    expect(session1.appliedBatches).toHaveLength(0);

    // 2. 用户词典已完全覆盖的「本気で」（未装 NAIST-jdic）：无需下载词典即可完成注音落盘
    const userLine = makeLine('u1', ['本', '気', 'で']);
    const session2 = new FakeEditorSession({ main: { language: 'ja', lines: [userLine] } }, 'main', { lineId: 'u1' });
    const furiganaSpy = vi.fn(async () => []);
    const res2 = await executePhoneticsPipeline('furigana', 'line', {
      session: session2 as unknown as EditorSession,
      getPrefs: () => DEFAULT_TIMING_PREFERENCES,
      getLanguages: () => ({}),
      loadUserDictionary: () => [{ surface: '本気', segments: ['ま', 'じ'] }],
      getJapaneseDictStatus: async () => ({ installed: false, backend: 'none' }),
      getEnglishDict: async () => undefined,
      furiganaService: { analyzeLinesDetailed: furiganaSpy },
    });
    expect(res2.status).toBe('completed');
    expect(furiganaSpy).not.toHaveBeenCalled();
    expect(rubySummary(session2.linesOf('main')[0]!)).toEqual([
      ['本気', 'ま・じ'],
      ['で', undefined],
    ]);
  });
});


describe('预览计划绑定及批量提交', () => {
  function setup(action: PhoneticsAction = 'furigana', scope: PhoneticsScope = 'line') {
    const line = makeLine('preview', action === 'split' ? ['今日'] : ['今', '日']);
    const other = makeLine('other', ['海']);
    const timed = makeLine('timed', ['大海'], { timed: true });
    const session = new FakeEditorSession({ main: { lines: [line, other, timed] } }, 'main', { lineId: line.id });
    const prefs = DEFAULT_TIMING_PREFERENCES;
    const analyze = vi.fn(makeFakeFuriganaService({
      '海': [{ surface: '海', rubySegments: ['う', 'み'], isKanji: true, source: 'kuromoji' }],
    }).analyzeLinesDetailed);
    const deps: PhoneticsPipelineDeps = {
      session: session as unknown as EditorSession,
      getPrefs: () => prefs,
      getLanguages: () => ({}),
      loadUserDictionary: () => [],
      getJapaneseDictStatus: async () => ({ installed: true, backend: 'opfs' }),
      getEnglishDict: async () => undefined,
      furiganaService: { analyzeLinesDetailed: analyze },
    };
    const spans: FuriganaSpan[] = action === 'split' ? [] : [
      { surface: '今日', rubySegments: ['きょ', 'う'], isKanji: true, source: 'kuromoji' },
    ];
    const preview: PhoneticsPreview = {
      projectSessionId: session.projectSessionId,
      scope,
      selectedLineId: line.id,
      targetLineIds: scope === 'line' ? [line.id] : [line.id, other.id, timed.id],
      branchLanguage: 'ja',
      prefsFingerprint: phoneticsPrefsFingerprint(prefs),
      languages: {},
      userDictVersion: '',
      japanese: { installed: true, backend: 'opfs' },
      englishDict: undefined,
      plan: planLinePhonetics({
        line, lineIndex: 0, action, prefs, overrides: [], userDictionary: [],
        branchLanguage: 'ja', dictAvailability: { japanese: true, english: false },
        furiganaSpans: spans, revision: session.latestRevision,
      }),
      spans,
    };
    return { session, deps, preview, analyze };
  }

  it.each(['prepare', 'furigana'] as const)('单句 %s 原样复用前台计划，重切后补注不重复分析', async (action) => {
    const { session, deps, preview, analyze } = setup(action);
    const result = await executePhoneticsPipeline(action, 'line', deps, preview);
    expect(result.status).toBe('completed');
    expect(analyze).not.toHaveBeenCalled();
    expect(rubySummary(session.state.lines[0]!)).toEqual([['今日', 'きょ・う']]);
    expect(session.appliedBatches.flat().map((edit) => edit.type)).toEqual(['lyrics.resplitLine', 'lyrics.setRubySegments']);
    await expect(executePhoneticsPipeline(action, 'line', deps, preview)).rejects.toThrow('重新预览');
    expect(session.appliedBatches).toHaveLength(2);
  });

  it('整轨只补算其余行，预览的读音不会被第二次分析取代', async () => {
    const { session, deps, preview, analyze } = setup('furigana', 'branch');
    await executePhoneticsPipeline('furigana', 'branch', deps, preview);
    expect(analyze.mock.calls[0]?.[0]).toEqual(['海', '大海']);
    expect(rubySummary(session.state.lines[0]!)).toEqual([['今日', 'きょ・う']]);
    expect(rubySummary(session.state.lines[1]!)).toEqual([['海', 'う・み']]);
  });

  it('仅切分使用预览切点，跳过已计时行且不请求日语注音', async () => {
    const { session, deps, preview, analyze } = setup('split', 'branch');
    const result = await executePhoneticsPipeline('split', 'branch', deps, preview);
    expect(result).toMatchObject({ status: 'split-only', skippedTimed: 1, done: 1 });
    expect(analyze).not.toHaveBeenCalled();
    expect(session.appliedBatches.flat()).toEqual([{
      type: 'lyrics.resplitLine', target: { branchId: 'main', lineId: 'preview' },
      segments: preview.plan.resplitSegments, estimateTimes: false,
    }]);
    expect(session.state.lines[2]!.tokens[0]!.endUs).toBe(1000);
  });

  it('切工程、换范围、动作不同、目标消失、切换只读和修订改变都不允许套用旧预览', async () => {
    const { session, deps, preview } = setup();
    const submit = (patch: Partial<PhoneticsPreview> = {}) =>
      executePhoneticsPipeline('furigana', 'line', deps, { ...preview, ...patch });
    await expect(executePhoneticsPipeline('prepare', 'line', deps, preview)).rejects.toThrow('重新预览');
    await expect(submit({ scope: 'branch' })).rejects.toThrow('重新预览');
    await expect(submit({ projectSessionId: 'other-session' })).rejects.toThrow('重新预览');
    await expect(submit({ targetLineIds: [] })).rejects.toThrow('重新预览');
    session.state.summary.isReadOnly = true;
    await expect(submit()).rejects.toThrow('重新预览');
    session.state.summary.isReadOnly = false;
    session.mutateLineText('main', 'other', 'changed');
    await expect(submit()).rejects.toThrow('重新预览');
    expect(session.appliedBatches).toEqual([]);
  });

  it.each(['selection', 'prefs', 'language', 'dictionary', 'unmount', 'lyrics', 'installation'])(
    '异步分析期间 %s 改变，首批禁止发送',
    async (change) => {
      const { session, deps, preview, analyze } = setup('prepare', 'branch');
      analyze.mockImplementationOnce(async (texts) => {
        switch (change) {
          case 'selection': session.select({ lineId: 'other' }); break;
          case 'prefs': deps.getPrefs = () => ({ ...DEFAULT_TIMING_PREFERENCES, groupKana: !DEFAULT_TIMING_PREFERENCES.groupKana }); break;
          case 'language': deps.getLanguages = () => ({ project: 'zh' }); break;
          case 'dictionary': deps.loadUserDictionary = () => [{ surface: '海', segments: ['うみ'] }]; break;
          case 'unmount': deps.isActive = () => false; break;
          case 'lyrics': session.state.lines.push(makeLine('new', ['増'])); break;
          case 'installation': deps.getJapaneseDictStatus = async () => ({ installed: false, backend: 'none' }); break;
        }
        return makeFakeFuriganaService({}).analyzeLinesDetailed(texts);
      });
      await expect(executePhoneticsPipeline('prepare', 'branch', deps, preview)).rejects.toThrow('重新预览');
      expect(session.appliedBatches).toEqual([]);
    },
  );

  it('真正发出首批命令时仍会检查选中的行', async () => {
    const { session, deps, preview } = setup('split');
    const original = session.applyEdits.bind(session);
    vi.spyOn(session, 'applyEdits').mockImplementation((edits, options) => {
      session.select({ lineId: 'other' });
      return original(edits, options);
    });
    const result = await executePhoneticsPipeline('split', 'line', deps, preview);
    expect(result).toMatchObject({ done: 0, planned: 1 });
    expect(session.appliedBatches).toEqual([]);
  });
});
