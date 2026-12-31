import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {BackendError, OutcomeUnknownError, type MakoClient} from '../../src/client';
import {revision,type DesktopPreviewBridge,type DesktopPreviewEvent,type GpuPlaybackState,type GpuPreviewCreateInput,type GpuPreviewStreamState,type PreviewStreamApi,type PreviewStreamTransport} from '../../src/protocol';
import {flushDesktopPreviewOperations, GpuPreviewController, suspendProjectPreviewForClose} from '../../src/editor/preview/gpu-preview-controller';

import { GPU_QUALITIES, streamPreviewSize } from '../../src/editor/preview/stream-quality';

it('540p24 档按画布等比缩小，保持偶数与最小边，不放大小工程', () => {
  const low = GPU_QUALITIES.find(p => p.value === '540p24')!;
  expect(low.fps).toBe(24);
  expect(streamPreviewSize(low, 1920, 1080)).toEqual({ width: 960, height: 540 });
  expect(streamPreviewSize(low, 1080, 1920)).toEqual({ width: 302, height: 540 });
  expect(streamPreviewSize(low, 320, 180)).toEqual({ width: 320, height: 180 });
  expect(streamPreviewSize(low, 32, 32)).toEqual({ width: 64, height: 64 });
  expect(streamPreviewSize(GPU_QUALITIES.find(p => p.value === '720p24')!)).toEqual({ width: 1280, height: 720 });
});

const deferred=()=>{let resolve!:()=>void;const promise=new Promise<void>(done=>{resolve=done;});return {promise,resolve};};
beforeEach(()=>vi.stubGlobal('window',{}));
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllGlobals();});
function fixture(options:{hot?:boolean;onPlayback?:(seq:number)=>Promise<void>|void;createGate?:Promise<void>;replaceGate?:Promise<void>;resizeGate?:Promise<void>;onCreate?:()=>void;onReplace?:()=>void;createError?:()=>Error|undefined;replaceError?:()=>Error|undefined;replaceFails?:()=>boolean;resizeUnknown?:boolean;resizeError?:BackendError;acceptanceEnabled?:boolean;transportFor?:(api:PreviewStreamApi)=>PreviewStreamTransport}={}){
  const calls:string[]=[];let nextId=0;let attached=false;
  const creates:GpuPreviewCreateInput[]=[];
  const resizes:{expectedStreamRevision:string;size:GpuPreviewStreamState['size']}[]=[];
  const closes:{id:string;expectedStreamRevision:string}[]=[];
  const streams=new Map<string,GpuPreviewStreamState>();
  const listeners=new Set<(event:DesktopPreviewEvent)=>void>();
  const playbackStates:GpuPlaybackState[]=[];
  const state=(id:string,source:GpuPreviewStreamState['source'],generation='1',alphaMode:GpuPreviewStreamState['alphaMode']='opaque',api:PreviewStreamApi='vulkan'):GpuPreviewStreamState=>({streamId:id,streamRevision:generation,inputGeneration:generation,registrationState:'ready',source,size:{width:1280,height:720},alphaMode,textureAlphaMode:'premultiplied',api,transport:options.transportFor?.(api)??(api==='cpu'?'shm':'dma-buf'),producerEpoch:generation,poolGeneration:'1',slotCount:3,allocationBytes:4096,lastAppliedControlSeq:0});
  const client={gpuPreview:{
    create:async(input:GpuPreviewCreateInput)=>{const src=input.source!;calls.push(`create:${src.sourceId}`);creates.push(input);options.onCreate?.();await options.createGate;const err=options.createError?.();if(err)throw err;const next={...state(`s${++nextId}`,src,'1',input.alphaMode,input.api),size:input.size};streams.set(next.streamId,next);return next;},
    replaceInput:async(id:string,input:{source:GpuPreviewStreamState['source']})=>{
      calls.push(`replace:${id}`);
      options.onReplace?.();
      await options.replaceGate;
      const err=options.replaceError?.();
      if(err)throw err;
      if(options.replaceFails?.())throw new Error('replace failed');
      const prev=streams.get(id)!;
      const generation=String(Number(prev.inputGeneration)+1);
      const next={...state(id,input.source,generation,prev.alphaMode,prev.api),size:prev.size,...(options.hot&&{producerEpoch:prev.producerEpoch})};
      streams.set(id,next);
      return next;
    },
    resize:async(id:string,input:typeof resizes[number])=>{
      calls.push(`resize:${id}`);resizes.push(input);await options.resizeGate;
      if(options.resizeError)throw options.resizeError;
      const prev=streams.get(id)!;
      const generation=String(Number(prev.inputGeneration)+1);
      const next={...prev,streamRevision:String(Number(prev.streamRevision)+1),inputGeneration:generation,producerEpoch:generation,size:input.size};
      streams.set(id,next);
      if(options.resizeUnknown)throw new OutcomeUnknownError('resize-1',new Error('dropped response'));
      return next;
    },
    list:async()=>{calls.push('list');return {streams:[...streams.values()],protocolVersion:'1'};},
    close:async(id:string,expectedStreamRevision:string)=>{calls.push(`close:${id}`);closes.push({id,expectedStreamRevision});streams.delete(id);},
  }} as unknown as MakoClient;
  const bridge={
    acceptanceEnabled:async()=>options.acceptanceEnabled??false,consumerId:async()=>'a'.repeat(32),
    attachPreview:async(id:string,generation:string)=>{calls.push(`attach:${id}:${generation}`);attached=true;},
    detachPreview:async()=>{calls.push('detach');attached=false;},
    setPlaybackState:async(state:GpuPlaybackState)=>{if(!attached)throw new Error('not attached');const now=performance.now();if(!Number.isFinite(state.samplePerformanceMs)||state.samplePerformanceMs<0||state.samplePerformanceMs>now+5||now-state.samplePerformanceMs>30000)throw new Error('Invalid audio clock sample');calls.push('playback');samples.push(state.samplePerformanceMs);const controlSeq=playbackStates.push(state);await options.onPlayback?.(controlSeq);return {controlSeq};},
    onPreviewState:(listener:(event:DesktopPreviewEvent)=>void)=>{listeners.add(listener);return()=>listeners.delete(listener);},
  } as unknown as DesktopPreviewBridge;
  const make=(id='p1',api:PreviewStreamApi='vulkan')=>new GpuPreviewController(client,id,{width:1280,height:720},bridge,undefined,api);
  const show=(controller:GpuPreviewController,rev='1',targetFps=24)=>controller.show(revision(rev),{mode:'paused',mediaTimeUs:0,rate:1,targetFps,timelineResetId:'reset',samplePerformanceMs:performance.now()});
  const samples:number[]=[];
  return {calls,creates,resizes,closes,streams,make,show,samples,playbackStates,emit:(event:DesktopPreviewEvent)=>listeners.forEach(listener=>listener(event))};
}
it.each(['shm', 'dma-buf'] as const)('attaches immediately when the %s canvas is already committed',async transport=>{
  const canvas={tagName:'CANVAS',isConnected:true,dataset:{previewTransport:transport,previewApi:'vulkan'}};
  vi.stubGlobal('document',{getElementById:(id:string)=>id==='mako-gpu-preview'?canvas:null});
  const raf=vi.fn((run: FrameRequestCallback)=>run(performance.now()));
  vi.stubGlobal('requestAnimationFrame',raf);
  const f=fixture({transportFor:()=>transport});const controller=f.make();
  try{
    f.show(controller);
    await flushDesktopPreviewOperations();
    expect(raf).not.toHaveBeenCalled();
    expect(f.calls).toEqual(['create:p1','attach:s1:1','playback']);
    controller.setEnabled(false);
    await flushDesktopPreviewOperations();
    canvas.dataset.previewTransport=transport==='shm'?'dma-buf':'shm';
    controller.setEnabled(true);
    await flushDesktopPreviewOperations();
    expect(raf).toHaveBeenCalledOnce();
    expect(f.calls.slice(-3)).toEqual(['create:p1','attach:s2:1','playback']);
  }finally{controller.dispose();await flushDesktopPreviewOperations();}
});

it.each(['hide','suspend','dispose'] as const)('等待画布期间 %s 不依赖隐藏窗口的下一帧', async action => {
  const started = deferred();
  let draw: FrameRequestCallback | undefined;
  let mounted = false;
  const canvas = { tagName:'CANVAS', isConnected:true, dataset:{ previewTransport:'dma-buf', previewApi:'vulkan' } };
  vi.stubGlobal('document', { getElementById:() => mounted ? canvas : null });
  vi.stubGlobal('requestAnimationFrame',(callback: FrameRequestCallback) => { draw=callback; started.resolve(); return 17; });
  const cancel = vi.fn();
  vi.stubGlobal('cancelAnimationFrame',cancel);
  const f=fixture();
  const controller=f.make();
  try {
    f.show(controller);
    await started.promise;
    const closing = action === 'suspend' ? suspendProjectPreviewForClose('p1') : undefined;
    if (action === 'dispose') controller.dispose();
    if (action === 'hide') controller.setEnabled(false);
    expect(cancel).toHaveBeenCalledWith(17);
    const resume = await closing;
    await flushDesktopPreviewOperations();
    expect(f.calls).toEqual(['create:p1','close:s1']);
    if (resume) {
      mounted = true;
      resume();
      await flushDesktopPreviewOperations();
      expect(f.calls.slice(-3)).toEqual(['create:p1','attach:s2:1','playback']);
    }
  } finally {
    controller.dispose();
    draw?.(performance.now());
    await flushDesktopPreviewOperations();
  }
});

it('captures media updates during create before attaching and sending the first playback',async()=>{
  const f=fixture({onCreate:()=>{controller.refreshInput();controller.refreshInput();}});
  const controller=f.make();
  try{
    controller.refreshInput();
    f.show(controller);
    await flushDesktopPreviewOperations();
    expect(f.calls).toEqual(['create:p1','replace:s1','attach:s1:2','playback']);
  }finally{controller.dispose();await flushDesktopPreviewOperations();}
});

it.each(['null', 'warning'] as const)('limits playback UI notifications with %s wire diagnostics without delaying seeks or warning changes',async kind=>{
  let now = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  const f=fixture(); const controller=f.make();
  const playing: GpuPlaybackState = {
    mode:'playing', mediaTimeUs:0, rate:1, targetFps:60, timelineResetId:'playing', samplePerformanceMs:now,
  };
  const warning = (message: string) => ({ total:1, warningCount:1, errorCount:0, truncated:false,
    items:[{ severity:'warning', code:'BackgroundMediaUnavailable', message }] });
  const draw = (timeUs: number, diagnostics: ReturnType<typeof warning> | null, reset='playing') => {
    // 两种传输都经过 Worker JSON。无诊断时是 null，有诊断时每帧得到新对象。
    f.emit(JSON.parse(JSON.stringify({ type:'drawn',streamId:'s1',producerEpoch:'1',inputGeneration:'1',
      timelineResetId:reset,timeUs,diagnostics })));
  };
  try{
    controller.show(revision('1'),playing);
    await flushDesktopPreviewOperations();
    const publish=vi.fn();
    controller.state$.subscribe(publish);
    for(let i=0;i<60;i++){
      now=i*1000/60;
      draw(Math.round(now*1000),kind==='warning'?warning('背景资源不可用'):null);
    }
    expect(publish).toHaveBeenCalledTimes(12);
    draw(990_000,warning('诊断变化'));
    expect(publish).toHaveBeenCalledTimes(13);
    expect(controller.state$.get().diagnostics?.items[0]?.message).toBe('诊断变化');
    draw(991_000,null);
    expect(controller.state$.get().diagnostics).toBeUndefined();
    expect(publish).toHaveBeenCalledTimes(14);
    controller.show(revision('1'),{...playing,timelineResetId:'jump',mediaTimeUs:3_000_000});
    await flushDesktopPreviewOperations();
    draw(992_000,warning('过期诊断'));
    expect(publish).toHaveBeenCalledTimes(14);
    draw(3_000_000,null,'jump');
    expect(controller.state$.get().frameTimeUs).toBe(3_000_000);
    controller.show(revision('1'),{...playing,mode:'paused',timelineResetId:'jump',mediaTimeUs:3_000_100});
    await flushDesktopPreviewOperations();
    draw(3_000_100,null,'jump');
    expect(controller.state$.get().frameTimeUs).toBe(3_000_100);
  }finally{controller.dispose();await flushDesktopPreviewOperations();}
});

it.each(['create','replace'] as const)('converges to a revision received during a conflicting %s',async(operation)=>{
  const gate=deferred();let fail=true;
  const conflict=()=>fail?(fail=false,new BackendError(409,{code:'revisionConflict',field:operation==='create'?'expectedProjectRevision':'expectedRevision',message:'stale source',protocolVersion:'1'})):undefined;
  const f=fixture(operation==='create'?{createGate:gate.promise,createError:conflict}:{replaceGate:gate.promise,replaceError:conflict});
  const controller=f.make();
  try{
    f.show(controller,'1');
    if(operation==='replace'){
      await flushDesktopPreviewOperations();
      f.show(controller,'2');
    }
    await vi.waitFor(()=>expect(f.calls).toContain(operation==='create'?'create:p1':'replace:s1'));
    f.show(controller,'3');
    gate.resolve();
    await flushDesktopPreviewOperations();
    expect([...f.streams.values()]).toHaveLength(1);
    expect([...f.streams.values()][0]?.source.sourceRevision).toBe('3');
    expect(f.calls).toContain('playback');
    expect(controller.state$.get().status).not.toBe('error');
  }finally{gate.resolve();controller.dispose();await flushDesktopPreviewOperations();}
});
it('waits for a newer revision after a source conflict without retrying stale input',async()=>{
  let fail=true;
  const f=fixture({createError:()=>fail?(fail=false,new BackendError(409,{code:'revisionConflict',field:'expectedRevision',message:'stale source',protocolVersion:'1'})):undefined});
  const controller=f.make();
  try{
    f.show(controller,'1');await flushDesktopPreviewOperations();
    expect(f.creates).toHaveLength(1);
    expect(controller.state$.get().status).toBe('rendering');
    f.show(controller,'1');await flushDesktopPreviewOperations();
    expect(f.creates).toHaveLength(1);
    f.show(controller,'2');await flushDesktopPreviewOperations();
    expect(f.creates).toHaveLength(2);
    expect(f.calls).toContain('playback');
  }finally{controller.dispose();await flushDesktopPreviewOperations();}
});
it('requests opaque composition preview and retains mode across revision replacement and resize',async()=>{
  const f=fixture({acceptanceEnabled:true});const controller=f.make();f.show(controller);
  try{
    await vi.waitFor(()=>expect(f.calls).toContain('playback'));
    expect(f.creates).toHaveLength(1);
    expect(f.creates[0]).toMatchObject({alphaMode:'opaque',api:'vulkan'});
    expect(f.streams.get('s1')?.alphaMode).toBe('opaque');
    f.show(controller,'2');
    await vi.waitFor(()=>expect(f.calls.filter(x=>x==='playback')).toHaveLength(2));
    expect(f.streams.get('s1')).toMatchObject({source:{sourceRevision:'2'},alphaMode:'opaque',inputGeneration:'2'});
    const resized=await window.makoGpuPreviewAcceptance!.resize(2560,1440);
    expect(resized).toMatchObject({alphaMode:'opaque',size:{width:2560,height:1440},inputGeneration:'3'});
    expect(f.creates).toHaveLength(1);
    expect(f.calls).toContain('attach:s1:3');
  }finally{
    controller.dispose();await vi.waitFor(()=>expect(f.calls).toContain('close:s1'));
  }
});
it.each(['vulkan','cpu'] as const)('resizes the same %s stream and resumes playback at the selected fps',async(api)=>{
  const f=fixture({transportFor:()=> 'shm'});const controller=f.make('p1',api);f.show(controller);
  try{
    await flushDesktopPreviewOperations();
    const size={width:2560,height:1440};
    controller.setSize(size);
    f.show(controller,'1',30);
    await flushDesktopPreviewOperations();
    expect(f.resizes).toEqual([{expectedStreamRevision:'1',size}]);
    expect(f.calls).toEqual(['create:p1','attach:s1:1','playback','detach','resize:s1','attach:s1:2','playback']);
    expect(f.playbackStates.map(state=>state.targetFps)).toEqual([24,30]);
    expect(f.streams.get('s1')).toMatchObject({size,api,transport:'shm',inputGeneration:'2'});
    f.emit({type:'drawn',streamId:'s1',producerEpoch:'1',inputGeneration:'1',timelineResetId:'reset',timeUs:500});
    expect(controller.state$.get().status).toBe('rendering');
    f.emit({type:'drawn',streamId:'s1',producerEpoch:'2',inputGeneration:'2',timelineResetId:'reset',timeUs:600});
    expect(controller.state$.get()).toMatchObject({status:'ready',frameTimeUs:600,frameTimelineResetId:'reset'});
    controller.setSize({...size});
    await flushDesktopPreviewOperations();
    expect(f.resizes).toHaveLength(1);
    expect(f.playbackStates).toHaveLength(2);
  }finally{
    controller.dispose();await flushDesktopPreviewOperations();
  }
});
it('coalesces edits during a successful replacement without attaching the obsolete response',async()=>{
  const gate=deferred();const f=fixture({replaceGate:gate.promise});const controller=f.make();
  try{
    f.show(controller,'1');
    await flushDesktopPreviewOperations();
    f.show(controller,'2');
    await vi.waitFor(()=>expect(f.calls).toContain('replace:s1'));
    for(let i=3;i<=100;i++)f.show(controller,String(i));
    gate.resolve();
    await flushDesktopPreviewOperations();
    expect(f.streams.get('s1')?.source.sourceRevision).toBe('100');
    expect(f.calls).toEqual(['create:p1','attach:s1:1','playback','replace:s1','detach','replace:s1','attach:s1:3','playback']);
  }finally{
    gate.resolve();controller.dispose();await flushDesktopPreviewOperations();
  }
});
it.each(['shm', 'dma-buf'] as const)('换源 HTTP 在途时通过 %s 定位和播放，仅保留一个在途和最新待发送控制', async transport => {
  const started=deferred(), response=deferred(), sending=deferred(), ack=deferred(), delivered=deferred();
  const f=fixture({
    hot:true, transportFor:()=>transport, onReplace:started.resolve, replaceGate:response.promise,
    onPlayback:seq=>{
      if(seq===2){sending.resolve();return ack.promise;}
      if(seq===3)delivered.resolve();
    },
  });
  const controller=f.make();
  try{
    f.show(controller);await flushDesktopPreviewOperations();
    f.show(controller,'2');
    await started.promise;
    const seek=(time:number,mode:GpuPlaybackState['mode']='paused')=>controller.show(revision('2'),{
      ...f.playbackStates[0]!,mode,timelineResetId:'seek-'+time,mediaTimeUs:time,
    });
    seek(100);seek(200,'playing');
    await sending.promise;
    expect(f.playbackStates[1]).toMatchObject({mode:'playing',mediaTimeUs:200});
    for(let i=201;i<=500;i++) seek(i);
    expect(f.playbackStates).toHaveLength(2);
    ack.resolve();await delivered.promise;
    expect(f.playbackStates.map(state=>state.mediaTimeUs)).toEqual([0,200,500]);
    expect(f.calls).not.toContain('detach');
    // HTTP 尚未确认时，旧输入上的定位可以显示，但仍然标注旧修订。
    const drawn={type:'drawn',streamId:'s1',producerEpoch:'1',timeUs:500,timelineResetId:'seek-500',controlSeq:3};
    f.emit({...drawn,inputGeneration:'1'});
    f.emit({...drawn,inputGeneration:'2'});
    expect(controller.state$.get()).toMatchObject({frameTimeUs:500,frameRevision:'1'});
    response.resolve();await flushDesktopPreviewOperations();
    expect(controller.state$.get()).toMatchObject({frameTimeUs:500,frameRevision:'2'});
    f.emit({...drawn,inputGeneration:'1',timeUs:501});
    expect(controller.state$.get().frameTimeUs).toBe(500);
    expect(f.calls).toEqual(['create:p1','attach:s1:1','playback','replace:s1','playback','playback']);
  }finally{
    response.resolve();ack.resolve();controller.dispose();await flushDesktopPreviewOperations();
  }
});

it.each(['paused', 'playing'] as const)('换源和 %s 定位在同一次通知到达时，无需等待下次采样即可定位', async mode => {
  const response = deferred(), started = deferred();
  const f = fixture({ hot: true, onReplace: started.resolve, replaceGate: response.promise });
  const controller = f.make();
  try {
    const initial = { mode, mediaTimeUs: 0, rate: 1, targetFps: 24, timelineResetId: 'first', samplePerformanceMs: performance.now() };
    controller.show(revision('1'), initial);
    await flushDesktopPreviewOperations();
    controller.show(revision('2'), { ...initial, mediaTimeUs: 125_000, timelineResetId: 'seek' });
    await started.promise;
    await vi.waitFor(() => expect(f.playbackStates[1]).toMatchObject({ mediaTimeUs: 125_000, timelineResetId: 'seek' }));
    expect(f.streams.get('s1')?.inputGeneration).toBe('1');
    response.resolve();
    await flushDesktopPreviewOperations();
    expect(f.playbackStates).toHaveLength(2);
    expect(f.streams.get('s1')?.inputGeneration).toBe('2');
  } finally {
    response.resolve();
    controller.dispose();
    await flushDesktopPreviewOperations();
  }
});

it.each(['reopen','hide','dispose'] as const)('在途控制结束前不跨越 %s 交接，换池后重发最新目标',async action=>{
  const started=deferred(),response=deferred(),sending=deferred(),ack=deferred();
  const f=fixture({
    onReplace:started.resolve,replaceGate:response.promise,
    onPlayback:seq=>{if(seq===2){sending.resolve();return ack.promise;}},
  });
  const controller=f.make();
  try{
    f.show(controller);await flushDesktopPreviewOperations();
    f.show(controller,'2');await started.promise;
    const seek=(time:number)=>controller.show(revision('2'),{...f.playbackStates[0]!,mediaTimeUs:time,timelineResetId:String(time)});
    seek(123);await sending.promise;
    if(action==='hide')controller.setEnabled(false);
    if(action==='dispose')controller.dispose();
    seek(456);
    response.resolve();
    await vi.waitFor(()=>expect(f.streams.get('s1')?.inputGeneration).toBe('2'));
    expect(f.calls).not.toContain('detach');
    ack.resolve();await flushDesktopPreviewOperations();
    if(action==='reopen'){
      expect(f.calls.slice(-3)).toEqual(['detach','attach:s1:2','playback']);
      expect(f.playbackStates.map(state=>state.mediaTimeUs)).toEqual([0,123,456]);
    }else{
      expect(f.calls.slice(-2)).toEqual(['detach','close:s1']);
      expect(f.playbackStates).toHaveLength(2);
    }
  }finally{
    response.resolve();ack.resolve();controller.dispose();await flushDesktopPreviewOperations();
  }
});

it('换源期间 IPC 失败先等 HTTP 确认，随后对有效的池重试最新播放目标',async()=>{
  const started=deferred(),response=deferred(),failed=deferred();
  const f=fixture({
    hot:true,onReplace:started.resolve,replaceGate:response.promise,
    onPlayback:seq=>{if(seq===2){failed.resolve();throw new Error('old pool stopped');}},
  });
  const controller=f.make();
  try{
    f.show(controller);await flushDesktopPreviewOperations();
    f.show(controller,'2');await started.promise;
    controller.show(revision('2'),{...f.playbackStates[0]!,mediaTimeUs:111});
    await failed.promise;
    controller.show(revision('2'),{...f.playbackStates[0]!,mediaTimeUs:222});
    response.resolve();await flushDesktopPreviewOperations();
    expect(f.playbackStates.map(state=>state.mediaTimeUs)).toEqual([0,111,222]);
    expect(controller.state$.get().status).not.toBe('error');
  }finally{
    response.resolve();controller.dispose();await flushDesktopPreviewOperations();
  }
});

it('coalesces rapid size changes and only attaches the latest generation',async()=>{
  const gate=deferred();const f=fixture({resizeGate:gate.promise});const controller=f.make();f.show(controller);
  try{
    await flushDesktopPreviewOperations();
    const high={width:2560,height:1440}, low={width:1280,height:720};
    controller.setSize(high);
    f.show(controller,'1',30);
    await vi.waitFor(()=>expect(f.calls).toContain('resize:s1'));
    controller.setSize(low);
    controller.setSize(high);
    controller.setSize(low);
    f.show(controller,'1',24);
    gate.resolve();
    await flushDesktopPreviewOperations();
    expect(f.resizes).toEqual([{expectedStreamRevision:'1',size:high},{expectedStreamRevision:'2',size:low}]);
    expect(f.calls).toEqual(['create:p1','attach:s1:1','playback','detach','resize:s1','resize:s1','attach:s1:3','playback']);
    expect(f.playbackStates.map(state=>state.targetFps)).toEqual([24,24]);
  }finally{
    gate.resolve();controller.dispose();await flushDesktopPreviewOperations();
  }
});
it.each([false,true])('disposes during resize without reattaching (unknown outcome: %s)',async(resizeUnknown)=>{
  const gate=deferred();const f=fixture({resizeGate:gate.promise,resizeUnknown});const old=f.make();f.show(old);
  let next:GpuPreviewController|undefined;
  try{
    await flushDesktopPreviewOperations();
    old.setSize({width:2560,height:1440});
    await vi.waitFor(()=>expect(f.calls).toContain('resize:s1'));
    old.dispose();next=f.make('p2');f.show(next);
    gate.resolve();
    await flushDesktopPreviewOperations();
    expect(f.closes).toEqual([{id:'s1',expectedStreamRevision:'2'}]);
    expect(f.calls).toEqual(['create:p1','attach:s1:1','playback','detach','resize:s1',...(resizeUnknown?['list']:[]),'close:s1','create:p2','attach:s2:1','playback']);
  }finally{
    gate.resolve();if(next)next.dispose();else old.dispose();await flushDesktopPreviewOperations();
  }
});
it('reconciles an unknown resize before recovering at the latest desired size',async()=>{
  const gate=deferred();const f=fixture({resizeGate:gate.promise,resizeUnknown:true});const controller=f.make();f.show(controller);
  try{
    await flushDesktopPreviewOperations();
    controller.setSize({width:2560,height:1440});
    await vi.waitFor(()=>expect(f.calls).toContain('resize:s1'));
    const latest={width:1920,height:1080};
    controller.setSize(latest);
    f.show(controller,'1',30);
    gate.resolve();
    await flushDesktopPreviewOperations();
    expect(f.resizes).toHaveLength(1);
    expect(f.closes).toEqual([{id:'s1',expectedStreamRevision:'2'}]);
    expect(f.calls).toEqual(['create:p1','attach:s1:1','playback','detach','resize:s1','list','close:s1','create:p1','attach:s2:1','playback']);
    expect(f.creates.at(-1)?.size).toEqual(latest);
    expect(f.playbackStates.at(-1)?.targetFps).toBe(30);
  }finally{
    gate.resolve();controller.dispose();await flushDesktopPreviewOperations();
  }
});
it('does not retry or close a stream explicitly quarantined during resize',async()=>{
  const resizeError=new BackendError(503,{code:'previewUnavailable',message:'quarantined',failureCode:'GpuStreamOpenQuarantined',protocolVersion:'1'});
  const f=fixture({resizeError});const controller=f.make();f.show(controller);
  try{
    await flushDesktopPreviewOperations();
    controller.setSize({width:2560,height:1440});
    await flushDesktopPreviewOperations();
    expect(controller.state$.get().error).toContain('GpuStreamOpenQuarantined');
    expect(controller.state$.get().retryable).toBe(false);
    controller.retry();
  }finally{
    controller.dispose();await flushDesktopPreviewOperations();
  }
  expect(f.calls).toEqual(['create:p1','attach:s1:1','playback','detach','resize:s1']);
});
it('unmount during create closes its eventual unclaimed stream before the next panel creates',async()=>{
  const gate=deferred();const f=fixture({createGate:gate.promise});const old=f.make();f.show(old);
  await vi.waitFor(()=>expect(f.calls).toEqual(['create:p1']));
  old.dispose();const next=f.make('p2');f.show(next);gate.resolve();
  await vi.waitFor(()=>expect(f.calls).toContain('playback'));
  expect(f.calls).toEqual(['create:p1','close:s1','create:p2','attach:s2:1','playback']);
  next.dispose();await vi.waitFor(()=>expect(f.calls).toContain('close:s2'));
});
it('unmount during replace closes the new generation without attaching it',async()=>{
  const gate=deferred();const f=fixture({replaceGate:gate.promise});const controller=f.make();f.show(controller);
  await vi.waitFor(()=>expect(f.calls).toContain('playback'));f.show(controller,'2');
  await vi.waitFor(()=>expect(f.calls).toContain('replace:s1'));controller.dispose();gate.resolve();
  await vi.waitFor(()=>expect(f.calls).toContain('close:s1'));
  expect(f.calls).toEqual(['create:p1','attach:s1:1','playback','replace:s1','detach','close:s1']);
});
it.each(['shm', 'dma-buf'] as const)('keeps the %s attachment and its paused target across an in-place input swap',async(transport)=>{
  const calls:string[]=[];let attached=false;
  const listeners=new Set<(event:DesktopPreviewEvent)=>void>();
  let rev=1;let gen=1;
  const makeState=(sourceRev:string,inputGen:string,streamRev:string):GpuPreviewStreamState=>({
    streamId:'s-hot',streamRevision:streamRev,inputGeneration:inputGen,registrationState:'ready',
    source:{kind:'project',sourceId:'p1',sourceRevision:sourceRev},size:{width:1280,height:720},
    alphaMode:'opaque',textureAlphaMode:'premultiplied',api:'vulkan',transport,
    producerEpoch:'42',poolGeneration:'1',slotCount:3,allocationBytes:4096,lastAppliedControlSeq:1,
  });
  let current=makeState('1','1','1');
  const client={gpuPreview:{
    create:async()=>{calls.push('create');return current;},
    replaceInput:async(_id:string,input:{source:GpuPreviewStreamState['source']})=>{
      calls.push(`hot-replace:${input.source.sourceRevision}`);
      rev++;gen++;
      // 模拟在 HTTP 响应到达前 Worker 已通过热更新通道推来新代次首帧 drawn
      listeners.forEach(l=>l({type:'drawn',streamId:'s-hot',producerEpoch:'42',inputGeneration:String(gen),timelineResetId:'reset',timeUs:777}));
      current=makeState(input.source.sourceRevision,String(gen),String(rev));
      return current;
    },
    close:async()=>{calls.push('close');},
  }} as unknown as MakoClient;
  const bridge={
    acceptanceEnabled:async()=>false,consumerId:async()=>'a'.repeat(32),
    attachPreview:async(id:string,g:string)=>{calls.push(`attach:${id}:${g}`);attached=true;},
    detachPreview:async()=>{calls.push('detach');attached=false;},
    setPlaybackState:async()=>{if(!attached)throw new Error('not attached');calls.push('playback');return {controlSeq:1};},
    onPreviewState:(listener:(event:DesktopPreviewEvent)=>void)=>{listeners.add(listener);return()=>listeners.delete(listener);},
  } as unknown as DesktopPreviewBridge;
  const controller=new GpuPreviewController(client,'p1',{width:1280,height:720},bridge,undefined,'vulkan');
  try{
    controller.show(revision('1'),{mode:'paused',mediaTimeUs:0,rate:1,targetFps:60,timelineResetId:'reset',samplePerformanceMs:performance.now()});
    await flushDesktopPreviewOperations();
    controller.show(revision('2'),{mode:'paused',mediaTimeUs:0,rate:1,targetFps:60,timelineResetId:'reset',samplePerformanceMs:performance.now()});
    await flushDesktopPreviewOperations();
    expect(calls).toEqual(['create','attach:s-hot:1','playback','hot-replace:2']);
    expect(controller.state$.get()).toMatchObject({status:'ready',frameRevision:'2',frameTimeUs:777,frameTimelineResetId:'reset'});

    const paused: GpuPlaybackState = { mode:'paused', mediaTimeUs:0, rate:1, targetFps:60, timelineResetId:'reset', samplePerformanceMs:performance.now() };
    const play = { ...paused, mode:'playing' as const };
    const updates = [
      { ...paused, mediaTimeUs:200_000 },
      { ...paused, mediaTimeUs:200_000, timelineResetId:'reset2' },
      { ...paused, mediaTimeUs:200_000, timelineResetId:'reset2', targetFps:30 },
      { ...paused, mediaTimeUs:200_000, timelineResetId:'reset2', targetFps:30, rate:1.5 },
      play, play,
    ];
    for (const [i, update] of updates.entries()) {
      controller.show(revision(String(i + 3)), update);
      await flushDesktopPreviewOperations();
      expect(calls.slice(-2)).toEqual(['hot-replace:' + (i + 3), 'playback']);
    }
    controller.show(revision('9'),paused);
    await flushDesktopPreviewOperations();
    controller.refreshInput();
    await flushDesktopPreviewOperations();
    expect(calls.slice(-3)).toEqual(['hot-replace:9','playback','hot-replace:9']);
  }finally{
    controller.dispose();await flushDesktopPreviewOperations();
  }
});
it.each(['failed-first', 'drawn-first'] as const)('换源回执前收到新一代失败时，以失败为准并保留诊断 (%s)', async order => {
  const started = deferred(), gate = deferred();
  const f = fixture({ hot:true, onReplace:started.resolve, replaceGate:gate.promise });
  const controller = f.make();
  try {
    f.show(controller);
    await flushDesktopPreviewOperations();
    const identity = { streamId:'s1', producerEpoch:'1', inputGeneration:'2', timelineResetId:'reset' };
    const diagnostics = { total:1, errorCount:1, warningCount:0, truncated:false, items:[] };
    const fail = () => f.emit({ ...identity, type:'failed', code:'newInputFailure', diagnostics });
    const draw = () => f.emit({ ...identity, type:'drawn', timeUs:0 });
    f.emit({ ...identity, type:'drawn', timeUs:0, inputGeneration:'1' });
    f.show(controller,'2');
    await started.promise;
    if (order === 'failed-first') { fail(); draw(); } else { draw(); fail(); }
    expect(controller.state$.get()).toMatchObject({ status:'ready', frameRevision:'1' });
    gate.resolve();
    await flushDesktopPreviewOperations();
    expect(controller.state$.get()).toMatchObject({ status:'error', frameRevision:'1', error:'newInputFailure', diagnostics });
    expect(f.playbackStates).toHaveLength(1);
    controller.retry();
    await flushDesktopPreviewOperations();
    expect(f.calls).toContain('attach:s2:1');
    expect(controller.state$.get().error).toBeUndefined();
  } finally {
    gate.resolve(); controller.dispose(); await flushDesktopPreviewOperations();
  }
});

it('换源时拒绝非本次请求的事件，使用 HTTP 确认的输入代次', async () => {
  const started = deferred(), gate = deferred();
  const f = fixture({ hot:true, onReplace:started.resolve, replaceGate:gate.promise });
  const controller = f.make();
  try {
    f.show(controller);
    await flushDesktopPreviewOperations();
    const identity = { streamId:'s1', producerEpoch:'1', inputGeneration:'2', timelineResetId:'reset' };
    f.emit({ ...identity, type:'failed', code:'beforeRequest' });
    f.show(controller,'2');
    await started.promise;
    f.emit({ ...identity, type:'drawn', timeUs:0 });
    for (const wrong of [{ streamId:'other' }, { producerEpoch:'2' }, { inputGeneration:'3' }]) {
      f.emit({ ...identity, ...wrong, type:'failed', code:'wrongIdentity' });
      f.emit({ ...identity, ...wrong, type:'drawn', timeUs:123 });
    }
    gate.resolve();
    await flushDesktopPreviewOperations();
    expect(controller.state$.get()).toMatchObject({ status:'ready', frameRevision:'2', frameTimeUs:0 });
    f.show(controller,'3');
    await flushDesktopPreviewOperations();
    expect(controller.state$.get()).toMatchObject({ status:'ready', frameRevision:'2', frameTimeUs:0 });
  } finally {
    gate.resolve(); controller.dispose(); await flushDesktopPreviewOperations();
  }
});

it('旧的换源请求失败时，仍切到排队中的最新工程修订', async () => {
  const started = deferred(), gate = deferred();
  const f = fixture({ hot:true, onReplace:started.resolve, replaceGate:gate.promise });
  const controller = f.make();
  try {
    f.show(controller);
    await flushDesktopPreviewOperations();
    f.show(controller,'2');
    await started.promise;
    f.emit({ type:'failed', streamId:'s1', producerEpoch:'1', inputGeneration:'2', code:'newInputFailure' });
    f.show(controller,'3');
    gate.resolve();
    await flushDesktopPreviewOperations();
    expect(f.creates.at(-1)?.source?.sourceRevision).toBe('3');
    expect(f.calls).toContain('attach:s2:1');
    expect(controller.state$.get().error).toBeUndefined();
  } finally {
    gate.resolve(); controller.dispose(); await flushDesktopPreviewOperations();
  }
});

const expiredHotFrame: DesktopPreviewEvent = {
  type:'paused-frame-dropped', streamId:'s1', producerEpoch:'1', inputGeneration:'2',
  timelineResetId:'reset', controlSeq:1, timeUs:0,
};
it.each(['missing','drawn','seek','disabled','failed','dispose'] as const)('暂停换源缺帧时仅补发一次，目标改变或终止后取消 (%s)',async scenario=>{
  vi.useFakeTimers();
  const f=fixture({hot:true});
  const controller=f.make();
  try{
    f.show(controller);await flushDesktopPreviewOperations();
    const current={...expiredHotFrame,type:'drawn'};
    f.emit({...current,inputGeneration:'1'});
    f.show(controller,'2');await flushDesktopPreviewOperations();
    vi.advanceTimersByTime(1999);await flushDesktopPreviewOperations();
    expect(f.playbackStates).toHaveLength(1);
    if(scenario==='drawn')f.emit(current);
    if(scenario==='seek')controller.show(revision('2'),{...f.playbackStates[0]!,mediaTimeUs:100,timelineResetId:'seek'});
    if(scenario==='disabled')controller.setEnabled(false);
    if(scenario==='failed')f.emit({...current,type:'failed',code:'failed'});
    if(scenario==='dispose')controller.dispose();
    await flushDesktopPreviewOperations();
    vi.advanceTimersByTime(1);await flushDesktopPreviewOperations();
    if(scenario==='missing'){
      expect(controller.state$.get()).toMatchObject({status:'rendering',frameRevision:'1',retryable:true});
      expect(f.playbackStates).toHaveLength(2);
      f.emit(expiredHotFrame);
      vi.advanceTimersByTime(30000);await flushDesktopPreviewOperations();
      f.emit({...current,controlSeq:2});
      expect(controller.state$.get().retryable).toBeUndefined();
      expect(controller.state$.get()).toMatchObject({status:'ready',frameRevision:'2'});
    }
    expect(f.playbackStates.map(state=>state.mediaTimeUs)).toEqual(scenario==='missing'?[0,0]:scenario==='seek'?[0,100]:[0]);
  }finally{
    controller.dispose();await flushDesktopPreviewOperations();vi.useRealTimers();
  }
});

it.each(['before', 'after'] as const)('仅为等待换源超时的暂停帧补发一次控制 (%s HTTP)', async order => {
  const started = deferred(), gate = deferred();
  const f = fixture({ hot:true, onReplace:started.resolve, replaceGate:gate.promise });
  const controller = f.make();
  try {
    f.show(controller);
    await flushDesktopPreviewOperations();
    f.show(controller,'2');
    await started.promise;
    if (order === 'before') f.emit(expiredHotFrame);
    gate.resolve();
    await flushDesktopPreviewOperations();
    if (order === 'after') {
      expect(f.playbackStates).toHaveLength(1);
      f.emit(expiredHotFrame);
    }
    await flushDesktopPreviewOperations();
    expect(f.playbackStates).toHaveLength(2);
    expect(f.playbackStates[1]).toMatchObject({ mode:'paused', mediaTimeUs:0, timelineResetId:'reset' });
    f.emit(expiredHotFrame);
    f.emit({ ...expiredHotFrame, controlSeq:2 });
    await flushDesktopPreviewOperations();
    expect(f.playbackStates).toHaveLength(2);
    f.emit({ ...expiredHotFrame, type:'drawn', controlSeq:2 });
    expect(controller.state$.get()).toMatchObject({ status:'ready', frameRevision:'2' });
  } finally {
    gate.resolve(); controller.dispose(); await flushDesktopPreviewOperations();
  }
});

it('只补发与复用控制完全匹配的丢帧，正常绘制和新控制取消补发', async () => {
  const f = fixture({ hot:true });
  const controller = f.make();
  try {
    f.show(controller);
    await flushDesktopPreviewOperations();
    f.show(controller,'2');
    await flushDesktopPreviewOperations();
    for (const wrong of [{ streamId:'other' }, { producerEpoch:'2' }, { inputGeneration:'1' },
      { timelineResetId:'other' }, { timeUs:1 }, { controlSeq:2 }]) f.emit({ ...expiredHotFrame, ...wrong });
    await flushDesktopPreviewOperations();
    expect(f.playbackStates).toHaveLength(1);
    f.emit(expiredHotFrame);
    f.emit({ ...expiredHotFrame, type:'drawn' });
    await flushDesktopPreviewOperations();
    f.emit(expiredHotFrame);
    await flushDesktopPreviewOperations();
    expect(f.playbackStates).toHaveLength(1);
    f.show(controller,'3');
    await flushDesktopPreviewOperations();
    f.emit({ ...expiredHotFrame, inputGeneration:'3' });
    controller.show(revision('3'), { ...f.playbackStates[0]!, timelineResetId:'other', mediaTimeUs:7_200_450_003 });
    await flushDesktopPreviewOperations();
    expect(f.playbackStates.map(state => state.mediaTimeUs)).toEqual([0, 7_200_450_003]);
  } finally {
    controller.dispose(); await flushDesktopPreviewOperations();
  }
});

it.each(['detach','dispose','resize','replace'] as const)('暂停补发不越过 %s', async end => {
  const f = fixture({ hot:true });
  const controller = f.make();
  try {
    f.show(controller);
    await flushDesktopPreviewOperations();
    f.show(controller,'2');
    await flushDesktopPreviewOperations();
    f.emit(expiredHotFrame);
    if (end === 'dispose') controller.dispose();
    if (end === 'detach') controller.setEnabled(false);
    if (end === 'resize') controller.setSize({ width:960, height:540 });
    if (end === 'replace') f.show(controller,'3');
    await flushDesktopPreviewOperations();
    f.emit(expiredHotFrame);
    await flushDesktopPreviewOperations();
    expect(f.playbackStates).toHaveLength(end === 'resize' ? 2 : 1);
  } finally {
    controller.dispose(); await flushDesktopPreviewOperations();
  }
});

it('retry after a stopped replacement fails closes the old stream and creates a fresh consumer generation',async()=>{
  let fail=true;const f=fixture({replaceFails:()=>fail});const controller=f.make();f.show(controller);
  await vi.waitFor(()=>expect(f.calls).toContain('playback'));f.show(controller,'2');
  await vi.waitFor(()=>expect(controller.state$.get().status).toBe('error'));fail=false;controller.retry();
  await vi.waitFor(()=>expect(f.calls.filter(x=>x==='playback')).toHaveLength(2));
  expect(f.calls).toContain('close:s1');expect(f.calls).toContain('attach:s2:1');
  expect(f.creates.map(input=>input.alphaMode)).toEqual(['opaque','opaque']);
  controller.dispose();await vi.waitFor(()=>expect(f.calls).toContain('close:s2'));
});
it('a retired stream failure cannot block a new controller or a new input generation',async()=>{
  const f=fixture();const old=f.make();f.show(old);await vi.waitFor(()=>expect(f.calls).toContain('playback'));
  old.dispose();const next=f.make('p2');f.show(next);
  f.emit({type:'failed',streamId:'s1',producerEpoch:'1',inputGeneration:'1',code:'retiredFailure'});
  await vi.waitFor(()=>expect(f.calls).toContain('attach:s2:1'));
  expect(next.state$.get().status).not.toBe('error');
  f.emit({type:'failed',streamId:'s2',producerEpoch:'1',inputGeneration:'9',code:'retiredGeneration'});
  expect(next.state$.get().status).not.toBe('error');
  f.emit({type:'failed',streamId:'s2',producerEpoch:'1',inputGeneration:'1',code:'currentFailure'});
  expect(next.state$.get()).toMatchObject({status:'error',error:'currentFailure'});
  next.dispose();await vi.waitFor(()=>expect(f.calls).toContain('close:s2'));
});
it('visibility enable followed by fresh audio sampling sends the new paused sample',async()=>{
  const f=fixture();const controller=f.make();f.show(controller);
  await vi.waitFor(()=>expect(f.samples).toHaveLength(1));
  controller.setEnabled(false);await vi.waitFor(()=>expect(f.calls).toContain('close:s1'));
  controller.setEnabled(true);
  const fresh=performance.now()+1;
  controller.show(revision('1'),{mode:'paused',mediaTimeUs:123456,rate:1,targetFps:24,timelineResetId:'reset',samplePerformanceMs:fresh});
  await vi.waitFor(()=>expect(f.samples).toHaveLength(2));
  expect(f.samples.at(-1)).toBe(fresh);
  expect(f.creates.map(input=>input.alphaMode)).toEqual(['opaque','opaque']);
  controller.dispose();await vi.waitFor(()=>expect(f.calls).toContain('close:s2'));
});
it('refreshes stale paused playback clock sample after a 31s create without error',async()=>{
  let currentNow=1_000;
  vi.spyOn(performance,'now').mockImplementation(()=>currentNow);
  const f=fixture({onCreate:()=>{currentNow+=31_000;}});
  const controller=f.make();
  controller.show(revision('1'),{mode:'paused',mediaTimeUs:420_000,rate:1,targetFps:24,timelineResetId:'reset',samplePerformanceMs:currentNow});
  await vi.waitFor(()=>expect(f.playbackStates).toHaveLength(1));
  expect(f.playbackStates[0]).toMatchObject({mode:'paused',mediaTimeUs:420_000,samplePerformanceMs:32_000});
  expect(controller.state$.get().status).not.toBe('error');
  controller.dispose();await vi.waitFor(()=>expect(f.calls).toContain('close:s1'));
});
it('extrapolates playing mediaTimeUs and refreshes samplePerformanceMs after 31s create and replaceInput',async()=>{
  let currentNow=5_000;
  vi.spyOn(performance,'now').mockImplementation(()=>currentNow);
  const f=fixture({onCreate:()=>{currentNow+=31_000;},onReplace:()=>{currentNow+=31_000;}});
  const controller=f.make();
  controller.show(revision('1'),{mode:'playing',mediaTimeUs:1_000_000,rate:1.5,targetFps:24,timelineResetId:'reset',samplePerformanceMs:currentNow});
  await vi.waitFor(()=>expect(f.playbackStates).toHaveLength(1));
  const afterCreate=f.playbackStates[0]!;
  expect(afterCreate.samplePerformanceMs).toBe(36_000);
  expect(afterCreate.mediaTimeUs).toBe(1_000_000+Math.round(31_000*1000*1.5));
  expect(Number.isSafeInteger(afterCreate.mediaTimeUs)&&afterCreate.mediaTimeUs>=0).toBe(true);
  controller.show(revision('2'),{mode:'playing',mediaTimeUs:2_000_000,rate:1.25,targetFps:24,timelineResetId:'reset',samplePerformanceMs:currentNow});
  await vi.waitFor(()=>expect(f.playbackStates).toHaveLength(2));
  const afterReplace=f.playbackStates[1]!;
  expect(afterReplace.samplePerformanceMs).toBe(67_000);
  expect(afterReplace.mediaTimeUs).toBe(2_000_000+Math.round(31_000*1000*1.25));
  expect(Number.isSafeInteger(afterReplace.mediaTimeUs)&&afterReplace.mediaTimeUs>=0).toBe(true);
  expect(controller.state$.get().status).not.toBe('error');
  controller.dispose();await vi.waitFor(()=>expect(f.calls).toContain('close:s1'));
});
it('creates cpu stream with shm transport and surfaces explicit PreviewTransportUnsupported without fallback',async()=>{
  const f=fixture();const cpuController=f.make('p1','cpu');f.show(cpuController);
  await vi.waitFor(()=>expect(f.calls).toContain('playback'));
  expect(f.creates[0]).toMatchObject({api:'cpu'});
  expect(cpuController.state$.get()).toMatchObject({api:'cpu',transport:'shm'});
  f.emit({type:'drawn',streamId:'s1',producerEpoch:'1',inputGeneration:'1',timelineResetId:'reset',timeUs:500});
  expect(cpuController.state$.get()).toMatchObject({status:'ready',api:'cpu',transport:'shm',frameTimeUs:500});
  cpuController.dispose();await vi.waitFor(()=>expect(f.calls).toContain('close:s1'));

  const blocked=fixture({createError:()=>new BackendError(422,{code:'commandNotSupported',message:'显式 DMA-BUF 不支持 CPU',field:'api',failureCode:'PreviewTransportUnsupported',protocolVersion:'1'})});
  const blockedController=blocked.make('p1','cpu');blocked.show(blockedController);
  await vi.waitFor(()=>expect(blockedController.state$.get().status).toBe('error'));
  expect(blockedController.state$.get().error).toContain('PreviewTransportUnsupported');
  blockedController.dispose();
});

it('reconciles authoritative orphan streams on OutcomeUnknownError and 409/404 close conflicts',async()=>{
  const calls:string[]=[];
  const baseSource={kind:'project' as const,sourceId:'p1',sourceRevision:revision('1')};
  let serverStream:GpuPreviewStreamState|undefined;
  let createCalls=0;
  let replaceCalls=0;
  let nextRev=1;
  let attached=false;
  const client={gpuPreview:{
    list:async()=>{calls.push('list');return {streams:serverStream?[serverStream]:[],protocolVersion:'1'};},
    read:async(id:string)=>{calls.push(`read:${id}`);if(!serverStream)throw new BackendError(404,{code:'sessionNotFound',message:'missing',protocolVersion:'1'});return serverStream;},
    create:async(input:GpuPreviewCreateInput)=>{
      createCalls++;calls.push(`create:${createCalls}`);
      serverStream={streamId:`s${createCalls}`,streamRevision:'1',inputGeneration:'1',registrationState:'ready',source:input.source!,size:input.size,alphaMode:input.alphaMode,textureAlphaMode:'premultiplied',api:input.api,transport:'shm',producerEpoch:'1',poolGeneration:'1',slotCount:3,allocationBytes:4096,lastAppliedControlSeq:0};
      if(createCalls===1)throw new OutcomeUnknownError('preview-1',new Error('dropped'));
      return serverStream;
    },
    replaceInput:async(id:string,input:{expectedStreamRevision:string;source:GpuPreviewStreamState['source']})=>{
      replaceCalls++;calls.push(`replace:${id}`);
      // Simulate backend committing revision 2 before returning 500 -> OutcomeUnknownError.
      serverStream={...serverStream!,streamRevision:String(++nextRev),inputGeneration:'2',source:input.source};
      throw new OutcomeUnknownError('preview-2',new Error('timeout'));
    },
    resize:async()=>{throw new Error('unused');},
    close:async(id:string,expectedStreamRevision:string)=>{
      calls.push(`close:${id}:${expectedStreamRevision}`);
      if(!serverStream||serverStream.streamId!==id)throw new BackendError(404,{code:'sessionNotFound',message:'gone',protocolVersion:'1'});
      if(serverStream.streamRevision!==expectedStreamRevision)throw new BackendError(409,{code:'revisionConflict',message:'conflict',protocolVersion:'1'});
      serverStream=undefined;
      return {streamId:id,streamRevision:expectedStreamRevision,inputGeneration:'1',registrationState:'closed',source:baseSource,size:{width:1280,height:720},alphaMode:'opaque',textureAlphaMode:'premultiplied',api:'cpu',transport:'shm',producerEpoch:'1',poolGeneration:'1',slotCount:3,allocationBytes:4096,lastAppliedControlSeq:0};
    },
  }} as unknown as MakoClient;
  const bridge={
    acceptanceEnabled:async()=>false,consumerId:async()=>'a'.repeat(32),
    attachPreview:async(id:string,gen:string)=>{calls.push(`attach:${id}:${gen}`);attached=true;},
    detachPreview:async()=>{calls.push('detach');attached=false;},
    setPlaybackState:async()=>{if(!attached)throw new Error('not attached');calls.push('playback');return {controlSeq:1};},
    onPreviewState:()=>()=>{},
  } as unknown as DesktopPreviewBridge;
  const controller=new GpuPreviewController(client,'p1',{width:1280,height:720},bridge,undefined,'cpu');
  controller.show(revision('1'),{mode:'playing',mediaTimeUs:0,rate:1,targetFps:24,timelineResetId:'r1',samplePerformanceMs:performance.now()});
  await vi.waitFor(()=>expect(calls).toContain('attach:s2:1'));
  expect(calls).toEqual(['create:1','list','close:s1:1','create:2','attach:s2:1','playback']);

  // OutcomeUnknownError during playback replaceInput also reconciles & recovers cleanly.
  controller.show(revision('2'),{mode:'playing',mediaTimeUs:500_000,rate:1,targetFps:24,timelineResetId:'r1',samplePerformanceMs:performance.now()});
  await vi.waitFor(()=>expect(calls).toContain('attach:s3:1'));
  expect(replaceCalls).toBe(1);
  expect(controller.state$.get().status).not.toBe('error');

  // Suspends cleanly before project close and flushes desktop close.
  const resume=await suspendProjectPreviewForClose('p1');
  expect(calls.at(-1)).toBe('close:s3:1');
  expect(serverStream).toBeUndefined();
  resume();
  controller.dispose();
  await vi.waitFor(()=>expect(serverStream).toBeUndefined());
});

it('stops cleanly without looping when authority reports a quarantined stream',async()=>{
  const calls:string[]=[];
  const baseSource={kind:'project' as const,sourceId:'p1',sourceRevision:revision('1')};
  const quarantinedStream:GpuPreviewStreamState={
    streamId:'sq',streamRevision:'1',inputGeneration:'1',registrationState:'failed',source:baseSource,size:{width:1280,height:720},
    alphaMode:'opaque',textureAlphaMode:'premultiplied',api:'cpu',transport:'shm',producerEpoch:'1',poolGeneration:'1',slotCount:3,allocationBytes:4096,lastAppliedControlSeq:null,
    failureCode:'GpuConsumerCompletionUnknown',quarantined:true,
  };
  const client={gpuPreview:{
    list:async()=>{calls.push('list');return {streams:[quarantinedStream],protocolVersion:'1'};},
    read:async()=>{calls.push('read');return quarantinedStream;},
    create:async()=>{calls.push('create');throw new BackendError(429,{code:'sessionQuotaExceeded',message:'GPU 流配额已用完。',protocolVersion:'1'});},
    replaceInput:async()=>{throw new Error('unused');},
    resize:async()=>{throw new Error('unused');},
    close:async()=>{calls.push('close');throw new Error('must not close quarantined stream');},
  }} as unknown as MakoClient;
  const bridge={
    acceptanceEnabled:async()=>false,consumerId:async()=>'a'.repeat(32),
    attachPreview:async()=>{},detachPreview:async()=>{},
    setPlaybackState:async()=>({controlSeq:1}),onPreviewState:()=>()=>{},
  } as unknown as DesktopPreviewBridge;
  const controller=new GpuPreviewController(client,'p1',{width:1280,height:720},bridge,undefined,'cpu');
  controller.show(revision('1'),{mode:'paused',mediaTimeUs:0,rate:1,targetFps:24,timelineResetId:'r1',samplePerformanceMs:performance.now()});
  await vi.waitFor(()=>expect(controller.state$.get().status).toBe('error'));
  expect(controller.state$.get().error).toContain('GpuConsumerCompletionUnknown');
  controller.retry();
  await Promise.resolve();
  expect(calls).toEqual(['create','list']);
  controller.show(revision('2'),{mode:'paused',mediaTimeUs:0,rate:1,targetFps:24,timelineResetId:'r1',samplePerformanceMs:performance.now()});
  await flushDesktopPreviewOperations();
  expect(calls).toEqual(['create','list']);
  controller.dispose();
});

it('auto-recovers from a recoverable runtime failure when project revision changes and formats known codes',async()=>{
  const f=fixture();const controller=f.make('p1','cpu');f.show(controller,'1');
  try{
    await flushDesktopPreviewOperations();
    f.emit({type:'failed',streamId:'s1',producerEpoch:'1',inputGeneration:'1',code:'ImageEffectPartialFusion'});
    expect(controller.state$.get().status).toBe('error');
    expect(controller.state$.get().error).toContain('效果叠加范围冲突');
    expect(controller.state$.get().error).toContain('ImageEffectPartialFusion');

    // Same revision stays blocked to avoid crash loops.
    f.show(controller,'1');
    await flushDesktopPreviewOperations();
    expect(f.creates).toHaveLength(1);

    // Editing the project to a new revision reconciles the failed stream and recovers automatically.
    f.show(controller,'2');
    await flushDesktopPreviewOperations();
    expect(f.calls).toContain('list');
    expect(f.calls).toContain('close:s1');
    expect(f.creates).toHaveLength(2);
    expect(f.calls).toContain('attach:s2:1');
    expect(controller.state$.get().status).not.toBe('error');
  }finally{
    controller.dispose();await flushDesktopPreviewOperations();
  }
});

it('连续流失败只显示本次诊断，迟到的显示回执和状态不能覆盖，重试清除过期错误', async () => {
  const f = fixture();
  const controller = f.make();
  try {
    f.show(controller);
    await flushDesktopPreviewOperations();
    const identity = { streamId: 's1', producerEpoch: '1', inputGeneration: '1', timelineResetId: 'reset' };
    const code = 'GraphOutputBudgetExceeded';
    const diagnostics = { total: 1, errorCount: 1, warningCount: 0, truncated: false,
      items: [{ code, severity: 'Error', stage: 'Evaluate', sourceId: 'fx:1', message: '写入 256 + 1 / 256' }] };
    f.emit({ ...identity, type: 'failed', code, diagnostics });
    f.emit({ ...identity, type: 'state', diagnostics: { total: 0, errorCount: 0, warningCount: 0, truncated: false, items: [] } });
    f.emit({ ...identity, type: 'drawn', timeUs: 0 });
    expect(controller.state$.get()).toMatchObject({ status: 'error', error: code, diagnostics });
    controller.retry();
    await flushDesktopPreviewOperations();
    expect(controller.state$.get().diagnostics).toBeUndefined();
    expect(controller.state$.get().error).toBeUndefined();
  } finally {
    controller.dispose();
    await flushDesktopPreviewOperations();
  }
});

const unavailable = (failureCode: string) =>
  new BackendError(503, { code: 'previewUnavailable', failureCode, message: '换源失败', protocolVersion: '1' });

it.each(['WorkerPackageProtocolInvalid', 'GpuStreamChangeTimeout'])('换源 IPC 先失败，HTTP %s 后核实排空并按最新定位只重建一次', async failureCode => {
  const started = deferred(), gate = deferred();
  let creates = 0;
  const f = fixture({ hot: true, onReplace: started.resolve, replaceGate: gate.promise,
    replaceError: () => unavailable(failureCode),
    createError: () => ++creates > 1 && failureCode === 'GpuStreamChangeTimeout' ? unavailable(failureCode) : undefined });
  const controller = f.make();
  try {
    f.show(controller);
    await flushDesktopPreviewOperations();
    f.show(controller, '2');
    await started.promise;
    f.emit({ type: 'failed', streamId: 's1', inputGeneration: '1', producerEpoch: '1', code: failureCode });
    controller.show(revision('2'), { ...f.playbackStates[0]!, mediaTimeUs: 120_000, timelineResetId: 'new' });
    gate.resolve();
    await flushDesktopPreviewOperations();
    expect(f.calls.slice(3, 8)).toEqual(['replace:s1', 'list', 'detach', 'close:s1', 'create:p1']);
    expect(f.creates).toHaveLength(2);
    expect(f.creates[1]?.source?.sourceRevision).toBe('2');
    if (failureCode === 'GpuStreamChangeTimeout') {
      expect(controller.state$.get().status).toBe('error');
      expect(controller.state$.get().error).toContain(failureCode);
      expect(f.calls).toHaveLength(8);
    } else {
      expect(f.calls.slice(8)).toEqual(['attach:s2:1', 'playback']);
      expect(f.playbackStates.at(-1)?.mediaTimeUs).toBe(120_000);
      expect(controller.state$.get().error).toBeUndefined();
    }
  } finally {
    gate.resolve();
    controller.dispose();
    await flushDesktopPreviewOperations();
  }
});

it.each(['切换前', '切换中'])('全局停用先于换源 HTTP 503，%s收到不同代次通知仍阻止排空和跨页重建', async phase => {
  const started = deferred(), gate = deferred();
  const f = fixture({ hot:true, onReplace:started.resolve, replaceGate:gate.promise,
    replaceError:() => unavailable('WorkerPackageProtocolInvalid') });
  const controller = f.make();
  const disabled = { type:'failed', streamId:'s1', producerEpoch:'1', inputGeneration:'2',
    code:'GPU 预览已停用，请重启应用。', failureCode:'gpuDrainTimeout', previewDisabled:true };
  try {
    f.show(controller);
    await flushDesktopPreviewOperations();
    f.show(controller,'2');
    await started.promise;
    if (phase === '切换中') controller.dispose();
    f.emit(disabled);
    f.emit({ type:'failed', streamId:'s1', producerEpoch:'1', inputGeneration:'1', code:'late' });
    gate.resolve();
    await flushDesktopPreviewOperations();
    if (phase === '切换前') {
      controller.retry();
      f.show(controller,'3');
      await flushDesktopPreviewOperations();
      expect(controller.state$.get()).toMatchObject({ status:'error', error:disabled.code, retryable:false });
      controller.dispose();
      await flushDesktopPreviewOperations();
    }
    const next = f.make('p2');
    try {
      f.show(next);
      await flushDesktopPreviewOperations();
      expect(next.state$.get()).toMatchObject({ status:'error', error:disabled.code, retryable:false });
    } finally {
      next.dispose();
      await flushDesktopPreviewOperations();
    }
    expect(f.calls).toEqual(['create:p1', 'attach:s1:1', 'playback', 'replace:s1']);
  } finally {
    gate.resolve();
    await flushDesktopPreviewOperations();
  }
});

it.each(['确认排空', '查询到隔离', '重建失败'])('暂停换源补发后仍缺帧，手动重试只允许核实后重建一次 (%s)', async phase => {
  vi.useFakeTimers();
  let creates = 0;
  const f = fixture({ hot:true, createError:() => ++creates > 1 && phase === '重建失败' ? unavailable('GpuStreamOpenTimeout') : undefined });
  const controller = f.make();
  try {
    f.show(controller);
    await flushDesktopPreviewOperations();
    f.show(controller, '2');
    await flushDesktopPreviewOperations();
    await vi.advanceTimersByTimeAsync(20_000);
    await flushDesktopPreviewOperations();
    expect(controller.state$.get()).toMatchObject({ status:'rendering', retryable:true });
    if (phase === '查询到隔离') {
      f.streams.get('s1')!.quarantined = true;
      f.streams.get('s1')!.failureCode = 'WorkerPackageProtocolInvalid';
    }
    controller.retry();
    await flushDesktopPreviewOperations();
    const view = controller.state$.get();
    if (phase === '查询到隔离') {
      expect(view).toMatchObject({ status:'error', retryable:false });
      expect(f.creates).toHaveLength(1);
      expect(f.closes).toHaveLength(0);
    } else {
      expect(view.retryable).toBeUndefined();
      expect(view.status).toBe(phase === '重建失败' ? 'error' : 'rendering');
      expect(f.creates).toHaveLength(2);
      expect(f.closes).toEqual([{ id:'s1', expectedStreamRevision:'2' }]);
    }
  } finally {
    controller.dispose();
    await flushDesktopPreviewOperations();
    vi.useRealTimers();
  }
});
