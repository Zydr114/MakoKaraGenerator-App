import { useCallback, useEffect, useRef, useState } from 'react';
import type { AudioController } from '../audio/audio-controller';
import { NoAudioBar } from '../audio/NoAudioBar';
import { Transport } from '../audio/Transport';
import type { ContentTrack } from '../model/unified-tracks';
import type { Selection } from '../model/lyrics';
import type { StructureSection } from '../model/orchestration';
import { Timeline } from '../timeline/Timeline';
import { StatusBar } from '../workspace/StatusBar';
import { WorkLayout } from '../workspace/WorkLayout';
import { isEditing } from '../ui/is-editing';
import type { OrchestrationStore } from './orchestration-store';
import { SceneCanvas } from './SceneCanvas';
import { useOrchestrationParts, type OrchestrationPageProps } from './OrchestrationPanels';

const TIMELINE_HELP = '点选句子（Shift／Ctrl 扩展成连续几句）· 行轨空白处拖动框选 · 右键歌词添加前奏提示 · 双击前奏定位';

/**
 * 编排页（整体设计 §5.3，W4 设计 §2.6、§10～§14，界面改版稿件 #orchestration）：左栏上面是画面结构，下面是歌词片段和前奏提示；
 * 中栏是画布（工具栏、成片预览与叠加层），右栏是前奏、片段、句子或节点的属性；底部是播放条与只读时间轴（分配来源的行、片段轨和前奏轨）。
 * 编排直接生效，撤销靠工程历史（整体设计 §11）。
 */
export function OrchestrationPage(props: OrchestrationPageProps) {
  const { session, store, audio } = props;
  const { structure, revealSideRef, openLineMenu, previewLeadIn, canvasProps, layout, dialogs, onDelete, sections, state, lines, anchor, marked, view, loopSpan, selectedBands } = useOrchestrationParts(props);
  const [loopLine, setLoopLine] = useState(false);
  // 仅在进入页面时跟随新选中的字或句，保留编排自己的多选和结构目标。
  useEffect(() => store.followCurrentLine(), [store]);
  useEffect(() => {
    if (!audio) return;
    audio.setLoop(loopLine && loopSpan ? loopSpan : undefined);
  }, [audio, loopLine, loopSpan]);
  const clickLine = useCallback((selection: Selection, options: { additive: boolean }, branchId: string) => {
    if (branchId !== store.state.branchId) store.setBranch(branchId);
    store.clickLine(selection.lineId, options.additive, selection.tokenId);
  }, [store]);
  const boxLines = useCallback((ids: string[], options: { additive: boolean }, branchId: string) => {
    if (branchId !== store.state.branchId) store.setBranch(branchId);
    store.selectLines(ids, options.additive);
  }, [store]);
  const selectBand = useCallback((track: ContentTrack, id: string) => {
    if (track.branchId && track.branchId !== store.state.branchId) store.setBranch(track.branchId);
    if (track.kind === 'clip') store.selectClip(id);
    else if (track.kind === 'textBlock') store.select(id);
    else store.selectLeadIn(id);
  }, [store]);
  useOrchestrationKeys({ store, audio, sections, onUndo: props.onUndo, onRedo: props.onRedo, onSave: props.onSave, onDelete });

  return (
    <WorkLayout
      page="orchestration"
      className="orchestration"
      stage="center"
      revealSideRef={revealSideRef}
      left={{ label: '画面结构', content: structure }}
      center={
        <section className="orch-canvas stage-canvas">
          <SceneCanvas {...canvasProps} />
        </section>
      }
      right={{ label: '属性', content: layout }}
      timeline={!!audio}
      dock={
        <>
          <NoAudioBar session={session} />
          {audio && (
            <Timeline
              key={state.summary.audioAssetId}
              audio={audio}
              page="orchestration"
              session={session}
              orchestration={store}
              selectionBranchId={view.branchId}
              selection={anchor}
              frameRate={session.frameRate}
              marked={marked}
              onSelect={clickLine}
              onSelectLines={boxLines}
              selectedBands={selectedBands}
              onSelectBand={selectBand}
              onLineMenu={openLineMenu}
              onOpenLeadIn={previewLeadIn}
              help={TIMELINE_HELP}
              leading={
                <Transport
                  audio={audio}
                  lines={lines}
                  loopLine={loopLine}
                  onLoopLine={setLoopLine}
                  loopAvailable={!!loopSpan}
                  loopLabel="循环选中"
                  help="Shift 连选句子 · 拖动空白处框选 · 空格 播放／暂停 · ↑↓ 选节点 · Delete 删除节点"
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

const inCollection = (event: Event) => event.composedPath().some((node) => node instanceof HTMLElement && ['treegrid', 'grid'].includes(node.getAttribute('role') ?? ''));

/** 编排页快捷键（整体设计 §4）：空格播放，↑↓ 在结构树里移动，Delete 删除选中的节点，Ctrl／⌘+Z、Shift+Z、Y、S。焦点在输入框里时让给输入框。 */
function useOrchestrationKeys(options: {
  store: OrchestrationStore;
  audio: AudioController | null;
  sections: StructureSection[];
  onUndo: () => void;
  onRedo: () => void;
  onSave: () => void;
  onDelete: () => void;
}) {
  const latest = useRef(options);
  latest.current = options;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (isEditing(event)) return;
      const { store, audio, sections } = latest.current;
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
        event.preventDefault();
        if (document.activeElement instanceof HTMLElement && document.activeElement !== document.body) document.activeElement.blur();
        audio?.toggle();
        return;
      }
      if (event.key === 'Delete') {
        event.preventDefault();
        latest.current.onDelete();
        return;
      }
      if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        // 焦点在结构树、片段或前奏列表里时由它们自己移动。
        if (inCollection(event)) return;
        const order = sections.flatMap((s) => s.rows.map((r) => r.node.id));
        if (order.length === 0) return;
        event.preventDefault();
        const index = order.indexOf(store.state.selectedId ?? '');
        const next = index < 0 ? 0 : Math.max(0, Math.min(order.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)));
        store.select(order[next]!);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
}
