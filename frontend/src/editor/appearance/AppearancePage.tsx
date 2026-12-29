import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AudioController } from '../audio/audio-controller';
import { NoAudioBar } from '../audio/NoAudioBar';
import { Transport } from '../audio/Transport';
import { clipTarget, lineTarget, MAX_TARGETS, tokenTarget, type AppearanceTarget } from '../model/appearance-targets';
import { isTimed, stepToken, type Selection } from '../model/lyrics';
import type { ContentTrack } from '../model/unified-tracks';
import { LocateSelectedLines } from './AppearanceScope';
import { PreviewPanel } from '../preview/PreviewPanel';
import type { EditorSession } from '../session/editor-session';
import { boxTimelineTargets, pickTimelineTargets } from '../model/timeline-targets';
import type { TimelineModifiers } from '../timeline/AcousticStage';
import { Timeline } from '../timeline/Timeline';
import { StatusBar } from '../workspace/StatusBar';
import { WorkLayout } from '../workspace/WorkLayout';
import { isEditing } from '../ui/is-editing';
import type { AppearanceStore } from './appearance-store';
import { useAppearancePanels, type AppearancePageProps } from './AppearancePanels';

/**
 * 外观页（整体设计 §5.4，W3 设计 §2.6、§2.7，W7 设计 §2.7）：左栏目标浏览器（歌词来源和编排对象），中栏成片预览，右栏检查器；
 * 底部是播放条与只读时间轴，点选或框选行、点选片段轨的片段同步目标。
 */
export function AppearancePage(props: AppearancePageProps) {
  const { session, store, audio } = props;
  const { state, view, orchestration, browser, inspector, quickPanel, dialogs, replay, fillReplacement, warning } = useAppearancePanels(props);
  const model = orchestration.model;
  const [loopLine, setLoopLine] = useState(false);
  const selectedLine = state.selection ? state.lines.find(l => l.id === state.selection!.lineId) : undefined;
  useAppearanceKeys(props);
  useEffect(() => {
    if (!audio) return;
    audio.setLoop(loopLine && selectedLine && isTimed(selectedLine) ? { startUs: selectedLine.startUs, endUs: selectedLine.endUs } : undefined);
  }, [audio, loopLine, selectedLine]);

  // 时间轴高亮：选中的行和文本单元；选中来源时高亮它的全部行，选中片段时高亮片段里的句子。
  const program = model?.programByBranch.get(state.branchId);
  const marked = useMemo(() => {
    const ids = new Set<string>();
    for (const t of view.targets) {
      if (t.kind === 'line') ids.add(t.lineId);
      else if (t.kind === 'token') ids.add(t.tokenId);
      else if (t.kind === 'branch' && t.branchId === state.branchId) for (const l of state.lines) ids.add(l.id);
      else if (t.kind === 'clip') for (const id of program?.clips?.find((c) => c.id === t.clipId)?.lineIds ?? []) ids.add(id);
    }
    return ids;
  }, [view.targets, state.branchId, state.lines, program]);

  const selectedBands = useMemo(() => {
    const first = view.targets[0];
    if (view.reselect) return;
    if (first?.kind === 'node') return { trackId: 'textBlock', ids: [first.nodeId] };
    if (first?.kind === 'clip') return { trackId: 'clip:' + first.branchId, ids: view.targets.flatMap(t => t.kind === 'clip' ? [t.clipId] : []) };
  }, [view.targets, view.reselect]);
  const pick = useCallback((target: AppearanceTarget, options: TimelineModifiers, branchId: string) => {
    const { targets, anchor } = pickTimelineTargets(
      { targets: store.state.targets, anchor: store.state.anchorKey }, target, options,
      session.linesOf(branchId), store.orchestrationModel, MAX_TARGETS,
    );
    store.setTargets(targets, anchor);
  }, [session, store]);
  const selectBand = useCallback((track: ContentTrack, id: string, options: TimelineModifiers) => {
    if (track.kind === 'textBlock') store.setTargets([{ kind: 'node', nodeId: id, includeDescendants: false }]);
    else if (track.kind === 'clip' && track.branchId) pick(clipTarget(track.branchId, id), options, track.branchId);
    else if (track.kind === 'prelude') store.requireReselection('前奏的时间与样式请到编排页编辑。');
  }, [store, pick]);

  const selectFromTimeline = useCallback(
    (selection: Selection, options: TimelineModifiers, branchId: string) => {
      const line = session.linesOf(branchId).find((l) => l.id === selection.lineId);
      if (!line) return;
      const target = selection.tokenId ? tokenTarget(line, selection.tokenId) : lineTarget(line);
      pick(target, options, branchId);
    },
    [session, pick],
  );

  const selectLines = useCallback(
    (lineIds: string[], options: TimelineModifiers, branchId: string) => {
      const ids = new Set(lineIds);
      const lines = session.linesOf(branchId).filter(l => ids.has(l.id));
      const { targets, anchor } = boxTimelineTargets(
        { targets: store.state.targets, anchor: store.state.anchorKey }, branchId,
        lines.map(line => line.id), options.additive, MAX_TARGETS,
      );
      store.setTargets(targets, anchor);
    },
    [session, store],
  );

  return (
    <WorkLayout
      page="appearance"
      className="appearance"
      stage="center"
      left={{
        label: '外观目标',
        content: browser,
      }}
      center={
        <section className="stage-canvas appearance-canvas">
          <PreviewPanel session={session} audio={audio} replay={replay} replacement={fillReplacement}
            titleAction={audio && view.targets.length > 1 && !view.reselect && (
              <LocateSelectedLines targets={view.targets} state={state} audio={audio} onLocate={timeUs => {
                if (store.state.targets === view.targets && session.state.linesByBranch === state.linesByBranch) audio.seek(timeUs);
              }} />
            )}
            warning={warning} />
        </section>
      }
      right={{ label: '外观检查器', quickPanel, content: inspector }}
      timeline={!!audio}
      dock={
        <>
          <NoAudioBar session={session} />
          {audio && (
            <Timeline
              key={state.summary.audioAssetId}
              audio={audio}
              page="appearance"
              session={session}
              orchestration={props.orchestration}
              onOpenOrchestration={props.onOpenOrchestration}
              selectionBranchId={state.branchId}
              selection={state.selection}
              frameRate={session.frameRate}
              marked={marked}
              onSelect={selectFromTimeline}
              onSelectLines={selectLines}
              selectedBands={selectedBands}
              onSelectBand={selectBand}
              leading={
                <Transport
                  audio={audio}
                  lines={state.lines}
                  loopLine={loopLine}
                  onLoopLine={setLoopLine}
                  loopAvailable={!!selectedLine && isTimed(selectedLine)}
                  help="空格 播放／暂停 · ↑↓ 选行 · ←→ 选文本单元"
                />
              }
            />
          )}
        </>
      }
      status={<StatusBar state={state} />}
    >
      {dialogs}
    </WorkLayout>
  );
}

// ── 快捷键 ──

/** 外观页快捷键（整体设计 §4）：空格播放，↑↓ 选行，←→ 选文本单元，Ctrl／⌘+Z、Shift+Z、Y、S。焦点在输入框里时让给输入框。 */
function useAppearanceKeys(options: {
  session: EditorSession;
  store: AppearanceStore;
  audio: AudioController | null;
  onUndo: () => void;
  onRedo: () => void;
  onSave: () => void;
}) {
  const latest = useRef(options);
  latest.current = options;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isEditing(event)) return;
      const { session, store, audio } = latest.current;
      const mod = event.ctrlKey || event.metaKey;
      const key = event.key.toLowerCase();
      if (mod && key === 'z') {
        event.preventDefault();
        if (event.shiftKey) latest.current.onRedo();
        else latest.current.onUndo();
        return;
      }
      if (mod && key === 'y') {
        event.preventDefault();
        latest.current.onRedo();
        return;
      }
      if (mod && key === 's') {
        event.preventDefault();
        latest.current.onSave();
        return;
      }
      if (mod) return;
      if (event.key === ' ') {
        if (event.target instanceof Element && event.target.closest('button:focus-visible, [role="tab"]:focus-visible, [role="switch"], input')) return;
        event.preventDefault();
        if (document.activeElement instanceof HTMLElement && document.activeElement !== document.body) document.activeElement.blur();
        audio?.toggle();
        return;
      }

      const { lines } = session.state;
      const only = store.state.targets.length === 1 ? store.state.targets[0]! : undefined;
      const current = only?.kind === 'line' || only?.kind === 'token' ? lines.find((l) => l.id === only.lineId) : undefined;
      if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        event.preventDefault();
        const index = current ? lines.indexOf(current) + (event.key === 'ArrowDown' ? 1 : -1) : 0;
        const line = lines[index];
        if (line) store.setTargets([lineTarget(line)]);
      } else if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && current) {
        event.preventDefault();
        const delta = event.key === 'ArrowRight' ? 1 : -1;
        const next = only?.kind === 'token' ? stepToken(lines, only.tokenId, delta) : current.tokens[0];
        const line = next && lines.find((l) => l.id === next.lineId);
        if (next && line) store.setTargets([tokenTarget(line, next.id)]);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
}
