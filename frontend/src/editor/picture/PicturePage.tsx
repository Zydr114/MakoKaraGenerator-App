import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { usePictureAppearance, type AppearancePageProps } from '../appearance/AppearancePanels';
import { NoAudioBar } from '../audio/NoAudioBar';
import { Transport } from '../audio/Transport';
import type { McpGrantStore } from '../collaboration/mcp-grants';
import { usePictureReview } from '../collaboration/ReviewDesk';
import { clipTarget, lineTarget, tokenTarget, type AppearanceTarget } from '../model/appearance-targets';
import type { ContentTrack } from '../model/unified-tracks';
import type { Selection } from '../model/lyrics';
import { usePictureOrchestration, timedSpan } from '../orchestration/OrchestrationPanels';
import { SceneCanvas } from '../orchestration/SceneCanvas';
import { previewTimeUs, type PreviewReplacement } from '../preview/PreviewPanel';
import { Timeline } from '../timeline/Timeline';
import type { TimelineModifiers } from '../timeline/AcousticStage';
import { useObjectUrl, useObservable } from '../ui/hooks';
import { StatusBar } from '../workspace/StatusBar';
import { WorkLayout } from '../workspace/WorkLayout';
import { ObjectBrowser, type RevealView } from './ObjectBrowser';
import { PictureLyrics } from './PictureLyrics';
import { PictureInspector, type SectionHandle } from './PictureInspector';
import type { PictureSelection } from './picture-selection';
import { usePictureKeys } from './picture-keys';
import '../theme/picture.css';

type PicturePageProps = AppearancePageProps & { selection: PictureSelection; mcp?: McpGrantStore };

const EMPTY: readonly AppearanceTarget[] = [];

/** 画面页只挂载一份工作区、预览和时间轴。两套面板提供控件与弹窗，不各自接管导航、循环和快捷键。 */
export function PicturePage(props: PicturePageProps) {
  const { audio, session, store, orchestration, selection } = props;
  const focus = useObservable(selection.state$);
  const view = useObservable(store.state$);
  const scene = useObservable(orchestration.state$);
  // 仅根据歌词页的明确跳转或已选时间轴色带选择初始面板，后续点选不抢走正在用的视图。
  const [initialView] = useState(() => selection.openingView);
  const revealViewRef = useRef<RevealView>(null);
  const effects = useRef<SectionHandle>(null);
  const [showTrial, setShowTrial] = useState(false);
  const [loop, setLoop] = useState(false);
  useLayoutEffect(() => selection.connect(), [selection]);

  const targets = focus.kind === 'targets' ? focus.targets : EMPTY;
  const only = targets.length === 1 ? targets[0] : undefined;
  const selectedClipIds = useMemo(() => targets.flatMap(t => t.kind === 'clip' ? [t.clipId] : []), [targets]);
  const onTargets = useCallback((next: readonly AppearanceTarget[], anchor?: string) => selection.choose(next, anchor), [selection]);
  // 片段成员、前奏目标只是高亮，跨来源也不能只改当前来源的子集。
  const layoutRestriction = view.trial ? '请先应用或取消模板试看。'
    : focus.kind !== 'targets' || targets.some(t => 'branchId' in t && t.branchId !== scene.branchId)
    ? '请先选择同一来源的歌词。'
    : selectedClipIds.length ? '请先选中要编排的片段内歌词。'
    : targets[0]?.kind === 'token' ? '请先回到本句调整布局。' : undefined;
  const onRevealNode = (id: string) => {
    selection.node(id);
    revealViewRef.current?.('structure');
  };
  const orch = usePictureOrchestration({
    ...props, store: orchestration,
    onOpenBlockAppearance: id => { selection.node(id); effects.current?.open(); },
  }, {
    onManageLeadIns: () => revealViewRef.current?.('assignment'),
    layoutRestriction, onRevealNode, selectedClipIds, applications: view.applications?.index,
    onSelectNode: id => selection.node(id),
    onSelectClips: ids => selection.choose(ids.map(id => clipTarget(scene.branchId, id))),
    onSelectBranch: branchId => selection.choose([{ kind: 'branch', branchId }]),
    onSelectLeadIn: id => selection.selectLeadIn(id),
    onSelectLeadInStyle: () => selection.selectLeadIn(),
    onSelectClipLines: clip => selection.lines(clip.lineIds, clip.lineIds[0]),
    onClearLines: () => selection.clearLines(),
  });
  const enabled = focus.kind === 'targets' && !view.reselect && view.targets === targets;
  const showingTrial = enabled && showTrial && !!view.trial;
  const style = usePictureAppearance(props, {
    enabled, onTargets, onRevealNode, effects, showingTrial, onShowTrial: setShowTrial,
    position: orch.position, layout: orch.layout,
  });
  const { lines, state } = orch;

  // 定位、播放时恢复成片，保留模板选择；再次切到“试看”时按新的播放头重新生成。
  useEffect(() => {
    if (!audio) return;
    const stopPlay = audio.state$.subscribe(s => { if (s.playing) setShowTrial(false); });
    const stopSeek = audio.timelineReset$.subscribe(() => setShowTrial(false));
    return () => { stopPlay(); stopSeek(); };
  }, [audio]);
  const trial = showingTrial && view.trial?.revision === session.latestRevision &&
    view.trial.timeUs === Math.round(previewTimeUs(audio)) && !audio?.playing ? view.trial : undefined;
  const imageUrl = useObjectUrl(trial?.frame);
  const replacement: PreviewReplacement | undefined = style.fillReplacement ?? (trial ? {
    title: `试看 · ${trial.templateName}`, imageUrl,
    placeholder: '正在生成试看画面……', error: trial.error,
    hint: `${trial.targetText} · 尚未应用。切回“当前”后可在画布上拖动。`,
  } : undefined);

  const marked = useMemo(() => {
    const ids = new Set(orch.marked);
    for (const target of targets) {
      if (!('branchId' in target) || target.branchId !== scene.branchId) continue;
      if (target.kind === 'branch') for (const line of lines) ids.add(line.id);
      if (target.kind === 'line') ids.add(target.lineId);
      if (target.kind === 'token') ids.add(target.tokenId);
    }
    return ids;
  }, [targets, scene.branchId, orch.marked, lines]);
  const anchor = only?.kind === 'token' ? { lineId: only.lineId, tokenId: only.tokenId } : orch.anchor;
  const span = useMemo(() => orch.loopSpan ?? timedSpan(lines,
    only?.kind === 'token' ? new Set([only.lineId]) : marked), [orch.loopSpan, only, lines, marked]);
  const startUs = span?.startUs;
  const endUs = span?.endUs;
  useEffect(() => {
    audio?.setLoop(loop && startUs !== undefined && endUs !== undefined ? { startUs, endUs } : undefined);
  }, [audio, loop, startUs, endUs]);
  useEffect(() => () => audio?.setLoop(undefined), [audio]);
  const pick = useCallback((value: Selection, options: TimelineModifiers, branchId: string) => {
    const line = session.linesOf(branchId).find(l => l.id === value.lineId);
    if (line) selection.pick(value.tokenId ? tokenTarget(line, value.tokenId) : lineTarget(line), options);
  }, [selection, session]);
  const box = useCallback((ids: string[], options: TimelineModifiers, branchId: string) =>
    selection.box(ids, options.additive, branchId), [selection]);
  const band = useCallback((track: ContentTrack, id: string, options: TimelineModifiers) => {
    if (track.kind === 'clip' && track.branchId) selection.pick(clipTarget(track.branchId, id), options);
    else if (track.kind === 'textBlock') selection.node(id);
    else if (track.kind === 'prelude') selection.selectLeadIn(id, track.branchId);
  }, [selection]);
  const review = usePictureReview(session, audio, props.mcp, enabled ? only : undefined, showingTrial || style.fillActive);
  useLayoutEffect(() => {
    if (review.active) orch.revealSideRef.current?.('right');
  }, [review.active, review.selected, orch.revealSideRef]);
  usePictureKeys(props, selection, orch.onDelete, review.active, review.history);

  const inspector = focus.kind === 'reselect'
    ? <div className="picture-reselect" role="status">{focus.message}</div>
    : focus.kind === 'targets' ? style.inspector : (
      <PictureInspector target={focus.kind === 'leadIn' ? focus.id : focus.branchId}>
        {orch.layout}
      </PictureInspector>
    );
  return (
    <WorkLayout
      page="picture" className="picture" stage="center"
      top={review.bar}
      revealSideRef={orch.revealSideRef}
      left={{ label: '画面对象', content: <ObjectBrowser revealViewRef={revealViewRef} revealSideRef={orch.revealSideRef} initialView={initialView}
        lyrics={<PictureLyrics session={session} selection={selection} store={orchestration} parts={orch} audio={review.history ? null : audio}>
          {style.browser}
        </PictureLyrics>}
        structure={orch.structure} assignment={orch.assignment} /> }}
      center={
        <section className="orch-canvas stage-canvas">
          {review.canvas ?? <SceneCanvas {...orch.canvasProps} onFocusLine={line => selection.lines([line.lineId], line.lineId, line.branchId)}
            picture={{
              drag: enabled && (only?.kind === 'line' || only?.kind === 'node') ? only.kind : 'none',
              replacement, warning: style.warning, replay: style.replay,
              onLayout: style.fillActive ? undefined : () => { store.endTrial(); setShowTrial(false); },
            }} />}
        </section>
      }
      right={review.active ? { label: '画面批注', content: review.inspector }
        : { label: '画面属性', quickPanel: style.quickPanel, content: inspector }}
      timeline={!review.history && !!audio}
      dock={review.history ? undefined : <>
        <NoAudioBar session={session} />
        {audio && <Timeline key={state.summary.audioAssetId} audio={audio} page="picture" session={session}
          annotationMarkers={review.markers}
          orchestration={orchestration} selectionBranchId={scene.branchId} selection={anchor}
          frameRate={session.frameRate} marked={marked} onSelect={pick} onSelectLines={box}
          selectedBands={orch.selectedBands} onSelectBand={band}
          help="点选句子、字或色带 · Shift 连选 · Ctrl／⌘ 加选 · 拖动空白处框选"
          leading={<Transport audio={audio} lines={lines} loopLine={loop} onLoopLine={setLoop}
            loopAvailable={!!span} loopLabel="循环选中" help="空格 播放／暂停 · ↑↓ 选句 · ←→ 选字" />}
        />}
      </>}
      status={<StatusBar state={state} />}
    >
      {orch.dialogs}
      {style.dialogs}
    </WorkLayout>
  );
}
