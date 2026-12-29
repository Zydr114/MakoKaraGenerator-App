import { useCallback, useEffect, useLayoutEffect, useMemo, useState, type ReactNode } from 'react';
import { usePictureAppearance, type AppearancePageProps } from '../appearance/AppearancePanels';
import { NoAudioBar } from '../audio/NoAudioBar';
import { Transport } from '../audio/Transport';
import { clipTarget, lineTarget, tokenTarget, type AppearanceTarget } from '../model/appearance-targets';
import type { ContentTrack } from '../model/unified-tracks';
import type { Selection } from '../model/lyrics';
import { usePictureOrchestration, timedSpan } from '../orchestration/OrchestrationPanels';
import { SceneCanvas } from '../orchestration/SceneCanvas';
import { previewTimeUs, type PreviewReplacement } from '../preview/PreviewPanel';
import { Timeline } from '../timeline/Timeline';
import type { TimelineModifiers } from '../timeline/AcousticStage';
import { Segmented } from '../ui/choices';
import { useObjectUrl, useObservable } from '../ui/hooks';
import { StatusBar } from '../workspace/StatusBar';
import { useWorkSide, WorkLayout } from '../workspace/WorkLayout';
import { PictureInspectorTabs, type PictureTab } from './PictureInspectorTabs';
import type { PictureSelection } from './picture-selection';
import { usePictureKeys } from './picture-keys';
import '../theme/picture.css';

type BrowserTab = 'lyrics' | 'structure' | 'assignment';
type PicturePageProps = AppearancePageProps & { selection: PictureSelection };

function ObjectBrowser({ selection, initialView, lyrics, structure, assignment }: {
  initialView: BrowserTab; selection: PictureSelection; lyrics: ReactNode; structure: ReactNode; assignment: ReactNode;
}) {
  const [tab, setTab] = useState<BrowserTab>(initialView);
  const side = useWorkSide();
  useEffect(() => selection.state$.subscribe(() => side?.hide()), [selection, side]);
  return (
    <div className="picture-browser">
      <Segmented<BrowserTab> label="浏览对象" size="sm" stretch value={tab} onChange={setTab}
        options={[{ value: 'lyrics', label: '歌词' }, { value: 'structure', label: '结构' }, { value: 'assignment', label: '分配' }]} />
      <div hidden={tab !== 'lyrics'}>{lyrics}</div>
      <div hidden={tab !== 'structure'}>{structure}</div>
      <div hidden={tab !== 'assignment'}>{assignment}</div>
    </div>
  );
}

const EMPTY: readonly AppearanceTarget[] = [];

/** 画面页只挂载一份工作区、预览和时间轴。两套面板提供控件与弹窗，不各自接管导航、循环和快捷键。 */
export function PicturePage(props: PicturePageProps) {
  const { audio, session, store, orchestration, selection } = props;
  const focus = useObservable(selection.state$);
  const view = useObservable(store.state$);
  const scene = useObservable(orchestration.state$);
  // 仅根据歌词页的明确跳转选择初始面板，后续点选不抢走正在用的视图。
  const [initialView] = useState(() => selection.openingView);
  const [tab, setTab] = useState<PictureTab>('layout');
  const [showTrial, setShowTrial] = useState(false);
  const [loop, setLoop] = useState(false);
  useLayoutEffect(() => selection.connect(), [selection]);

  const targets = focus.kind === 'targets' ? focus.targets : EMPTY;
  const only = targets.length === 1 ? targets[0] : undefined;
  const selectedClipIds = useMemo(() => targets.flatMap(t => t.kind === 'clip' ? [t.clipId] : []), [targets]);
  const onTargets = useCallback((next: readonly AppearanceTarget[], anchor?: string) => selection.choose(next, anchor), [selection]);
  // 片段成员、前奏目标只是高亮，跨来源也不能只改当前来源的子集。
  const layoutRestriction = focus.kind !== 'targets' || targets.some(t => 'branchId' in t && t.branchId !== scene.branchId)
    ? '请先选择同一来源的歌词。'
    : selectedClipIds.length ? '请先选中要编排的片段内歌词。'
    : targets[0]?.kind === 'token' ? '请先回到本句调整布局。' : undefined;
  const orch = usePictureOrchestration({
    ...props, store: orchestration,
    onOpenBlockAppearance: id => { selection.node(id); setTab('effect'); },
  }, {
    tab, layoutRestriction, selectedClipIds, applications: view.applications?.index,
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
    enabled, onTargets, tab, onTabChange: setTab, showingTrial, onShowTrial: setShowTrial,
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
  usePictureKeys(props, selection, orch.onDelete);

  const inspector = focus.kind === 'reselect'
    ? <div className="picture-reselect" role="status">{focus.message}</div>
    : focus.kind === 'targets' ? style.inspector : (
      <div className="picture-inspector">
        <PictureInspectorTabs value={tab} onChange={setTab}>{() => orch.layout}</PictureInspectorTabs>
      </div>
    );
  return (
    <WorkLayout
      page="picture" className="picture" stage="center"
      left={{ label: '画面对象', content: <ObjectBrowser selection={selection} initialView={initialView} lyrics={style.browser}
        structure={orch.structure} assignment={orch.assignment} /> }}
      center={
        <section className="orch-canvas stage-canvas">
          <SceneCanvas {...orch.canvasProps} onFocusLine={line => selection.lines([line.lineId], line.lineId, line.branchId)}
            picture={{
              drag: enabled && (only?.kind === 'line' || only?.kind === 'node') ? only.kind : 'none',
              replacement, warning: style.warning, replay: style.replay,
              onLayout: style.fillActive ? undefined : () => { store.endTrial(); setShowTrial(false); },
            }} />
        </section>
      }
      right={{ label: '画面属性', quickPanel: style.quickPanel, content: inspector }}
      timeline={!!audio}
      dock={<>
        <NoAudioBar session={session} />
        {audio && <Timeline key={state.summary.audioAssetId} audio={audio} page="picture" session={session}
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
