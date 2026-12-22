import { afterEach, describe, expect, it } from 'vitest';
import { MakoClient, MemoryIdentityStore, staticBootstrapProvider } from '../../src/client';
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
import { fromLyricTime, toMicros } from '../../src/editor/model/time';
import { micros } from '../../src/protocol';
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
        features: ['project-sessions.lyrics.branches.read', 'project-sessions.lyrics.window.read', 'project-sessions.settings.read'],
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
