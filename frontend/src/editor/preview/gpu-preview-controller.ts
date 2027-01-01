import { BackendError, ObservableValue, type MakoClient } from '../../client';
import type { DesktopPreviewBridge, DesktopPreviewEvent, GpuDiagnosticsSummary, GpuPlaybackState, GpuPreviewStreamState, PreviewSize, PreviewStreamApi, PreviewStreamTransport, Revision } from '../../protocol';
import { FrameNotifications, sameDiagnostics } from './frame-notifications';
import { freshPlayback, InputReplacement, PausedFrameRetry } from './input-replacement';
import { knownRenderFailureText } from './render-failure-text';
import {
  disabledPreview, isAuthorityAmbiguousError, isQuarantinedStream, isQuotaExceededError,
  quarantineError, QuarantinedStreamError, rememberDisabledPreview,
} from './stream-recovery';

export interface GpuPreviewViewState {
  status: 'idle' | 'rendering' | 'ready' | 'error';
  api?: PreviewStreamApi;
  transport?: PreviewStreamTransport;
  frameRevision?: Revision;
  frameTimeUs?: number;
  /** 与 frameTimeUs 一起记录，避免寻址后用上一代次的画面估计时钟偏差。 */
  frameTimelineResetId?: string | undefined;
  error?: string;
  /** 错误默认可重试，隔离时为 false；暂停换源补发后仍在等待时为 true。 */
  retryable?: boolean;
  diagnostics?: GpuDiagnosticsSummary;
}
interface Want { revision: Revision; playback: GpuPlaybackState }

function sameSize(actual: PreviewSize | undefined, desired: PreviewSize): boolean {
  return actual?.width === desired.width && actual.height === desired.height;
}

/** 两处桌面面板会预先挂载默认画布，仅在实际传输要求重挂画布时等下一帧。 */
export function waitForDesktopPreviewCanvas(stream: GpuPreviewStreamState, signal: AbortSignal): Promise<void> {
  if (signal.aborted || typeof document === 'undefined' || typeof requestAnimationFrame !== 'function') return Promise.resolve();
  const canvas = document.getElementById('mako-gpu-preview');
  if (canvas?.tagName === 'CANVAS' && canvas.isConnected
      && canvas.dataset.previewTransport === stream.transport && canvas.dataset.previewApi === stream.api) {
    return Promise.resolve();
  }
  return new Promise(resolve => {
    // 后台窗口可能不再运行 rAF。取消附着时立即让出工程和试样共用的串行队列。
    const cancel = () => { cancelAnimationFrame(frame); resolve(); };
    signal.addEventListener('abort', cancel, { once:true });
    const frame = requestAnimationFrame(() => {
      signal.removeEventListener('abort', cancel);
      resolve();
    });
  });
}

function formatStreamError(error: unknown): string {
  if (error instanceof BackendError && error.body?.failureCode) {
    return `${error.message}（${error.body.failureCode}）`;
  }
  return error instanceof Error ? error.message : String(error);
}

// React cleanup cannot await. Serialize ownership across old and new panels so
// an in-flight create must close before another panel consumes the one-stream quota.
let desktopOperations: Promise<void> = Promise.resolve();
let acceptanceOwner: GpuPreviewController | undefined;
const activeControllers = new Set<GpuPreviewController>();

/** 将桌面连续预览流生命周期操作（工程预览与样式库试样共用）排入同一串行队列，避免跨页切换触发配额冲突。 */
export function enqueueDesktopPreviewOperation(task: () => Promise<void>): Promise<void> {
  const chained = desktopOperations.then(task);
  desktopOperations = chained.catch(() => {});
  return chained;
}

/** 等待所有排队的桌面连续预览操作和关闭排空完成。 */
export async function flushDesktopPreviewOperations(): Promise<void> {
  await desktopOperations;
}

/** 关闭工程前先暂停对应工程的活动预览并等待关闭完成，若关闭被中止可调用返回函数恢复。 */
export async function suspendProjectPreviewForClose(projectSessionId: string): Promise<() => void> {
  const paused: GpuPreviewController[] = [];
  for (const controller of activeControllers) {
    if (controller.matchesProject(projectSessionId) && controller.isEnabled()) {
      controller.setEnabled(false);
      paused.push(controller);
    }
  }
  await desktopOperations;
  return () => {
    for (const controller of paused) {
      controller.setEnabled(true);
    }
  };
}

/** One public stream, one attached consumer and a latest-only control mailbox. */
export class GpuPreviewController {
  readonly state$ = new ObservableValue<GpuPreviewViewState>({ status:'idle' });
  private stream: GpuPreviewStreamState | undefined;
  private want: Want | undefined;
  private sent: Want | undefined;
  private sentControlSeq: number | undefined;
  private readonly pausedRetry = new PausedFrameRetry(() => this.pump());
  private enabled = true;
  private disposed = false;
  private running = false;
  private blocked = false;
  private quarantined = false;
  private attached = false;
  private canvasWait: AbortController | undefined;
  private needsRecreate = false;
  private needsReconcile = false;
  /** 背景媒体特征分析推进后，同一修订的固定输入需要重新捕获。 */
  private inputStale = false;
  private readonly frameNotifications = new FrameNotifications();
  private replacement: InputReplacement | undefined;
  private readonly timings:{kind:string;streamId:string;inputGeneration:string;sourceRevision:string;rendererPerformanceMs:number}[]=[];
  private inputEffective(kind:string):void {
    if(!this.stream)return;
    this.timings.push({kind,streamId:this.stream.streamId,inputGeneration:this.stream.inputGeneration,sourceRevision:this.stream.source.sourceRevision,rendererPerformanceMs:performance.now()});
    if(this.timings.length>128)this.timings.shift();
  }
  private readonly unsubscribe: () => void;
  constructor(private readonly client: MakoClient, private readonly projectSessionId: string, private size: PreviewSize | undefined, private readonly bridge: DesktopPreviewBridge,
    private readonly acceptanceEdit?: (red:number,green:number,blue:number,alpha:number)=>Promise<{sourceRevision:Revision}>,
    private readonly api: PreviewStreamApi = 'vulkan') {
    this.state$.set({ status: 'idle', api });
    activeControllers.add(this);
    acceptanceOwner=this;
    void bridge.acceptanceEnabled().then(enabled=>{
      if(enabled&&!this.disposed&&acceptanceOwner===this)window.makoGpuPreviewAcceptance={resize:(width,height)=>this.resizeForAcceptance(width,height),current:()=>this.stream,
        timings:()=>this.timings.slice(),
        read:()=>{if(!this.stream)throw new Error('No active acceptance stream');return this.client.gpuPreview.read(this.stream.streamId);},
        setBackground:async(red,green,blue,alpha)=>{
          if(this.disposed||!this.acceptanceEdit||![red,green,blue,alpha].every(value=>Number.isInteger(value)&&value>=0&&value<=255))throw new Error('Invalid acceptance background edit');
          return this.acceptanceEdit(red,green,blue,alpha);
        }};
    });
    this.unsubscribe = bridge.onPreviewState(event => this.onPreviewState(event));
  }
  private clearRetryNotice(): void {
    const view = this.state$.get();
    if (view.retryable) {
      const { retryable: _retryable, ...next } = view;
      this.state$.set(next);
    }
  }

  private stopIfQuarantined(error?: unknown): boolean {
    if (this.quarantined) return true;
    const failure = disabledPreview(this.bridge) ?? quarantineError(error);
    if (!failure) return false;
    this.quarantined = true;
    this.blocked = true;
    this.needsReconcile = false;
    this.needsRecreate = false;
    this.pausedRetry.clear();
    this.canvasWait?.abort();
    this.applyErrorState(failure.message);
    return true;
  }

  private onPreviewState(event: DesktopPreviewEvent): void {
    if (event.previewDisabled === true) {
      rememberDisabledPreview(this.bridge, event);
      this.stopIfQuarantined();
      return;
    }
    if (this.disposed || this.quarantined) return;
    const current = this.stream;
    if (event.streamId !== undefined && (!current || event.streamId !== current.streamId
        || event.producerEpoch !== current.producerEpoch || event.inputGeneration !== current.inputGeneration)) {
      if (this.attached) this.replacement?.remember(event);
      return;
    }
    if (event.type === 'failed') {
      this.pausedRetry.clear();
      this.blocked = true;
      this.needsRecreate = true;
      this.needsReconcile = true;
      this.applyErrorState(knownRenderFailureText(event.code) ?? event.code ?? '连续预览失败', event.diagnostics);
      return;
    }
    if (this.blocked) return;
    this.pausedRetry.observe(event);
    const view = this.state$.get();
    if (event.type !== 'drawn') {
      if (event.diagnostics && !sameDiagnostics(view.diagnostics, event.diagnostics)) {
        this.state$.set({ ...view, diagnostics: event.diagnostics });
      }
      return;
    }
    if (this.attached && current && event.streamId === current.streamId && event.producerEpoch === current.producerEpoch
        && event.inputGeneration === current.inputGeneration && event.timelineResetId === this.want?.playback.timelineResetId
        && event.timeUs !== undefined && this.frameNotifications.shouldPublish(event, view, this.want?.playback.mode === 'playing')) {
      this.state$.set({
        status: 'ready', api: current.api, transport: current.transport,
        frameRevision: current.source.sourceRevision as Revision, frameTimeUs: event.timeUs, frameTimelineResetId: event.timelineResetId,
        ...(event.diagnostics ? { diagnostics: event.diagnostics } : {}),
      });
    }
  }
  matchesProject(projectSessionId: string): boolean { return !this.disposed && this.projectSessionId === projectSessionId; }
  isEnabled(): boolean { return this.enabled; }
  show(revision: Revision, playback: GpuPlaybackState): void {
    if(this.disposed)return;
    const revisionChanged=this.want!==undefined&&this.want.revision!==revision;
    this.pausedRetry.clear();
    if (revisionChanged) this.clearRetryNotice();
    this.want={revision,playback};
    this.replacement?.forward();
    if(this.blocked&&!this.quarantined&&revisionChanged){this.blocked=false;this.sent=undefined;}
    this.pump();
  }
  setSize(size: PreviewSize): void {if(this.disposed||sameSize(this.size,size))return;this.size=size;this.pausedRetry.clear();this.pump();}
  setEnabled(value: boolean): void {
    if (this.enabled === value) return;
    this.enabled = value;
    this.sent = undefined;
    this.pausedRetry.clear();
    if (!value) this.canvasWait?.abort();
    this.pump();
  }
  retry(): void {
    if (this.disposed || this.quarantined) return;
    if (this.state$.get().retryable) this.needsReconcile = true;
    this.clearRetryNotice();
    this.pausedRetry.clear();
    this.blocked = false;
    this.sent = undefined;
    this.pump();
  }
  /** 背景媒体特征分析推进：按同一修订替换固定输入。 */
  refreshInput(): void {
    if (this.disposed || (!this.stream && !this.running)) return;
    this.pausedRetry.clear();
    this.clearRetryNotice();
    this.inputStale = true;
    this.pump();
  }
  dispose(): void {
    this.disposed = true;
    this.pausedRetry.clear();
    this.canvasWait?.abort();
    activeControllers.delete(this);
    // 排空期间仍须接收主进程发出的永久隔离通知，队列结束时再退订。
    if (acceptanceOwner === this) { acceptanceOwner = undefined; delete window.makoGpuPreviewAcceptance; }
    this.pump();
  }
  private async resizeForAcceptance(width:number,height:number):Promise<GpuPreviewStreamState> {
    if(!Number.isInteger(width)||!Number.isInteger(height)||width<64||height<64||width>2560||height>1440)throw new Error('Invalid acceptance preview size');
    if(this.disposed||!this.enabled||!this.stream)throw new Error('No active acceptance preview');
    const size={width,height};
    this.setSize(size);
    await flushDesktopPreviewOperations();
    if(this.disposed||!this.enabled)throw new Error('Acceptance panel closed during resize');
    if(this.blocked)throw new Error(this.state$.get().error??'Acceptance resize failed');
    if(!this.stream||!this.attached||!sameSize(this.stream.size,size))throw new Error('Acceptance resize was superseded');
    return this.stream;
  }
  private pump(): void {
    if(this.running)return;
    this.running=true;
    const task=desktopOperations.then(()=>this.run());
    desktopOperations=task.catch(()=>{});
  }
  private async detachIfAttached(): Promise<void> {
    if(!this.attached||this.quarantined)return;
    this.pausedRetry.clear();
    await this.bridge.detachPreview();
    this.attached=false;
  }
  private async closeSingleStream(streamId: string, expectedRevision: string): Promise<void> {
    if(this.quarantined)return;
    try{
      await this.client.gpuPreview.close(streamId,expectedRevision);
      return;
    }catch(error){
      if(error instanceof BackendError&&error.code==='sessionNotFound')return;
      if(this.quarantined||quarantineError(error))throw error;
      if(error instanceof BackendError&&error.code==='revisionConflict'){
        let latest:GpuPreviewStreamState;
        try{
          latest=await this.client.gpuPreview.read(streamId);
        }catch(readError){
          if(readError instanceof BackendError&&readError.code==='sessionNotFound')return;
          throw readError;
        }
        if(this.quarantined)return;
        if(isQuarantinedStream(latest))throw new QuarantinedStreamError(latest.failureCode);
        try{
          await this.client.gpuPreview.close(latest.streamId,latest.streamRevision);
          return;
        }catch(retryError){
          if(retryError instanceof BackendError&&retryError.code==='sessionNotFound')return;
          throw retryError;
        }
      }
      throw error;
    }
  }
  private async close(): Promise<void> {
    const current=this.stream;
    await this.detachIfAttached();
    if(!current)return;
    try{
      await this.closeSingleStream(current.streamId,current.streamRevision);
    }finally{
      this.stream=undefined;
      this.sent=undefined;
    }
  }
  private async reconcileAuthority(): Promise<{ hadStreams: boolean }> {
    const listFn=this.client.gpuPreview.list;
    if(!listFn){
      const hadLocal=Boolean(this.stream);
      await this.close();
      return {hadStreams:hadLocal};
    }
    const {streams}=await listFn();
    const quarantined=streams.find(isQuarantinedStream);
    if(quarantined){
      await this.detachIfAttached();
      this.stream=undefined;
      this.sent=undefined;
      throw new QuarantinedStreamError(quarantined.failureCode);
    }
    await this.detachIfAttached();
    for(const item of streams){
      await this.closeSingleStream(item.streamId,item.streamRevision);
    }
    this.stream=undefined;
    this.sent=undefined;
    return {hadStreams:streams.length>0};
  }
  private applyErrorState(message: string, diagnostics?: GpuDiagnosticsSummary): void {
    const { diagnostics: _old, ...view } = this.state$.get();
    const transport = this.stream?.transport ?? view.transport;
    this.state$.set({ ...view, status: 'error', api: this.stream?.api ?? this.api, error: message,
      ...(this.quarantined ? { retryable: false } : {}), ...(transport ? { transport } : {}), ...(diagnostics ? { diagnostics } : {}) });
  }
  private async run(): Promise<void> {
    let autoRecovered=false;
    let sourceRevision: Revision | undefined;
    try{
      for(;;){
        try{
          for(;;){
            sourceRevision=undefined;
            if(this.stopIfQuarantined())return;
            if(this.disposed||!this.enabled){
              if(this.needsReconcile){await this.reconcileAuthority();this.needsReconcile=false;this.needsRecreate=false;}
              else{await this.close();this.needsRecreate=false;}
              if(!this.disposed&&this.enabled)continue;
              return;
            }
            if(this.needsReconcile){
              autoRecovered=true;
              await this.reconcileAuthority();
              this.needsReconcile=false;
              this.needsRecreate=false;
            }else if(this.needsRecreate){
              await this.close();
              this.needsRecreate=false;
            }
            const want=this.want;
            const size=this.size;
            if(!want||!size||this.blocked)return;
            if(!this.stream){
              const { diagnostics: _old, error: _error, retryable: _retryable, ...view } = this.state$.get();
              this.state$.set({ ...view, status: 'rendering', api: this.api });
              const consumerId=await this.bridge.consumerId();
              if(this.disposed||!this.enabled||this.blocked||this.size!==size||this.want?.revision!==want.revision)continue;
              // This is the full composition preview. Straight alpha requests a
              // transparent lyrics layer and deliberately omits the project background.
              sourceRevision=want.revision;
              this.inputStale=false;
              this.stream=await this.client.gpuPreview.create({source:{kind:'project',sourceId:this.projectSessionId,sourceRevision:want.revision},size,alphaMode:'opaque',api:this.api,consumerId});
              sourceRevision=undefined;
              this.inputEffective('create-response');
            }else if(this.stream.source.sourceRevision!==want.revision||this.inputStale||!sameSize(this.stream.size,size)){
              const needsResize=!sameSize(this.stream.size,size);
              if(needsResize){
                this.sent=undefined;
                await this.detachIfAttached();
                if(this.disposed||!this.enabled||this.blocked||this.size!==size||this.want?.revision!==want.revision)continue;
                const { api, transport }=this.stream;
                this.state$.set({status:'rendering',api,transport});
                this.stream=await this.client.gpuPreview.resize(this.stream.streamId,{expectedStreamRevision:this.stream.streamRevision,size});
                this.inputEffective('resize-response');
              }else{
                // 同尺寸换源走 In-Place 热更新：保持桌面附着与 3 槽池不断开，仅在后端返回新池代次时回退重连。
                const prevStream=this.stream;
                this.inputStale=false;
                sourceRevision=want.revision;
                const pending = this.replacement = new InputReplacement(prevStream, this.bridge, this.sent?.playback,
                  () => this.attached && this.sent && this.enabled && !this.disposed && !this.blocked
                    && !this.needsReconcile && !this.quarantined && this.size === size ? this.want?.playback : undefined);
                try {
                  this.stream = await pending.finish(this.client.gpuPreview.replaceInput(prevStream.streamId, {
                    expectedStreamRevision: prevStream.streamRevision,
                    source: { kind:'project', sourceId:this.projectSessionId, sourceRevision:want.revision },
                  }));
                } finally {
                  this.replacement = undefined;
                }
                sourceRevision=undefined;
                const nextStream=this.stream;
                this.inputEffective('input-replacement-response');
                const hotKept=this.attached&&nextStream.streamId===prevStream.streamId
                  &&nextStream.producerEpoch===prevStream.producerEpoch&&nextStream.poolGeneration===prevStream.poolGeneration;
                const latest = this.want;
                this.sent = hotKept && this.sent && nextStream.inputGeneration !== prevStream.inputGeneration
                  && latest && pending.canReuse(latest.playback) ? latest : undefined;
                if (this.sent && pending.controlSeq !== undefined) this.sentControlSeq = pending.controlSeq;
                if(!hotKept){
                  await this.detachIfAttached();
                } else if (!this.blocked && this.enabled && !this.disposed) {
                  if (latest && latest.revision === nextStream.source.sourceRevision && !this.inputStale && this.size === size) {
                    this.pausedRetry.watch(nextStream, latest.playback, this.sent ? this.sentControlSeq : undefined);
                  }
                  const early = pending.confirmed(nextStream);
                  if (early && nextStream.source.sourceRevision === this.want?.revision) this.onPreviewState(early);
                  else if (early?.type === 'failed') this.needsReconcile = true;
                }
              }
            }
            const stream=this.stream;
            if(this.disposed||!this.enabled||this.blocked||this.size!==size||!sameSize(stream.size,size)||stream.source.sourceRevision!==this.want?.revision||this.inputStale)continue;
            if(!this.attached){
              const waiting = this.canvasWait = new AbortController();
              this.state$.set({...this.state$.get(),api:stream.api,transport:stream.transport});
              await waitForDesktopPreviewCanvas(stream, waiting.signal);
              this.canvasWait = undefined;
              if(waiting.signal.aborted||this.disposed||!this.enabled||this.blocked||this.size!==size||stream.source.sourceRevision!==this.want?.revision||this.inputStale)continue;
              await this.bridge.attachPreview(stream.streamId,stream.inputGeneration);
              this.attached=true;
            }
            // A newer UI state can supersede this snapshot during an HTTP operation.
            if(this.disposed||!this.enabled||this.blocked||this.size!==size||this.want!==want||this.inputStale)continue;
            if (this.sent === want && !this.pausedRetry.due) return;
            if (this.pausedRetry.due) {
              this.pausedRetry.clear();
              this.state$.set({ ...this.state$.get(), status:'rendering', retryable:true });
            }
            this.sentControlSeq = (await this.bridge.setPlaybackState(freshPlayback(want.playback))).controlSeq;
            this.sent=want;
          }
        }catch(error){
          this.pausedRetry.clear();
          if(this.stopIfQuarantined(error))return;
          if(error instanceof BackendError&&error.code==='revisionConflict'&&(error.field==='expectedRevision'||error.field==='expectedProjectRevision')&&sourceRevision!==undefined&&!this.disposed&&this.enabled){
            // A replacement may have stopped the old generation before registration failed.
            // Reconcile before using the latest project revision, including when it arrived
            // while the rejected request was still in flight.
            this.needsReconcile=true;
            this.needsRecreate=true;
            this.sent=undefined;
            const {error: _error,...view}=this.state$.get();
            this.state$.set({...view,status:'rendering'});
            if(this.want?.revision!==sourceRevision)continue;
            // Wait for the session's revision notification instead of retrying stale input.
            this.blocked=true;
            return;
          }
          if(!this.disposed&&this.enabled&&!autoRecovered&&isAuthorityAmbiguousError(error)){
            autoRecovered=true;
            try{
              const {hadStreams}=await this.reconcileAuthority();
              if(this.stopIfQuarantined())return;
              this.needsReconcile=false;this.needsRecreate=false;
              if(!(isQuotaExceededError(error)&&!hadStreams)){
                // IPC failed 可能先于 HTTP 失败到达。确认旧流排空后才允许重新建流。
                this.blocked=false;
                continue;
              }
            }catch(reconcileError){
              if(this.stopIfQuarantined(reconcileError))return;
            }
          }
          this.blocked=true;this.needsRecreate=true;this.needsReconcile=true;
          this.applyErrorState(formatStreamError(error));
          // Dispose during HTTP must still reclaim the eventual result.
          if(this.disposed||!this.enabled){
            try{await this.reconcileAuthority();this.needsReconcile=false;this.needsRecreate=false;}
            catch(reconcileError){this.stopIfQuarantined(reconcileError);}
          }
          return;
        }
      }
    } finally {
      if (this.disposed) this.unsubscribe();
      this.running = false;
    }
  }
}
