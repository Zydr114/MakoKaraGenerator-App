import { createContext, useContext, useEffect, useRef, useState, type CSSProperties, type ReactNode, type Ref } from 'react';
import { createPortal } from 'react-dom';
import { Button as AriaButton } from 'react-aria-components';
import { TEMPLATE_WORKSHOP_SAMPLE_IDS, type PreviewFrameInspectionResponse, type PreviewStreamTransport, type WorkshopSimulatedPerformers, type TemplateLibraryId, type TemplateSummary } from '../../protocol';
import { shortRevision, SLOT_LABEL } from '../model/full-template';
import { PreviewNotice } from '../preview/PreviewNotice';
import { previewStreamBadge } from '../model/render-device';
import { Button } from '../ui/Button';
import { SliderField, Switch } from '../ui/choices';
import { ColorPickerPopover, Select } from '../ui/fields';
import { DEFAULT_PERFORMER_COLORS } from '../model/style-expressions';
import { formatColor, parseColor } from '../model/settings';
import { Icon } from '../ui/Icon';
import { Tag } from '../ui/indicators';
import { useObjectUrl, useObservable } from '../ui/hooks';
import { Note } from '../workspace/panel';
import { SAMPLE_SIZE, thumbnailKey, type SampleFrame, type SampleSource, type TemplateThumbnails } from './template-thumbnails';
import { SAMPLE_LABEL, targetLabel, workshopTitle, type TemplateWorkshop } from './template-workshop';
import { CostPanel, InspectionLegend, InspectionOverlay, useInspectionPrefs } from './SampleInspection';
import type { InspectionLayer } from './sample-inspection';
import type { WorkshopStreamViewState } from './workshop-stream-controller';
// 首页可以直接进入样式库，试样播放条也需要共享的播放控件样式。

/** 模板缩略图（G17）：固定试样上的一帧，视口懒加载避免首次打开样式库瞬间轰炸后端；后端没有开放试样时不占位。 */
export function TemplateThumb(props: { thumbnails: TemplateThumbnails; libraryId: TemplateLibraryId; libraryRevision: string; summary: TemplateSummary }) {
  const { thumbnails, libraryId, libraryRevision, summary } = props;
  const state = useObservable(thumbnails.state$);
  const key = thumbnailKey(libraryId, summary);
  const hostRef = useRef<HTMLSpanElement | null>(null);
  const [visible, setVisible] = useState(() => typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return;
    }
    const el = hostRef.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      (entries) => {
        const hit = entries.some((entry) => entry.isIntersecting);
        setVisible(hit);
      },
      { rootMargin: '120px 0px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [state.available === false]);
  useEffect(() => {
    if (visible) {
      thumbnails.request(libraryId, libraryRevision, summary);
      return () => thumbnails.cancelQueued(key);
    }
    thumbnails.cancelQueued(key);
  }, [thumbnails, key, libraryRevision, visible, summary]);
  if (state.available === false) return null;
  // IntersectionObserver 需要真实布局盒。display:contents 的包装元素没有可观察的面积。
  return <SampleImage ref={hostRef} frame={state.frames.get(key)} className="template-thumb" compact />;
}

/** 试样失败时画面下方的链接：只在失败编码对得上时显示（例如编译失败时去源码页签）。 */
export interface SampleFailureLink {
  code: string;
  label: string;
  onClick(): void;
}

/** 样式库的中栏（幕后区）：详情在右栏渲染，试样画布经 portal 放到中栏。 */
export const SampleStage = createContext<HTMLElement | null>(null);

/** 把内容放到样式库中栏；不在样式库页里时不显示。 */
export function OnStage(props: { children: ReactNode }) {
  const stage = useContext(SampleStage);
  return stage ? createPortal(props.children, stage) : null;
}

/** 试样画布并跟着来源走；source 为 undefined 时不换来源（草稿不完整时留着上一张）。画布放在中栏。 */
export function SampleArea(props: {
  workshop: TemplateWorkshop;
  source: SampleSource | null | undefined;
  scope: string;
  blocked: string | undefined;
  sourceNote?: string;
  failureLink?: SampleFailureLink;
}) {
  const { workshop, source, scope } = props;
  useEffect(() => {
    if (source !== undefined) workshop.show(source, scope);
  });
  return (
    <OnStage>
      <SampleView workshop={workshop} blocked={props.blocked} sourceNote={props.sourceNote} failureLink={props.failureLink} />
    </OnStage>
  );
}

const seconds = (us: number) => `${(us / 1_000_000).toFixed(2)} s`;

const simulationModes = [
  { value: 'none', label: '无标注' }, { value: 'solo', label: '单人' },
  { value: 'duet', label: '双人合唱' }, { value: 'trio', label: '三人合唱' },
] as const;

function SimulatedPerformerPicker({ value, onChange, disabled }: {
  value: WorkshopSimulatedPerformers; onChange: (value: WorkshopSimulatedPerformers) => void; disabled: boolean;
}) {
  const palette = useRef([...DEFAULT_PERFORMER_COLORS]);
  const count = value.mode === 'custom' ? value.colors?.length ?? 3 : simulationModes.findIndex(m => m.value === value.mode);
  const colors = value.colors ?? palette.current.slice(0, count);
  return <div className="sample-performers">
    <Select label="模拟演唱者" size="sm" labelPlacement="inside" value={simulationModes[count]?.value ?? 'trio'}
      options={simulationModes} disabled={disabled} onChange={mode => {
        const nextCount = simulationModes.findIndex(m => m.value === mode);
        onChange(mode === 'none' ? { mode } : { mode, colors: palette.current.slice(0, nextCount) });
      }} />
    <div className="sample-palette">
      {colors.map((color, i) => <ColorPickerPopover key={i} label={`模拟演唱者 ${i + 1} 的颜色`} value={formatColor(color)}
        isDisabled={disabled} onCommit={hex => {
          const parsed = parseColor(hex);
          if (!parsed.ok) return;
          palette.current[i] = parsed.value;
          onChange({ ...value, colors: colors.map((old, j) => i === j ? parsed.value : old) });
        }} />)}
    </div>
  </div>;
}

/**
 * 样式库中栏的试样画布（W7 设计 §2.5）：上面是标题、说明与样本、目标，中间是画面，下面是试播、时刻与循环。
 * 标明是试样、不是工程里的最终外观（整体设计 R5）。sourceNote 是标题后面的来源说明；不给时按草稿写“未保存的修改”。
 */
export function SampleView(props: { workshop: TemplateWorkshop; blocked?: string | undefined; sourceNote?: string | undefined; failureLink?: SampleFailureLink | undefined }) {
  const { workshop } = props;
  const state = useObservable(workshop.state$);
  const [inspect, setInspect] = useInspectionPrefs(workshop);
  if (state.available === false) return <Note className="sample-unavailable">后端没有开放模板试样，应用到工程后可在画面页看成片预览。</Note>;
  const samples = state.options?.samples ?? [];
  const targets = samples.find((s) => s.sampleId === state.sampleId)?.targets ?? [];
  // 作者材质草稿要选部位（W8 设计 §2.8）；模板的材质焦点跟着材质页签走。
  const slots = state.source === 'authorDraft' ? (state.options?.materialSlots ?? []) : [];
  const idle = !state.options || !!props.blocked;
  const link = props.failureLink;
  const note = props.sourceNote ?? (state.source === 'draft' ? '未保存的修改，' : '');
  // 失败时画面是上一张成功的帧：不画叠加层，成本也不算它的。
  const stale = state.frame?.status === 'error' && !!state.frame.lastGood;
  const inspection = stale ? undefined : state.frame?.inspection;
  const inspectionError = stale ? undefined : state.frame?.inspectionError;
  const streamMode = state.streamMode === true;
  const stream = state.stream;
  const durationUs = workshop.durationUs;
  const failed = streamMode ? stream?.status === 'error' : state.frame?.status === 'error';
  const waitingForFrame = streamMode && !props.blocked && stream?.status === 'loading' && stream.retryable === true;
  const canRetry = waitingForFrame || (streamMode && !props.blocked && failed && stream?.retryable !== false);
  const effectiveFailureCode = failed ? (streamMode ? stream?.failureCode : state.frame?.failureCode) : undefined;
  const error = failed ? (streamMode ? stream?.error : state.frame?.message) : undefined;
  const streamBadge = streamMode && stream?.api ? `${previewStreamBadge(stream.api, stream.transport)} · 60 fps` : undefined;
  return (
    <section className="template-sample" aria-label="试样" data-focus={state.echoedSlot} data-title={workshopTitle(state)}>
      <div className="canvasbar">
        <span className="cbt">试样</span>
        <span className="canvas-hint">{note}固定样本上的效果，不是工程里的最终外观</span>
        <span className="spacer" />
        {streamBadge && <Tag className="sample-stream-badge">{streamBadge}</Tag>}
        {state.source !== 'authorDraft' && state.materialSlot && <Tag className="sample-focus">材质焦点：{SLOT_LABEL[state.materialSlot]}</Tag>}
        <Select
          label="样本"
          labelPlacement="inside"
          size="sm"
          className="sample-select"
          value={state.sampleId}
          options={TEMPLATE_WORKSHOP_SAMPLE_IDS.map((id) => {
            const usable = samples.some((s) => s.sampleId === id && s.targets.length > 0);
            return { value: id, label: `${SAMPLE_LABEL[id]}${state.options && !usable ? '（没有可用目标）' : ''}`, disabled: !!state.options && !usable };
          })}
          onChange={(id) => workshop.setSample(id)}
          disabled={idle}
        />
        <Select
          label="目标"
          labelPlacement="inside"
          size="sm"
          className="sample-target"
          value={state.targetKey ?? ''}
          options={targets.map((t) => ({ value: t.key, label: targetLabel(t.key) }))}
          onChange={(key) => workshop.setTarget(key)}
          disabled={idle || targets.length === 0}
        />
        {state.source !== 'authorDraft' && <SimulatedPerformerPicker value={state.simulatedPerformers}
          onChange={value => workshop.setSimulatedPerformers(value)} disabled={idle} />}
        {slots.length > 0 && (
          <Select
            label="材质部位"
            labelPlacement="inside"
            size="sm"
            className="sample-slot"
            value={state.materialSlot ?? ''}
            options={slots.filter((s) => s.present).map((s) => ({ value: s.slot, label: SLOT_LABEL[s.slot] }))}
            onChange={(slot) => slot && workshop.setMaterialSlot(slot)}
            disabled={idle}
          />
        )}
      </div>
      <div className="sample-stage">
        {streamMode ? (
          <SampleStreamCanvas
            stream={stream}
            blocked={props.blocked}
          />
        ) : (
          <SampleImage
            frame={state.frame}
            className="preview-frame"
            style={{ aspectRatio: `${SAMPLE_SIZE.width} / ${SAMPLE_SIZE.height}` }}
            blocked={props.blocked}
            {...(inspect.overlay && inspection ? { inspection, hidden: inspect.hidden } : {})}
          />
        )}
      </div>
      <PreviewNotice
        error={props.blocked ?? error}
        diagnostics={streamMode && !props.blocked && failed ? stream?.diagnostics : undefined}
        waitingForFrame={waitingForFrame}
        onRetry={canRetry ? () => workshop.retryStream() : undefined}
      />
      {inspect.overlay && !idle && (
        <InspectionLegend
          inspection={inspection}
          error={inspectionError}
          stale={stale}
          waiting={state.frame?.status === 'loading'}
          hidden={inspect.hidden}
          onHiddenChange={(hidden) => setInspect({ hidden })}
        />
      )}
      {!streamMode && <FrameIdentity frame={state.frame} />}
      {streamMode && stream?.status === 'ready' && stream.revision && stream.frameTimeUs !== undefined && (
        <p className="sample-identity">当前帧：{identityText({ revision: stream.revision, timeUs: stream.frameTimeUs })}</p>
      )}
      {link && effectiveFailureCode === link.code && (
        <div className="sample-failure">
          <Button variant="text" size="sm" icon="code" className="sample-failure-link" onPress={() => link.onClick()}>
            {link.label}
          </Button>
        </div>
      )}
      <SampleTransportBar
        workshop={workshop}
        playing={state.playing}
        timeUs={state.timeUs}
        durationUs={durationUs}
        loop={state.loop}
        streamMode={streamMode}
        disabled={idle || !state.targetKey}
        inspectOverlay={inspect.overlay}
        inspectCost={inspect.cost}
        onInspectChange={setInspect}
      />
      {inspect.cost && !idle && <CostPanel inspection={inspection} error={inspectionError} stale={stale} />}
    </section>
  );
}

/** 桌面 60fps 连续预览流画布：与工程成片预览复用 #mako-gpu-preview 原生 DMA-BUF/SHM 管线。 */
function SampleStreamCanvas(props: { stream: WorkshopStreamViewState | undefined; blocked?: string | undefined }) {
  const { stream, blocked } = props;
  const [defaultTransport, setDefaultTransport] = useState<PreviewStreamTransport>('dma-buf');
  useEffect(() => {
    let active = true;
    void window.makoDesktopPreview?.previewConfig?.().then((cfg) => {
      if (active && (cfg?.transport === 'shm' || cfg?.transport === 'dma-buf')) {
        setDefaultTransport(cfg.transport);
      }
    }).catch(() => {});
    return () => { active = false; };
  }, []);
  const effectiveApi = stream?.api ?? 'vulkan';
  const canvasTransport: PreviewStreamTransport = stream?.transport ?? (effectiveApi === 'cpu' ? 'shm' : defaultTransport);
  const status = stream?.status ?? 'loading';
  const tone = status === 'error' ? ' error' : '';
  return (
    <span
      className={`preview-frame${tone}`}
      style={{ aspectRatio: `${SAMPLE_SIZE.width} / ${SAMPLE_SIZE.height}` }}
      data-status={status}
      data-blocked={blocked ? '' : undefined}
    >
      <canvas
        id="mako-gpu-preview"
        key={canvasTransport}
        data-preview-transport={canvasTransport}
        data-preview-api={effectiveApi}
        width={SAMPLE_SIZE.width}
        height={SAMPLE_SIZE.height}
        aria-label="试样连续预览"
      />
      {!blocked && status === 'loading' && stream?.frameTimeUs === undefined &&
        <span className="preview-overlay">正在准备试样预览……</span>}
    </span>
  );
}

/** 独立进度条与控制栏：连续流试播时用轻量 rAF 局部刷新播放头，避免触发整个编辑页 React 重渲染。 */
function SampleTransportBar(props: {
  workshop: TemplateWorkshop;
  playing: boolean;
  timeUs: number;
  durationUs: number;
  loop: boolean;
  streamMode: boolean;
  disabled: boolean;
  inspectOverlay: boolean;
  inspectCost: boolean;
  onInspectChange: (patch: { overlay?: boolean; cost?: boolean }) => void;
}) {
  const { workshop, playing, timeUs, durationUs, streamMode } = props;
  const [liveTimeUs, setLiveTimeUs] = useState(timeUs);
  useEffect(() => {
    setLiveTimeUs(timeUs);
  }, [timeUs]);
  useEffect(() => {
    if (!playing || !streamMode) return;
    let rafId = 0;
    const step = () => {
      setLiveTimeUs(workshop.playheadUs());
      rafId = requestAnimationFrame(step);
    };
    rafId = requestAnimationFrame(step);
    return () => cancelAnimationFrame(rafId);
  }, [playing, streamMode, workshop]);
  const shownTimeUs = playing && streamMode ? liveTimeUs : timeUs;
  return (
    <div className="transport sample-bar">
      <AriaButton
        className="play sample-play"
        isDisabled={props.disabled}
        onPress={() => (playing ? workshop.pause() : workshop.play())}
        aria-label={playing ? '暂停试播' : '试播'}
      >
        <Icon name={playing ? 'pause' : 'play_arrow'} filled />
      </AriaButton>
      <span className="transport-time">
        {seconds(shownTimeUs)}
        <small>/ {seconds(durationUs)}</small>
      </span>
      <SliderField
        label="试样时刻"
        hideLabel
        className="sample-time"
        value={Math.round(shownTimeUs / 1000)}
        min={0}
        max={durationUs / 1000}
        step={10}
        format={(ms) => seconds(ms * 1000)}
        onPreview={(ms) => workshop.seek(ms * 1000)}
        onCommit={(ms) => workshop.seek(ms * 1000)}
        disabled={props.disabled}
      />
      <Switch label="循环" checked={props.loop} onChange={(loop) => workshop.setLoop(loop)} />
      <Switch label="叠加层" className="sample-inspect-overlay" checked={props.inspectOverlay} onChange={(overlay) => props.onInspectChange({ overlay })} />
      <Switch label="成本" className="sample-inspect-cost" checked={props.inspectCost} onChange={(cost) => props.onInspectChange({ cost })} />
    </div>
  );
}

function SampleImage(props: {
  ref?: Ref<HTMLSpanElement>;
  frame: SampleFrame | undefined;
  className: string;
  compact?: boolean;
  style?: CSSProperties;
  blocked?: string | undefined;
  /** 与画面同一帧的检查投影；给了才画叠加层。 */
  inspection?: PreviewFrameInspectionResponse;
  hidden?: readonly InspectionLayer[];
}) {
  const { frame } = props;
  // 失败时画面仍是上一张成功的帧（变淡，失败原因在画面下方）；它不是这次请求的结果，状态保持 error。
  const stale = frame?.status === 'error' && !props.compact ? frame.lastGood : undefined;
  const shown = stale ?? frame;
  const url = useObjectUrl(shown?.frame);
  const overlay = !props.blocked && overlayText(frame, !!props.compact);
  const tone = frame?.status === 'error' ? ' error' : frame?.status === 'unsupported' ? ' unsupported' : '';
  return (
    <span ref={props.ref} className={`${props.className}${tone}`} style={props.style} title={props.compact ? frame?.message : undefined} data-status={frame?.status} data-blocked={props.blocked ? '' : undefined} data-stale={stale ? '' : undefined}>
      {url && <img src={url} alt={props.compact ? '' : stale ? '上一张成功的试样画面' : '试样画面'} data-sha={shown?.sha256} data-time={shown?.timeUs} data-revision={shown?.revision} data-stale={stale ? '' : undefined} />}
      {url && !stale && props.inspection && <InspectionOverlay inspection={props.inspection} hidden={props.hidden ?? []} />}
      {overlay && <span className="preview-overlay">{overlay}</span>}
    </span>
  );
}

/** 画布下方写明显示的是哪一帧：作者草稿成功时写修订与时刻；失败仍显示旧帧时写明那是上一张成功的帧。 */
function FrameIdentity(props: { frame: SampleFrame | undefined }) {
  const { frame } = props;
  const stale = frame?.status === 'error' ? frame.lastGood : undefined;
  if (stale) {
    return (
      <p className="sample-identity stale" data-stale="">
        这次没有新画面；画布仍是上一张成功的帧：{identityText(stale)}
      </p>
    );
  }
  if (frame?.status === 'ready' && frame.revision && frame.timeUs !== undefined) return <p className="sample-identity">当前帧：{identityText({ revision: frame.revision, timeUs: frame.timeUs })}</p>;
  return null;
}

function identityText(frame: { revision?: string; timeUs: number }): string {
  return [...(frame.revision ? [`修订 ${shortRevision(frame.revision)}`] : []), seconds(frame.timeUs)].join(' · ');
}

function overlayText(frame: SampleFrame | undefined, compact: boolean): string | undefined {
  switch (frame?.status) {
    case undefined:
      return undefined;
    case 'loading':
      return compact || frame.frame ? undefined : '正在生成试样……';
    case 'ready':
      return undefined;
    case 'unsupported':
      return frame.message;
    case 'error':
      return compact ? '试样失败' : undefined;
  }
}
