import { afterEach, describe, expect, it } from 'vitest';
import { MakoClient, MemoryIdentityStore, staticBootstrapProvider } from '../../src/client';
import { transportTimeReserveText } from '../../src/editor/audio/Transport';
import { BeatRecorder, type RecoveringState } from '../../src/editor/lyrics/beat-recorder';
import { computeGhostMap, computeGhostMapIncremental } from '../../src/editor/lyrics/ghost-companions';
import { EditorSession } from '../../src/editor/session/editor-session';
import {
  buildTimedLineEntries,
  computeLinePhase,
  evalRubySegWipe,
  evalTokenWipe,
  findSingingLineId,
  getLineTimingPlan,
  getLineTokenMeta,
} from '../../src/editor/lyrics/stage-wipe-engine';
import {
  collectBranchBeats,
  computeRubySegmentWipeProgress,
  computeTokenWipeProgress,
  computeUntimedBridgeFill,
  findBeatIndexForSelection,
  resolveBeatStep,
  stepBranchBeat,
  stepContentToken,
} from '../../src/editor/lyrics/timing-keymap';
import { buildBranchTracks } from '../../src/editor/model/branch-tracks';
import { followSpans } from '../../src/editor/model/line-tracks';
import { lineAt, type EditorLine } from '../../src/editor/model/lyrics';
import { buildPerformerMarkers } from '../../src/editor/model/performers';
import { formatTime, fromLyricTime, toMicros } from '../../src/editor/model/time';
import { micros, type LyricBeatTarget, type LyricBranchSummary, type PerformerDto, type ProjectEditCommand } from '../../src/protocol';
import { createFakeFetch, installFakeBackend, json } from '../support/fake-fetch';

function sampleLines(): EditorLine[] {
  return [
    {
      branchId: 'primary',
      id: 'L1',
      text: '「二人 で」',
      startUs: 1_000_000,
      endUs: 3_500_000,
      status: 'edited',
      tokens: [
        { id: 'T0', lineId: 'L1', text: '「', status: 'missing' },
        { id: 'T1', lineId: 'L1', text: '二人', startUs: 1_000_000, endUs: 2_500_000, status: 'edited' },
        { id: 'T2', lineId: 'L1', text: ' ', status: 'missing' },
        { id: 'T3', lineId: 'L1', text: 'で', startUs: 2_700_000, endUs: 3_500_000, status: 'edited' },
        { id: 'T4', lineId: 'L1', text: '」', status: 'missing' },
      ],
      ruby: [
        {
          id: 'R1',
          baseTokenId: 'T1',
          text: 'ふたり',
          relativeScale: 0.5,
          gapPx: 2,
          alignment: 'center',
          segments: [
            { id: 'S1', text: 'ふ', time: { startUs: toMicros(1_000_000), endUs: toMicros(1_400_000) }, timingStatus: 'edited' },
            { id: 'S2', text: 'た', time: { startUs: toMicros(1_500_000), endUs: toMicros(1_900_000) }, timingStatus: 'edited' },
            { id: 'S3', text: 'り', time: { startUs: toMicros(2_000_000), endUs: toMicros(2_500_000) }, timingStatus: 'edited' },
          ],
        },
      ],
    },
    {
      branchId: 'primary',
      id: 'L2',
      text: 'Hello world',
      // 重叠区间：与 L1 在 [3.0s, 3.5s] 重叠
      startUs: 3_000_000,
      endUs: 5_000_000,
      status: 'edited',
      tokens: [
        { id: 'T5', lineId: 'L2', text: 'Hello', startUs: 3_000_000, endUs: 3_800_000, status: 'edited' },
        { id: 'T6', lineId: 'L2', text: ' ', status: 'missing' },
        { id: 'T7', lineId: 'L2', text: 'world', status: 'missing' },
      ],
      ruby: [],
    },
    {
      branchId: 'primary',
      id: 'L3',
      text: '未打轴行',
      status: 'missing',
      tokens: [
        { id: 'T8', lineId: 'L3', text: '未', status: 'missing' },
        { id: 'T9', lineId: 'L3', text: '打', status: 'missing' },
      ],
      ruby: [],
    },
  ];
}

describe('歌词打轴性能优化回归测试', () => {
  it('增量扫字计划在正向、倒退、跳转、循环、重叠行与多拍注音下与基准算法完全一致', () => {
    const lines = sampleLines();
    const timedEntries = buildTimedLineEntries(lines);
    // 未打轴行 L3 不进入活跃计时表
    expect(timedEntries.map((e) => e.line.id)).toEqual(['L1', 'L2']);

    // 正向、跳转、倒退、循环边界采样
    const probeTimes = [
      0, 500_000, 1_000_000, 1_200_000, 1_450_000, 1_700_000, 2_250_000, 2_500_000,
      2_600_000, 3_000_000, 3_250_000, 3_500_000, 3_800_000, 4_500_000, 6_000_000,
      2_250_000, 0,
    ];

    for (const us of probeTimes) {
      expect(findSingingLineId(timedEntries, us)).toBe(lineAt(lines, us)?.id ?? null);

      for (const line of lines) {
        const plan = getLineTimingPlan(line);
        const phase = computeLinePhase(plan, us);
        if (!plan.hasTiming) expect(phase).toBe('before');
        for (let ti = 0; ti < line.tokens.length; ti++) {
          const tok = line.tokens[ti]!;
          const kind = plan.tokenKinds[ti]!;
          const expected =
            kind === 'content'
              ? computeTokenWipeProgress(tok, plan.rubyByTokenId.get(tok.id), us)
              : computeUntimedBridgeFill(line.tokens, ti, us);
          const actual = evalTokenWipe(line, plan, ti, us);
          expect(actual).toBeCloseTo(expected, 8);

          const ruby = plan.rubyByTokenId.get(tok.id);
          if (ruby) {
            for (const seg of ruby.segments) {
              const expectedSeg = computeRubySegmentWipeProgress(fromLyricTime(seg.time), expected, us);
              const actualSeg = evalRubySegWipe(plan, tok.id, seg.id, actual, us);
              expect(actualSeg).toBeCloseTo(expectedSeg, 8);
            }
          }
        }
      }
    }

    // 元数据缓存命中且正确标记相邻拉丁词元
    const latinLine: EditorLine = {
      branchId: 'primary',
      id: 'L4',
      text: 'Hel-lo',
      tokens: [
        { id: 'a', lineId: 'L4', text: 'Hel' },
        { id: 'b', lineId: 'L4', text: 'lo' },
        { id: 'c', lineId: 'L4', text: ' ' },
        { id: 'd', lineId: 'L4', text: 'go' },
      ],
      ruby: [],
    };
    const meta = getLineTokenMeta(latinLine);
    expect(getLineTokenMeta(latinLine)).toBe(meta);
    expect(meta[0]!.isLatin).toBe(true);
    expect(meta[0]!.hasNextLatin).toBe(true);
    expect(meta[1]!.isLatin).toBe(true);
    expect(meta[1]!.hasNextLatin).toBe(false);
    expect(meta[3]!.isLatin).toBe(true);
    expect(meta[3]!.hasNextLatin).toBe(false);
  });

  it('resolveBeatStep 与 stepContentToken 在各种选区下与全量展开等价', () => {
    const lines = sampleLines();
    const beats = collectBranchBeats(lines);
    const probeSelections = [
      undefined,
      { lineId: 'missing-line' },
      { lineId: 'L1' },
      { lineId: 'L1', tokenId: 'T1' },
      { lineId: 'L1', tokenId: 'T1', segmentId: 'S1' },
      { lineId: 'L1', tokenId: 'T1', segmentId: 'S2' },
      { lineId: 'L1', tokenId: 'T1', segmentId: 'S3' },
      { lineId: 'L1', tokenId: 'T3' },
      { lineId: 'L2', tokenId: 'T5' },
      { lineId: 'L2', tokenId: 'T7' },
      { lineId: 'L3', tokenId: 'T8' },
      { lineId: 'L3', tokenId: 'T9' },
    ];

    for (const sel of probeSelections) {
      const idx = findBeatIndexForSelection(beats, sel);
      const step = resolveBeatStep(lines, sel);
      expect(step.current?.key).toBe(beats[idx]?.key);
      expect(step.next?.key).toBe(stepBranchBeat(beats, sel, 1)?.key);
      expect(step.prev?.key).toBe(stepBranchBeat(beats, sel, -1)?.key);
    }

    expect(stepContentToken(lines, { lineId: 'L1', tokenId: 'T3' }, 1)).toEqual({ lineId: 'L2', tokenId: 'T5' });
    expect(stepContentToken(lines, { lineId: 'L2', tokenId: 'T5' }, -1)).toEqual({ lineId: 'L1', tokenId: 'T3' });
    expect(stepContentToken(lines, { lineId: 'L3', tokenId: 'T9' }, 1)).toBeUndefined();
    expect(stepContentToken(lines, { lineId: 'L1', tokenId: 'T1' }, -1)).toBeUndefined();
  });

  it('无演唱者/单分支/独立计时派生模型复用稳定引用', () => {
    const lines = sampleLines();
    const m1 = buildPerformerMarkers(undefined, lines, []);
    const m2 = buildPerformerMarkers(undefined, [...lines], []);
    expect(m1).toBe(m2);

    const f1 = followSpans(undefined, lines, []);
    const f2 = followSpans({ id: 'primary', name: '主歌词', role: 'primary', timingMode: 'independent', lineCount: 3 }, lines, []);
    expect(f1).toBe(f2);

    const bt1 = buildBranchTracks({ branches: [{ id: 'primary', name: '主歌词', role: 'primary', timingMode: 'independent', lineCount: 3 }], primaryBranchId: 'primary', activeBranchId: 'primary', linesByBranch: { primary: lines } });
    const bt2 = buildBranchTracks({ branches: [{ id: 'primary', name: '主歌词', role: 'primary', timingMode: 'independent', lineCount: 3 }], primaryBranchId: 'primary', activeBranchId: 'primary', linesByBranch: { primary: [...lines] } });
    expect(bt1).toBe(bt2);
  });
});

describe('EditorSession 补丁合并与局部回读引用复用', () => {
  const disposables: { dispose(): void }[] = [];
  afterEach(() => {
    for (const item of disposables.splice(0)) item.dispose();
  });

  it('单次计时命令将回执与同步状态合并，并在局部回读时复用同行未变词元引用', async () => {
    const fake = createFakeFetch();
    installFakeBackend(fake);
    let rev = 0;
    const tokens = [
      { id: 't1', text: '清', start: undefined as number | undefined, end: undefined as number | undefined },
      { id: 't2', text: '晨', start: undefined as number | undefined, end: undefined as number | undefined },
      { id: 't3', text: '的', start: undefined as number | undefined, end: undefined as number | undefined },
    ];

    fake.route('GET', '/api/v1/capabilities', () =>
      json(200, {
        protocolVersion: '1',
        hostInstanceId: 'host-A',
        features: [
          'project-sessions.lyrics.branches.read',
          'project-sessions.lyrics.window.read',
          'project-sessions.settings.read',
          'project-sessions.commands.lyrics.strikeBeat',
          'project-sessions.commands.lyrics.closeBeat',
          'project-sessions.commands.history.undo',
        ],
        assetMimeTypes: [],
        maxAssetBytes: 1,
        serverTimeUtc: '2026-10-16T10:00:00Z',
      }),
    );
    const summary = () => ({
      projectSessionId: 'p1',
      hostInstanceId: 'host-A',
      projectRevision: String(rev),
      name: '示例',
      audioAssetId: 'a1',
      lyricsLineCount: 1,
      audioDurationUs: 3_000_000,
      isDirty: rev > 0,
      canUndo: rev > 0,
      canRedo: false,
      protocolVersion: '1',
      hasPath: false,
      isReadOnly: false,
    });
    fake.route('GET', '/api/v1/project-sessions/p1', () => json(200, summary()));
    fake.route('GET', '/api/v1/project-sessions/p1/lyrics/branches', () =>
      json(200, {
        projectSessionId: 'p1',
        projectRevision: String(rev),
        primaryBranchId: 'primary',
        offset: 0,
        totalCount: 1,
        branches: [{ id: 'primary', name: '主歌词', role: 'primary', timingMode: 'independent', lineCount: 1 }],
      }),
    );
    fake.route('GET', '/api/v1/project-sessions/p1/settings', () =>
      json(200, { projectSessionId: 'p1', projectRevision: String(rev), frameRateNumerator: 24, frameRateDenominator: 1 }),
    );
    fake.route('GET', '/api/v1/project-sessions/p1/lyrics/window', () =>
      json(200, {
        projectSessionId: 'p1',
        projectRevision: String(rev),
        branchId: 'primary',
        offset: 0,
        totalCount: 1,
        lines: [
          {
            branchId: 'primary',
            id: 'l1',
            text: '清晨的',
            time: tokens[0]!.start !== undefined ? { startUs: String(tokens[0]!.start), endUs: String(tokens[0]!.end) } : {},
            timingStatus: tokens[0]!.start !== undefined ? 'edited' : 'missing',
            tokens: tokens.map((t) => ({
              id: t.id,
              text: t.text,
              time: t.start !== undefined ? { startUs: String(t.start), endUs: String(t.end) } : {},
              timingStatus: t.start !== undefined ? 'edited' : 'missing',
            })),
            rubyAnnotations: [],
          },
        ],
      }),
    );
    fake.route('POST', '/api/v1/project-sessions/p1/commands', () => {
      const prev = rev;
      rev++;
      tokens[0]!.start = 100;
      tokens[0]!.end = 200;
      return json(200, {
        projectSessionId: 'p1',
        previousRevision: String(prev),
        projectRevision: String(rev),
        changed: true,
        isDirty: true,
        canUndo: true,
        canRedo: false,
        changeSet: { areas: ['lyricsTiming', 'timeline', 'renderInputs'], branchIds: ['primary'], lineIds: ['l1'], tokenIds: ['t1'], requiresFullRefresh: false },
        protocolVersion: '1',
      });
    });

    const client = await MakoClient.connect(staticBootstrapProvider({ baseUrl: 'http://127.0.0.1:4000', bootstrapToken: 'boot-token' }), {
      fetch: fake.fetch,
      identityStore: new MemoryIdentityStore(),
      environment: null,
    });
    disposables.push(client);
    const session = await EditorSession.attach(client, 'p1');
    disposables.push(session);

    const beforeTokens = session.state.lines[0]!.tokens;
    let notifications = 0;
    const unsub = session.state$.subscribe(() => {
      notifications++;
    });

    await session.command({
      type: 'lyrics.setTimeRange',
      target: { branchId: 'primary', lineId: 'l1', tokenId: 't1' },
      startUs: micros(100),
      endUs: micros(200),
    });
    for (let i = 0; i < 50 && (session.state.syncing || session.state.pendingCommands > 0); i++) {
      await new Promise((r) => setTimeout(r, 1));
    }
    unsub();

    // 原实现 6 次通知（pending+1, summary, syncing=true, pending-1, lines, syncing=false），合批后仅 3 次！
    expect(notifications).toBe(3);

    const afterTokens = session.state.lines[0]!.tokens;
    expect(afterTokens[0]).not.toBe(beforeTokens[0]);
    expect(afterTokens[0]).toMatchObject({ startUs: 100, endUs: 200, status: 'edited' });
    // 同行内未改动的 t2、t3 复用原对象引用，避免 StageTokenBlock 重渲染
    expect(afterTokens[1]).toBe(beforeTokens[1]);
    expect(afterTokens[2]).toBe(beforeTokens[2]);

    // 重复选择同一目标不发多余通知
    let selectNotifications = 0;
    const unsubSel = session.state$.subscribe(() => {
      selectNotifications++;
    });
    session.select({ lineId: 'l1', tokenId: 't2' });
    session.select({ lineId: 'l1', tokenId: 't2' });
    unsubSel();
    expect(selectNotifications).toBe(1);
  });
});

describe('Code Review 回归测试：长音频时间宽度、双语 Ghost 稳定性、多演唱者局部更新与多拍注音连打回听', () => {
  it('长音频播放时间占位文本覆盖 0:00.000 至 10:00:00.000 各量级且无截断', () => {
    const cases: Array<{ durationUs: number; sample: string; expectedReserve: string }> = [
      { durationUs: 0, sample: '0:00.000', expectedReserve: '8:88.888' },
      { durationUs: 599_999_000, sample: '9:59.999', expectedReserve: '88:88.888' },
      { durationUs: 600_000_000, sample: '10:00.000', expectedReserve: '88:88.888' },
      { durationUs: 3_599_999_000, sample: '59:59.999', expectedReserve: '8:88:88.888' },
      { durationUs: 3_600_000_000, sample: '1:00:00.000', expectedReserve: '8:88:88.888' },
      { durationUs: 36_000_000_000, sample: '10:00:00.000', expectedReserve: '88:88:88.888' },
    ];
    for (const c of cases) {
      expect(formatTime(c.durationUs)).toBe(c.sample);
      const reserve = transportTimeReserveText(c.durationUs);
      expect(reserve).toBe(c.expectedReserve);
      expect(reserve.length).toBeGreaterThanOrEqual(c.sample.length);
    }
  });

  it('100 行显式关联双语工程中单行打拍保留全部无关行 Ghost 数组引用，改译文/切分支精准刷新', () => {
    const branches: LyricBranchSummary[] = [
      { id: 'main', name: '主歌词', role: 'primary', timingMode: 'independent', lineCount: 100 },
      { id: 'trans', name: '中文译文', role: 'translation', timingMode: 'followPrimary', lineCount: 100 },
      { id: 'meta', name: '备注', role: 'custom', timingMode: 'independent', lineCount: 2 },
    ];
    const mainLines: EditorLine[] = Array.from({ length: 100 }, (_, i) => ({
      branchId: 'main',
      id: `m-${i}`,
      text: `主歌词第 ${i} 行`,
      tokens: [{ id: `mt-${i}`, lineId: `m-${i}`, text: `词${i}` }],
      ruby: [],
    }));
    const transLines: EditorLine[] = Array.from({ length: 100 }, (_, i) => ({
      branchId: 'trans',
      id: `t-${i}`,
      primaryLineId: `m-${i}`,
      text: `译文第 ${i} 行`,
      tokens: [{ id: `tt-${i}`, lineId: `t-${i}`, text: `译${i}` }],
      ruby: [],
    }));
    const metaLines: EditorLine[] = [
      { branchId: 'meta', id: 'c-0', text: '常驻角标', startUs: 0, endUs: 99_000_000, tokens: [], ruby: [] },
      { branchId: 'meta', id: 'c-1', primaryLineId: 'm-0', text: '第0行注释', tokens: [], ruby: [] },
    ];

    const state0 = {
      branches,
      branchId: 'main',
      primaryBranchId: 'main',
      lines: mainLines,
      linesByBranch: { main: mainLines, trans: transLines, meta: metaLines },
    };
    const cache0 = computeGhostMapIncremental(state0);
    expect(cache0.map.size).toBe(100);
    expect(cache0.map.get('m-0')?.map((g) => `${g.branchId}:${g.lineId}`)).toEqual(['trans:t-0', 'meta:c-1']);

    // 1) 主分支第 0 行打拍更新时间（仅 mainLines[0] 变引用）
    const mainLines1 = [...mainLines];
    mainLines1[0] = { ...mainLines[0]!, startUs: 100_000, endUs: 500_000, status: 'edited' };
    const cache1 = computeGhostMapIncremental(
      { ...state0, lines: mainLines1, linesByBranch: { ...state0.linesByBranch, main: mainLines1 } },
      cache0,
    );
    expect(cache1.index).toBe(cache0.index);
    expect(cache1.map).toBe(cache0.map);
    for (let i = 0; i < 100; i++) {
      expect(cache1.map.get(`m-${i}`)).toBe(cache0.map.get(`m-${i}`));
    }

    // 2) 跟随译文第 0 行同步了时间戳（文本未变）：全部 100 行仍保持原 Ghost 数组引用
    const transLines2 = [...transLines];
    transLines2[0] = { ...transLines[0]!, startUs: 100_000, endUs: 500_000, status: 'edited' };
    const cache2 = computeGhostMapIncremental(
      { ...state0, lines: mainLines1, linesByBranch: { main: mainLines1, trans: transLines2, meta: metaLines } },
      cache1,
    );
    expect(cache2.map).toBe(cache1.map);
    for (let i = 0; i < 100; i++) {
      expect(cache2.map.get(`m-${i}`)).toBe(cache1.map.get(`m-${i}`));
    }

    // 3) 仅修改第 42 行译文文本：只有 m-42 刷新，其余 99 行保持 === 引用
    const transLines3 = [...transLines2];
    transLines3[42] = { ...transLines2[42]!, text: '译文第 42 行（已修正）' };
    const cache3 = computeGhostMapIncremental(
      { ...state0, lines: mainLines1, linesByBranch: { main: mainLines1, trans: transLines3, meta: metaLines } },
      cache2,
    );
    expect(cache3.map.get('m-42')?.[0]?.text).toBe('译文第 42 行（已修正）');
    expect(cache3.map.get('m-42')).not.toBe(cache2.map.get('m-42'));
    for (let i = 0; i < 100; i++) {
      if (i === 42) continue;
      expect(cache3.map.get(`m-${i}`)).toBe(cache2.map.get(`m-${i}`));
    }

    // 4) 切换到译文分支：每行译文反查关联主歌词行
    const cache4 = computeGhostMapIncremental(
      { ...state0, branchId: 'trans', lines: transLines3, linesByBranch: { main: mainLines1, trans: transLines3, meta: metaLines } },
      cache3,
    );
    expect(cache4.map.get('t-0')?.map((g) => `${g.branchId}:${g.lineId}`)).toEqual(['main:m-0']);
    expect(cache4.map.get('t-99')?.map((g) => `${g.branchId}:${g.lineId}`)).toEqual(['main:m-99']);
  });

  it('独立计时翻译与多分支时间重叠变化准确刷新、保持显示顺序与去重，并保留无关行引用', () => {
    const branches: LyricBranchSummary[] = [
      { id: 'main', name: '主歌词', role: 'primary', timingMode: 'independent', lineCount: 3 },
      { id: 'trans', name: '独立译文', role: 'translation', timingMode: 'independent', lineCount: 4 },
      { id: 'romaji', name: '罗马音', role: 'annotation', timingMode: 'independent', lineCount: 2 },
      { id: 'custom', name: '片头', role: 'custom', timingMode: 'independent', lineCount: 1 },
    ];
    const mainLines: EditorLine[] = [
      { branchId: 'main', id: 'm0', text: 'M0', startUs: 1_000_000, endUs: 3_000_000, tokens: [], ruby: [] },
      { branchId: 'main', id: 'm1', text: 'M1', startUs: 4_000_000, endUs: 6_000_000, tokens: [], ruby: [] },
      { branchId: 'main', id: 'm2', text: 'M2', startUs: 6_000_000, endUs: 8_000_000, tokens: [], ruby: [] },
    ];
    const transLines: EditorLine[] = [
      // 显式关联 m0 且时间也重叠，应去重只出现一次且排在最前
      { branchId: 'trans', id: 't0', primaryLineId: 'm0', text: 'T0', startUs: 1_000_000, endUs: 2_000_000, tokens: [], ruby: [] },
      // 跨多行的长译文（检验 prefixMaxEndUs 不会漏掉早期长区间）
      { branchId: 'trans', id: 't-long', text: 'T-LONG', startUs: 500_000, endUs: 7_000_000, tokens: [], ruby: [] },
      // 与 m1 重叠但不与 m2 重叠（边界 6_000_000 === 6_000_000 不算重叠）
      { branchId: 'trans', id: 't1', text: 'T1', startUs: 4_500_000, endUs: 6_000_000, tokens: [], ruby: [] },
      // 与 m2 重叠
      { branchId: 'trans', id: 't2', text: 'T2', startUs: 6_500_000, endUs: 8_500_000, tokens: [], ruby: [] },
    ];
    const romajiLines: EditorLine[] = [
      { branchId: 'romaji', id: 'r0', text: 'R0', startUs: 2_500_000, endUs: 4_500_000, tokens: [], ruby: [] },
      { branchId: 'romaji', id: 'r1', text: 'R1', startUs: 6_200_000, endUs: 7_500_000, tokens: [], ruby: [] },
    ];
    const customLines: EditorLine[] = [
      { branchId: 'custom', id: 'c0', text: 'Watermark', startUs: 0, endUs: 10_000_000, tokens: [], ruby: [] },
    ];

    const baseState = {
      branches,
      branchId: 'main',
      primaryBranchId: 'main',
      lines: mainLines,
      linesByBranch: { main: mainLines, trans: transLines, romaji: romajiLines, custom: customLines },
    };
    const cache0 = computeGhostMapIncremental(baseState);
    expect(cache0.map.get('m0')?.map((g) => `${g.branchId}:${g.lineId}`)).toEqual(['trans:t0', 'trans:t-long', 'romaji:r0']);
    expect(cache0.map.get('m1')?.map((g) => `${g.branchId}:${g.lineId}`)).toEqual(['trans:t-long', 'trans:t1', 'romaji:r0']);
    expect(cache0.map.get('m2')?.map((g) => `${g.branchId}:${g.lineId}`)).toEqual(['trans:t-long', 'trans:t2', 'romaji:r1']);
    // 一次性计算版本结果完全一致
    expect(computeGhostMap(baseState).get('m1')).toEqual(cache0.map.get('m1'));

    // 移动 m1 到 [6_100_000, 7_200_000]：停止重叠 t1/r0，开始重叠 t2/r1；m0 与 m2 引用保持不变
    const movedMain = [...mainLines];
    movedMain[1] = { ...mainLines[1]!, startUs: 6_100_000, endUs: 7_200_000 };
    const cache1 = computeGhostMapIncremental(
      { ...baseState, lines: movedMain, linesByBranch: { ...baseState.linesByBranch, main: movedMain } },
      cache0,
    );
    expect(cache1.map.get('m1')?.map((g) => `${g.branchId}:${g.lineId}`)).toEqual(['trans:t-long', 'trans:t2', 'romaji:r1']);
    expect(cache1.map.get('m0')).toBe(cache0.map.get('m0'));
    expect(cache1.map.get('m2')).toBe(cache0.map.get('m2'));
  });

  it('多演唱者工程在打拍局部更新时完全复用 PerformerMarkers，单行/单字变演唱者仅更新目标行', () => {
    const roster: PerformerDto[] = [
      { id: 'p1', name: '主唱 A', color: { red: 255, green: 102, blue: 170, alpha: 255 } },
      { id: 'p2', name: '和声 B', color: { red: 76, green: 141, blue: 255, alpha: 255 } },
    ];
    const branch: LyricBranchSummary = {
      id: 'main',
      name: '主歌词',
      role: 'primary',
      timingMode: 'independent',
      lineCount: 100,
      performerIds: ['p1'],
    };
    const lines: EditorLine[] = Array.from({ length: 100 }, (_, i) => ({
      branchId: 'main',
      id: `L-${i}`,
      text: `第${i}行`,
      ...(i % 2 === 0 ? {} : { performerIds: ['p2'] }),
      tokens: [
        { id: `T-${i}-0`, lineId: `L-${i}`, text: '甲', ...(i === 5 ? { performerIds: ['p1', 'p2'] } : {}) },
        { id: `T-${i}-1`, lineId: `L-${i}`, text: '乙' },
      ],
      ruby: [],
    }));

    const m0 = buildPerformerMarkers(branch, lines, roster);
    expect(m0.lines.size).toBe(100);
    expect(m0.tokenColorsByLine.get('L-5')?.get('T-5-0')).toEqual(['#ff66aa', '#4c8dff']);
    expect(m0.tokenColorsByLine.get('L-6')).toBeUndefined();

    // 1) 仅第 0 行打拍更新时间：整份 PerformerMarkers 引用保持不变
    const timedLines = [...lines];
    timedLines[0] = {
      ...lines[0]!,
      startUs: 100_000,
      endUs: 300_000,
      tokens: [{ ...lines[0]!.tokens[0]!, startUs: 100_000, endUs: 200_000 }, lines[0]!.tokens[1]!],
    };
    const m1 = buildPerformerMarkers(branch, timedLines, roster, m0);
    expect(m1).toBe(m0);

    // 2) 仅修改 L-10 的 token 演唱者覆盖：L-5 与其余 99 行保持 === 引用
    const editedTokenLines = [...timedLines];
    editedTokenLines[10] = {
      ...timedLines[10]!,
      tokens: [{ ...timedLines[10]!.tokens[0]!, performerIds: ['p2'] }, timedLines[10]!.tokens[1]!],
    };
    const m2 = buildPerformerMarkers(branch, editedTokenLines, roster, m1);
    expect(m2).not.toBe(m1);
    expect(m2.tokenColorsByLine.get('L-10')?.get('T-10-0')).toEqual(['#4c8dff']);
    expect(m2.tokenColorsByLine.get('L-5')).toBe(m1.tokenColorsByLine.get('L-5'));
    for (let i = 0; i < 100; i++) {
      expect(m2.lines.get(`L-${i}`)).toBe(m1.lines.get(`L-${i}`));
      expect(m2.lineColors.get(`L-${i}`)).toBe(m1.lineColors.get(`L-${i}`));
    }

    // 3) 名单中 p2 改色：依赖 p2 的行和词元正确刷新，仅依赖 p1 的行保持引用不变
    const recoloredRoster: PerformerDto[] = [
      { id: 'p1', name: '主唱 A', color: { red: 255, green: 102, blue: 170, alpha: 255 } },
      { id: 'p2', name: '和声 B', color: { red: 61, green: 220, blue: 151, alpha: 255 } },
    ];
    const m3 = buildPerformerMarkers(branch, editedTokenLines, recoloredRoster, m2);
    expect(m3.lineColors.get('L-1')).toEqual(['#3ddc97']);
    expect(m3.tokenColorsByLine.get('L-10')?.get('T-10-0')).toEqual(['#3ddc97']);
    expect(m3.lineColors.get('L-0')).toBe(m2.lineColors.get('L-0'));
    expect(m3.lines.get('L-0')).toBe(m2.lines.get('L-0'));
  });

  it('带多拍注音的连续 J/K/L、撤回及回听恢复按序执行且阻止回听期内误触', async () => {
    const fake = createFakeFetch();
    installFakeBackend(fake);
    let rev = 0;
    const undoStack: string[] = [];
    const sentCommands: ProjectEditCommand[] = [];

    const rubySegs = [
      { id: 's1', text: 'ふ', start: undefined as number | undefined, end: undefined as number | undefined },
      { id: 's2', text: 'た', start: undefined as number | undefined, end: undefined as number | undefined },
      { id: 's3', text: 'り', start: undefined as number | undefined, end: undefined as number | undefined },
    ];
    let t2Start: number | undefined;
    let t2End: number | undefined;

    fake.route('GET', '/api/v1/capabilities', () =>
      json(200, {
        protocolVersion: '1',
        hostInstanceId: 'host-R',
        features: [
          'project-sessions.lyrics.branches.read',
          'project-sessions.lyrics.window.read',
          'project-sessions.settings.read',
          'project-sessions.commands.lyrics.strikeBeat',
          'project-sessions.commands.lyrics.closeBeat',
          'project-sessions.commands.history.undo',
        ],
        assetMimeTypes: [],
        maxAssetBytes: 1,
        serverTimeUtc: '2026-10-16T10:00:00Z',
      }),
    );
    const summary = () => ({
      projectSessionId: 'pr1',
      hostInstanceId: 'host-R',
      projectRevision: String(rev),
      name: '多拍注音测试',
      audioAssetId: 'a1',
      lyricsLineCount: 1,
      audioDurationUs: 10_000_000,
      isDirty: rev > 0,
      canUndo: undoStack.length > 0,
      undoName: undoStack.at(-1),
      canRedo: false,
      protocolVersion: '1',
      hasPath: false,
      isReadOnly: false,
    });
    fake.route('GET', '/api/v1/project-sessions/pr1', () => json(200, summary()));
    fake.route('GET', '/api/v1/project-sessions/pr1/lyrics/branches', () =>
      json(200, {
        projectSessionId: 'pr1',
        projectRevision: String(rev),
        primaryBranchId: 'primary',
        offset: 0,
        totalCount: 1,
        branches: [{ id: 'primary', name: '主歌词', role: 'primary', timingMode: 'independent', lineCount: 1 }],
      }),
    );
    fake.route('GET', '/api/v1/project-sessions/pr1/settings', () =>
      json(200, { projectSessionId: 'pr1', projectRevision: String(rev), frameRateNumerator: 30, frameRateDenominator: 1 }),
    );
    fake.route('GET', '/api/v1/project-sessions/pr1/lyrics/window', () =>
      json(200, {
        projectSessionId: 'pr1',
        projectRevision: String(rev),
        branchId: 'primary',
        offset: 0,
        totalCount: 1,
        lines: [
          {
            branchId: 'primary',
            id: 'l1',
            text: '二人で',
            time: {},
            timingStatus: 'missing',
            tokens: [
              { id: 't1', text: '二人', time: {}, timingStatus: 'missing' },
              {
                id: 't2',
                text: 'で',
                time: t2Start !== undefined ? { startUs: String(t2Start), endUs: t2End !== undefined ? String(t2End) : undefined } : {},
                timingStatus: t2Start !== undefined ? 'edited' : 'missing',
              },
            ],
            rubyAnnotations: [
              {
                id: 'r1',
                baseTokenId: 't1',
                text: 'ふたり',
                relativeScale: 0.5,
                gapPx: 2,
                alignment: 'center',
                segments: rubySegs.map((s) => ({
                  id: s.id,
                  text: s.text,
                  time: s.start !== undefined ? { startUs: String(s.start), endUs: s.end !== undefined ? String(s.end) : undefined } : {},
                  timingStatus: s.start !== undefined ? 'edited' : 'missing',
                })),
              },
            ],
          },
        ],
      }),
    );
    fake.route('POST', '/api/v1/project-sessions/pr1/commands', (req) => {
      const body = req.body as { command: ProjectEditCommand | { type: 'history.undo' } };
      const cmd = body.command;
      if (cmd.type === 'history.undo') {
        const prev = rev;
        rev++;
        undoStack.pop();
        return json(200, {
          projectSessionId: 'pr1',
          previousRevision: String(prev),
          projectRevision: String(rev),
          changed: true,
          isDirty: true,
          canUndo: undoStack.length > 0,
          undoName: undoStack.at(-1),
          canRedo: true,
          changeSet: { areas: ['lyricsTiming'], branchIds: ['primary'], lineIds: ['l1'], tokenIds: ['t1', 't2'], requiresFullRefresh: false },
          protocolVersion: '1',
        });
      }
      sentCommands.push(cmd);
      const prev = rev;
      rev++;
      const undoName = cmd.type === 'lyrics.closeBeat' ? 'beat.close' : 'beat.strike';
      undoStack.push(undoName);
      if (cmd.type === 'lyrics.strikeBeat') {
        const ts = Number(cmd.playheadUs);
        const closeT = cmd.closeTarget;
        if (closeT?.segmentId) {
          const seg = rubySegs.find((s) => s.id === closeT.segmentId);
          if (seg) seg.end = ts;
        }
        const openT = cmd.openTarget;
        if (openT.segmentId) {
          const seg = rubySegs.find((s) => s.id === openT.segmentId);
          if (seg) seg.start = ts;
        } else if (openT.tokenId === 't2') {
          t2Start = ts;
        }
      } else if (cmd.type === 'lyrics.closeBeat') {
        const ts = Number(cmd.playheadUs);
        const target = cmd.target;
        if (target.segmentId) {
          const seg = rubySegs.find((s) => s.id === target.segmentId);
          if (seg) seg.end = ts;
        } else if (target.tokenId === 't2') {
          t2End = ts;
        }
      }
      return json(200, {
        projectSessionId: 'pr1',
        previousRevision: String(prev),
        projectRevision: String(rev),
        changed: true,
        isDirty: true,
        canUndo: true,
        undoName,
        canRedo: false,
        changeSet: { areas: ['lyricsTiming'], branchIds: ['primary'], lineIds: ['l1'], tokenIds: ['t1', 't2'], requiresFullRefresh: false },
        protocolVersion: '1',
      });
    });
    fake.route('POST', '/api/v1/project-sessions/pr1/undo', () => {
      const prev = rev;
      rev++;
      undoStack.pop();
      return json(200, {
        projectSessionId: 'pr1',
        previousRevision: String(prev),
        projectRevision: String(rev),
        changed: true,
        isDirty: true,
        canUndo: undoStack.length > 0,
        undoName: undoStack.at(-1),
        canRedo: true,
        changeSet: { areas: ['lyricsTiming'], branchIds: ['primary'], lineIds: ['l1'], tokenIds: ['t1', 't2'], requiresFullRefresh: false },
        protocolVersion: '1',
      });
    });

    const client = await MakoClient.connect(staticBootstrapProvider({ baseUrl: 'http://127.0.0.1:4000', bootstrapToken: 'boot-token' }), {
      fetch: fake.fetch,
      identityStore: new MemoryIdentityStore(),
      environment: null,
    });
    const session = await EditorSession.attach(client, 'pr1');
    try {
      session.select({ lineId: 'l1', tokenId: 't1', segmentId: 's1' });
      let publishedOpen: LyricBeatTarget | null = null;
      let publishedRecovering: RecoveringState | null = null;
      const recorder = new BeatRecorder(
        session,
        (t) => { publishedOpen = t; },
        (r) => { publishedRecovering = r; },
      );

      // 连续 J/K/J/L 打完 3 拍注音并收尾，随后打下一个词元 t2
      expect(recorder.tap('strike', 1_000_000)).toBe(true); // s1
      expect(session.state.selection).toEqual({ lineId: 'l1', tokenId: 't1', segmentId: 's2' });
      expect(recorder.tap('strike', 1_400_000)).toBe(true); // s2 (close s1)
      expect(session.state.selection).toEqual({ lineId: 'l1', tokenId: 't1', segmentId: 's3' });
      expect(recorder.tap('strike', 1_800_000)).toBe(true); // s3 (close s2)
      expect(session.state.selection).toEqual({ lineId: 'l1', tokenId: 't2' });
      expect(recorder.tap('close', 2_200_000)).toBe(true); // L 收尾 s3
      expect(publishedOpen).toBeNull();
      expect(recorder.tap('strike', 2_500_000)).toBe(true); // t2

      // 等待异步命令队列确认完毕
      for (let i = 0; i < 60 && recorder.undoableCount < 4; i++) {
        await new Promise((r) => setTimeout(r, 2));
      }
      expect(recorder.undoableCount).toBe(4);
      expect(sentCommands.map((c) => c.type)).toEqual([
        'lyrics.strikeBeat',
        'lyrics.strikeBeat',
        'lyrics.strikeBeat',
        'lyrics.closeBeat',
        'lyrics.strikeBeat',
      ]);

      // 撤回两拍：先撤 t2（无 prior），再撤带收尾的 s3（应依次撤回 beat.close 与 beat.strike，并进入回听恢复态）
      const seekCalls: number[] = [];
      const fakeAudio = { state: { rate: 1, playing: true }, seek: (us: number) => { seekCalls.push(us); } };
      await recorder.undo(fakeAudio, 500);
      expect(session.state.selection).toEqual({ lineId: 'l1', tokenId: 't2' });
      expect(seekCalls.at(-1)).toBe(2_000_000);

      await recorder.undo(fakeAudio, 500);
      expect(session.state.selection).toEqual({ lineId: 'l1', tokenId: 't1', segmentId: 's3' });
      expect(publishedOpen).toMatchObject({ lineId: 'l1', tokenId: 't1', segmentId: 's2' });
      expect(publishedRecovering).toMatchObject({ readyAtUs: 1_400_000, hasPrior: true });
      expect(seekCalls.at(-1)).toBe(1_300_000);

      // 回听期（playhead <= prior.start = 1_400_000）内按键被保护拒绝，不发出错乱命令
      const countBeforeReject = sentCommands.length;
      expect(recorder.tap('strike', 1_350_000)).toBe(false);
      expect(sentCommands.length).toBe(countBeforeReject);
      expect(session.state.notice?.message).toContain('仍在回听');

      // 播过上一拍起点后重新补打 s3：退出回听态并推进到 t2
      expect(recorder.tap('strike', 1_850_000)).toBe(true);
      expect(publishedRecovering).toBeNull();
      expect(session.state.selection).toEqual({ lineId: 'l1', tokenId: 't2' });
      for (let i = 0; i < 60 && sentCommands.length <= countBeforeReject; i++) {
        await new Promise((r) => setTimeout(r, 2));
      }
      expect(sentCommands.at(-1)).toMatchObject({
        type: 'lyrics.strikeBeat',
        openTarget: { lineId: 'l1', tokenId: 't1', segmentId: 's3' },
        closeTarget: { lineId: 'l1', tokenId: 't1', segmentId: 's2' },
      });
    } finally {
      session.dispose();
      client.dispose();
    }
  });
});
