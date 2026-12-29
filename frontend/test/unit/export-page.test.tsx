// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ObservableValue, type MakoClient } from '../../src/client';
import { renderDevice } from '../../src/editor/connection';
import { defaultAudioMatrix } from '../../src/editor/export/audio-matrix-model';
import { ExportPage } from '../../src/editor/export/ExportPage';
import { ExportStore, type ExportState, type JobTrack } from '../../src/editor/export/export-store';
import * as readiness from '../../src/editor/model/export-readiness';
import type { EditorSession, EditorState } from '../../src/editor/session/editor-session';
import { EXPORT_FORMATS, micros, revision, type AudioExportPlan, type AudioMatrixTrack, type IsoDateTime } from '../../src/protocol';

function track(sourceRevision: string, running = false): JobTrack {
  const result: JobTrack = {
    kind: 'export', cancelling: false, settled: !running,
    job: {
      jobId: 'job-1', kind: 'export', state: running ? 'running' : 'succeeded',
      expiresAtUtc: '2026-12-27T06:00:00Z' as IsoDateTime, canCancel: running, cancellationRequested: false,
      input: {
        sourceKind: 'project', sourceId: 'test', sourceRevision: revision(sourceRevision), sourceProfile: 'project',
        sourceSha256: 'a'.repeat(64), framesPerOutput: 30, canvasWidth: 1920, canvasHeight: 1080,
        frameRateNumerator: 30, frameRateDenominator: 1,
      },
      exportInput: { format: 'opaqueMp4', includeAudio: true, quality: 'standard' },
    }
  };
  if (!running) {
    result.exportReport = {
      format: 'opaqueMp4', audioIncluded: true, expectedFrames: 30, decodedFrames: 30, framesWritten: 30,
      droppedFrames: 0, failedFrames: 0, width: 1920, height: 1080, frameRateNumerator: 30, frameRateDenominator: 1,
      derivedVideoDurationUs: micros(1000000), actualVideoDurationUs: micros(1000000), audioDurationUs: micros(1000000),
      videoCodec: 'h264', audioCodec: 'aac', pixelFormat: 'yuv420p', hasAlpha: false, mediaSize: 2048,
      sha256: 'b'.repeat(64), warnings: [], diagnostics: [], isVerified: true, actualAudioDurationUs: micros(1000000),
      strictlyVerified: true, requestedQuality: 'standard', actualQuality: 'standard',
    };
  }
  return result;
}

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  renderDevice.state$.set({ preference: 'default', checking: false });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function mount({ untimed = false, audio = true, lyrics = true, matrixAvailable = true, state = {} }: {
  untimed?: boolean;
  audio?: boolean;
  lyrics?: boolean;
  matrixAvailable?: boolean;
  state?: Partial<ExportState>;
} = {}) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const state$ = new ObservableValue({
    summary: { projectRevision: '3', name: '测试工程', audioAssetId: audio ? 'audio' : null },
    settings: { canvasWidth: 1920, canvasHeight: 1080, frameRateNumerator: 30, frameRateDenominator: 1, outputDurationUs: '1000000',
      motionBlur: { enabled: false, shutterAngle: 180, sampleCount: 8, samplePattern: 'Uniform' } },
    branchId: 'main',
    branches: [{ id: 'main', role: 'primary', timingMode: 'independent', name: '主歌词' }],
    linesByBranch: {
      main: [{ id: 'l1', text: '星', startUs: 0, endUs: 1000000,
        tokens: [{ id: 't1', text: '星', ...(untimed ? {} : { startUs: 0, endUs: 1000000 }) }] }],
    },
  } as unknown as EditorState);
  const command = vi.fn();
  const session = {
    command,
    get latestRevision() { return state$.get().summary.projectRevision; },
    supportsCommand: (type: string) => type === 'composition.useAudioDuration',
    projectSessionId: 'test',
    state$,
    get state() { return state$.get(); },
    supports: (feature: string) => lyrics && feature === 'project-sessions.lyrics-export-plans',
  } as unknown as EditorSession;
  const client = {
    exportCapabilities: async () => ({ enabled: true, formats: ['opaqueMp4', 'transparentProRes4444'], audioMatrixAvailable: matrixAvailable, rubberBandAvailable: true }),
    validationCapabilities: async () => ({ enabled: true, maxFramesPerOutput: 300 }),
  } as unknown as MakoClient;
  const store = new ExportStore(client, session);
  store.state$.update((value) => ({ ...value, ...state }));
  const start = vi.spyOn(store, 'startExport').mockResolvedValue(undefined);
  const onFix = vi.fn();
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  cleanups.push(() => { act(() => root.unmount()); container.remove(); store.dispose(); });
  await act(async () => { root.render(<ExportPage session={session} store={store} onFix={onFix} />); });
  const button = (name: string) => [...container.querySelectorAll('button')].find((el) => el.textContent === name);
  return { container, store, start, button, onFix, state$, command };
}

describe('导出页', () => {
  it('用途切换优先轻量透明 WebM，记住已选格式并按能力调整音轨、编码器和质量控件', async () => {
    const { store, container, button, start } = await mount();
    act(() => store.state$.update(s => ({
      ...s, capabilities: {
        ...s.capabilities!, formats: [...EXPORT_FORMATS],
        formatCapabilities: [{
          format: 'transparentWebmVp9', extension: '.webm', contentType: 'video/webm', hasAlpha: true,
          videoEncoders: ['software'], supportsAudio: false, supportsQuality: true,
          requiresEvenDimensions: false, minWidth: 1, minHeight: 1,
        }],
      },
    })));
    const choose = (label: string) => act(() => button(label)!.click());
    const settings = () => container.querySelector('[aria-label="视频用途"]')!;
    expect(settings().textContent).toContain('编码器');
    choose('透明叠加');
    expect(store.state.format).toBe('transparentWebmVp9');
    expect(settings().textContent?.match(/VP9 透明通道/g)).toHaveLength(1);
    expect(settings().textContent).not.toContain('编码器');
    expect(container.querySelector('.export-quality')).toBeTruthy();
    expect(button('配置多音轨与调性')).toBeUndefined();
    expect(container.querySelector('.export-sum')?.textContent).toContain('WebM 透明（VP9） · 无音轨');
    await act(async () => { button('开始导出')!.click(); });
    expect(start).toHaveBeenCalledWith(false);
    act(() => store.setFormat('transparentMovAnimation'));
    expect(container.querySelector('.export-quality')).toBeNull();
    expect(button('配置多音轨与调性')).toBeTruthy();
    choose('播放或上传');
    expect(store.state.format).toBe('opaqueMp4');
    choose('透明叠加');
    expect(store.state.format).toBe('transparentMovAnimation');
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('选择透明叠加时跳过部署未启用的预设', async () => {
    const { store, button } = await mount();
    act(() => button('透明叠加')!.click());
    expect(store.state.format).toBe('transparentProRes4444');
  });

  it('专业参数默认关闭，按编码器、音轨和质量范围联动，已登记的任务参数独立显示', async () => {
    const { store, container, button } = await mount();
    const toggle = () => [...container.querySelectorAll<HTMLElement>('.switch-btn')].find(el => el.textContent === '专业参数');
    expect(toggle()).toBeUndefined();
    act(() => store.state$.update(s => ({
      ...s, capabilities: { ...s.capabilities!, formatCapabilities: [{
        format: 'opaqueMp4', extension: '.mp4', contentType: 'video/mp4', hasAlpha: false,
        videoEncoders: ['auto', 'software', 'vaapi'], supportsAudio: true, supportsQuality: true,
        requiresEvenDimensions: true, minWidth: 2, minHeight: 2,
      }] },
    })));
    const panel = () => container.querySelector('.export-encoding');
    const edit = (index: number, value: string) => act(() => {
      const input = panel()!.querySelectorAll<HTMLInputElement>('.tf input')[index]!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(panel()).toBeNull();
    act(() => toggle()!.click());
    edit(0, '0');
    expect(button('开始导出')!.disabled).toBe(true);
    expect(panel()?.textContent).toContain('1–51');
    act(() => button('目标码率')!.click());
    expect(store.state.encodingDraft?.videoValue).toBe('');
    expect(button('开始导出')!.disabled).toBe(false);
    edit(0, '5000');
    edit(1, '321');
    expect(button('开始导出')!.disabled).toBe(true);
    act(() => store.setIncludeAudio(false));
    expect(panel()?.textContent).not.toContain('音频码率');
    expect(button('开始导出')!.disabled).toBe(false);
    act(() => store.setEncodingDraft({ ...store.state.encodingDraft!, speedPreset: 'slow' }));
    expect(panel()?.textContent).toContain('自动模式将使用软件编码器');
    expect(container.textContent).toContain('自动（软件编码）');
    act(() => store.setVideoEncoder('vaapi'));
    expect(panel()?.textContent).not.toContain('编码速度');
    expect(store.state.encodingDraft?.speedPreset).toBe('default');
    act(() => button('透明叠加')!.click());
    expect(toggle()).toBeUndefined();
    expect(store.state.encodingDraft).toBeUndefined();
    const job = track('3');
    job.job.exportInput!.encodingOptions = { qualityValue: 12, speedPreset: 'slow' };
    act(() => store.state$.update(s => ({ ...s, exportJob: job })));
    expect(container.textContent).toContain('任务专业参数 · 质量值 12 · 编码速度 慢');
  });

  it('工程快门随修订更新，单次覆盖不写工程，已有任务使用自己的参数', async () => {
    const current = track('3');
    current.job.exportInput!.motionBlur = { enabled: true, shutterAngle: 45, sampleCount: 7, samplePattern: 'Uniform' };
    const { container, command, store, state$, start } = await mount({ state: { exportJob: current } });
    const group = () => container.querySelector('[aria-label="导出运动模糊"]')!;
    const select = async (label: string) =>
      act(async () => [...group().querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === label)!.click());
    expect(group().closest('section')!.querySelector('.grp-hint')!.textContent).toBe('关闭');
    const motionBlur = { enabled: true, shutterAngle: 135, sampleCount: 3, samplePattern: 'Uniform' as const };
    act(() => state$.update(s => ({ ...s, settings: { ...s.settings!, motionBlur } })));
    expect(group().closest('section')!.textContent).toContain('135° · 3 次采样');
    await select('关闭');
    expect(store.state.motionBlurOverride).toEqual({ ...motionBlur, enabled: false });
    await select('自定义');
    expect(store.state.motionBlurOverride).toEqual(motionBlur);
    expect(container.querySelector('[aria-label="导出任务"]')!.textContent).toContain('任务运动模糊 · 45° · 7 次采样');
    await select('继承工程');
    expect(store.state.motionBlurOverride).toBeUndefined();
    expect(command).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
  });

  it('无效的自定义快门会阻止导出，修正或切换预设后解除', async () => {
    const { container, button, store } = await mount();
    const choose = async (group: string, label: string) => act(async () =>
      [...container.querySelectorAll<HTMLButtonElement>(`[aria-label="${group}"] button`)].find(b => b.textContent === label)!.click());
    const set = async (index: number, text: string) => {
      const field = container.querySelectorAll<HTMLInputElement>('[aria-label="运动模糊"] .g2 input')[index]!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, text);
        field.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await act(async () => { field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    };
    await choose('导出运动模糊', '自定义');
    await choose('采样质量', '自定义');
    await set(0, '365');
    await set(1, '0');
    expect(button('开始导出')!.disabled).toBe(true);
    await choose('采样质量', '低');
    expect(button('开始导出')!.disabled).toBe(true);
    await set(0, '120.5');
    expect(button('开始导出')!.disabled).toBe(false);
    expect(store.state.motionBlurOverride).toEqual({ enabled: true, shutterAngle: 120.5, sampleCount: 4, samplePattern: 'Uniform' });
    await set(0, '-1');
    await choose('导出运动模糊', '继承工程');
    expect(button('开始导出')!.disabled).toBe(false);
    expect(store.state.motionBlurOverride).toBeUndefined();
  });

  it('估算后可按当前修订重回核对，不触发验证或导出，后续修订不显示旧入口', async () => {
    const { button, state$, start, onFix, container } = await mount();
    const r = revision('3');
    act(() => state$.update(s => ({ ...s, estimates: { revision: r,
      targets: [{ branchId: 'main', lineId: 'l1', tokenId: 't1' }] } })));
    expect(container.textContent).toContain('本次按字数估算了 1 处');
    act(() => button('逐个核对估算')!.click());
    expect(onFix).toHaveBeenCalledExactlyOnceWith({ kind: 'estimates', revision: r });
    expect(start).not.toHaveBeenCalled();
    act(() => state$.update(s => ({ ...s, summary: { ...s.summary, projectRevision: revision('4') } })));
    expect(button('逐个核对估算')).toBeUndefined();
  });
  it('按上次主动定位的位置继续，设置时长不丢进度，新清单从第一项开始', async () => {
    const { button, state$, store } = await mount();
    const targets = ['t1', 't2'].map(tokenId => ({ branchId: 'main', lineId: 'l1', tokenId }));
    const change = (n: number, list = targets) => act(() => {
      const r = revision(String(n));
      state$.update(s => ({ ...s, summary: { ...s.summary, projectRevision: r }, estimates: { revision: r, targets: list } }));
    });
    change(3);
    act(() => store.visitEstimate(0));
    change(4);
    expect(button('下一处估算 · 2/2')).toBeDefined();
    act(() => store.visitEstimate(1));
    expect(button('从头核对估算')).toBeDefined();
    change(5, [...targets]);
    expect(button('逐个核对估算')).toBeDefined();
  });

  it('已知音频时长可以直接确认，也能去设置自定义；修订或音频改变后旧按钮不能写入', async () => {
    const { button, state$, command, start, onFix } = await mount();
    const setDuration = (us: number, readOnly: boolean) => act(() => {
      const { outputDurationUs, ...settings } = state$.get().settings!;
      state$.update(s => ({ ...s, settings: { ...settings, audioDurationUs: micros(us) },
        summary: { ...s.summary, isReadOnly: readOnly } }));
    });
    const use = '采用音频时长 0:16.000';
    expect(button(use)).toBeUndefined();
    setDuration(16_000_000, false);
    await act(async () => { button(use)!.click(); });
    expect(command).toHaveBeenCalledWith({ type: 'composition.useAudioDuration' }, { guard: expect.any(Function) });
    const guard = command.mock.calls[0]![1].guard;
    expect(guard('3')).toBe(true);
    expect(guard('4')).toBe(false);
    setDuration(0, false);
    expect(guard('3')).toBe(false);
    expect(button('采用音频时长 0:00.000')).toBeUndefined();
    setDuration(16_000_000, true);
    expect(button(use)).toBeUndefined();
    setDuration(16_000_000, false);
    act(() => button('去设置')!.click());
    expect(onFix).toHaveBeenCalledWith({ kind: 'settings', group: 'duration' });
    expect(command).toHaveBeenCalledOnce();
    expect(start).not.toHaveBeenCalled();
  });
  it('待机时优先展示用途、含音轨、保存方式和折叠的检查，用户明确提交后才导出', async () => {
    const { container, start, button } = await mount();
    expect(container.querySelector('.export-stage')).toBeNull();
    expect(container.querySelector('[aria-label="格式"]')?.textContent).toContain('播放或上传');
    expect(container.querySelector('.export-sum')?.textContent).toContain('MP4（H.264） · 含音轨');
    expect(container.querySelector('.export-sum')?.textContent).toContain('导出不会保存工程修改');
    expect(container.querySelector('details[open]')).toBeNull();
    expect(container.querySelector('details [data-check="duration"][data-level="ok"]')).toBeTruthy();
    expect(container.querySelector('[aria-label="正式验证"]')).toBeTruthy();
    expect(button('配置多音轨与调性')).toBeTruthy();
    expect(button('导出歌词文件')).toBeTruthy();
    expect(start).not.toHaveBeenCalled();
    await act(async () => { button('开始导出')!.click(); });
    expect(start).toHaveBeenCalledWith(true);
  });

  it('阻断项不折叠，可直接定位歌词字，并保留独立的歌词导出入口', async () => {
    const { container, button, onFix, start } = await mount({ untimed: true });
    const check = container.querySelector('[data-level="block"][data-check="timing"]');
    expect(check?.closest('details')).toBeNull();
    expect(button('开始导出')?.disabled).toBe(true);
    expect(button('导出歌词文件')?.disabled).toBe(false);
    await act(async () => { check!.querySelector('button')!.click(); });
    expect(onFix).toHaveBeenCalledWith({ kind: 'lyrics', branchId: 'main', lineId: 'l1', tokenId: 't1' });
    expect(start).not.toHaveBeenCalled();
  });

  it('工程没有音频时自动输出纯画面，并尊重后端的歌词导出能力', async () => {
    const { button, container, start } = await mount({ audio: false, lyrics: false, state: { format: 'transparentProRes4444' } });
    expect(button('导出歌词文件')).toBeUndefined();
    expect(button('配置多音轨与调性')).toBeUndefined();
    expect(container.querySelector('.export-sum')?.textContent).toContain('MOV 透明（ProRes 4444） · 无音轨');
    await act(async () => { button('开始导出')!.click(); });
    expect(start).toHaveBeenCalledWith(false);
  });

  it('运行时将取消和进度放在设置前，显示性能和抽帧，不提供重复提交', async () => {
    const { button, container, store } = await mount();
    const cancel = vi.spyOn(store, 'cancel').mockResolvedValue(undefined);
    await act(async () => {
      store.state$.update((s) => ({ ...s, exportJob: track('3', true) }));
    });
    expect(container.querySelector('.export-sections')?.firstElementChild?.getAttribute('aria-label')).toBe('导出任务');
    expect(container.querySelector('[aria-label="导出性能"]')).toBeTruthy();
    expect(button('开始导出')).toBeUndefined();
    await act(async () => { button('取消')!.click(); });
    expect(cancel).toHaveBeenCalledWith('export');
  });

  it('实时抽帧始终跟进度，成功后回看实际捕获的歌词时段，透明提示来自本次任务', async () => {
    const job = track('3', true);
    job.job.exportInput!.format = 'transparentProRes4444';
    const { button, start, container, store } = await mount({ state: { exportJob: job, format: 'opaqueMp4',
      livePreview: { jobId: 'job-1', sequence: 5, frameIndex: 29, url: 'blob:last', timeUs: 966667 },
      lyricPreview: { jobId: 'job-1', sequence: 2, frameIndex: 12, url: 'blob:word', timeUs: 400000 },
    } });
    const frame = () => container.querySelector('.export-live-frame img')?.getAttribute('src');
    expect(frame()).toBe('blob:last');
    expect(container.textContent).toContain('JPEG 抽帧不显示透明度');
    expect(button('查看末次抽帧')).toBeUndefined();
    const finished = track('3');
    finished.exportReport!.format = 'transparentProRes4444';
    finished.exportReport!.hasAlpha = true;
    act(() => store.state$.update(s => ({ ...s, exportJob: finished })));
    expect(frame()).toBe('blob:word');
    expect(container.textContent).toContain('歌词时段 · 第 13 帧 · 0:00.400');
    expect(container.textContent).toContain('成片含透明通道');
    act(() => button('查看末次抽帧')!.click());
    expect(frame()).toBe('blob:last');
    act(() => button('回看歌词时段')!.click());
    expect(frame()).toBe('blob:word');
    act(() => store.setLivePreviewEnabled(false));
    expect(frame()).toBeUndefined();
    expect(button('查看末次抽帧')).toBeUndefined();
    act(() => {
      store.setLivePreviewEnabled(true);
      store.state$.update(s => ({ ...s, exportJob: track('3'), format: 'transparentProRes4444',
        lyricPreview: { jobId: 'other', sequence: 7, url: 'blob:wrong' } }));
    });
    expect(frame()).toBe('blob:last');
    expect(container.textContent).not.toContain('JPEG 抽帧不显示透明度');
    expect(start).not.toHaveBeenCalled();
  });

  it('切换下一次导出格式不改本次成片、抽帧、保留期或任务状态', async () => {
    const { container, button, start } = await mount({ state: {
      exportJob: track('3'), format: 'transparentProRes4444', includeAudio: false,
    } });
    expect(container.querySelector('.export-sum strong')?.textContent).toContain('已生成 · MP4（H.264） · 标准 · 含音轨');
    expect(container.querySelector('.export-facts')?.textContent).toContain('成片校验解码帧数、时长和编码符合要求');
    expect(container.querySelector('[data-check="validation"]')?.textContent).toContain('可选试渲染');
    expect(container.querySelector('.export-sum')?.textContent).toContain('重新导出 · MOV 透明（ProRes 4444） · 无音轨');
    expect(container.querySelector('.export-frame-placeholder')?.textContent).not.toContain('透明');
    expect(container.querySelector('time')?.getAttribute('datetime')).toBe('2026-12-27T06:00:00Z');
    await act(async () => { button('调整导出设置')!.click(); });
    expect(button('下载成片')).toBeTruthy();
    expect(container.querySelector('.export-stage')).toBeNull();
    await act(async () => { button('查看本次导出性能')!.click(); });
    expect(container.querySelector('.export-stage')).toBeTruthy();
    expect(start).not.toHaveBeenCalled();
  });

  it('旧成片保留下载，明确指出新旧修订，当前工程有问题时不能重新导出', async () => {
    const { container, button, start } = await mount({ untimed: true, state: { exportJob: track('2') } });
    expect(container.querySelector('.export-go .export-old')?.textContent).toContain('旧成片 · 修订 2（当前修订 3）');
    expect(button('下载旧成片')?.disabled).toBe(false);
    expect(button('重新导出')?.disabled).toBe(true);
    expect(container.querySelector('.export-stage')).toBeNull();
    expect(start).not.toHaveBeenCalled();
  });

  it('部署不支持多轨时可以暂时关闭音轨而保留配置，不会因恢复可导出状态自动提交', async () => {
    const audioMatrix = defaultAudioMatrix();
    audioMatrix.tracks.push({ recipe: 'backing', semitones: 0 });
    const { container, button, store, start } = await mount({ matrixAvailable: false, state: { audioMatrix } });
    expect(container.querySelector('[data-check="matrix"][data-level="block"]')).toBeTruthy();
    expect(button('改用原唱原调')).toBeTruthy();
    expect(button('开始导出')?.disabled).toBe(true);
    await act(async () => { button('关闭音轨')!.click(); });
    expect(store.state.audioMatrix).toEqual(audioMatrix);
    expect(store.state.includeAudio).toBe(false);
    expect(container.querySelector('[data-check="matrix"]')).toBeNull();
    expect(button('开始导出')?.disabled).toBe(false);
    expect(start).not.toHaveBeenCalled();
    await act(async () => { store.setIncludeAudio(true); });
    expect(button('开始导出')?.disabled).toBe(true);
    expect(store.state.audioMatrix).toEqual(audioMatrix);
  });

  it('浏览器的独立视频目录阻断直接提供音轨配置入口', async () => {
    const { container, button } = await mount({ state: {
      audioMatrix: { ...defaultAudioMatrix(), outputMode: 'separateFiles' },
    } });
    expect(container.querySelector('[data-check="matrix"] button')?.textContent).toBe('调整音轨');
    expect(button('开始导出')?.disabled).toBe(true);
  });

  it('只在设备明确不可用时拦截导出与验证，不替用户切换，检测恢复后不自动启动', async () => {
    const { container, button, start } = await mount();
    const backends = {
      defaultBackend: 'gpu' as const,
      backends: [
        { renderBackend: 'cpu' as const, available: true, api: 'raster' },
        { renderBackend: 'gpu' as const, available: false, api: 'vulkan' },
      ],
    };
    await act(async () => { renderDevice.state$.set({ preference: 'gpu', checking: true }); });
    expect(container.querySelector('[data-check="device"]')).toBeNull();
    expect(button('开始导出')?.disabled).toBe(false);
    expect(button('开始验证')?.disabled).toBe(false);
    await act(async () => { renderDevice.state$.set({ preference: 'default', checking: false, backends }); });
    expect(container.querySelector('[data-check="device"][data-level="block"]')?.textContent).toContain('GPU 不可用。请在顶栏切换渲染设备');
    expect(button('开始导出')?.disabled).toBe(true);
    expect(button('开始验证')?.disabled).toBe(true);
    expect(renderDevice.state.preference).toBe('default');
    await act(async () => { renderDevice.state$.set({ preference: 'cpu', checking: false, backends }); });
    expect(container.querySelector('[data-check="device"]')).toBeNull();
    expect(button('开始导出')?.disabled).toBe(false);
    expect(button('开始验证')?.disabled).toBe(false);
    expect(start).not.toHaveBeenCalled();
  });

  it('所选设备不可用时已生成的成片仍可下载', async () => {
    renderDevice.state$.set({
      preference: 'gpu', checking: false,
      backends: { defaultBackend: 'cpu', backends: [{ renderBackend: 'gpu', available: false, api: 'vulkan' }] },
    });
    const { button } = await mount({ state: { exportJob: track('3') } });
    expect(button('重新导出')?.disabled).toBe(true);
    expect(button('开始验证')?.disabled).toBe(true);
    expect(button('下载成片')?.disabled).toBe(false);
  });

  it('将后端预热后的极值与趋势图的采样极值分开标示', async () => {
    const { container, button } = await mount({ state: {
      exportJob: track('3', true),
      exportTelemetry: {
        jobId: 'job-1', latest: { peakFps: 80, minFps: 22.6, averageFps: 52.1 },
        samples: [
          { completedFrames: 1, totalFrames: 30, elapsedSeconds: 0.12, instantFps: 8.3 },
          { completedFrames: 24, totalFrames: 30, elapsedSeconds: 0.46, instantFps: 80 },
        ],
      },
    } });
    const chart = container.querySelector('.export-chart');
    expect(chart?.textContent).toContain('最近 2 次采样');
    expect(chart?.textContent).toContain('图内最高 80.0 · 最低 8.3');
    expect(chart?.querySelector('svg')?.getAttribute('aria-label')).toContain('最低 8.3');
    expect(container.querySelector('.export-kpis')?.textContent).toContain('预热后峰值 / 最低 FPS80.0 / 22.6');
    await act(async () => { button('性能明细表')!.click(); });
    expect(container.querySelector('.export-data-table')?.textContent).toContain('预热后峰值 / 最低 FPS80.0 / 22.6');
  });

  it.each([
    [{ recipe: 'instrumental', semitones: 0 }, ['stage1'], true],
    [{ recipe: 'original', semitones: 3 }, [], false],
  ] as [AudioMatrixTrack, string[], boolean][])('模型尚未返回时，仅确需分离的配方等待核对 %j', async (selected, separationStages, mustWait) => {
    const audioMatrix = { ...defaultAudioMatrix(), tracks: [selected] };
    const audioPlan: AudioExportPlan = {
      tracks: [selected], separationStages, stemShifts: [], audioEncodeCount: 1, videoRenderCount: 1, outputFileCount: 1,
    };
    const { store, button, start } = await mount({ state: { audioMatrix, audioPlan } });
    vi.spyOn(store, 'loadAudioModels').mockResolvedValue(undefined);
    vi.spyOn(store, 'planAudioMatrix').mockResolvedValue(audioPlan);
    await act(async () => { button(mustWait ? '调整音轨' : '配置多音轨与调性')!.click(); });
    const dialogButton = (name: string) => [...document.querySelectorAll('.audio-matrix-dialog button')].find((el) => el.textContent === name) as HTMLButtonElement | undefined;
    expect(dialogButton('应用配置')?.disabled).toBe(mustWait);
    if (mustWait) {
      expect(document.querySelector('.audio-plan')?.textContent).toContain('正在检查');
      await act(async () => { store.state$.update((s) => ({ ...s, audioModelsError: '读取模型失败' })); });
      expect(dialogButton('重新检查模型')).toBeTruthy();
      expect(dialogButton('应用配置')?.disabled).toBe(true);
    }
    expect(dialogButton('恢复仅原唱')?.disabled).toBe(false);
    await act(async () => { dialogButton('恢复仅原唱')!.click(); });
    expect(dialogButton('应用配置')?.disabled).toBe(false);
    await act(async () => { dialogButton('取消')!.click(); });
    expect(store.state.audioMatrix).toEqual(audioMatrix);
    expect(start).not.toHaveBeenCalled();
  });

  it('核对歌词期间不提前宣布准备检查通过', async () => {
    const original = readiness.readinessChecks;
    vi.spyOn(readiness, 'readinessChecks').mockImplementation((input) => original(input).map((check) =>
      check.id === 'timing' ? { ...check, level: 'info', text: '正在核对歌词…' } : check));
    const { container, start } = await mount();
    expect(container.querySelector('.export-readiness')?.textContent).toBe('正在检查…');
    expect(start).not.toHaveBeenCalled();
  });

  it('验证请求失败时准备摘要给出提醒，保留详细错误和重试入口', async () => {
    const { container, button } = await mount({ state: { submitError: { kind: 'validation', text: '验证服务暂不可用' } } });
    expect(container.querySelector('.export-readiness')?.getAttribute('data-level')).toBe('warning');
    expect(container.querySelector('[data-check="validation"]')?.textContent).toContain('上次验证请求未能确认');
    expect(container.querySelector('[aria-label="正式验证"] [role="alert"]')?.textContent).toBe('验证服务暂不可用');
    expect(button('开始验证')?.disabled).toBe(false);
    expect(button('开始导出')?.disabled).toBe(false);
  });
});
