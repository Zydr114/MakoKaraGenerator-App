import { afterEach, describe, expect, it, vi } from 'vitest';
import { OutcomeUnknownError, type MakoClient } from '../../src/client';
import { ExportStore } from '../../src/editor/export/export-store';
import { exportReportFacts } from '../../src/editor/model/render-job';
import { audioMatrixError, defaultAudioMatrix } from '../../src/editor/export/AudioMatrixGroup';
import type { EditorSession } from '../../src/editor/session/editor-session';
import { EXPORT_FORMATS, micros, revision, type AudioExportPlan, type AudioMatrix, type ExportReport, type IsoDateTime, type JobResponse } from '../../src/protocol';

const PROJECT_ID = 'session-arcadia';
const EXPIRES = '2026-11-26T15:00:00Z' as IsoDateTime;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeJob(overrides: Partial<JobResponse> = {}): JobResponse {
  return {
    jobId: 'job-1',
    kind: 'export',
    state: 'running',
    projectSessionId: PROJECT_ID,
    expiresAtUtc: EXPIRES,
    cancellationRequested: false,
    canCancel: true,
    ...overrides,
  };
}

function makeExportReport(): ExportReport {
  return {
    format: 'opaqueMp4',
    audioIncluded: true,
    expectedFrames: 30,
    decodedFrames: 30,
    framesWritten: 30,
    droppedFrames: 0,
    failedFrames: 0,
    width: 1920,
    height: 1080,
    frameRateNumerator: 30,
    frameRateDenominator: 1,
    derivedVideoDurationUs: micros(1_000_000),
    actualVideoDurationUs: micros(1_000_000),
    audioDurationUs: micros(1_000_000),
    videoCodec: 'h264',
    audioCodec: 'aac',
    pixelFormat: 'yuv420p',
    hasAlpha: false,
    mediaSize: 2048,
    sha256: 'a'.repeat(64),
    warnings: [],
    diagnostics: [],
    isVerified: true,
    actualAudioDurationUs: micros(1_000_000),
    strictlyVerified: true,
    requestedQuality: 'standard',
    actualQuality: 'standard',
  };
}

function makeSession(): EditorSession {
  return {
    projectSessionId: PROJECT_ID,
    supports: () => false,
  } as unknown as EditorSession;
}

function makeClient(overrides: {
  exportVideo?: ReturnType<typeof vi.fn>;
  clientState?: ReturnType<typeof vi.fn>;
  readJob?: ReturnType<typeof vi.fn>;
  waitForTerminal?: ReturnType<typeof vi.fn>;
  exportResult?: ReturnType<typeof vi.fn>;
  exportPreview?: ReturnType<typeof vi.fn>;
  audioExportPlan?: ReturnType<typeof vi.fn>;
} = {}) {
  const exportVideo = overrides.exportVideo ?? vi.fn();
  const clientState = overrides.clientState ?? vi.fn();
  const readJob = overrides.readJob ?? vi.fn();
  const waitForTerminal = overrides.waitForTerminal ?? vi.fn();
  const exportResult = overrides.exportResult ?? vi.fn();
  const exportPreview = overrides.exportPreview ?? vi.fn().mockResolvedValue(null);
  const client = {
    exportCapabilities: vi.fn().mockResolvedValue({ enabled: true, formats: ['opaqueMp4'], qualities: ['standard'],
      audioMatrixAvailable: true, rubberBandAvailable: true }),
    validationCapabilities: vi.fn().mockResolvedValue({ enabled: true, maxFramesPerOutput: 30 }),
    clientState,
    audioExportPlan: overrides.audioExportPlan ?? vi.fn(),
    audioModels: { list: vi.fn().mockResolvedValue({ models: [] }) },
    projects: {
      exportVideo,
      validate: vi.fn(),
    },
    jobs: {
      get: readJob,
      waitForTerminal,
      exportResult,
      exportPreview,
      validationResult: vi.fn(),
      cancel: vi.fn(),
      exportContent: vi.fn(),
    },
  } as unknown as MakoClient;
  return { client, exportVideo, clientState, readJob, waitForTerminal, exportResult, exportPreview };
}

afterEach(() => {
  vi.restoreAllMocks();
});

it('没有 H.264 时默认使用可用成片格式，纯硬件的自动模式不发送速度预设', async () => {
  const { client, exportVideo } = makeClient({
    exportVideo: vi.fn().mockResolvedValue(makeJob()),
    waitForTerminal: vi.fn().mockResolvedValue(makeJob({ state: 'cancelled' })),
  });
  const capabilities = await client.exportCapabilities();
  vi.mocked(client.exportCapabilities).mockResolvedValue({
    ...capabilities, formats: ['transparentWebmVp9', 'opaqueMp4Hevc'],
    formatCapabilities: [{
      format: 'opaqueMp4Hevc', extension: '.mp4', contentType: 'video/mp4', hasAlpha: false,
      supportsAudio: true, supportsQuality: true, requiresEvenDimensions: true, minWidth: 16, minHeight: 16,
      videoEncoders: ['auto', 'nvenc'],
    }],
  });
  const store = new ExportStore(client, makeSession());
  await store.loadCapabilities();
  expect(store.state.format).toBe('opaqueMp4Hevc');
  store.setVideoEncoder('nvenc');
  store.setEncodingDraft({ mode: 'quality', videoValue: '23', speedPreset: 'fast', audioBitrate: '' });
  store.setVideoEncoder('auto');
  expect(store.state.encodingDraft?.speedPreset).toBe('default');
  await store.startExport(true);
  expect(exportVideo.mock.calls[0]![1].encodingOptions).toEqual({ qualityValue: 23 });
  vi.mocked(client.exportCapabilities).mockResolvedValue(capabilities);
  await store.loadCapabilities();
  expect(store.state.format).toBe('opaqueMp4Hevc');
  store.dispose();
});

it('各预设独立选择编码器，隐藏的质量、设备和音轨设置不会进入请求', async () => {
  const { client, exportVideo } = makeClient({
    exportVideo: vi.fn().mockResolvedValue(makeJob()),
    waitForTerminal: vi.fn().mockResolvedValue(makeJob({ state: 'cancelled' })),
  });
  const store = new ExportStore(client, makeSession());
  await store.loadCapabilities();
  store.state$.update(s => ({ ...s, capabilities: {
    ...s.capabilities!, formats: [...EXPORT_FORMATS], videoEncoders: ['nvenc'],
    formatCapabilities: [
      { format: 'opaqueMp4Hevc', extension: '.mp4', contentType: 'video/mp4', hasAlpha: false,
        supportsAudio: true, supportsQuality: true, requiresEvenDimensions: true, minWidth: 16, minHeight: 16,
        videoEncoders: ['auto', 'software', 'vaapi'] },
      { format: 'transparentWebmVp9', extension: '.webm', contentType: 'video/webm', hasAlpha: true,
        supportsAudio: false, supportsQuality: true, requiresEvenDimensions: false, minWidth: 1, minHeight: 1,
        videoEncoders: ['software'] },
    ],
  } }));
  store.setVideoEncoder('nvenc');
  store.setQuality('high');
  store.setFormat('opaqueMp4Hevc');
  expect(store.state.videoEncoder).toBe('auto');
  store.setVideoEncoder('vaapi');
  await store.startExport(true);
  expect(exportVideo.mock.calls[0]![1]).toMatchObject({ format: 'opaqueMp4Hevc', quality: 'high', videoEncoder: 'vaapi', includeAudio: true });
  store.state$.update(s => ({ ...s, audioMatrix: defaultAudioMatrix() }));
  store.setFormat('transparentWebmVp9');
  await store.startExport(true);
  expect(exportVideo.mock.calls[1]![1]).toEqual({ format: 'transparentWebmVp9', quality: 'high', includeAudio: false });
  store.setFormat('transparentMovAnimation');
  await store.startExport(false);
  expect(exportVideo.mock.calls[2]![1]).toEqual({ format: 'transparentMovAnimation', includeAudio: false });
  expect(store.state.audioMatrix).toBeDefined();
  store.dispose();
});

it('专业参数保留 VP9 的零质量值，目标码率与质量互斥，隐藏和空白参数不发送', async () => {
  const { client, exportVideo } = makeClient({
    exportVideo: vi.fn().mockResolvedValue(makeJob()),
    waitForTerminal: vi.fn().mockResolvedValue(makeJob({ state: 'cancelled' })),
  });
  const store = new ExportStore(client, makeSession());
  await store.loadCapabilities();
  store.state$.update(s => ({ ...s, capabilities: {
    ...s.capabilities!, formats: [...EXPORT_FORMATS],
    formatCapabilities: [{
      format: 'transparentWebmVp9', extension: '.webm', contentType: 'video/webm', hasAlpha: true,
      supportsAudio: true, supportsQuality: true, requiresEvenDimensions: false, minWidth: 1, minHeight: 1,
      videoEncoders: ['software'],
    }],
  } }));
  store.setFormat('transparentWebmVp9');
  store.setEncodingDraft({ mode: 'quality', videoValue: '0', speedPreset: 'fast', audioBitrate: '128' });
  await store.startExport(true);
  expect(exportVideo.mock.calls[0]![1].encodingOptions).toEqual({ qualityValue: 0, speedPreset: 'fast', audioBitrateKbps: 128 });
  for (const videoValue of ['64', '1.2', '1e1']) {
    store.setEncodingDraft({ ...store.state.encodingDraft!, videoValue });
    await store.startExport(true);
  }
  store.setEncodingDraft({ ...store.state.encodingDraft!, mode: 'bitrate', videoValue: '99' });
  await store.startExport(true);
  expect(exportVideo).toHaveBeenCalledTimes(1);
  store.setEncodingDraft({ ...store.state.encodingDraft!, speedPreset: 'default', videoValue: '100' });
  await store.startExport(false);
  expect(exportVideo.mock.calls[1]![1].encodingOptions).toEqual({ videoBitrateKbps: 100 });
  store.setEncodingDraft({ ...store.state.encodingDraft!, videoValue: ' ', audioBitrate: '' });
  await store.startExport(true);
  expect(exportVideo.mock.calls[2]![1]).not.toHaveProperty('encodingOptions');
  store.dispose();
});

describe('ExportStore 音轨矩阵', () => {
  it('进入渲染阶段后保留分离设备，新任务开始时重置', async () => {
    const firstTerminal = deferred<JobResponse>();
    const nextTerminal = deferred<JobResponse>();
    const nextJob = makeJob({ jobId: 'job-2', state: 'queued' });
    let emitProgress: ((job: JobResponse) => void) | undefined;
    const { client } = makeClient({
      exportVideo: vi.fn().mockResolvedValueOnce(makeJob()).mockResolvedValueOnce(nextJob),
      waitForTerminal: vi.fn()
        .mockImplementationOnce((_jobId: string, options: { onProgress: (job: JobResponse) => void }) => {
          emitProgress = options.onProgress;
          return firstTerminal.promise;
        })
        .mockReturnValueOnce(nextTerminal.promise),
      exportResult: vi.fn().mockResolvedValue(makeExportReport()),
    });
    const store = new ExportStore(client, makeSession());

    const firstRun = store.startExport(true);
    await vi.waitFor(() => expect(emitProgress).toBeDefined());
    emitProgress?.(makeJob({ progress: { stage: 'separating-vocals', completedFrames: 0, totalFrames: 30, phaseDevice: 'CUDA' } }));
    expect(store.state.exportJob?.separationDevice).toBe('CUDA');
    emitProgress?.(makeJob({ progress: { stage: 'rendering', completedFrames: 1, totalFrames: 30 } }));
    expect(store.state.exportJob?.job.progress?.stage).toBe('rendering');
    expect(store.state.exportJob?.separationDevice).toBe('CUDA');
    firstTerminal.resolve(makeJob({ state: 'succeeded' }));
    await firstRun;

    const nextRun = store.startExport(true);
    await vi.waitFor(() => expect(store.state.exportJob?.job.jobId).toBe(nextJob.jobId));
    expect(store.state.exportJob?.separationDevice).toBeUndefined();
    nextTerminal.resolve({ ...nextJob, state: 'succeeded' });
    await nextRun;
    store.dispose();
  });

  it('固定执行计划对应的矩阵，并在关闭音轨时省略矩阵', async () => {
    const plan = (matrix: AudioMatrix): AudioExportPlan => ({
      tracks: matrix.tracks, separationStages: [], stemShifts: [],
      videoRenderCount: 1, audioEncodeCount: matrix.tracks.length, outputFileCount: matrix.tracks.length,
    });
    const terminal = makeJob({ state: 'succeeded' });
    const { client, exportVideo } = makeClient({
      audioExportPlan: vi.fn(async (matrix: AudioMatrix) => plan(matrix)),
      exportVideo: vi.fn().mockResolvedValue(terminal),
      waitForTerminal: vi.fn().mockResolvedValue(terminal),
      exportResult: vi.fn().mockResolvedValue(makeExportReport()),
    });
    const store = new ExportStore(client, makeSession());
    const draft: AudioMatrix = { ...defaultAudioMatrix(), outputMode: 'separateFiles', backingGainDb: -3, guideGainDb: -20 };
    const calculated = await store.planAudioMatrix(draft, new AbortController().signal);
    expect(store.state.audioMatrix).toBeUndefined();
    store.applyAudioMatrix(draft, calculated);
    await vi.waitFor(() => expect(store.state.capabilities?.audioMatrixAvailable).toBe(true));
    expect(audioMatrixError(store.state, true)).toBeUndefined();
    await store.startExport(true);
    expect(exportVideo).toHaveBeenLastCalledWith(PROJECT_ID, expect.objectContaining({
      audioMatrix: { outputMode: 'separateFiles', tracks: [{ recipe: 'original', semitones: 0 }],
        stage1ModelId: 'uvr-inst-hq3', stage2ModelId: 'uvr-kara2', backingGainDb: -3, guideGainDb: -20 },
    }));
    await store.startExport(false);
    expect(exportVideo.mock.lastCall?.[1]).not.toHaveProperty('audioMatrix');
    store.dispose();
  });

  it('未应用的计划不会改动上一份导出配置', async () => {
    const previous = deferred<AudioExportPlan>();
    const audioExportPlan = vi.fn(() => previous.promise);
    const { client } = makeClient({ audioExportPlan });
    const store = new ExportStore(client, makeSession());
    const initial = defaultAudioMatrix();
    const plan = { tracks: initial.tracks, separationStages: [], stemShifts: [],
      videoRenderCount: 1, audioEncodeCount: 1, outputFileCount: 1 };
    store.applyAudioMatrix(initial, plan);
    const abort = new AbortController();
    const pending = store.planAudioMatrix({ ...initial, backingGainDb: -8 }, abort.signal);
    abort.abort();
    previous.resolve(plan);
    await pending;
    expect(audioExportPlan).toHaveBeenCalledWith(expect.objectContaining({ backingGainDb: -8 }), abort.signal);
    expect(store.state.audioMatrix).toBe(initial);
    expect(store.state.audioPlan).toBe(plan);
    store.clearAudioMatrix();
    expect(store.state.audioMatrix).toBeUndefined();
    expect(store.state.audioPlan).toBeUndefined();
    store.dispose();
  });
});

describe('单次导出运动模糊', () => {
  it.each([true, false])('覆盖 enabled=%s 只在提交成功时消费，拒绝后可重试，后续任务继承工程', async enabled => {
    const motionBlur = { enabled, shutterAngle: 150.25, sampleCount: 5, samplePattern: 'Uniform' as const };
    const { client, exportVideo } = makeClient({
      exportVideo: vi.fn().mockRejectedValueOnce(new Error('输入已过期')).mockResolvedValue(makeJob()),
      waitForTerminal: vi.fn().mockResolvedValue(makeJob({ state: 'cancelled' })),
    });
    const store = new ExportStore(client, makeSession());
    store.setFormat('transparentProRes4444');
    store.setMotionBlurOverride(motionBlur);
    await store.startExport(false);
    expect(store.state.motionBlurOverride).toEqual(motionBlur);
    const accepted = store.startExport(false);
    store.setMotionBlurOverride({ ...motionBlur, sampleCount: 3 });
    expect(store.state.motionBlurOverride).toEqual(motionBlur);
    await accepted;
    expect(store.state.motionBlurOverride).toBeUndefined();
    await store.startExport(false);
    for (const index of [0, 1]) {
      expect(exportVideo.mock.calls[index]![1]).toMatchObject({ format: 'transparentProRes4444', motionBlur });
    }
    expect(exportVideo.mock.calls[2]![1]).not.toHaveProperty('motionBlur');
    store.dispose();
  });
});

describe('ExportStore 提交反馈与结果未知核对', () => {
  it('点击开始导出立即进入 submitting 状态并阻止重复并发提交', async () => {
    const createGate = deferred<JobResponse>();
    const terminalJob = makeJob({ jobId: 'job-export-1', state: 'succeeded' });
    const { client, exportVideo } = makeClient({
      exportVideo: vi.fn(() => createGate.promise),
      waitForTerminal: vi.fn().mockResolvedValue(terminalJob),
      exportResult: vi.fn().mockResolvedValue(makeExportReport()),
    });
    const store = new ExportStore(client, makeSession());

    const first = store.startExport(true);
    expect(store.state.submitting?.export).toBe('submitting');
    expect(store.running('export')).toBe(true);

    // 重复点击在提交未返回前必须被忽略
    await store.startExport(true);
    expect(exportVideo).toHaveBeenCalledTimes(1);

    createGate.resolve(makeJob({ jobId: 'job-export-1', state: 'queued' }));
    await first;

    expect(store.state.submitting).toBeUndefined();
    expect(store.state.exportJob?.job.jobId).toBe('job-export-1');
    expect(store.state.exportJob?.exportReport?.framesWritten).toBe(30);
    expect(store.state.exportJob?.settled).toBe(true);
    store.dispose();
  });

  it('提交返回 OutcomeUnknownError 时向权威状态核对并自动接管后端运行中的导出任务', async () => {
    const stateGate = deferred<{ clientId: string; hostInstanceId: string; dormant: boolean; leaseExpiresAtUtc: IsoDateTime; eventCursor: string; sessions: []; jobs: { jobId: string; kind: 'export'; state: 'running'; projectSessionId: string; canCancel: boolean; expiresAtUtc: IsoDateTime }[] }>();
    const activeJob = makeJob({ jobId: 'job-recovered-1', state: 'running' });
    const succeededJob = makeJob({ jobId: 'job-recovered-1', state: 'succeeded' });
    const { client, clientState, readJob, waitForTerminal } = makeClient({
      exportVideo: vi.fn().mockRejectedValue(new OutcomeUnknownError('export-req-1', new Error('timeout'))),
      clientState: vi.fn(() => stateGate.promise),
      readJob: vi.fn().mockResolvedValue(activeJob),
      waitForTerminal: vi.fn().mockResolvedValue(succeededJob),
      exportResult: vi.fn().mockResolvedValue(makeExportReport()),
    });
    const store = new ExportStore(client, makeSession());

    store.setMotionBlurOverride({ enabled: true, shutterAngle: 180, sampleCount: 8, samplePattern: 'Uniform' });
    const run = store.startExport(true);
    await Promise.resolve();
    expect(store.state.submitting?.export).toBe('reconciling');
    expect(clientState).toHaveBeenCalledTimes(1);

    stateGate.resolve({
      clientId: 'c1',
      hostInstanceId: 'h1',
      dormant: false,
      leaseExpiresAtUtc: EXPIRES,
      eventCursor: '1',
      sessions: [],
      jobs: [{
        jobId: 'job-recovered-1',
        kind: 'export',
        state: 'running',
        projectSessionId: PROJECT_ID,
        canCancel: true,
        expiresAtUtc: EXPIRES,
      }],
    });
    await run;

    expect(readJob).toHaveBeenCalledWith('job-recovered-1', expect.any(AbortSignal));
    expect(waitForTerminal).toHaveBeenCalledWith('job-recovered-1', expect.any(Object));
    expect(store.state.submitting).toBeUndefined();
    expect(store.state.submitError).toBeUndefined();
    expect(store.state.motionBlurOverride).toBeUndefined();
    expect(store.state.exportJob?.job.jobId).toBe('job-recovered-1');
    expect(store.state.exportJob?.exportReport?.framesWritten).toBe(30);
    store.dispose();
  });

  it('提交返回 OutcomeUnknownError 且后端无进行中任务时清晰提示可安全重试', async () => {
    const { client, clientState, readJob } = makeClient({
      exportVideo: vi.fn().mockRejectedValue(new OutcomeUnknownError('export-req-2', new Error('timeout'))),
      clientState: vi.fn().mockResolvedValue({
        clientId: 'c1',
        hostInstanceId: 'h1',
        dormant: false,
        leaseExpiresAtUtc: EXPIRES,
        eventCursor: '1',
        sessions: [],
        jobs: [],
      }),
    });
    const store = new ExportStore(client, makeSession());

    await store.startExport(false);

    expect(clientState).toHaveBeenCalledTimes(1);
    expect(readJob).not.toHaveBeenCalled();
    expect(store.state.submitting).toBeUndefined();
    expect(store.state.submitError?.kind).toBe('export');
    expect(store.state.submitError?.text).toContain('已向后端核对权威状态');
    expect(store.state.submitError?.text).toContain('安全重试');
    store.dispose();
  });

  it('导出终态失败时保留具体 failureCode 说明而不是只显示泛化兜底文案', async () => {
    const failedJob = makeJob({
      jobId: 'job-fail-1',
      state: 'failed',
      failureCode: 'CaptureBudgetExceeded',
      error: { code: 'taskExecutionFailed', message: '独立导出执行器失败，未公开新的成片。', protocolVersion: '1' },
    });
    const { client } = makeClient({
      exportVideo: vi.fn().mockResolvedValue(makeJob({ jobId: 'job-fail-1', state: 'queued' })),
      waitForTerminal: vi.fn().mockResolvedValue(failedJob),
    });
    const store = new ExportStore(client, makeSession());

    await store.startExport(true);

    expect(store.state.exportJob?.error).toContain('CaptureBudgetExceeded');
    expect(store.state.exportJob?.error).toContain('预算限制');
    store.dispose();
  });

  it('记录实时导出性能采样、忽略乱序回退并在终态后保留最新指标', async () => {
    const terminalGate = deferred<JobResponse>();
    let emitProgress: ((job: JobResponse) => void) | undefined;
    const { client } = makeClient({
      exportVideo: vi.fn().mockResolvedValue(makeJob({ jobId: 'job-metrics-1', state: 'running' })),
      waitForTerminal: vi.fn((_jobId: string, options?: { onProgress?: (job: JobResponse) => void }) => {
        emitProgress = options?.onProgress;
        return terminalGate.promise;
      }),
      exportResult: vi.fn().mockResolvedValue(makeExportReport()),
    });
    const store = new ExportStore(client, makeSession());

    const run = store.startExport(true);
    await vi.waitFor(() => expect(emitProgress).toBeDefined());

    emitProgress?.(makeJob({
      jobId: 'job-metrics-1',
      progress: {
        stage: 'rendering',
        completedFrames: 60,
        totalFrames: 300,
        exportMetrics: {
          elapsedSeconds: 0.5,
          instantFps: 120,
          averageFps: 120,
          peakFps: 120,
          minFps: 120,
          etaSeconds: 2.0,
          currentOutputBytes: 1_000_000,
          estimatedOutputBytes: 5_000_000,
          cpuUtilizationPercent: 48,
          gpuUtilizationPercent: 72,
          renderDeviceName: 'AMD Radeon 880M (Vulkan)',
          actualVideoEncoder: 'h264_vaapi',
          renderLanes: 2,
        },
      },
    }));

    // 乱序抵达的更旧快照不得倒退曲线或覆盖最新读数
    emitProgress?.(makeJob({
      jobId: 'job-metrics-1',
      progress: {
        stage: 'rendering',
        completedFrames: 30,
        totalFrames: 300,
        exportMetrics: {
          elapsedSeconds: 0.25,
          instantFps: 90,
          averageFps: 90,
        },
      },
    }));

    emitProgress?.(makeJob({
      jobId: 'job-metrics-1',
      progress: {
        stage: 'rendering',
        completedFrames: 180,
        totalFrames: 300,
        exportMetrics: {
          elapsedSeconds: 1.2,
          instantFps: 171.4,
          averageFps: 150,
          peakFps: 171.4,
          minFps: 120,
          etaSeconds: 0.8,
          currentOutputBytes: 3_200_000,
          estimatedOutputBytes: 5_333_333,
          cpuUtilizationPercent: 55,
          gpuUtilizationPercent: 84,
          renderDeviceName: 'AMD Radeon 880M (Vulkan)',
          actualVideoEncoder: 'h264_vaapi',
          renderLanes: 2,
        },
      },
    }));

    expect(store.state.exportTelemetry?.samples).toHaveLength(2);
    expect(store.state.exportTelemetry?.samples.map((s) => s.completedFrames)).toEqual([60, 180]);
    expect(store.state.exportTelemetry?.latest?.peakFps).toBe(171.4);

    // 终态响应不含 progress.exportMetrics 时仍保留最后一次指标
    terminalGate.resolve(makeJob({ jobId: 'job-metrics-1', state: 'succeeded' }));
    await run;

    expect(store.state.exportTelemetry?.latest?.averageFps).toBe(150);
    expect(store.state.exportTelemetry?.latest?.renderDeviceName).toBe('AMD Radeon 880M (Vulkan)');
    expect(store.state.exportTelemetry?.samples).toHaveLength(2);
    store.dispose();
  });

  it('只留本次导出修订的一张歌词时段抽帧，句首让位于句中，换任务和销毁各释放一次', async () => {
    const create = vi.spyOn(URL, 'createObjectURL').mockImplementation(() => 'blob:' + create.mock.calls.length);
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const input = {
      sourceKind: 'project', sourceId: PROJECT_ID, sourceRevision: revision('3'), sourceProfile: 'project',
      sourceSha256: 'a'.repeat(64), framesPerOutput: 120, canvasWidth: 1920, canvasHeight: 1080,
      frameRateNumerator: 30, frameRateDenominator: 1,
    };
    const session = { ...makeSession(), state: { summary: { projectRevision: '3' }, linesRevision: '3', primaryBranchId: 'main',
      branchId: 'other', linesByBranch: { main: [{ text: '云', startUs: 1000000, endUs: 2000000 }] } },
    } as unknown as EditorSession;
    const frames = [250000, 1000000, 1500000, 2000000, 1500000];
    let sequence = 0;
    let emit!: (job: JobResponse) => void;
    let terminal = deferred<JobResponse>();
    const { client, exportPreview } = makeClient({
      exportVideo: vi.fn().mockResolvedValueOnce(makeJob({ input }))
        .mockResolvedValueOnce(makeJob({ jobId: 'job-2', input: { ...input, sourceRevision: revision('4') } })),
      waitForTerminal: vi.fn((_, options) => { emit = options.onProgress; return terminal.promise; }),
      exportResult: vi.fn().mockResolvedValue(makeExportReport()),
      exportPreview: vi.fn(async () => ({ blob: new Blob(['test']), timeUs: frames[sequence - 1], sequence })),
    });
    const store = new ExportStore(client, session);
    const send = async (jobId = 'job-1') => {
      sequence++;
      emit(makeJob({ jobId, progress: { stage: 'rendering', completedFrames: sequence, totalFrames: 120, exportMetrics: { previewSequence: sequence } } }));
      await vi.waitFor(() => expect(store.state.livePreview?.sequence).toBe(sequence));
    };
    const run = store.startExport(true);
    await vi.waitFor(() => expect(emit).toBeDefined());
    await send();
    expect(store.state.lyricPreview).toBeUndefined();
    await send();
    expect(store.state.lyricPreview?.sequence).toBe(2);
    await send();
    await send();
    expect(store.state.lyricPreview?.url).toBe('blob:3');
    expect(revoke.mock.calls.flat()).toEqual(['blob:1', 'blob:2']);
    terminal.resolve(makeJob({ state: 'succeeded', input }));
    await run;
    terminal = deferred<JobResponse>();
    const next = store.startExport(true);
    await vi.waitFor(() => expect(store.state.livePreview?.jobId).toBe('job-2'));
    expect(store.state.lyricPreview).toBeUndefined();
    await send('job-2');
    expect(store.state.lyricPreview).toBeUndefined();
    terminal.resolve(makeJob({ state: 'succeeded', jobId: 'job-2' }));
    await next;
    store.dispose();
    expect(exportPreview).toHaveBeenCalledTimes(5);
    expect(revoke.mock.calls.flat().sort()).toEqual(['blob:1', 'blob:2', 'blob:3', 'blob:4', 'blob:5']);
  });

  it('实时抽帧按 previewSequence 单飞合并拉取、释放旧 URL 且支持开关与 204 不自旋', async () => {
    const createObjectURL = vi.spyOn(URL, 'createObjectURL')
      .mockReturnValueOnce('blob:frame-1')
      .mockReturnValueOnce('blob:frame-3');
    const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

    const firstFetch = deferred<{ blob: Blob; sequence: number; frameIndex: number; timeUs: number } | null>();
    const secondFetch = deferred<{ blob: Blob; sequence: number; frameIndex: number; timeUs: number } | null>();
    const exportPreview = vi.fn()
      .mockImplementationOnce(() => firstFetch.promise)
      .mockImplementationOnce(() => secondFetch.promise)
      .mockResolvedValueOnce(null); // 204 无新帧时不得自旋

    const terminalGate = deferred<JobResponse>();
    let emitProgress: ((job: JobResponse) => void) | undefined;
    const { client } = makeClient({
      exportVideo: vi.fn().mockResolvedValue(makeJob({ jobId: 'job-preview-1', state: 'running' })),
      waitForTerminal: vi.fn((_jobId: string, options?: { onProgress?: (job: JobResponse) => void }) => {
        emitProgress = options?.onProgress;
        return terminalGate.promise;
      }),
      exportResult: vi.fn().mockResolvedValue(makeExportReport()),
      exportPreview,
    });
    const store = new ExportStore(client, makeSession());

    const run = store.startExport(true);
    await vi.waitFor(() => expect(emitProgress).toBeDefined());

    // 第一次触发抽帧，在途期间连续收到 sequence 2、3 应只合并成一次后续拉取
    emitProgress?.(makeJob({
      jobId: 'job-preview-1',
      progress: { stage: 'rendering', completedFrames: 20, totalFrames: 200, exportMetrics: { elapsedSeconds: 0.2, previewSequence: 1 } },
    }));
    emitProgress?.(makeJob({
      jobId: 'job-preview-1',
      progress: { stage: 'rendering', completedFrames: 40, totalFrames: 200, exportMetrics: { elapsedSeconds: 0.4, previewSequence: 2 } },
    }));
    emitProgress?.(makeJob({
      jobId: 'job-preview-1',
      progress: { stage: 'rendering', completedFrames: 60, totalFrames: 200, exportMetrics: { elapsedSeconds: 0.6, previewSequence: 3 } },
    }));

    expect(exportPreview).toHaveBeenCalledTimes(1);

    firstFetch.resolve({ blob: new Blob(['f1']), sequence: 1, frameIndex: 20, timeUs: 333_333 });
    await vi.waitFor(() => expect(exportPreview).toHaveBeenCalledTimes(2));
    expect(store.state.livePreview).toMatchObject({ jobId: 'job-preview-1', url: 'blob:frame-1', sequence: 1, frameIndex: 20, timeUs: 333_333 });

    secondFetch.resolve({ blob: new Blob(['f3']), sequence: 3, frameIndex: 60, timeUs: 1_000_000 });
    await vi.waitFor(() => expect(store.state.livePreview?.sequence).toBe(3));
    expect(store.state.livePreview?.url).toBe('blob:frame-3');
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:frame-1');
    expect(createObjectURL).toHaveBeenCalledTimes(2);

    // 关闭实时抽帧后收到新序号不再拉取；重新开启后拉取一次，返回 null(204) 后停止不自旋
    store.setLivePreviewEnabled(false);
    emitProgress?.(makeJob({
      jobId: 'job-preview-1',
      progress: { stage: 'rendering', completedFrames: 80, totalFrames: 200, exportMetrics: { elapsedSeconds: 0.8, previewSequence: 4 } },
    }));
    expect(exportPreview).toHaveBeenCalledTimes(2);

    store.setLivePreviewEnabled(true);
    await vi.waitFor(() => expect(exportPreview).toHaveBeenCalledTimes(3));
    await Promise.resolve();
    expect(exportPreview).toHaveBeenCalledTimes(3);

    terminalGate.resolve(makeJob({ jobId: 'job-preview-1', state: 'succeeded' }));
    await run;

    store.dispose();
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:frame-3');
  });

  it('默认快速容器校验不传 verificationMode，开启完整解码验证开关后传 fullDecode 并区分报告文案', async () => {
    const terminalJob = makeJob({ jobId: 'job-verify-1', state: 'succeeded' });
    const { client, exportVideo } = makeClient({
      exportVideo: vi.fn().mockResolvedValue(terminalJob),
      waitForTerminal: vi.fn().mockResolvedValue(terminalJob),
      exportResult: vi.fn().mockResolvedValue(makeExportReport()),
    });
    const store = new ExportStore(client, makeSession());

    await store.startExport(false);
    expect(exportVideo.mock.lastCall?.[1]).not.toHaveProperty('verificationMode');

    store.setFullDecodeVerification(true);
    await store.startExport(false);
    expect(exportVideo).toHaveBeenLastCalledWith(PROJECT_ID, expect.objectContaining({
      verificationMode: 'fullDecode',
    }));

    const fastFacts = exportReportFacts({
      ...makeExportReport(),
      decodedFrames: null,
      verificationMode: 'fast',
      verifiedPackets: 30,
      strictlyVerified: false,
      isVerified: true,
    });
    expect(fastFacts.find((f) => f.label === '成片校验')?.value).toBe('快速容器校验通过（30 包）');

    const fullFacts = exportReportFacts({
      ...makeExportReport(),
      decodedFrames: 30,
      verificationMode: 'fullDecode',
      strictlyVerified: true,
      isVerified: true,
    });
    expect(fullFacts.find((f) => f.label === '成片校验')?.value).toBe('完整逐帧解码校验通过');
    store.dispose();
  });
});

describe('导出检查按最新修订读取', () => {
  it('后到的旧策略不能更改修订，播放中多次读取复用结果，纯计时变化不重读编排', async () => {
    const { client } = makeClient();
    const delayed = deferred<unknown>();
    const response = (rev: string, animationPolicy: string) => ({ projectSessionId: PROJECT_ID,
      projectRevision: rev, programs: [{ branchId: 'b', animationPolicy }] });
    const read = vi.fn().mockImplementationOnce(() => delayed.promise).mockResolvedValueOnce(response('2', 'Static'));
    client.projects.orchestration = read;
    const state = { summary: { projectRevision: '2' }, branchId: 'b',
      branches: [{ id: 'b', role: 'primary', name: '歌', timingMode: 'independent' }],
      linesByBranch: { b: [{ id: 'l', text: '歌', startUs: 5, endUs: 10, tokens: [{ id: 'x', text: '歌' }] }] } };
    const session = { projectSessionId: PROJECT_ID, supports: () => true, hasOnlyTimingChanges: () => true, state,
      get latestRevision() { return state.summary.projectRevision; } } as unknown as EditorSession;
    const store = new ExportStore(client, session);
    const stale = store.loadPolicies(revision('1'));
    expect(store.timingReview().status).toBe('checking');
    await store.loadPolicies(revision('2'));
    const good = store.timingReview();
    expect(good).toMatchObject({ status: 'ready', spots: [], revision: '2' });
    delayed.resolve(response('1', 'Karaoke'));
    await stale;
    expect(store.timingReview()).toBe(good);
    state.summary.projectRevision = '3';
    expect(store.timingReview().status).toBe('checking');
    await store.loadPolicies(revision('3'));
    expect(read).toHaveBeenCalledTimes(2);
    expect(store.timingReview()).toMatchObject({ revision: '3', status: 'ready' });
    Object.assign(state, { refreshFailed: true });
    expect(store.timingReview().status).toBe('stale');
    store.dispose();
  });

  it('读取策略失败只按默认规则初检，重试成功后才展示准确结果', async () => {
    const { client } = makeClient();
    client.projects.orchestration = vi.fn().mockRejectedValueOnce(new Error('中断')).mockResolvedValueOnce({
      projectSessionId: PROJECT_ID, projectRevision: '1', programs: [{ branchId: 'b', animationPolicy: 'Static' }],
    });
    const session = { projectSessionId: PROJECT_ID, supports: () => true, latestRevision: '1',
      state: { summary: { projectRevision: '1' }, branchId: 'b',
        linesByBranch: { b: [{ id: 'l', text: '唱', startUs: 0, endUs: 100, tokens: [{ id: 'x', text: '唱' }] }] } } } as unknown as EditorSession;
    const store = new ExportStore(client, session);
    await store.loadPolicies(revision('1'));
    expect(store.timingReview()).toMatchObject({ status: 'fallback', spots: [{ tokenId: 'x' }] });
    await store.loadPolicies(revision('1'));
    expect(store.timingReview()).toMatchObject({ status: 'ready', spots: [] });
    store.dispose();
  });
});
