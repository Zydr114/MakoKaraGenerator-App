// 四个工作区共用同一时间窗口、轨道集合和交互。页面只提供对象选择与允许提交的编辑命令。
import { buildPerformerMarkers } from '../model/performers';
import type { EditorSession } from '../session/editor-session';
import type { OrchestrationStore } from '../orchestration/orchestration-store';
import type { ContentTrack } from '../model/unified-tracks';
import { stageLyrics, trackPage, type BandSelection } from './track-layout';
import { useTrackView, type TrackTarget } from './use-track-view';
import { MenuItem, MenuSection } from '../ui/Menu';
import { toast } from '../ui/feedback';
import '../theme/timeline-content.css';
import { memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import type { LyricBeatTarget } from '../../protocol';
import type { AudioController } from '../audio/audio-controller';
import { isTimed, type Selection } from '../model/lyrics';
import { hasRuby, rubyBands } from '../model/ruby-segments';
import { formatTime, type FrameRate } from '../model/time';
import {
  clampStart,
  endUs,
  fitViewport,
  follow,
  followFixedPlayhead,
  panByPixels,
  xOf,
  zoomAround,
  type Viewport,
} from '../model/timeline';
import { resizeTimeline, timelineLayout } from '../model/timeline-layout';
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
import { useObservable, useObservableShallow } from '../ui/hooks';
import { AcousticStage, type TimelineModifiers, type StageRubyTimeEdit, type StageTokenTimeEdit } from './AcousticStage';
import type { StageBand, StageClipTrack } from './acoustic-stage-draw';
import { BranchContextTracks } from './BranchContextTracks';
import { observeTimelinePalette, readTimelinePalette, type TimelinePalette } from '../theme/timeline';
import {
  loadTimelinePreferences,
  saveTimelinePreferences,
  type TimelinePreferences,
} from './timeline-preferences';
import { TimelineHeight } from './timeline-size';
import { TimelineMinimap } from './TimelineMinimap';
import { TimelineToolbar } from './TimelineToolbar';

export type TimelineBand = StageBand;
export type TimelineTrack = StageClipTrack;
export type TokenTimeEdit = StageTokenTimeEdit;
export type RubyTimeEdit = StageRubyTimeEdit;

const DEFAULT_SPAN_US = 12_000_000;
// 已加载的页面会在原页面卸载前就读取初值。直接共用上个时间轴的最新视野引用，
// 无需逐帧写缓存，换工程或换音频后自然失效。
const lastView = new WeakMap<AudioController, { viewport: RefObject<Viewport>; follow: RefObject<PlayheadFollowState> }>();

export const Timeline = memo(function Timeline(props: {
  page: 'lyrics' | 'orchestration' | 'appearance' | 'picture';
  audio: AudioController;
  session: EditorSession;
  orchestration: OrchestrationStore | null;
  selection?: Selection | undefined;
  selectionBranchId: string;
  selectedBands?: BandSelection | undefined;
  frameRate?: FrameRate | undefined;
  marked?: ReadonlySet<string> | undefined;
  onSelect: (selection: Selection, options: TimelineModifiers, branchId: string) => void;
  onSelectLines?: (lineIds: string[], options: TimelineModifiers, branchId: string) => void;
  onSelectBand?: (track: ContentTrack, bandId: string, options: TimelineModifiers) => void;
  onLineMenu?: (branchId: string, lineId: string, at: { x: number; y: number }) => void;
  /** 编排页打开前奏时定位到能看清提示的帧，其他页面仍使用轨道起点。 */
  onOpenLeadIn?: (branchId: string, id: string, seek: (us: number) => void) => void;
  onOpenOrchestration?: (() => void) | undefined;
  guardSwitch?: (run: () => void) => void;
  validateTimeDrag?: (() => boolean) | undefined;
  onCommitBranchLine?: (branchId: string, lineId: string, startUs: number, endUs: number) => void;
  onCommitBranchTokens?: (branchId: string, edits: TokenTimeEdit[]) => void;
  onCommitBranchRuby?: (branchId: string, edits: RubyTimeEdit[]) => void;
  onShiftBranchLine?: (branchId: string, lineId: string, deltaUs: number) => void;
  help?: string;
  /** 工具栏最前面的内容：播放条（Transport）。 */
  leading?: ReactNode;
  /** 歌词打轴连打期间当前正在演唱、尚未按 L 收尾的活动拍点。 */
  liveBeatTarget?: LyricBeatTarget | null | undefined;
}) {
  const audioState = useObservable(props.audio.state$);
  const timelineReset = useObservable(props.audio.timelineReset$);
  const dockHeight = useContext(TimelineHeight) ?? 384;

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
  const [remaining, setRemaining] = useState(0);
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

  // 音频元数据有时在容器首次测量后才到达。短音频初次显示时铺满绘图区。
  useLayoutEffect(() => {
    const vp = viewportRef.current;
    if (audioState.durationUs > 0 && vp.usPerPx * vp.widthPx > audioState.durationUs + 0.5) {
      const next = fitViewport(audioState.durationUs, vp.widthPx);
      viewportRef.current = next;
      setViewport(next);
    }
  }, [audioState.durationUs]);

  // 订阅声学分析引擎更新通知（Worker 产物到达即刷新画布）
  useEffect(() => {
    const engine = audioState.analysis;
    if (!engine) return;
    setAnalysisVersion(engine.version$.get());
    return engine.version$.subscribe((v) => setAnalysisVersion(v));
  }, [audioState.analysis]);

  useEffect(() => observeTimelinePalette(spectrogramBackdrop, setPalette), [spectrogramBackdrop]);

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

  const lyricsPage = props.page === 'lyrics';
  const {
    current, active, view, byId, tracks, capacity, references, scrollRef, status,
    activate, pick, expand, setPage, setHidden, branchId,
  } = useTrackView(props.audio, props.session, props.orchestration, viewport.widthPx * viewport.usPerPx,
    props.page, props.selection, props.selectedBands);
  const { lines, followSpans } = useMemo(() => stageLyrics(current), [current]);
  const { performers, branches, readOnly } = useObservableShallow(props.session.state$, state => ({
    performers: state.performers, branches: state.branches, readOnly: state.summary.isReadOnly,
  }));
  const source = current?.branch;
  const canEdit = lyricsPage && !readOnly;
  const editableId = canEdit && source?.editable ? source.branchId : undefined;
  const performerMarkers = useMemo(() => buildPerformerMarkers(
    branches?.find(b => b.id === source?.branchId), lines, performers,
  ), [branches, source, lines, performers]);
  const liveBeat = props.liveBeatTarget?.branchId === source?.branchId ? props.liveBeatTarget : undefined;
  const ruby = useMemo(() => hasRuby(lines) ? rubyBands(lines) : [], [lines]);
  const tokens = useMemo(() => source?.hasTimedTokens || lines.some(line => line.tokens.some(isTimed)), [source, lines]);
  const lineRows = useMemo(() => active?.rows.map(row => row.map(line => line.lineId)), [active]);
  const stageTracks = useMemo((): TimelineTrack[] | undefined => {
    if (!active || active.track.branch) return;
    const { id, empty } = active.track;
    return (active.bandRows.length ? active.bandRows : [[]]).map(bands => ({ id, empty, bands }));
  }, [active]);
  const { rowHeight, minimapHeight, referenceHeight, stageHeight } = timelineLayout(dockHeight, capacity);
  const pickedLine = view.picked?.selection;
  const selection = source?.branchId === props.selectionBranchId ? props.selection
    : view.picked?.trackId === current?.id ? pickedLine : undefined;
  const markedTrackId = pickedLine ? view.picked?.trackId : 'branch:' + props.selectionBranchId;
  const marked = useMemo(() => {
    if (pickedLine && view.picked?.trackId !== 'branch:' + props.selectionBranchId) {
      return new Set([pickedLine.tokenId ?? pickedLine.lineId]);
    }
    const item = props.selection ?? pickedLine;
    return props.marked ?? (item ? new Set([item.tokenId ?? item.lineId]) : undefined);
  }, [view.picked, props.selectionBranchId, pickedLine, props.marked, props.selection]);
  const geometry = useMemo(() => {
    const options = {
      totalHeight: stageHeight, rowHeight, showRuby: ruby.length > 0,
      showTokens: tokens || !!liveBeat, lineRowCount: lineRows?.length ?? 0, clipTrackCount: stageTracks?.length ?? 0,
    };
    const layout = computeOverlayStageGeometry({ ...options, page: view.page });
    const focus = liveBeat ?? (view.anchor?.trackId === current?.id ? view.anchor?.selection : undefined);
    const id = focus?.lineId ?? (view.anchor?.trackId === current?.id ? view.anchor?.id : undefined);
    if (!id || layout.pageCount === 1) return layout;
    const detail = !!focus?.segmentId || (!!focus?.tokenId && layout.page % layout.pagesPerRow > 0);
    const page = trackPage(active, id, layout.rowsPerPage, layout.pagesPerRow, detail);
    return layout.page === page ? layout : computeOverlayStageGeometry({ ...options, page });
  }, [active, current, stageHeight, rowHeight, ruby, tokens, liveBeat, lineRows, stageTracks, view.page, view.anchor]);

  // 首次默认选择不移动视口；之后选中目标变化且暂停时，才将目标温和滚入视野。
  useEffect(() => {
    const selectionKey = selection
      ? JSON.stringify([selection.lineId, selection.tokenId ?? null, selection.segmentId ?? null])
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

    if (props.audio.playing || !selection) return;
    const { lineId, tokenId, segmentId } = selection;
    const line = lines.find((l) => l.id === lineId);
    if (!line) return;
    selectionFollowRef.current = transition.state;
    const segment = segmentId
      ? ruby.find((b) => b.lineId === lineId && b.tokenId === tokenId && b.segmentId === segmentId)
      : undefined;
    const token = tokenId ? line?.tokens.find((t) => t.id === tokenId) : undefined;
    const lineSpan = line && isTimed(line) ? line : line ? followSpans?.get(line.id) : undefined;
    const start = segment?.startUs ?? (token && isTimed(token) ? token.startUs : lineSpan?.startUs);
    if (start === undefined) return;
    const vp = viewportRef.current;
    if (start >= vp.startUs && start <= endUs(vp)) return;
    const next = clampStart(follow(vp, start, 0.15), durationRef.current);
    viewportRef.current = next;
    setViewport(next);
  }, [selection, lines, followSpans, props.audio, audioState.playing, ruby]);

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
      const next = resizeTimeline(prev, widthPx, durationRef.current);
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
        const rect = (container.querySelector('.timeline-stage-base') ?? container).getBoundingClientRect();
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

  const onPan = useCallback((deltaPx: number) => {
    handleViewportChange(panByPixels(viewportRef.current, deltaPx, durationRef.current), true);
  }, [handleViewportChange]);
  const onReveal = useCallback((start: number, end: number) => {
    const vp = viewportRef.current;
    if (end <= vp.startUs || start >= endUs(vp)) handleViewportChange(clampStart(follow(vp, start, 0.15), durationRef.current), true);
  }, [handleViewportChange]);

  const selectBand = useCallback((track: ContentTrack, id: string, options: TimelineModifiers) => {
    const band = track.bands.find(item => item.id === id);
    if (!band) return;
    props.onSelectBand?.(track, id, options);
    if (!lyricsPage && !(props.page === 'appearance' && track.kind === 'prelude')) return;
    const store = props.orchestration;
    const open = props.onOpenOrchestration;
    if (!store || !open) return;
    toast(band.label + ' · ' + formatTime(band.startUs) + ' – ' + formatTime(band.endUs), {
      label: '到编排编辑',
      run: () => {
        store.projectSelection(track.branchId ?? store.state.branchId, {
          kind: track.kind === 'textBlock' ? 'node' : track.kind === 'clip' ? 'clip' : 'leadIn', id,
        });
        open();
      },
    });
  }, [props.onSelectBand, props.onOpenOrchestration, props.orchestration, props.page, lyricsPage]);

  const onPick = useCallback((trackId: string, id: string, options: TimelineModifiers, value?: Selection) => {
    const track = byId.get(trackId);
    if (!track) return;
    if (!track.branch) {
      pick({ trackId, id });
      selectBand(track, id, options);
      return;
    }
    const target = value ?? { lineId: id };
    pick({ trackId, id, selection: target });
    if (lyricsPage && trackId !== current?.id && track.branchId !== branchId) return;
    props.onSelect(target, options, track.branch.branchId);
  }, [byId, current, branchId, lyricsPage, props.onSelect, pick, selectBand]);

  const switchTrack = useCallback((trackId: string, target?: TrackTarget, startUs?: number) => {
    const track = byId.get(trackId);
    if (!track) return;
    const run = () => {
      if (props.session.isDisposed) return;
      if (track.branch) {
        const { branches, linesByBranch } = props.session.state;
        if (branches?.length ? !branches.some(item => item.id === track.branchId) : !linesByBranch[track.branch.branchId]) return;
        props.session.selectBranch(track.branch.branchId);
      }
      activate(track, target);
      if (target) {
        if (track.branch) props.onSelect(target.selection ?? { lineId: target.id }, { additive: false }, track.branch.branchId);
        else selectBand(track, target.id, { additive: false });
        pick(target);
      }
      if (target && track.kind === 'prelude' && track.branchId && props.onOpenLeadIn) {
        props.onOpenLeadIn(track.branchId, target.id, handleSeek);
      } else if (startUs !== undefined) handleSeek(startUs);
    };
    if (props.guardSwitch) props.guardSwitch(run);
    else run();
  }, [byId, props.session, props.guardSwitch, props.onSelect, props.onOpenLeadIn, selectBand, activate, pick, handleSeek]);
  const onOpenItem = useCallback((trackId: string, id: string, startUs: number, value?: Selection) =>
    switchTrack(trackId, { trackId, id, selection: value }, startUs), [switchTrack]);
  const box = useCallback((id: string, ids: string[], options: TimelineModifiers) => {
    if (!ids.length) return;
    pick();
    props.onSelectLines?.(ids, options, id);
  }, [props.onSelectLines, pick]);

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
        contentLayers={
          <MenuSection title={status ? '内容轨 · ' + status : '内容轨'} selectionMode="multiple"
            selectedKeys={tracks.filter(t => t === current || !view.hidden.has(t.id)).map(t => t.id)}
            onSelectionChange={keys => setHidden(new Set(tracks.filter(t =>
              t !== current && keys !== 'all' && !keys.has(t.id)).map(t => t.id)))}>
            {tracks.map(t => (
              <MenuItem key={t.id} id={t.id} disabled={t === current}
                description={[t === current ? '当前轨' : '', t.status].filter(Boolean).join(' · ')}>
                {t.name}
              </MenuItem>
            ))}
          </MenuSection>
        }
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

      <div className="timeline-canvas" ref={canvasContainerRef} style={{ height: dockHeight }}>
        <div className="timeline-track-head">
          <div className="timeline-overview-label">总览</div>
          <TimelineMinimap
            height={minimapHeight}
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
        </div>
        <div className="timeline-track-head">
          <div className="timeline-current" data-track-id={current?.id} title={current?.status ?? status ?? current?.name}>
            <span className="timeline-current-hint">当前轨{source?.timingMode === 'followPrimary' ? ' · 跟随' : ''}</span>
            <strong className="timeline-current-name">{current?.name ?? '波形'}</strong>
            {geometry.pageCount > 1 ? (
              <div className="timeline-page-control">
                <button type="button" aria-label="上一组" onClick={() => setPage((geometry.page + geometry.pageCount - 1) % geometry.pageCount)}>‹</button>
                <span aria-live="polite">{geometry.page + 1}/{geometry.pageCount}</span>
                <button type="button" aria-label="下一组" onClick={() => setPage((geometry.page + 1) % geometry.pageCount)}>›</button>
              </div>
            ) : <span className="timeline-current-hint">
              {remaining ? '下方还有 ' + remaining + ' 行' : current?.status ?? status}
            </span>}
          </div>
          <AcousticStage
            key={current?.id}
            lineRows={lineRows}
            trackName={current?.name}
            onChangePage={setPage}
            onOpenItem={(id, startUs, value) => current && onOpenItem(current.id, id, startUs, value)}
            geometry={geometry}
            viewport={viewport}
            durationUs={audioState.durationUs}
            playheadUs={playheadUs}
            playing={audioState.playing}
            readPlayheadUs={readPlayheadUs}
            palette={palette}
            prefs={prefs}
            lines={lines}
            rubyBands={ruby}
            selection={selection}
            performerMarkers={performerMarkers}
            marked={markedTrackId === current?.id ? marked : undefined}
            followSpans={followSpans}
            frameRate={props.frameRate}
            tracks={stageTracks}
            loop={audioState.loop}
            peaks={audioState.peaks}
            peaksFallback={audioState.peaksFallback}
            peaksError={audioState.peaksError}
            analysis={audioState.analysis}
            analysisVersion={analysisVersion}
            liveBeatTarget={liveBeat}
            playheadDetached={isPlayheadDetached(playheadFollow)}
            fixedPlayheadLocked={shouldAutoScrollFixedPlayhead(playheadFollow, audioState.playing)}
            onViewportChange={handleViewportChange}
            onWidthChange={handleWidthChange}
            onSeek={handleSeek}
            onReattachPlayhead={handleReattachPlayhead}
            onSelect={(value, mods) => current && onPick(current.id, value.lineId, mods, value)}
            validateTimeDrag={props.validateTimeDrag}
            onCommitTokens={editableId && props.onCommitBranchTokens ? edits => props.onCommitBranchTokens!(editableId, edits) : undefined}
            onCommitLine={editableId && props.onCommitBranchLine ? (id, a, b) => props.onCommitBranchLine!(editableId, id, a, b) : undefined}
            onShiftLine={editableId && props.onShiftBranchLine ? (id, delta) => props.onShiftBranchLine!(editableId, id, delta) : undefined}
            onCommitRuby={editableId && props.onCommitBranchRuby ? edits => props.onCommitBranchRuby!(editableId, edits) : undefined}
            onSelectLines={source && props.onSelectLines ? (ids, mods) => box(source.branchId, ids, mods) : undefined}
            onLineMenu={source && props.onLineMenu ? (id, at) => props.onLineMenu!(source.branchId, id, at) : undefined}
            onSelectBand={onPick}
          />
        </div>
        <div className="timeline-reference" style={{ height: referenceHeight }}>
          <BranchContextTracks
            content={references}
            scrollRef={scrollRef}
            onRemainingRows={setRemaining}
            markedTrackId={markedTrackId}
            rowHeight={rowHeight}
            expanded={view.expanded}
            onExpand={expand}
            onActivate={switchTrack}
            onPick={onPick}
            onLineMenu={props.onLineMenu}
            onOpenItem={onOpenItem}
            onPan={onPan}
            onReveal={onReveal}
            onBox={props.onSelectLines ? box : undefined}
            marked={marked}
            viewport={viewport}
            playheadUs={playheadUs}
            playing={audioState.playing}
            readPlayheadUs={readPlayheadUs}
            palette={palette}
            snapMode={prefs.snapMode}
            frameRate={props.frameRate}
            onsetsUs={onsetsUs}
            validateTimeDrag={props.validateTimeDrag}
            onCommitBranchLine={canEdit ? props.onCommitBranchLine : undefined}
            onCommitBranchTokens={canEdit ? props.onCommitBranchTokens : undefined}
            onCommitBranchRuby={canEdit ? props.onCommitBranchRuby : undefined}
            onShiftBranchLine={canEdit ? props.onShiftBranchLine : undefined}
          />
        </div>
      </div>
    </div>
  );
});
