import { describe, expect, it } from 'vitest';
import { micros, type LyricBranchSummary } from '../../src/protocol';
import { buildBranchTracks } from '../../src/editor/model/branch-tracks';
import { buildContentTracks } from '../../src/editor/model/unified-tracks';
import { stageLyrics } from '../../src/editor/timeline/track-layout';
import { followSpans, trackLines } from '../../src/editor/model/line-tracks';
import type { EditorLine } from '../../src/editor/model/lyrics';
import {
  DEFAULT_PLAYHEAD_ANCHOR_RATIO,
  followFixedPlayhead,
  maxUsPerPxForDuration,
  minimapPanToViewport,
  minimapRangeToViewport,
  panByPixels,
  snapTargetUs,
  viewportToMinimap,
  zoomAround,
  zoomTo,
  type Viewport,
} from '../../src/editor/model/timeline';
import {
  OVERLAY_CLIP_TRACK_HEIGHT,
  OVERLAY_LINE_BAR_HEIGHT,
  OVERLAY_RUBY_BAR_HEIGHT,
  OVERLAY_RULER_HEIGHT,
  OVERLAY_TOKEN_BAR_HEIGHT,
  computeOverlayStageGeometry,
  hitTestOverlayStage,
  tokenEdgeDragBounds,
} from '../../src/editor/model/timeline-overlay-layout';
import {
  applyPlayheadViewport,
  createPlayheadFollowState,
  isPlayheadDetached,
  onExplicitSeek,
  onManualBrowse,
  reattachPlayhead,
  revealPausedSeek,
  setFixedPlayheadEnabled,
  shouldAutoScrollFixedPlayhead,
} from '../../src/editor/model/timeline-playhead';
import { advanceTimelineSelectionFollow, type TimelineSelectionFollowState } from '../../src/editor/model/timeline-selection-follow';
import { DEFAULT_TIMELINE_PREFERENCES, parseTimelinePreferences } from '../../src/editor/timeline/timeline-preferences';

describe('时间轴几何扩展与吸附', () => {
  const viewport: Viewport = { startUs: 2_000_000, usPerPx: 10_000, widthPx: 1000 };

  it('画面暂停定位只平移屏外目标，来回定位不改窗口跨度', () => {
    const vp = { startUs: 0, usPerPx: 12_000, widthPx: 1000 };
    const duration = 58_000_000;
    expect(revealPausedSeek(vp, 100_000, duration)).toBe(vp);
    expect(revealPausedSeek(vp, 11_900_000, duration)).toBe(vp);
    const later = revealPausedSeek(vp, 19_712_000, duration);
    expect(later).toEqual({ ...vp, startUs: 19_712_000 - DEFAULT_PLAYHEAD_ANCHOR_RATIO * 12_000_000 });
    expect(revealPausedSeek(later, 3_000_000, duration).startUs).toBeLessThan(3_000_000);
    expect(revealPausedSeek(vp, duration, duration).startUs).toBe(duration - 6_000_000);
    expect(revealPausedSeek(vp, 19_712_000, 0)).toBe(vp);
  });

  it('followFixedPlayhead 将播放头固定在左侧 32% 并允许首尾留白', () => {
    const anchored = followFixedPlayhead(viewport, 500_000);
    expect(anchored.startUs).toBe(500_000 - 10_000_000 * DEFAULT_PLAYHEAD_ANCHOR_RATIO);
    expect(anchored.startUs).toBeLessThan(0);
  });

  it('panByPixels 与 zoomTo 保持锚点不动', () => {
    const panned = panByPixels(viewport, 50, 30_000_000);
    expect(panned.startUs).toBe(2_500_000);

    const anchorX = 320;
    const beforeAnchorUs = viewport.startUs + anchorX * viewport.usPerPx;
    const zoomed = zoomTo(viewport, 5_000, anchorX);
    const afterAnchorUs = zoomed.startUs + anchorX * zoomed.usPerPx;
    expect(zoomed.usPerPx).toBe(5_000);
    expect(afterAnchorUs).toBe(beforeAnchorUs);

    // 传入音频总时长（200s）时，最多缩小到铺满全曲（usPerPx = 200_000, startUs = 0），绝不把歌曲缩成空白中的一小块
    const durationUs = 200_000_000;
    const maxScale = maxUsPerPxForDuration(durationUs, viewport.widthPx);
    expect(maxScale).toBe(200_000);
    const maxedOut = zoomAround(viewport, 1000, 500, durationUs);
    expect(maxedOut.usPerPx).toBe(maxScale);
    expect(maxedOut.startUs).toBe(0);
  });

  it('Minimap 归一化窗口与视口互转', () => {
    const durationUs = 40_000_000;
    const win = viewportToMinimap(viewport, durationUs);
    expect(win.startRatio).toBeCloseTo(0.05);
    expect(win.endRatio).toBeCloseTo(0.3);

    const rebuilt = minimapRangeToViewport(0.25, 0.5, durationUs, 1000);
    expect(rebuilt.usPerPx).toBe(10_000);
    expect(rebuilt.startUs).toBe(10_000_000);

    const panned = minimapPanToViewport(0.5, viewport, durationUs);
    expect(panned.startUs).toBe(15_000_000);
  });

  it('snapTargetUs 支持关闭、吸附帧、吸附瞬态（带像素容差）及 Alt 临时禁用', () => {
    const frameRate = { numerator: 30, denominator: 1 };
    const onsetsUs = new Float64Array([1_000_000, 1_500_000, 2_000_000]);

    expect(snapTargetUs(1_015_000, { mode: 'off', frameRate, onsetsUs, usPerPx: 5_000 })).toEqual({
      us: 1_015_000,
      snappedTo: 'none',
    });

    const frameSnap = snapTargetUs(1_010_000, { mode: 'frame', frameRate, onsetsUs, usPerPx: 5_000 });
    expect(frameSnap.snappedTo).toBe('frame');
    expect(frameSnap.us).toBe(1_000_000);

    // 10px * 5_000 us/px = 50_000us 容差，1_470_000 距 1_500_000 仅 30_000us，应吸附
    expect(
      snapTargetUs(1_470_000, { mode: 'onset', frameRate, onsetsUs, usPerPx: 5_000, onsetTolerancePx: 10 }),
    ).toEqual({ us: 1_500_000, snappedTo: 'onset' });

    // 超出容差则不乱吸
    expect(
      snapTargetUs(1_300_000, { mode: 'onset', frameRate, onsetsUs, usPerPx: 5_000, onsetTolerancePx: 10 }),
    ).toEqual({ us: 1_300_000, snappedTo: 'none' });

    // Alt 临时禁用吸附
    expect(
      snapTargetUs(1_490_000, { mode: 'onset', frameRate, onsetsUs, usPerPx: 5_000, disabled: true }),
    ).toEqual({ us: 1_490_000, snappedTo: 'none' });
  });
});

describe('固定播放头状态机', () => {
  const viewport: Viewport = { startUs: 0, usPerPx: 10_000, widthPx: 1000 };

  it('播放中手动浏览脱锁且绝不强行弹回，点击回锚或主动 seek 复锁', () => {
    let state = createPlayheadFollowState(true);
    expect(shouldAutoScrollFixedPlayhead(state, true)).toBe(true);
    expect(isPlayheadDetached(state)).toBe(false);

    // 暂停时手动平移不脱锁
    state = onManualBrowse(state, false);
    expect(isPlayheadDetached(state)).toBe(false);

    // 播放中锁定自动滚屏
    const lockedVp = applyPlayheadViewport(viewport, 5_000_000, true, state, 60_000_000);
    expect(lockedVp.startUs).toBe(5_000_000 - 10_000_000 * DEFAULT_PLAYHEAD_ANCHOR_RATIO);

    // 播放中手动浏览 → 脱锁，保持用户视口
    state = onManualBrowse(state, true);
    expect(isPlayheadDetached(state)).toBe(true);
    expect(shouldAutoScrollFixedPlayhead(state, true)).toBe(false);
    const manualVp: Viewport = { startUs: 25_000_000, usPerPx: 10_000, widthPx: 1000 };
    expect(applyPlayheadViewport(manualVp, 6_000_000, true, state, 60_000_000)).toBe(manualVp);

    // 点击「回到播放头」复锁
    state = reattachPlayhead(state);
    expect(isPlayheadDetached(state)).toBe(false);
    expect(shouldAutoScrollFixedPlayhead(state, true)).toBe(true);

    // 再次脱锁后，主动 seek 也复锁
    state = onManualBrowse(state, true);
    state = onExplicitSeek(state);
    expect(state.mode).toBe('locked');

    // 关闭固定播放头
    state = setFixedPlayheadEnabled(state, false);
    expect(state.mode).toBe('off');
  });
});

describe('时间轴选中项自动跟随', () => {
  it('忽略启动默认选择，只跟随后续选择变化，并在播放结束后补做跟随', () => {
    let state: TimelineSelectionFollowState = { initialized: false };

    let result = advanceTimelineSelectionFollow(state, undefined, false);
    state = result.state;
    expect(result.shouldFollow).toBe(false);

    result = advanceTimelineSelectionFollow(state, '["line-1","token-1",null]', false);
    state = result.state;
    expect(result.shouldFollow).toBe(false);

    result = advanceTimelineSelectionFollow(state, '["line-1","token-1",null]', false);
    state = result.state;
    expect(result.shouldFollow).toBe(false);

    result = advanceTimelineSelectionFollow(state, '["line-2","token-2",null]', true);
    state = result.state;
    expect(result.shouldFollow).toBe(false);

    result = advanceTimelineSelectionFollow(state, '["line-2","token-2",null]', false);
    expect(result.shouldFollow).toBe(true);
  });
});

describe('多分支参考轨模型（branch-tracks）', () => {
  const branches: LyricBranchSummary[] = [
    { id: 'primary', name: '主歌词', role: 'primary', timingMode: 'independent', lineCount: 1 },
    { id: 'zh', name: '中文翻译', role: 'translation', timingMode: 'followPrimary', lineCount: 1 },
    { id: 'en', name: '英文翻译', role: 'translation', timingMode: 'independent', lineCount: 1 },
    { id: 'note', name: '注释', role: 'annotation', timingMode: 'none', lineCount: 1 },
  ];

  const linesByBranch: Record<string, EditorLine[]> = {
    primary: [
      {
        branchId: 'primary',
        id: 'p1',
        text: '光る星',
        startUs: 1_000_000,
        endUs: 3_000_000,
        tokens: [
          { id: 'pt1', lineId: 'p1', text: '光る', startUs: 1_000_000, endUs: 2_000_000, status: 'edited' },
          { id: 'pt2', lineId: 'p1', text: '星', startUs: 2_000_000, endUs: 3_000_000, status: 'estimated' },
        ],
        ruby: [
          {
            id: 'r1',
            baseTokenId: 'pt2',
            text: 'ほし',
            relativeScale: 0.5,
            gapPx: 2,
            alignment: 'center',
            segments: [
              { id: 's1', text: 'ほ', time: { startUs: micros(2_000_000), endUs: micros(2_500_000) }, timingStatus: 'edited' },
              { id: 's2', text: 'し', time: { startUs: micros(2_500_000), endUs: micros(3_000_000) }, timingStatus: 'edited' },
            ],
          },
        ],
      },
    ],
    zh: [
      {
        branchId: 'zh',
        id: 'z1',
        text: '闪耀的星',
        primaryLineId: 'p1',
        tokens: [],
        ruby: [],
      },
    ],
    en: [
      {
        branchId: 'en',
        id: 'e1',
        text: 'Shining star',
        startUs: 1_100_000,
        endUs: 2_900_000,
        tokens: [{ id: 'et1', lineId: 'e1', text: 'Shining', startUs: 1_100_000, endUs: 2_000_000 }],
        ruby: [],
      },
    ],
    note: [{ branchId: 'note', id: 'n1', text: '无计时说明', tokens: [], ruby: [] }],
  };

  it('当前在非主分支时，主歌词排在最前且包含 Token 与 Ruby 数据', () => {
    const tracks = buildBranchTracks({
      branches,
      primaryBranchId: 'primary',
      activeBranchId: 'zh',
      linesByBranch,
    });
    expect(tracks.map((t) => t.branchId)).toEqual(['primary', 'en', 'note']);
    expect(tracks[0]!.isPrimary).toBe(true);
    expect(tracks[0]!.editable).toBe(true);
    expect(tracks[0]!.hasTimedTokens).toBe(true);
    expect(tracks[0]!.hasTimedRuby).toBe(true);
    expect(tracks[0]!.lines[0]!.tokens).toHaveLength(2);
    expect(tracks[0]!.lines[0]!.ruby).toHaveLength(2);
    expect(tracks[2]!.editable).toBe(false);
    expect(tracks[2]!.lines).toEqual([]);
  });

  it('跟随来源中未关联的背景人声在当前轨和参考轨保留自己的行、逐字和注音时间', () => {
    const own = { ...linesByBranch.primary![0]!, branchId: 'vocal' };
    const linked = { ...own, id: 'linked', primaryLineId: 'main', startUs: 10, endUs: 20 };
    const vocal = [own, linked, { ...linked, id: 'broken', primaryLineId: 'gone' },
      { branchId: 'vocal', id: 'empty', text: '待打轴', tokens: [], ruby: [] }];
    const primary = [{ ...own, branchId: 'primary', id: 'main', startUs: 4_000_000, endUs: 5_000_000 }];
    const branch: LyricBranchSummary = {
      id: 'vocal', name: '背景Vocal', role: 'custom', timingMode: 'followPrimary', lineCount: vocal.length,
    };
    const track = buildContentTracks({
      branches: [branches[0]!, branch], primaryBranchId: 'primary', linesByBranch: { primary, vocal },
    })[1]!;
    expect(track.branch!.lines).toMatchObject([
      { lineId: own.id, startUs: own.startUs, endUs: own.endUs, follow: false,
        tokens: [{ id: 'pt1' }, { id: 'pt2' }], ruby: [{ id: 's1' }, { id: 's2' }] },
      { lineId: 'linked', startUs: primary[0]!.startUs, endUs: primary[0]!.endUs, follow: true, tokens: [], ruby: [] },
    ]);
    expect(track.status).toContain('2 行');
    expect(trackLines('followPrimary', vocal, primary)).toMatchObject([
      { lineId: own.id, follow: false }, { lineId: 'linked', follow: true },
    ]);
    expect([...followSpans(branch, vocal, primary).keys()]).toEqual(['linked']);
    const stage = stageLyrics(track);
    expect(stage.lines[0]).toBe(own);
    expect(stage.lines[1]).toMatchObject({ id: 'linked', tokens: [], ruby: [] });
    expect(stage.lines.some(line => line.id === 'broken')).toBe(false);
    expect([...stage.followSpans!.keys()]).toEqual(['linked']);
  });

  it('当前在主歌词分支时，翻译跟随主歌词的分支以 follow 虚线方式渲染且不可直接拖', () => {
    const tracks = buildBranchTracks({
      branches,
      primaryBranchId: 'primary',
      activeBranchId: 'primary',
      linesByBranch,
    });
    expect(tracks.map((t) => t.branchId)).toEqual(['zh', 'en', 'note']);
    expect(tracks[0]!.editable).toBe(false);
    expect(tracks[0]!.lines[0]).toMatchObject({
      lineId: 'z1',
      startUs: 1_000_000,
      endUs: 3_000_000,
      follow: true,
    });
  });
});

describe('覆盖式声学舞台几何与命中判定', () => {
  const viewport: Viewport = { startUs: 0, usPerPx: 10_000, widthPx: 1000 };
  const data = {
    lines: [{ id: 'l1', lineId: 'l1', startUs: 1_000_000, endUs: 4_000_000 }],
    tokens: [
      { id: 't1', lineId: 'l1', tokenId: 't1', startUs: 1_000_000, endUs: 2_500_000 },
      { id: 't2', lineId: 'l1', tokenId: 't2', startUs: 2_500_000, endUs: 4_000_000 },
    ],
    ruby: [
      { id: 's1', lineId: 'l1', tokenId: 't1', rubyId: 'r1', segmentId: 's1', startUs: 1_000_000, endUs: 1_800_000 },
    ],
    clipTracks: [[{ id: 'c1', bandId: 'c1', startUs: 500_000, endUs: 2_000_000 }]],
  };
  const editable = { lineEdge: true, lineShift: true, tokenEdge: true, rubyEdge: true };

  it('几何分区尺寸符合 22px 行顶条 / 18px 注音带 / 26px Token 胶囊条规范', () => {
    const geo = computeOverlayStageGeometry({ showRuby: true, clipTrackCount: 1 });
    expect(geo.ruler.height).toBe(OVERLAY_RULER_HEIGHT);
    expect(geo.lineBar.height).toBe(OVERLAY_LINE_BAR_HEIGHT);
    expect(geo.rubyBar.height).toBe(OVERLAY_RUBY_BAR_HEIGHT);
    expect(geo.tokenBar.height).toBe(OVERLAY_TOKEN_BAR_HEIGHT);
    expect(geo.acousticCore.height).toBeGreaterThan(40);
    expect(geo.totalHeight).toBe(geo.clipsTop + OVERLAY_CLIP_TRACK_HEIGHT);
  });

  it('按优先级命中标尺、行顶条、核心声学区贯穿切分线、注音带、Token 与片段轨', () => {
    const geo = computeOverlayStageGeometry({ showRuby: true, clipTrackCount: 1 });

    expect(hitTestOverlayStage(geo, viewport, 150, 10, data, editable)).toEqual({ kind: 'ruler' });

    // 行顶条边界（x=100 对应 1_000_000us）与行体（x=200）
    const lineEdge = hitTestOverlayStage(geo, viewport, 100, geo.lineBar.top + 10, data, editable);
    expect(lineEdge.kind).toBe('lineEdge');
    const lineBody = hitTestOverlayStage(geo, viewport, 200, geo.lineBar.top + 10, data, editable);
    expect(lineBody).toEqual({ kind: 'lineBody', line: data.lines[0], shiftable: true });

    // 核心声学区的贯穿 Token 切分线（x=250 对应共用边界 2_500_000us）：只动单个 Token，优先当前选中的 Token
    const coreCutSelectedRight = hitTestOverlayStage(geo, viewport, 250, geo.acousticCore.top + 20, data, {
      ...editable,
      selectedTokenId: 't2',
    });
    expect(coreCutSelectedRight.kind).toBe('tokenEdge');
    if (coreCutSelectedRight.kind === 'tokenEdge') {
      expect(coreCutSelectedRight.inCore).toBe(true);
      expect(coreCutSelectedRight.targets).toHaveLength(1);
      expect(coreCutSelectedRight.targets[0]!.span.tokenId).toBe('t2');
      expect(coreCutSelectedRight.targets[0]!.edge).toBe('start');
    }

    // 未选中时按指针在边界的左/右侧归属单个 Token，绝不联动相邻 Token
    const coreCutLeftSide = hitTestOverlayStage(geo, viewport, 248, geo.acousticCore.top + 20, data, editable);
    expect(coreCutLeftSide.kind).toBe('tokenEdge');
    if (coreCutLeftSide.kind === 'tokenEdge') {
      expect(coreCutLeftSide.targets).toHaveLength(1);
      expect(coreCutLeftSide.targets[0]!.span.tokenId).toBe('t1');
      expect(coreCutLeftSide.targets[0]!.edge).toBe('end');
    }
    const coreCutRightSide = hitTestOverlayStage(geo, viewport, 252, geo.acousticCore.top + 20, data, editable);
    expect(coreCutRightSide.kind).toBe('tokenEdge');
    if (coreCutRightSide.kind === 'tokenEdge') {
      expect(coreCutRightSide.targets).toHaveLength(1);
      expect(coreCutRightSide.targets[0]!.span.tokenId).toBe('t2');
      expect(coreCutRightSide.targets[0]!.edge).toBe('start');
    }

    // 单 Token 边界拖动自动夹紧不越过同行相邻 Token
    expect(tokenEdgeDragBounds(data.tokens, 't1', 'end')).toEqual({ minUs: 1_000_001, maxUs: 2_500_000 });
    expect(tokenEdgeDragBounds(data.tokens, 't2', 'start')).toEqual({ minUs: 2_500_000, maxUs: 3_999_999 });

    // 核心区非边界处为空白
    expect(hitTestOverlayStage(geo, viewport, 180, geo.acousticCore.top + 20, data, editable)).toEqual({
      kind: 'acousticEmpty',
      inLineBand: false,
    });

    // 注音带与 Token 体
    expect(hitTestOverlayStage(geo, viewport, 140, geo.rubyBar.top + 8, data, editable).kind).toBe('rubyBody');
    expect(hitTestOverlayStage(geo, viewport, 180, geo.tokenBar.top + 10, data, editable).kind).toBe('tokenBody');

    // 底部片段轨
    expect(hitTestOverlayStage(geo, viewport, 120, geo.clipsTop + 10, data, editable)).toEqual({
      kind: 'clipTrack',
      trackIndex: 0,
      bandId: 'c1',
    });
  });
});

describe('时间轴偏好持久化解析', () => {
  it('缺省与坏 JSON 回到默认值，越界 dB 范围安全夹紧', () => {
    expect(parseTimelinePreferences(null)).toEqual(DEFAULT_TIMELINE_PREFERENCES);
    expect(parseTimelinePreferences('{broken')).toEqual(DEFAULT_TIMELINE_PREFERENCES);
    const parsed = parseTimelinePreferences(
      JSON.stringify({
        viewMode: 'overlay',
        waveformSource: 'vocal',
        channelMode: 'stereo',
        showOnsets: true,
        showPitch: true,
        colorMap: 'viridis',
        spectrogramMinDb: -200,
        spectrogramMaxDb: -115,
        snapMode: 'onset',
        fixedPlayhead: true,
      }),
    );
    expect(parsed.viewMode).toBe('overlay');
    expect(parsed.waveformSource).toBe('vocal');
    expect(parsed.channelMode).toBe('stereo');
    expect(parsed.showOnsets).toBe(true);
    expect(parsed.showPitch).toBe(true);
    expect(parsed.colorMap).toBe('viridis');
    expect(parsed.spectrogramMinDb).toBe(-120);
    expect(parsed.spectrogramMaxDb).toBe(-25);
    expect(parsed.snapMode).toBe('onset');
    expect(parsed.fixedPlayhead).toBe(true);
  });
});
