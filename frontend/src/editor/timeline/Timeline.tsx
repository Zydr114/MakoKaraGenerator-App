// 时间轴容器：组装紧凑下拉工具栏、16px 顶部 Minimap、分层 Canvas 覆盖式声学舞台与默认紧凑可滚动的多分支参考轨。
// 三页复用（歌词页、编排页、外观页），严格向后兼容既有 Props 契约与冒烟测试钩子。

import type { PerformerMarkers } from '../model/performers';
import { memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import type { LyricBeatTarget } from '../../protocol';
import type { AudioController } from '../audio/audio-controller';
import type { BranchTrackModel } from '../model/branch-tracks';
import type { LineTrack } from '../model/line-tracks';
import { isTimed, type EditorLine, type Selection } from '../model/lyrics';
import { hasRuby, rubyBands } from '../model/ruby-segments';
import type { FrameRate } from '../model/time';
import {
  clampStart,
  endUs,
  fitViewport,
  follow,
  followFixedPlayhead,
  maxUsPerPxForDuration,
  panByPixels,
  xOf,
  zoomAround,
  type Viewport,
} from '../model/timeline';
import { computeOverlayStageGeometry } from '../model/timeline-overlay-layout';
import { advanceTimelineSelectionFollow, type TimelineSelectionFollowState } from '../model/timeline-selection-follow';
import {
  applyPlayheadViewport,
  createPlayheadFollowState,
  isPlayheadDetached,
  onExplicitSeek,
  onManualBrowse,
  reattachPlayhead,
  setFixedPlayheadEnabled,
  shouldAutoScrollFixedPlayhead,
  type PlayheadFollowState,
} from '../model/timeline-playhead';
import { useObservable } from '../ui/hooks';
import { AcousticStage, type StageRubyTimeEdit, type StageTokenTimeEdit } from './AcousticStage';
import type { StageBand, StageClipTrack } from './acoustic-stage-draw';
import { BranchContextTracks } from './BranchContextTracks';
import { readTimelinePalette, type TimelinePalette } from './timeline-palette';
import {
  loadTimelinePreferences,
  saveTimelinePreferences,
  type TimelinePreferences,
} from './timeline-preferences';
import { TimelineHeight } from './timeline-size';
import { MINIMAP_HEIGHT, TimelineMinimap } from './TimelineMinimap';
import { TimelineToolbar } from './TimelineToolbar';
import './timeline.css';

export type TimelineBand = StageBand;
export type TimelineTrack = StageClipTrack;
export type TokenTimeEdit = StageTokenTimeEdit;
export type RubyTimeEdit = StageRubyTimeEdit;

const DEFAULT_SPAN_US = 12_000_000;
// 已加载的页面会在原页面卸载前就读取初值。直接共用上个时间轴的最新视野引用，
// 无需逐帧写缓存，换工程或换音频后自然失效。
const lastView = new WeakMap<AudioController, { viewport: RefObject<Viewport>; follow: RefObject<PlayheadFollowState> }>();

function legacyLineTracksToBranchModels(tracks: readonly LineTrack[] | undefined): BranchTrackModel[] {
  if (!tracks || tracks.length === 0) return [];
  return tracks.map((track) => ({
    branchId: track.branchId,
    name: track.name,
    role: track.name === '主歌词' ? 'primary' : 'translation',
    timingMode: track.editable ? 'independent' : track.lines.some((l) => l.follow) ? 'followPrimary' : 'none',
    isPrimary: track.name === '主歌词',
    editable: track.editable,
    empty: track.empty,
    lines: track.lines.map((line) => ({
      lineId: line.lineId,
      text: line.text,
      startUs: line.startUs,
      endUs: line.endUs,
      follow: line.follow,
      tokens: [],
      ruby: [],
    })),
    hasTimedTokens: false,
    hasTimedRuby: false,
  }));
}

export const Timeline = memo(function Timeline(props: {
  audio: AudioController;
  lines: readonly EditorLine[];
  selection?: Selection | undefined;
  frameRate?: FrameRate | undefined;
  /** additive：按着 Ctrl／⌘／Shift 点选，用于外观页的多选。 */
  onSelect: (selection: Selection, options: { additive: boolean }) => void;
  /** 在按下时捕获，松手提交前检查时间轴是否仍对应同一份歌词。 */
  validateTimeDrag?: (() => boolean) | undefined;
  /** 不提供这两个回调时时间轴只读：边界不能拖，点选只改变选择（外观页）。 */
  onCommitTokens?: (edits: TokenTimeEdit[]) => void;
  onCommitLine?: (lineId: string, startUs: number, endUs: number) => void;
  /** 整行平移回调（拖行顶条块体触发 lyrics.shiftLine）。 */
  onShiftLine?: (lineId: string, deltaUs: number) => void;
  /** 歌词页：当前来源有注音时在元素轨上方浮现注音带；提供 onCommitRuby 时片段边界可拖。 */
  showRuby?: boolean;
  onCommitRuby?: (edits: RubyTimeEdit[]) => void;
  /** 新版多分支完整模型（Focus + Context）。 */
  branchTracks?: readonly BranchTrackModel[] | undefined;
  onCommitBranchLine?: (branchId: string, lineId: string, startUs: number, endUs: number) => void;
  onCommitBranchTokens?: (branchId: string, edits: TokenTimeEdit[]) => void;
  onCommitBranchRuby?: (branchId: string, edits: RubyTimeEdit[]) => void;
  onShiftBranchLine?: (branchId: string, lineId: string, deltaUs: number) => void;
  onOpenBranch?: (branchId: string) => void;
  onOpenBranchLine?: (branchId: string, lineId: string) => void;
  /** 旧版翻译行轨/主歌词参考轨（若未传 branchTracks 则自动降级适配）。 */
  lineTracks?: readonly LineTrack[] | undefined;
  onCommitTrackLine?: (branchId: string, lineId: string, startUs: number, endUs: number) => void;
  onOpenTrackLine?: (branchId: string, lineId: string) => void;
  /** 当前来源跟随主歌词时，行顶条里已关联的行画在主歌词行的位置（虚线框，不能拖）。 */
  followSpans?: ReadonlyMap<string, { startUs: number; endUs: number }> | undefined;
  /** 多选时高亮的行和文本单元 ID（外观页）；提供时代替 selection 决定高亮。 */
  marked?: ReadonlySet<string> | undefined;
  performerMarkers?: PerformerMarkers | undefined;
  /** 只读时在声学空白处拖动框选：与时间范围相交的行（外观页/编排页）。 */
  onSelectLines?: (lineIds: string[], options: { additive: boolean }) => void;
  /** 提供时在声学舞台下方依次加几条色块轨（编排页的片段轨、前奏轨）。 */
  tracks?: readonly TimelineTrack[] | undefined;
  onSelectBand?: (trackId: string, bandId: string) => void;
  /** 工具栏的操作说明（保留兼容）。 */
  help?: string;
  /** 工具栏最前面的内容：播放条（Transport）。 */
  leading?: ReactNode;
  /** 歌词打轴连打期间当前正在演唱、尚未按 L 收尾的活动拍点。 */
  liveBeatTarget?: LyricBeatTarget | null | undefined;
}) {
  const audioState = useObservable(props.audio.state$);
  const timelineReset = useObservable(props.audio.timelineReset$);
  const dockHeight = useContext(TimelineHeight);

  const [prefs, setPrefs] = useState<TimelinePreferences>(() => loadTimelinePreferences());
  const [playheadFollow, setPlayheadFollow] = useState<PlayheadFollowState>(() => {
    const saved = lastView.get(props.audio)?.follow.current;
    return saved?.enabled === prefs.fixedPlayhead ? saved : createPlayheadFollowState(prefs.fixedPlayhead);
  });
  const [viewport, setViewport] = useState<Viewport>(() => lastView.get(props.audio)?.viewport.current ?? {
    startUs: 0,
    usPerPx: DEFAULT_SPAN_US / 1000,
    widthPx: 1000,
  });
  const [playheadUs, setPlayheadUs] = useState(() => props.audio.playheadUs());
  const [analysisVersion, setAnalysisVersion] = useState(0);
  const selectionFollowRef = useRef<TimelineSelectionFollowState>({ initialized: false });

  const spectrogramBackdrop = prefs.viewMode === 'spectrogram' || prefs.viewMode === 'overlay';
  const [palette, setPalette] = useState<TimelinePalette>(() => readTimelinePalette(spectrogramBackdrop));

  const canvasContainerRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef(viewport);
  viewportRef.current = viewport;
  const playheadFollowRef = useRef(playheadFollow);
  playheadFollowRef.current = playheadFollow;
  useLayoutEffect(() => {
    lastView.set(props.audio, { viewport: viewportRef, follow: playheadFollowRef });
  }, [props.audio]);
  const durationRef = useRef(audioState.durationUs);
  durationRef.current = audioState.durationUs;
  /** 播放期间单帧冻结的时间戳：保证视口与播放头、波形分色在同一帧内严格共用完全一致的时间，彻底杜绝抖动。 */
  const livePlayheadUsRef = useRef(playheadUs);
  const playingRef = useRef(audioState.playing);
  playingRef.current = audioState.playing;

  const updatePrefs = useCallback((patch: Partial<TimelinePreferences>) => {
    setPrefs((prev) => {
      const next = { ...prev, ...patch };
      saveTimelinePreferences(next);
      return next;
    });
    if (patch.fixedPlayhead !== undefined) {
      setPlayheadFollow((prev) => setFixedPlayheadEnabled(prev, patch.fixedPlayhead!));
    }
  }, []);

  // 订阅声学分析引擎更新通知（Worker 产物到达即刷新画布）
  useEffect(() => {
    const engine = audioState.analysis;
    if (!engine) return;
    setAnalysisVersion(engine.version$.get());
    return engine.version$.subscribe((v) => setAnalysisVersion(v));
  }, [audioState.analysis]);

  // 监听 M3 主题/明暗模式/字体变化与频谱底色切换，实时重读强类型调色板
  useEffect(() => {
    let active = true;
    const refresh = () => {
      if (!active) return;
      setPalette(readTimelinePalette(spectrogramBackdrop));
    };
    refresh();
    const observer = new MutationObserver(refresh);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'data-mode'] });
    const fontSet = document.fonts;
    fontSet?.addEventListener?.('loadingdone', refresh);
    void fontSet?.ready?.then(refresh);
    return () => {
      active = false;
      observer.disconnect();
      fontSet?.removeEventListener?.('loadingdone', refresh);
    };
  }, [spectrogramBackdrop]);

  // 显式 seek / 循环回绕时同步静态播放头位置
  useEffect(() => {
    const nowUs = props.audio.playheadUs();
    livePlayheadUsRef.current = nowUs;
    setPlayheadUs(nowUs);
  }, [props.audio, timelineReset, audioState.playing]);

  // 播放期间的视口跟随循环（单一时间戳驱动：视口 startUs 与播放头位置同帧严格锁死，零抖动）
  useEffect(() => {
    if (!audioState.playing) return;
    let raf = 0;
    const tick = () => {
      const nowUs = props.audio.playheadUs();
      livePlayheadUsRef.current = nowUs;
      const nextVp = applyPlayheadViewport(
        viewportRef.current,
        nowUs,
        true,
        playheadFollowRef.current,
        durationRef.current,
      );
      if (Math.abs(nextVp.startUs - viewportRef.current.startUs) >= 0.5) {
        viewportRef.current = nextVp;
        setViewport(nextVp);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [audioState.playing, props.audio]);

  const rubyShown = useMemo(() => !!props.showRuby && hasRuby(props.lines), [props.showRuby, props.lines]);
  const ruby = useMemo(() => (rubyShown ? rubyBands(props.lines) : []), [rubyShown, props.lines]);

  const effectiveBranchTracks = useMemo(
    () => props.branchTracks ?? legacyLineTracksToBranchModels(props.lineTracks),
    [props.branchTracks, props.lineTracks],
  );

  // 计算主声学舞台高度：扣除顶部 Minimap 与下方紧凑分支轨占高，其余空间全归主声学舞台
  const stageTargetTotalHeight = useMemo(() => {
    if (dockHeight === undefined) return undefined;
    const reservedBranches = Math.min(110, effectiveBranchTracks.length * 26);
    return Math.max(126, dockHeight - MINIMAP_HEIGHT - reservedBranches);
  }, [dockHeight, effectiveBranchTracks.length]);

  const geometry = useMemo(
    () =>
      computeOverlayStageGeometry({
        showRuby: rubyShown,
        clipTrackCount: props.tracks?.length ?? 0,
        totalHeight: stageTargetTotalHeight,
      }),
    [rubyShown, props.tracks?.length, stageTargetTotalHeight],
  );

  // 首次默认选择不移动视口；之后选中目标变化且暂停时，才将目标温和滚入视野。
  useEffect(() => {
    const selectionKey = props.selection
      ? JSON.stringify([props.selection.lineId, props.selection.tokenId ?? null, props.selection.segmentId ?? null])
      : undefined;
    const transition = advanceTimelineSelectionFollow(
      selectionFollowRef.current,
      selectionKey,
      props.audio.playing,
    );
    if (!transition.shouldFollow) {
      selectionFollowRef.current = transition.state;
      return;
    }

    if (props.audio.playing || !props.selection) return;
    const { lineId, tokenId, segmentId } = props.selection;
    const line = props.lines.find((l) => l.id === lineId);
    if (!line) return;
    selectionFollowRef.current = transition.state;
    const segment = segmentId
      ? ruby.find((b) => b.lineId === lineId && b.tokenId === tokenId && b.segmentId === segmentId)
      : undefined;
    const token = tokenId ? line?.tokens.find((t) => t.id === tokenId) : undefined;
    const lineSpan = line && isTimed(line) ? line : line ? props.followSpans?.get(line.id) : undefined;
    const start = segment?.startUs ?? (token && isTimed(token) ? token.startUs : lineSpan?.startUs);
    if (start === undefined) return;
    const vp = viewportRef.current;
    if (start >= vp.startUs && start <= endUs(vp)) return;
    const next = clampStart(follow(vp, start, 0.15), durationRef.current);
    viewportRef.current = next;
    setViewport(next);
  }, [props.selection, props.lines, props.followSpans, props.audio, audioState.playing, ruby]);

  const handleViewportChange = useCallback(
    (next: Viewport, manualBrowse: boolean) => {
      viewportRef.current = next;
      setViewport(next);
      if (manualBrowse) {
        setPlayheadFollow((prev) => onManualBrowse(prev, props.audio.playing));
      }
    },
    [props.audio],
  );

  const handleMinimapViewportChange = useCallback(
    (next: Viewport) => {
      handleViewportChange(next, true);
    },
    [handleViewportChange],
  );

  const handleWidthChange = useCallback((widthPx: number) => {
    setViewport((prev) => {
      if (prev.widthPx === widthPx) return prev;
      const dur = durationRef.current;
      const max = dur > 0 ? maxUsPerPxForDuration(dur, widthPx) : prev.usPerPx;
      const usPerPx = Math.min(prev.usPerPx, max);
      const next: Viewport = dur > 0 && usPerPx >= max ? { startUs: 0, usPerPx, widthPx } : { ...prev, usPerPx, widthPx };
      viewportRef.current = next;
      return next;
    });
  }, []);

  const handleSeek = useCallback(
    (us: number) => {
      props.audio.seek(us);
      livePlayheadUsRef.current = us;
      setPlayheadUs(us);
      setPlayheadFollow((prev) => onExplicitSeek(prev));
    },
    [props.audio],
  );

  const handleReattachPlayhead = useCallback(() => {
    const nowUs = props.audio.playheadUs();
    livePlayheadUsRef.current = nowUs;
    setPlayheadUs(nowUs);
    setPlayheadFollow((prev) => reattachPlayhead(prev));
    const next = followFixedPlayhead(viewportRef.current, nowUs, playheadFollowRef.current.anchorRatio);
    viewportRef.current = next;
    setViewport(next);
  }, [props.audio]);

  const zoom = useCallback(
    (factor: number) => {
      const vp = viewportRef.current;
      const dur = durationRef.current;
      const nowUs = playingRef.current ? livePlayheadUsRef.current : props.audio.playheadUs();
      const anchor = Math.min(vp.widthPx, Math.max(0, xOf(vp, nowUs)));
      const locked = shouldAutoScrollFixedPlayhead(playheadFollowRef.current, playingRef.current);
      const zoomed = zoomAround(vp, factor, anchor, dur);
      const next = locked ? zoomed : clampStart(zoomed, dur);
      viewportRef.current = next;
      setViewport(next);
    },
    [props.audio],
  );

  const fitAll = useCallback(() => {
    if (durationRef.current <= 0) return;
    const next = fitViewport(durationRef.current, viewportRef.current.widthPx);
    viewportRef.current = next;
    setViewport(next);
    setPlayheadFollow((prev) => onManualBrowse(prev, props.audio.playing));
  }, [props.audio]);

  const readPlayheadUs = useCallback(
    () => (playingRef.current ? livePlayheadUsRef.current : props.audio.playheadUs()),
    [props.audio],
  );

  // 整个时间轴画布区统一接管滚轮：
  // - Ctrl/⌘ + 滚轮（含触控板双指捏合）：无上限/无卡顿即时缩放，Minimap/声学舞台/多分支轨全域有效
  // - 普通滚轮：若指针在可纵向滚动的多分支区内且垂直滚动，则交由浏览器滚动分支列表；其余一律横向平移视口
  useEffect(() => {
    const container = canvasContainerRef.current;
    if (!container) return;
    const wheelPixels = (delta: number, deltaMode: number) =>
      deltaMode === 1 ? delta * 16 : deltaMode === 2 ? delta * 400 : delta;

    const onWheel = (event: WheelEvent) => {
      const dy = wheelPixels(event.deltaY, event.deltaMode);
      const dx = wheelPixels(event.deltaX, event.deltaMode);

      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        if (dy === 0) return;
        const rect = container.getBoundingClientRect();
        const clampedDy = Math.max(-240, Math.min(240, dy));
        const factor = Math.exp(clampedDy * 0.0024);
        const vp = viewportRef.current;
        const dur = durationRef.current;
        const locked = shouldAutoScrollFixedPlayhead(playheadFollowRef.current, playingRef.current);
        const anchorX = locked
          ? xOf(vp, livePlayheadUsRef.current)
          : Math.max(0, Math.min(rect.width, event.clientX - rect.left));
        const zoomed = zoomAround(vp, factor, anchorX, dur);
        const next = locked ? zoomed : clampStart(zoomed, dur);
        viewportRef.current = next;
        setViewport(next);
        return;
      }

      // 若在可滚动的多分支参考轨内做纵向滚动，允许正常上下滚动查看分支
      const target = event.target as HTMLElement | null;
      const branchScroll = target?.closest?.('.timeline-branches-scroll') as HTMLElement | null;
      if (
        branchScroll &&
        !event.shiftKey &&
        branchScroll.scrollHeight > branchScroll.clientHeight + 1 &&
        Math.abs(dy) >= Math.abs(dx)
      ) {
        return;
      }

      event.preventDefault();
      const panPx = Math.abs(dx) > Math.abs(dy) ? dx : dy;
      if (panPx === 0) return;
      const next = panByPixels(viewportRef.current, panPx, durationRef.current);
      viewportRef.current = next;
      setViewport(next);
      setPlayheadFollow((prev) => onManualBrowse(prev, playingRef.current));
    };

    container.addEventListener('wheel', onWheel, { passive: false });
    return () => container.removeEventListener('wheel', onWheel);
  }, []);

  const visibleSeconds = (viewport.widthPx * viewport.usPerPx) / 1_000_000;
  const spanText =
    visibleSeconds < 1
      ? `${Math.round(visibleSeconds * 1000)}ms`
      : `${visibleSeconds < 10 ? visibleSeconds.toFixed(1) : Math.round(visibleSeconds)}s`;

  const onsetsUs = prefs.snapMode === 'onset' ? audioState.analysis?.getOnsetsUs() : undefined;

  const zoomIn = useCallback(() => zoom(1 / 1.5), [zoom]);
  const zoomOut = useCallback(() => zoom(1.5), [zoom]);

  return (
    <div className="timeline">
      <TimelineToolbar
        leading={props.leading}
        prefs={prefs}
        onUpdatePrefs={updatePrefs}
        hasFrameRate={!!props.frameRate}
        hasAudio={audioState.durationUs > 0}
        analysisUnavailableReason={audioState.analysis?.reason}
        spanText={spanText}
        onZoomIn={zoomIn}
        onZoomOut={zoomOut}
        onFitAll={fitAll}
      />

      <div className="timeline-canvas" ref={canvasContainerRef}>
        <TimelineMinimap
          durationUs={audioState.durationUs}
          viewport={viewport}
          playheadUs={playheadUs}
          playing={audioState.playing}
          readPlayheadUs={readPlayheadUs}
          peaks={audioState.peaks}
          analysis={audioState.analysis}
          analysisVersion={analysisVersion}
          palette={palette}
          onViewportChange={handleMinimapViewportChange}
        />

        <AcousticStage
          geometry={geometry}
          viewport={viewport}
          durationUs={audioState.durationUs}
          playheadUs={playheadUs}
          playing={audioState.playing}
          readPlayheadUs={readPlayheadUs}
          palette={palette}
          prefs={prefs}
          lines={props.lines}
          rubyBands={ruby}
          selection={props.selection}
          performerMarkers={props.performerMarkers}
          marked={props.marked}
          followSpans={props.followSpans}
          frameRate={props.frameRate}
          tracks={props.tracks}
          loop={audioState.loop}
          peaks={audioState.peaks}
          peaksFallback={audioState.peaksFallback}
          peaksError={audioState.peaksError}
          analysis={audioState.analysis}
          analysisVersion={analysisVersion}
          liveBeatTarget={props.liveBeatTarget}
          playheadDetached={isPlayheadDetached(playheadFollow)}
          fixedPlayheadLocked={shouldAutoScrollFixedPlayhead(playheadFollow, audioState.playing)}
          onViewportChange={handleViewportChange}
          onWidthChange={handleWidthChange}
          onSeek={handleSeek}
          onReattachPlayhead={handleReattachPlayhead}
          onSelect={props.onSelect}
          validateTimeDrag={props.validateTimeDrag}
          onCommitTokens={props.onCommitTokens}
          onCommitLine={props.onCommitLine}
          onShiftLine={props.onShiftLine}
          onCommitRuby={props.onCommitRuby}
          onSelectLines={props.onSelectLines}
          onSelectBand={props.onSelectBand}
        />

        <BranchContextTracks
          tracks={effectiveBranchTracks}
          viewport={viewport}
          playheadUs={playheadUs}
          playing={audioState.playing}
          readPlayheadUs={readPlayheadUs}
          palette={palette}
          snapMode={prefs.snapMode}
          frameRate={props.frameRate}
          onsetsUs={onsetsUs}
          validateTimeDrag={props.validateTimeDrag}
          onCommitBranchLine={props.onCommitBranchLine ?? props.onCommitTrackLine}
          onCommitBranchTokens={props.onCommitBranchTokens}
          onCommitBranchRuby={props.onCommitBranchRuby}
          onShiftBranchLine={props.onShiftBranchLine}
          onOpenBranch={props.onOpenBranch}
          onOpenBranchLine={props.onOpenBranchLine ?? props.onOpenTrackLine}
        />
      </div>
    </div>
  );
});
