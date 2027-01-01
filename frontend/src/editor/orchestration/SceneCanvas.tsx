import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from 'react';
import { ObservableValue } from '../../client';
import type { GeometryPoint, GeometryReference, LineLocalTransform, OrchestrationLeadIn, SceneMeasurement } from '../../protocol';
import type { AudioController, AudioState } from '../audio/audio-controller';
import { client, renderDevice } from '../connection';
import { isStackChild, nodeDragScopeText, nodeName, selectedLineFrame, type OrchestrationModel } from '../model/orchestration';
import { leadInPreviewTime, leadInSpan, lineDragTransform } from '../model/orchestration-lead-ins';
import { geometryCommand, roundTo } from '../model/orchestration-properties';
import { resolveProjectPreviewDevice } from '../model/render-device';
import { dragReference, hitLine, hitNode, hitTextBlock, lineDragReference, overlayShapes, quadPoints, ratioDelta, toCanvasPoint, type LineRef } from '../model/scene-geometry';
import { PreviewPanel, previewTimeUs, type PreviewReplacement, type ShownFrame } from '../preview/PreviewPanel';
import type { ComponentProps } from 'react';
import { fitPreviewSize } from '../preview/preview-controller';
import type { EditorSession, EditorState } from '../session/editor-session';
import { Button, IconButton } from '../ui/Button';
import { Segmented } from '../ui/choices';
import { useObservable } from '../ui/hooks';
import type { LineActions } from './LineInspector';
import type { OrchestrationState } from './orchestration-store';
import type { PropertyActions } from './PropertySections';
import { SCENE_MEASUREMENT, TIME_GEOMETRY, SceneMeasurementController, type MeasurementWant, type SceneMeasurementViewState } from './scene-measurement';

type CanvasMode = 'time' | 'layout';

/** 时间模式的采样尺寸。旧服务端仍按此尺寸返回 PNG。 */
const TIME_MEASURE_SIZE = { width: 320, height: 180 };
/** 位移小于这么多屏幕像素时当作点选（§13.7）。 */
const DRAG_THRESHOLD_PX = 2;
const NO_MEASUREMENT = '后端没有开放画面测量，不能显示框、点选和拖动。';
const MODE_HINT: Record<CanvasMode, string> = {
  time: '单击选节点，双击编辑文本块或选中歌词。',
  layout: '每个容器和槽位放一句代表文字，不看时刻。',
};

/** 句子焦点的那一句（§14.8）：ready 表示单句展示已读到当前修订，可以拖动。 */
export interface FocusedLine extends LineRef {
  transform: LineLocalTransform | null;
  ready: boolean;
  /** 提示里的“第 N 句”。 */
  label: string;
}

/**
 * 编排页的画布（W4 设计 §13.6～§13.8、§14.8）：时间预览显示成片帧，布局参考显示 layout 测量的图；上面叠一层按同帧测量画的框，
 * 可以点选节点、拖动移动位置（松手时一条 setNodeGeometry，只改 X、Y）；双击句子选中这一句，拖动它改本句偏移。
 */
export function SceneCanvas(props: {
  session: EditorSession;
  audio: AudioController | null;
  view: OrchestrationState;
  properties: PropertyActions;
  /** 有句子焦点、只选了一句时。 */
  line: FocusedLine | undefined;
  leadIn?: OrchestrationLeadIn | undefined;
  textBlockUs: number | undefined;
  lineActions: LineActions;
  onSelect: (id: string) => void;
  onFocusLine: (line: LineRef) => void;
  onEditBlock: ((id: string) => void) | undefined;
  /** 工具栏右端的操作（快速布局…）。 */
  tools?: ReactNode;
  timePreviewRef?: RefObject<(() => void) | null>;
  /** 画面页的候选和试调图没有对应几何，只允许拖动明确选中的主目标。 */
  picture?: {
    drag: 'line' | 'node' | 'none';
    replacement: PreviewReplacement | undefined;
    replay: ComponentProps<typeof PreviewPanel>['replay'];
    warning: string | undefined;
    onLayout: (() => void) | undefined;
  };
}) {
  const { session, audio, view, picture } = props;
  const state = useObservable(session.state$);
  const available = session.supports(SCENE_MEASUREMENT);
  const timeGeometry = session.supports(TIME_GEOMETRY);
  const [requestedMode, setMode] = useState<CanvasMode>('time');
  useImperativeHandle(props.timePreviewRef, () => () => setMode('time'), []);
  const replacing = !!picture?.replacement;
  const mode = replacing ? 'time' : requestedMode;
  useEffect(() => { if (replacing) setMode('time'); }, [replacing]);
  const [showFrames, setShowFrames] = useState(true);
  const canvasWidth = state.settings?.canvasWidth;
  const canvasHeight = state.settings?.canvasHeight;
  const layoutSize = useMemo(() => fitPreviewSize(canvasWidth, canvasHeight), [canvasWidth, canvasHeight]);
  const timeSize = useMemo(() => fitPreviewSize(canvasWidth, canvasHeight, TIME_MEASURE_SIZE), [canvasWidth, canvasHeight]);

  const device = useObservable(renderDevice.state$);
  const streamsSupported = !!window.makoDesktopPreview && session.supports('preview.gpu-streams');
  const { renderBackend } = resolveProjectPreviewDevice(device.preference, device.backends, streamsSupported);
  // 首次检测完成前还不知道连续流设备。检测失败时与静态预览一样使用后端默认值。
  const waitingForDevice = streamsSupported && device.preference === 'default' && !device.backends && device.checkError === undefined;
  const [controller, setController] = useState<SceneMeasurementController | null>(null);
  useEffect(() => {
    if (!available || waitingForDevice) {
      setController(null);
      return;
    }
    const next = new SceneMeasurementController(client, session.projectSessionId, { renderBackend, timeGeometry });
    setController(next);
    return () => next.dispose();
  }, [available, session, timeGeometry, waitingForDevice, renderBackend, device.backends?.defaultBackend]);

  const measured = useObservable(controller?.state$ ?? IDLE_MEASUREMENT);
  const audioState = useObservable(audio?.state$ ?? IDLE_AUDIO);
  const playing = !!audio && audioState.playing;
  const trackMeasurement = useCallback((retry = false) => {
    if (!controller) return;
    let want: MeasurementWant | undefined;
    if (!replacing && !document.hidden) {
      if (mode === 'layout') want = { mode, revision: session.latestRevision, timeUs: null, ...layoutSize };
      else if (!audio || (audio.state.status === 'ready' && !audio.playing))
        want = { mode, revision: session.latestRevision, timeUs: Math.max(0, Math.round(previewTimeUs(audio))), ...timeSize };
    }
    controller.track(want, performance.now(), retry);
  }, [controller, replacing, mode, session, layoutSize, timeSize, audio]);
  useEffect(() => {
    const refresh = () => trackMeasurement();
    refresh();
    document.addEventListener('visibilitychange', refresh);
    // 暂停拖动由显式定位事件触发，稳定时间由测量控制器一次性安排。
    const offTimeline = mode === 'time' && !playing && !replacing ? audio?.timelineReset$.subscribe(refresh) : undefined;
    return () => {
      offTimeline?.();
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [trackMeasurement, playing, replacing, mode, audio, audioState.status, session.latestRevision]);

  const leadInUs = props.leadIn && leadInPreviewTime(props.leadIn, audioState.durationUs);
  const selected = useMemo(() => !view.rangeWarning && view.lineIds && view.lineIds.length > 1
    ? selectedLineFrame(state.linesByBranch[view.branchId] ?? [], view.lineIds, audioState.durationUs) : undefined,
  [view.rangeWarning, view.lineIds, view.branchId, state.linesByBranch, audioState.durationUs]);
  const result = measured.status !== 'error' && measured.result?.want.mode === mode ? measured.result : undefined;

  /** 叠加层用的测量：时间预览要与正在显示的帧同修订、同时刻，播放中不用。 */
  const measurementFor = (shown: ShownFrame | undefined): SceneMeasurement | undefined => {
    if (!result || state.syncing || view.status !== 'ready' || result.want.revision !== session.latestRevision || result.want.revision !== view.revision) return undefined;
    if (mode === 'layout') return result.measurement;
    if (playing || !shown || result.want.revision !== shown.revision || result.want.timeUs !== shown.timeUs) return undefined;
    return result.measurement;
  };

  const overlay = (shown: ShownFrame | undefined) => {
    const measurement = measurementFor(shown);
    return measurement && view.model ? (
      <CanvasOverlay
        measurement={measurement}
        model={view.model}
        lyrics={state}
        locked={state.pendingCommands > 0}
        selectedOnly={!!picture}
        selectedId={!picture || picture.drag === 'node' ? view.selectedId : undefined}
        line={mode === 'time' && (!picture || picture.drag === 'line') ? props.line : undefined}
        showFrames={showFrames}
        properties={props.properties}
        lineActions={props.lineActions}
        onSelect={props.onSelect}
        onFocusLine={props.onFocusLine}
        onEditBlock={props.onEditBlock}
      />
    ) : null;
  };

  // 正常播放、测量和暂停共用一行提示，不挤压画面或移动命中区域。测量和渲染错误共用画面下方的提示。
  const error = available && !replacing && (mode === 'layout' || !playing) && measured.status === 'error' ? measured.error ?? '测量失败。' : undefined;
  const hint = replacing ? '试调静帧，可在属性栏修改位置。'
    : !available ? NO_MEASUREMENT
    : mode === 'time' && playing ? '播放中不显示框，暂停后再点选或拖动。'
    : measured.status === 'measuring' ? '正在测量画面……'
    : mode === 'time' && props.properties.block ? `点画布上的文字或框选中节点。${props.properties.block}`
    : MODE_HINT[mode];
  return (
    <>
      <div className="canvasbar">
        <Segmented<CanvasMode>
          label="画布模式"
          size="sm"
          value={mode}
          options={[
            { value: 'time', label: '时间预览' },
            { value: 'layout', label: '布局参考', disabled: !available || (replacing && !picture?.onLayout) },
          ]}
          onChange={next => {
            if (next === 'layout') picture?.onLayout?.();
            setMode(next);
          }}
        />
        {available && mode === 'time' && !playing && audio && audioState.status === 'ready' &&
          props.leadIn && leadInUs !== undefined && !error && measured.status !== 'measuring'
          ? <LeadInPosition audio={audio} leadIn={props.leadIn} />
          : <span className="canvas-hint" title={hint}>{picture && hint === MODE_HINT.time ? '双击歌词选句' : hint}</span>}
        <span className="spacer" />
        <IconButton
          icon={showFrames && available ? 'visibility' : 'visibility_off'}
          size="sm"
          label="显示框"
          selected={showFrames && available}
          onSelectedChange={setShowFrames}
          isDisabled={!available || replacing}
        />
        {leadInUs !== undefined && audio && audioState.status === 'ready' &&
          <Button variant="tonal" size="sm" icon="my_location" isDisabled={playing || state.syncing || view.status !== 'ready'}
            aria-description="切到时间预览，定位到所选前奏的倒计时内" onPress={() => {
              if (audio.playing || session.latestRevision !== view.revision) return;
              setMode('time');
              audio.seek(leadInUs);
            }}>定位前奏</Button>}
        {props.textBlockUs !== undefined && audio && audioState.status === 'ready' && props.textBlockUs < audioState.durationUs &&
          <Button variant="tonal" size="sm" icon="my_location" isDisabled={playing || state.syncing || view.status !== 'ready'}
            onPress={() => {
              if (audio.playing || session.latestRevision !== view.revision || props.textBlockUs === undefined) return;
              setMode('time');
              audio.seek(props.textBlockUs);
            }}>定位字幕</Button>}
        {!props.leadIn && props.textBlockUs === undefined && selected && audio && audioState.status === 'ready' &&
          <Button variant="tonal" size="sm" icon="my_location" isDisabled={playing || state.syncing}
            aria-description={`在时间预览中定位第 ${selected.number} 句，不改变选区`}
            onPress={() => {
              if (audio.playing || session.state.linesByBranch !== state.linesByBranch) return;
              setMode('time');
              audio.seek(selected.timeUs);
            }}>看选中段</Button>}
        {props.tools}
      </div>
      <PreviewPanel
        session={session}
        audio={audio}
        overlay={available && !replacing ? overlay : undefined}
        replay={picture?.replay}
        warning={picture?.warning}
        measurementError={error}
        onRetryMeasurement={error ? () => trackMeasurement(true) : undefined}
        replacement={
          mode === 'layout'
            ? {
                title: result ? `布局参考 · 修订 ${result.want.revision}${result.measurement.width < result.want.width ? ' · 缩略图' : ''}` : '布局参考',
                imageUrl: result?.imageUrl,
                placeholder: '正在测量布局……',
                hint: `画布 ${canvasWidth && canvasHeight ? `${canvasWidth}×${canvasHeight}` : '未知'} · 时间轴和播放不影响画布。`,
              }
            : picture?.replacement
        }
      />
    </>
  );
}

/** 选中前奏不移动播放头。暂停时仅在定位后核对位置，不把倒计时结束等同于提示已消失。 */
function LeadInPosition({ audio, leadIn }: { audio: AudioController; leadIn: OrchestrationLeadIn }) {
  useObservable(audio.timelineReset$);
  const span = leadInSpan(leadIn);
  if (!span) return null;
  const time = audio.playheadUs();
  const position = time < span.startUs ? '前' : time >= span.endUs ? '后' : '内';
  return <span className="canvas-hint">播放头在倒计时{position}</span>;
}

interface Gesture {
  pointerId: number;
  clientX: number;
  clientY: number;
  start: GeometryPoint;
  /** 按下处可以拖动的节点（或句子焦点那一句）和它的编辑参考。 */
  drag?: { kind: 'node'; id: string; reference: GeometryReference } | { kind: 'line'; id: string; line: FocusedLine; reference: GeometryReference };
  moved: boolean;
}

const lineKey = (line: LineRef) => `line:${line.branchId}:${line.lineId}`;

/** 拖动中（或刚松手、还没等到新测量）时选中框的位移，画布坐标。id 是节点 ID 或 lineKey。 */
interface Offset {
  kind: 'node' | 'line';
  id: string;
  dx: number;
  dy: number;
  settled?: boolean;
}

/**
 * 叠加层（§13.6、§13.7、§14.8）：SVG 的坐标就是画布坐标；点选按 hitNode，双击按 hitLine，
 * 拖动按 dragReference（句子焦点那一句按 lineDragReference）与 ratioDelta 换算。
 */
function CanvasOverlay(props: {
  measurement: SceneMeasurement;
  model: OrchestrationModel;
  lyrics: Pick<EditorState, 'linesByBranch' | 'branches'>;
  locked: boolean;
  selectedOnly: boolean;
  selectedId: string | undefined;
  line: FocusedLine | undefined;
  showFrames: boolean;
  properties: PropertyActions;
  lineActions: LineActions;
  onSelect: (id: string) => void;
  onFocusLine: (line: LineRef) => void;
  onEditBlock: ((id: string) => void) | undefined;
}) {
  const { measurement, model, selectedId, properties, line } = props;
  const { linesByBranch, branches } = props.lyrics;
  const canDrag = (!props.selectedOnly || !!selectedId) && !props.locked && !properties.block && !properties.busy;
  const canDragLine = !props.locked && !!line?.ready && !props.lineActions.block && !props.lineActions.busy;
  const gesture = useRef<Gesture | undefined>(undefined);
  const [pressed, setPressed] = useState(false);
  const [offset, setOffset] = useState<Offset | undefined>();
  const [intent, setIntent] = useState<{ kind: 'node' | 'line'; id: string; below: boolean }>();
  const scope = useMemo(() => {
    if (!intent) return undefined;
    if (intent.kind === 'line') return line ? `只移动${line.label}` : undefined;
    return `移动${nodeDragScopeText(model, intent.id, linesByBranch, branches)}`;
  }, [intent, line?.label, model, linesByBranch, branches]);

  // 拖动中的选中框只是预告。松手前不改变结构树、属性栏或句子选择，取消时只需清除预告。
  const movingNode = offset?.kind === 'node' ? offset.id : undefined;
  const focusBranch = line?.branchId;
  const focusLine = line?.lineId;
  const focus = useMemo(() => (focusBranch && focusLine ? { branchId: focusBranch, lineId: focusLine } : undefined), [focusBranch, focusLine]);
  const shapes = useMemo(
    () => overlayShapes(measurement, model, movingNode ?? selectedId, movingNode ? undefined : focus),
    [measurement, model, movingNode, selectedId, focus],
  );
  const dragging = !!offset && !offset.settled;
  const cancel = useCallback(() => {
    gesture.current = undefined;
    setPressed(false);
    setIntent(undefined);
    setOffset((o) => (o?.settled ? o : undefined));
  }, []);

  // 新帧、选择变化或编辑不可用时，旧手势不能继续提交。
  useEffect(() => {
    cancel();
    setOffset(undefined);
  }, [cancel, measurement, model, selectedId, focus, props.showFrames]);
  useEffect(() => {
    if (!canDrag && !canDragLine) cancel();
  }, [canDrag, canDragLine, cancel]);
  useEffect(() => {
    if (!pressed) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      cancel();
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('blur', cancel);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('blur', cancel);
    };
  }, [pressed, cancel]);

  const pointOf = (event: ReactMouseEvent<SVGSVGElement>): GeometryPoint => {
    const box = event.currentTarget.getBoundingClientRect();
    return toCanvasPoint(event.clientX - box.left, event.clientY - box.top, box, { width: measurement.canvasWidth, height: measurement.canvasHeight });
  };

  /** 这一点能拖动谁：先看句子焦点那一句（按在它的墨迹上），再看选中的节点，最后看点中的节点。 */
  const onFocusedLine = (point: GeometryPoint) => {
    if (!line || hitTextBlock(measurement, model, point)) return false;
    const hit = hitLine(measurement, model, point);
    return hit && lineKey(hit) === lineKey(line);
  };

  const dragTarget = (point: GeometryPoint): Gesture['drag'] => {
    const blockId = hitTextBlock(measurement, model, point);
    if (blockId) {
      if (!canDrag || (props.selectedOnly && blockId !== selectedId) || isStackChild(model, blockId)) return undefined;
      const reference = dragReference(measurement, blockId, point);
      return reference ? { kind: 'node', id: blockId, reference } : undefined;
    }
    if (line) {
      const reference = lineDragReference(measurement, model, line, point);
      // 本句资料未就绪、没有编辑参考时，不能把这次拖动扩大为整容器移动。
      if (reference) return canDragLine ? { kind: 'line', id: lineKey(line), line, reference } : undefined;
      if (onFocusedLine(point)) return undefined;
    }
    if (!canDrag) return undefined;
    for (const id of props.selectedOnly ? [selectedId] : [selectedId, hitNode(measurement, model, point)]) {
      if (id && isStackChild(model, id)) continue;
      if (id && model.byId.get(id)?.textBlock && !measurement.elements.find(e => e.id === id)?.visible) continue;
      const reference = id ? dragReference(measurement, id, point) : undefined;
      if (id && reference) return { kind: 'node', id, reference };
    }
    return undefined;
  };

  /** 拖动句子松手：按编辑参考换成本句偏移，保留旋转和缩放。 */
  const commitLine = async (target: FocusedLine, reference: GeometryReference, dx: number, dy: number) => {
    const transform = lineDragTransform(target.transform, reference, dx, dy);
    if (!transform) {
      setOffset(undefined);
      return;
    }
    setOffset({ kind: 'line', id: lineKey(target), dx, dy, settled: true });
    const command = { type: 'orchestration.setLineLocalTransform' as const, branchId: target.branchId, lineId: target.lineId, transform };
    const result = await props.lineActions.run(command, `已移动${target.label}`);
    if (result !== 'applied') setOffset(undefined);
  };

  const commit = async (id: string, reference: GeometryReference, dx: number, dy: number) => {
    const node = model.byId.get(id);
    const delta = ratioDelta(reference, dx, dy);
    if (!node || !delta) {
      setOffset(undefined);
      return;
    }
    if (id !== selectedId || line) props.onSelect(id);
    setOffset({ kind: 'node', id, dx, dy, settled: true });
    const placement = { x: roundTo(node.placement.x + delta.dx, 4), y: roundTo(node.placement.y + delta.dy, 4) };
    const result = await properties.run(geometryCommand(node, { placement }), `已移动“${nodeName(model, node)}”`);
    if (result !== 'applied') setOffset(undefined);
  };

  const previewTarget = (point: GeometryPoint) => {
    const drag = dragTarget(point);
    const below = point.y < measurement.canvasHeight / 3;
    if (drag?.id !== intent?.id || (drag && below !== intent?.below)) {
      setIntent(drag ? { kind: drag.kind, id: drag.id, below } : undefined);
    }
    return drag;
  };

  const onPointerDown = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (event.button !== 0 || gesture.current) return;
    if (props.selectedOnly) event.currentTarget.focus({ preventScroll: true });
    const start = pointOf(event);
    const drag = previewTarget(start);
    setPressed(true);
    gesture.current = { pointerId: event.pointerId, clientX: event.clientX, clientY: event.clientY, start, ...(drag ? { drag } : {}), moved: false };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const onPointerMove = (event: ReactPointerEvent<SVGSVGElement>) => {
    const g = gesture.current;
    if (!g || g.pointerId !== event.pointerId) {
      if (!g && !event.buttons) previewTarget(pointOf(event));
      return;
    }
    if (!g.moved && Math.hypot(event.clientX - g.clientX, event.clientY - g.clientY) < DRAG_THRESHOLD_PX) return;
    g.moved = true;
    if (!g.drag) return;
    const p = pointOf(event);
    setOffset({ kind: g.drag.kind, id: g.drag.id, dx: p.x - g.start.x, dy: p.y - g.start.y });
  };

  const onPointerUp = (event: ReactPointerEvent<SVGSVGElement>) => {
    const g = gesture.current;
    if (!g || g.pointerId !== event.pointerId) return;
    gesture.current = undefined;
    setPressed(false);
    setIntent(undefined);
    const p = pointOf(event);
    if (g.moved) {
      if (!g.drag) return;
      const allowed = g.drag.kind === 'line' ? canDragLine : canDrag;
      if (!allowed || Math.hypot(event.clientX - g.clientX, event.clientY - g.clientY) < DRAG_THRESHOLD_PX) {
        cancel();
        return;
      }
      if (g.drag.kind === 'line') void commitLine(g.drag.line, g.drag.reference, p.x - g.start.x, p.y - g.start.y);
      else void commit(g.drag.id, g.drag.reference, p.x - g.start.x, p.y - g.start.y);
      return;
    }
    // 点在句子焦点那一句上不改选择（双击时也不先丢掉焦点）。
    if (g.drag?.kind === 'line' || onFocusedLine(p)) return;
    const hit = hitNode(measurement, model, p);
    if (hit) props.onSelect(hit);
  };

  const onDoubleClick = (event: ReactMouseEvent<SVGSVGElement>) => {
    const point = pointOf(event);
    const blockId = hitTextBlock(measurement, model, point);
    if (blockId) {
      props.onEditBlock?.(blockId);
      return;
    }
    const hit = hitLine(measurement, model, point);
    if (hit) props.onFocusLine(hit);
  };

  const onPointerCancel = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (gesture.current?.pointerId === event.pointerId) cancel();
  };

  const shownId = shapes.line && line ? lineKey(line) : movingNode ?? selectedId;
  const shift = offset && offset.id === shownId ? `translate(${offset.dx} ${offset.dy})` : undefined;
  const cursor = dragging ? 'grabbing' : intent ? 'move' : 'default';
  return (
    <>
      <svg
        className="canvas-overlay"
        tabIndex={props.selectedOnly ? 0 : undefined}
        aria-label={props.selectedOnly ? '画面对象' : undefined}
        viewBox={`0 0 ${measurement.canvasWidth} ${measurement.canvasHeight}`}
        preserveAspectRatio="none"
        style={{ cursor }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        onLostPointerCapture={onPointerCancel}
        onPointerLeave={() => { if (!gesture.current) setIntent(undefined); }}
        onDoubleClick={onDoubleClick}
      >
        {props.showFrames && (
          <>
            {shapes.frames.map((f) => (
              <polygon key={`f-${f.id}`} className="overlay-frame" points={quadPoints(f.quad)} data-node-id={f.id} />
            ))}
            {shapes.inks.map((ink, i) => (
              <polygon key={`i-${ink.id}-${i}`} className="overlay-ink" points={quadPoints(ink.quad)} />
            ))}
          </>
        )}
        {(props.showFrames || shift) && (
          <g transform={shift}>
            {shapes.selectedInks.map((q, i) => (
              <polygon key={`s-${i}`} className={shapes.line ? 'overlay-selected-ink overlay-line' : 'overlay-selected-ink'} points={quadPoints(q)} />
            ))}
            {shapes.selectedFrame && <polygon className="overlay-selected" points={quadPoints(shapes.selectedFrame)} />}
          </g>
        )}
      </svg>
      {scope && (props.showFrames || pressed) && (
        <span className="canvas-drag-scope" data-below={intent?.below || undefined} role="status">
          {scope}{pressed && ' · Esc 取消'}
        </span>
      )}
    </>
  );
}

const IDLE_MEASUREMENT = new ObservableValue<SceneMeasurementViewState>({ status: 'idle' });
const IDLE_AUDIO = new ObservableValue<AudioState>({ status: 'loading', durationUs: 0, playing: false, rate: 1, preservePitch: true });
