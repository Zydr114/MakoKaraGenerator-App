import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { ObservableValue } from '../../client';
import type { PreviewSize, PreviewStreamApi, PreviewStreamTransport, Revision } from '../../protocol';
import type { AudioController } from '../audio/audio-controller';
import { client, renderDevice } from '../connection';
import { previewFallbackText } from '../model/background-fallback';
import { previewStreamBadge, RENDER_BACKEND_LABEL, resolveChoice, resolveProjectPreviewDevice } from '../model/render-device';
import { formatTime } from '../model/time';
import type { EditorSession } from '../session/editor-session';
import { useSkin } from '../theme/SkinProvider';
import { Button } from '../ui/Button';
import { Select } from '../ui/fields';
import { useObservable } from '../ui/hooks';
import { Tooltip } from '../ui/Tooltip';
import { PreviewHintSlot } from '../workspace/StatusBar';
import { fitPreviewSize, PLAYBACK_INTERVAL_MS, PreviewController, type PreviewViewState } from './preview-controller';
import { GpuPreviewController, type GpuPreviewViewState } from './gpu-preview-controller';
import { useFrameSource } from './frame-source';
import { GPU_QUALITIES, streamPreviewSize } from './stream-quality';
import { PreviewIndicators } from './PreviewIndicators';
import { PreviewNotice } from './PreviewNotice';
import { useFrameGuides } from './FrameGuides';

/** 预览用的时刻：播放头，留在音频末尾之前 1 毫秒；没有音频时是 0。 */
export function previewTimeUs(audio: AudioController | null): number {
  if (!audio) return 0;
  const durationUs = audio.state.durationUs ?? 0;
  return Math.max(0, Math.min(audio.playheadUs(), durationUs > 0 ? durationUs - 1000 : Infinity));
}

/** 画面上正在显示的成片帧。 */
export interface ShownFrame {
  revision: Revision;
  timeUs: number;
}

/** 换掉成片帧显示的另一张图（编排页的布局参考，W4 设计 §13.8）：这期间不请求成片帧。 */
export interface PreviewReplacement {
  title: string;
  /** 兼容旧审片播放器时也暂停连续预览。 */
  content?: ReactNode;
  /** 历史画幅独立于当前工程。 */
  size?: PreviewSize;
  imageUrl: string | undefined;
  /** 还没有图时画面中间的文字。 */
  placeholder: string;
  error?: string | undefined;
  hint: string;
}

/**
 * 成片预览（W3 设计 §2.7）：当前修订在播放头时刻的真实渲染帧。暂停或定位时请求播放头处的帧，播放中低频刷新；
 * 编辑后自动换输入。失败时保留上一帧，标题写明它是哪个设备、哪个修订、哪个时刻的画面。
 * 渲染设备偏好变了就给已开的会话换设备（渲染设备设计 §2.3）。
 * overlay 画在画面上面（编排页的叠加层，W4 设计 §13.6），拿到正在显示的帧；replacement 换掉成片帧。
 * 桌面版按 usesGpuStream 换成 GPU 共享纹理的连续预览；浏览器里始终是静态预览。
 */
interface PreviewProps {
  session: EditorSession;
  audio: AudioController | null;
  /** 批注时暂停到合成帧起点，含没有音频控制器的工程。播放仍由音频驱动。 */
  pausedFrameUs?: number | undefined;
  hintSlot?: HTMLSpanElement;
  warning?: string | undefined;
  measurementError?: string | undefined;
  onRetryMeasurement?: (() => void) | undefined;
  replay?: ReplayLine | undefined;
  /** 只有真实成片预览才显示定位等操作，试调替换帧不跟随播放头。 */
  titleAction?: ReactNode;
  replacement?: PreviewReplacement | undefined;
  overlay?: ((shown: ShownFrame | undefined) => ReactNode) | undefined;
}
type PanelProps = PreviewProps & { guides: ReturnType<typeof useFrameGuides> };
const SharedPreview = createContext<((host: HTMLElement, props: PreviewProps) => void) | null>(null);

/** 保留预览组件和画布，切换编辑页面时将其移到新页面的容器。 */
export function SharedPreviewProvider({children, active}: {children: ReactNode; active: boolean}) {
  const [host] = useState(() => {
    const element = document.createElement('div');
    element.className = 'preview-host';
    return element;
  });
  const [props, setProps] = useState<PreviewProps>();
  const register = useMemo(() => (target: HTMLElement, next: PreviewProps) => {
    if (host.parentElement !== target) target.appendChild(host);
    setProps(next);
  }, [host]);
  return <SharedPreview.Provider value={register}>{children}{active && props && createPortal(<PreviewContent {...props}/>, host)}</SharedPreview.Provider>;
}

export function PreviewPanel(props: PreviewProps) {
  const register = useContext(SharedPreview);
  // 共享预览在工作区外渲染，需将当前页面的说明栏目标一起交给它。
  const hintSlot = useContext(PreviewHintSlot)?.target;
  const content = hintSlot ? { ...props, hintSlot } : props;
  const target = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (register && target.current) register(target.current, content);
  });
  return register ? <div ref={target} className="preview-host"/> : <PreviewContent {...content}/>;
}

function PreviewHint({ slot, children }: { slot: HTMLSpanElement | undefined; children: ReactNode }) {
  return slot ? createPortal(children, slot) : <p className="hint">{children}</p>;
}

function PreviewContent(props: PreviewProps) {
  const device = useObservable(renderDevice.state$);
  useObservable(props.session.state$);
  const { streamApi } = resolveProjectPreviewDevice(device.preference, device.backends,
    !!window.makoDesktopPreview && props.session.supports('preview.gpu-streams'));
  const guides = useFrameGuides();
  return streamApi ? <GpuPreviewPanel {...props} guides={guides} api={streamApi} /> : <StaticPreviewPanel {...props} guides={guides} />;
}

interface ReplayLine {
  key: string;
  number: number;
  startUs: number;
  endUs: number;
}

/** 只回放选定的一句，沿用原音频主时钟和循环设置。试调静帧没有播放入口。 */
function LineReplay({ audio, line, ready }: { audio: AudioController; line: ReplayLine; ready: boolean }) {
  const state = useObservable(audio.state$);
  const anchor = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => {
    anchor.current?.abort();
    anchor.current = null;
  }, [audio, line.key, line.startUs, line.endUs]);
  if (state.status !== 'ready' || line.startUs >= state.durationUs || line.endUs <= 0) return null;
  const active = state.playing && state.rangeEndUs === Math.min(line.endUs, state.durationUs);
  const replay = () => {
    if (active) return audio.pause();
    const now = audio.playheadUs();
    const end = Math.min(line.endUs, state.durationUs);
    const timeUs = now >= line.startUs && now < end ? now : Math.floor((Math.max(0, line.startUs) + end) / 2);
    anchor.current = new AbortController();
    audio.playRange(line.startUs, end, { timeUs, signal: anchor.current.signal });
  };
  const hint = active ? '暂停后停在当前时刻。'
    : `从句首播放，唱完回到本句预览位置。要连续播放，${state.loop ? '先关闭循环，再' : ''}点时间轴选起点，按空格播放。`;
  return <Tooltip label={hint}>
    <Button variant="tonal" size="sm" icon={active ? 'pause' : 'play_arrow'}
      isDisabled={!active && !ready} onPress={replay}>
      {active ? `暂停第 ${line.number} 句` : `只播第 ${line.number} 句`}
    </Button>
  </Tooltip>;
}

function StaticPreviewPanel(props: PanelProps) {
  const { session, audio } = props;
  const { previewIndicators } = useSkin().layout;
  const state = useObservable(session.state$);
  const available = session.supports('preview.create.static-project') && session.supports('preview.frame-requests');
  const canvasWidth = state.settings?.canvasWidth;
  const canvasHeight = state.settings?.canvasHeight;
  const size = useMemo(() => fitPreviewSize(canvasWidth, canvasHeight), [canvasWidth, canvasHeight]);

  const device = useObservable(renderDevice.state$);
  const choice = resolveChoice(device.preference, device.backends);
  // 与同帧测量相同。首次设备检测期间不要先创建一个即将被连续流替换的 PNG 会话。
  const waitingForDevice = !!window.makoDesktopPreview && session.supports('preview.gpu-streams')
    && device.preference === 'default' && !device.backends && device.checkError === undefined;

  const [controller, setController] = useState<PreviewController | null>(null);
  useEffect(() => {
    if (!available || waitingForDevice) return;
    const next = new PreviewController(client, session.projectSessionId, size, renderDevice.choice());
    setController(next);
    return () => next.dispose();
  }, [available, waitingForDevice, session, size]);
  useEffect(() => {
    controller?.setRenderBackend({ request: choice.request, target: choice.target });
  }, [controller, choice.request, choice.target]);
  useEffect(() => onMediaFeaturesChanged(session.projectSessionId, () => controller?.refreshInput()), [controller, session]);

  // 首帧、修订、显式定位和暂停沿用音频控制器的通知。只有播放中才安排下一次低频取帧。
  const replacing = !!props.replacement;
  useEffect(() => {
    if (!controller || replacing) return;
    let last: { timeUs: number; revision: Revision; periodic: boolean } | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const update = (periodic = false) => {
      clearTimeout(timer);
      timer = undefined;
      if (audio?.state.status === 'error' && props.pausedFrameUs === undefined) return;
      const timeUs = !audio?.playing && props.pausedFrameUs !== undefined ? props.pausedFrameUs : previewTimeUs(audio);
      const revision = session.latestRevision;
      if (last?.timeUs !== timeUs || last.revision !== revision || (last.periodic && !periodic)) {
        last = { timeUs, revision, periodic };
        if (periodic) controller.show(timeUs, revision, 'playback');
        else controller.show(timeUs, revision);
      }
      if (audio?.playing) timer = setTimeout(() => update(true), PLAYBACK_INTERVAL_MS);
    };
    update();
    const offAudio = audio?.state$.subscribe(() => {
      if (!audio.playing || timer === undefined) update();
    });
    const offTimeline = audio?.timelineReset$.subscribe(() => {
      // 同一位置的显式定位也交给控制器，只有它知道媒体换源是否仍需重试。
      last = undefined;
      update();
    });
    const offProject = session.state$.subscribe(() => {
      if (last?.revision !== session.latestRevision) update();
    });
    return () => {
      clearTimeout(timer);
      offAudio?.();
      offTimeline?.();
      offProject();
    };
  }, [controller, audio, session, replacing, props.pausedFrameUs]);

  const view = useObservable(controller?.state$ ?? IDLE);
  const stale = view.frameRevision !== undefined && view.frameRevision !== state.summary.projectRevision;
  const shown = view.frameUrl && view.frameRevision !== undefined && view.frameTimeUs !== undefined ? { revision: view.frameRevision, timeUs: view.frameTimeUs } : undefined;
  const replacement = props.replacement;
  const [loaded, setLoaded] = useState<string>();
  const source = useFrameSource(shown, replacement, replacement?.size ?? size, view.frameBackend ?? choice.target);

  if (replacement) return <ReplacementPanel {...props} replacement={replacement} image={source.image} size={size} />;

  return (
    <div className="preview-panel">
      <div className="preview-title">
        <FrameTitle details={view.frameUrl && view.frameTimeUs !== undefined
          ? `${view.frameBackend ? `${RENDER_BACKEND_LABEL[view.frameBackend]} · ` : ''}修订 ${view.frameRevision} · ${formatTime(view.frameTimeUs)}`
          : ''} />
        <span className="muted">
          {view.status === 'rendering' ? '渲染中' : stale && view.status === 'error' ? '这是旧修订的画面' : ''}
        </span>
        {props.replay && audio && <LineReplay audio={audio} line={props.replay}
          ready={!!shown && !stale && view.status !== 'error'} />}
        {available && props.titleAction}
        {props.guides.menu}
      </div>
      <PreviewStage size={size}>
        {view.frameUrl && <img ref={source.image} src={view.frameUrl} alt="成片预览"
          onLoad={e => setLoaded(e.currentTarget.currentSrc)} />}
        {available && !view.frameUrl && view.status !== 'error' && <span className="preview-overlay">正在准备预览……</span>}
        {shown && props.guides.overlay}
        {props.overlay?.(props.pausedFrameUs === undefined || (loaded === view.frameUrl && view.status === 'ready') ? shown : undefined)}
      </PreviewStage>
      <PreviewNotice
        error={!available ? '后端没有开放预览（未配置渲染 Worker）。' : view.status === 'error' ? view.error : undefined}
        measurementError={props.measurementError} onRetryMeasurement={props.onRetryMeasurement}
        onRetry={view.status === 'error' && view.deviceBlocked ? () => controller?.retry() : undefined}
      />
      <PreviewHint slot={props.warning ? undefined : props.hintSlot}>
        {previewIndicators
          ? <PreviewIndicators available={available} backend={shown && view.frameBackend} status={view.status}
              current={!!shown && !stale} audio={audio} />
          : '静态预览'}
        {` · 画布 ${state.settings ? `${state.settings.canvasWidth}×${state.settings.canvasHeight}` : '未知'} · 预览 ${size.width}×${size.height}。`}
        {props.warning && <span className="notice-warning"> {props.warning}</span>}
      </PreviewHint>
      {view.fallback && (
        <p className="hint notice-warning preview-fallback" role="status">
          {view.fallback}
        </p>
      )}
    </div>
  );
}

const IDLE = new ObservableValue<PreviewViewState>({ status: 'idle' });
const GPU_IDLE = new ObservableValue<GpuPreviewViewState>({ status:'idle' });
function playbackResetId(session: EditorSession, audio: AudioController | null) {
  return `${session.projectSessionId}:${audio?.timelineReset$.get() ?? 0}`;
}

function GpuPreviewPanel(props: PanelProps & { api: PreviewStreamApi }) {
  const { previewIndicators } = useSkin().layout;
  const state=useObservable(props.session.state$);
  const available=props.session.supports('preview.gpu-streams');
  const { api } = props;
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
  const [quality, setQuality] = useState<(typeof GPU_QUALITIES)[number]['value']>('720p24');
  const preset = GPU_QUALITIES.find(option => option.value === quality)!;
  const targetFps = preset.fps;
  const size = useMemo(() => streamPreviewSize(preset, state.settings?.canvasWidth, state.settings?.canvasHeight),
    [preset, state.settings?.canvasWidth, state.settings?.canvasHeight]);
  const [controller,setController]=useState<GpuPreviewController|null>(null);
  const [visible,setVisible]=useState(!document.hidden);
  useEffect(()=>{
    const changed=()=>setVisible(!document.hidden);
    document.addEventListener('visibilitychange',changed);
    return()=>document.removeEventListener('visibilitychange',changed);
  },[]);
  useEffect(()=>{
    if(!available)return;
    const next=new GpuPreviewController(client,props.session.projectSessionId,undefined,window.makoDesktopPreview!,async(red,green,blue,alpha)=>{
      const response=await props.session.command({type:'composition.setBackgroundColor',red,green,blue,alpha});
      if(!response)throw new Error('Background edit rejected');
      return {sourceRevision:response.projectRevision};
    },api);
    setController(next);
    return()=>next.dispose();
  },[available,props.session,api]);
  useEffect(()=>{controller?.setEnabled(visible&&!props.replacement);},[controller,visible,props.replacement]);
  useEffect(()=>{controller?.setSize(size);},[controller,size]);
  useEffect(()=>onMediaFeaturesChanged(props.session.projectSessionId,()=>controller?.refreshInput()),[controller,props.session]);
  useEffect(()=>{
    if(!controller)return;
    const audio=props.audio;
    let lastImmediate='';
    let handoffFrame: number | undefined;
    const update=(clockCorrection=false)=>{
      // 解码和伸缩引擎启动期间音频尚未播放，先与固定输入准备并行请求暂停帧。
      if(audio?.state.status==='error' && props.pausedFrameUs===undefined)return;
      const mediaTimeUs=!audio?.playing && props.pausedFrameUs!==undefined ? props.pausedFrameUs : previewTimeUs(audio);
      const samplePerformanceMs=performance.now();
      const audibleRate=audio?.audibleRate??0;
      const mode=audibleRate>0?'playing':'paused';
      const rate=audibleRate||(audio?.state.rate??1);
      if(audio?.playing && audibleRate!==audio.state.rate && handoffFrame===undefined){
        handoffFrame=requestAnimationFrame(()=>{handoffFrame=undefined;update();});
      }
      const timelineResetId=playbackResetId(props.session, audio);
      const revision=props.session.latestRevision;
      const signature=`${revision}/${mode}/${rate}/${targetFps}/${timelineResetId}/${mode==='paused'?mediaTimeUs:''}`;
      if(signature===lastImmediate&&(!clockCorrection||mode==='paused'))return;
      lastImmediate=signature;
      controller.show(revision,{mode,mediaTimeUs,rate,targetFps,timelineResetId,samplePerformanceMs});
    };
    update();
    // Audio is the master clock. Full state corrections remain at most 2 Hz;
    // explicit seek/loop, play/pause and rate changes are immediate events.
    const timer=setInterval(()=>update(true),PLAYBACK_INTERVAL_MS);
    const offAudio=audio?.state$.subscribe(()=>update());
    const offTimeline=audio?.timelineReset$.subscribe(()=>update());
    const offProject=props.session.state$.subscribe(()=>update());
    return()=>{
      clearInterval(timer);
      if(handoffFrame!==undefined)cancelAnimationFrame(handoffFrame);
      offAudio?.();offTimeline?.();offProject();
    };
  },[controller,props.audio,props.session,targetFps,visible,props.pausedFrameUs]);
  const view=useObservable(controller?.state$??GPU_IDLE);
  const readStreamTimeUs = useCallback(() => {
    const frame = controller?.state$.get();
    return frame?.frameTimelineResetId === playbackResetId(props.session, props.audio) ? frame.frameTimeUs : undefined;
  }, [controller, props.session, props.audio]);
  const effectiveApi: PreviewStreamApi = view.api ?? api;
  const canvasTransport: PreviewStreamTransport = view.transport ?? (effectiveApi === 'cpu' ? 'shm' : defaultTransport);
  const badge = previewStreamBadge(effectiveApi, view.transport ?? canvasTransport);
  const shown=view.frameRevision!==undefined&&view.frameTimeUs!==undefined?{revision:view.frameRevision,timeUs:view.frameTimeUs}:undefined;
  const waitingForFrame = available && view.status === 'rendering' && view.retryable === true;
  const canRetry = waitingForFrame || (available && view.status === 'error' && view.retryable !== false);
  const stale = shown && (shown.revision !== state.summary.projectRevision || waitingForFrame);
  const fallback=previewFallbackText(view.diagnostics?.items??[]);
  const replacement=props.replacement;
  // 布局参考和试调图按静帧尺寸生成，与桌面预览所选分辨率的取整方式不同。
  const frameSize = replacement ? replacement.size ?? fitPreviewSize(state.settings?.canvasWidth, state.settings?.canvasHeight) : size;
  const source = useFrameSource(shown, replacement, frameSize, effectiveApi === 'cpu' ? 'cpu' : 'gpu');
  if (replacement) return <ReplacementPanel {...props} replacement={replacement} image={source.image} size={frameSize} />;
  return <div className="preview-panel">
    <div className="preview-title">
      <FrameTitle details={shown ? `${badge} · 修订 ${shown.revision} · ${formatTime(shown.timeUs)}` : badge} />
      <span className="muted">{stale ? (view.status === 'error' ? '上次画面' : '更新中 · 仍显示上次画面') : view.status === 'rendering' ? '准备中' : ''}</span>
      {props.replay && props.audio && <LineReplay audio={props.audio} line={props.replay}
        ready={!!shown && shown.revision === state.summary.projectRevision && view.status !== 'error'} />}
      {available && props.titleAction}
      {props.guides.menu}
      <Select label="GPU 预览规格" labelPlacement="none" size="sm" className="preview-quality" value={quality} options={GPU_QUALITIES} onChange={setQuality}/>
    </div>
    <PreviewStage size={size}>
      <canvas ref={source.canvas} id="mako-gpu-preview" key={canvasTransport} data-preview-transport={canvasTransport} data-preview-api={effectiveApi} width={size.width} height={size.height} className="preview-video" aria-label={`${badge} 成片预览`}/>
      {available&&!shown&&view.status!=='error'&&<span className="preview-overlay">{`正在准备 ${badge} 预览……`}</span>}
      {shown && props.guides.overlay}
      {props.overlay?.(props.pausedFrameUs === undefined ||
        (visible && view.status === 'ready' && view.frameTimelineResetId === playbackResetId(props.session, props.audio)) ? shown : undefined)}
    </PreviewStage>
    <PreviewNotice
      error={!available ? '当前后端没有开放桌面连续预览。' : view.status === 'error' ? view.error : undefined}
      measurementError={props.measurementError} onRetryMeasurement={props.onRetryMeasurement}
      diagnostics={view.diagnostics}
      waitingForFrame={waitingForFrame}
      onRetry={canRetry ? () => controller?.retry() : undefined}
    />
    <PreviewHint slot={props.warning ? undefined : props.hintSlot}>
      {previewIndicators ? <>
        <PreviewIndicators available={available && visible} backend={shown && view.api && (view.api === 'cpu' ? 'cpu' : 'gpu')}
          status={view.status} current={shown?.revision === state.summary.projectRevision} audio={props.audio}
          readStreamTimeUs={readStreamTimeUs} />
        {` · 预览 ${size.width}×${size.height}。`}
      </> : `${badge} 连续预览 · 预览 ${size.width}×${size.height} · 音频主时钟。`}
      {props.warning&&<span className="notice-warning"> {props.warning}</span>}
    </PreviewHint>
    {fallback&&<p className="hint notice-warning preview-fallback" role="status">{fallback}</p>}
  </div>;
}

function FrameTitle({ details }: { details: string }) {
  return <span className="pane-title-text" title={details}>
    成片{details && <span className="frame-details"> · {details}</span>}
  </span>;
}

function ReplacementPanel({ replacement, image, size, ...props }: PanelProps & {
  replacement: PreviewReplacement;
  image: RefObject<HTMLImageElement | null>;
  size: PreviewSize;
}) {
  if (replacement.content) return replacement.content;
  return (
    <div className="preview-panel">
      <div className="preview-title">
        <span className="pane-title-text">{replacement.title}</span>
        {props.guides.menu}
      </div>
      <PreviewStage size={replacement.size ?? size}>
        {replacement.imageUrl && <img ref={image} src={replacement.imageUrl} alt={replacement.title} />}
        {!replacement.imageUrl && !replacement.error && !props.measurementError && <span className="preview-overlay">{replacement.placeholder}</span>}
        {replacement.imageUrl && props.guides.overlay}
        {props.overlay?.(undefined)}
      </PreviewStage>
      <PreviewNotice error={replacement.error} measurementError={props.measurementError} onRetryMeasurement={props.onRetryMeasurement} />
      <PreviewHint slot={props.hintSlot}>{replacement.hint}</PreviewHint>
    </div>
  );
}

/** 画面区：占满面板剩余高度，画面按预览比例完整放进去，不需要滚动。 */
export function PreviewStage(props: { size: { width: number; height: number }; children: ReactNode }) {
  const { width, height } = props.size;
  return (
    <div className="preview-stage">
      <div className="preview-frame" style={{ aspectRatio: `${width} / ${height}`, '--preview-ratio': width / height } as CSSProperties}>
        {props.children}
      </div>
    </div>
  );
}

/** 宿主背景媒体特征分析推进时，按同一修订刷新该工程的固定预览输入。 */
function onMediaFeaturesChanged(projectSessionId: string, refresh: () => void): () => void {
  return client.on('event', (event) => {
    if (event.type === 'project.mediaFeaturesChanged' && event.summary?.projectSessionId === projectSessionId) refresh();
  });
}
