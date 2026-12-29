import { describe, expect, it } from 'vitest';
import { diagnosticText, downloadName, exportFooterMode, exportReportFacts, failureText, jobFailureText, progressFraction, progressText } from '../../src/editor/model/render-job';
import { micros, type ExportReport } from '../../src/protocol';

const report = (overrides: Partial<ExportReport> = {}): ExportReport => ({
  format: 'opaqueMp4', audioIncluded: true, expectedFrames: 90, decodedFrames: 90, framesWritten: 90,
  droppedFrames: 0, failedFrames: 0, width: 1920, height: 1080, frameRateNumerator: 30, frameRateDenominator: 1,
  derivedVideoDurationUs: micros(3_000_000), actualVideoDurationUs: micros(3_000_000),
  audioDurationUs: micros(1_000_000), videoCodec: 'h264', audioCodec: 'aac', pixelFormat: 'yuv420p',
  hasAlpha: false, mediaSize: 1024, sha256: 'a'.repeat(64), warnings: [], diagnostics: [],
  isVerified: true, actualAudioDurationUs: micros(3_000_000), strictlyVerified: true,
  requestedQuality: 'standard', actualQuality: 'standard', ...overrides,
});

describe('导出音轨报告', () => {
  it('WebM 报告区分透明和成片，MOV Animation 不显示无效的质量档位', () => {
    const facts = (format: string) => exportReportFacts(report({ format, hasAlpha: true })).map(f => f.label);
    expect(facts('transparentWebmVp9')).toContain('透明通道');
    expect(facts('opaqueWebmVp9')).not.toContain('透明通道');
    expect(facts('transparentMovAnimation')).toContain('透明通道');
    expect(facts('transparentMovAnimation')).not.toContain('质量');
    expect(downloadName(null, '字幕', 'video/webm')).toBe('字幕.webm');
    expect(downloadName('x.WEBM', '字幕', 'video/mp4')).toBe('字幕.webm');
  });

  it('显示分离阶段进度并从产物 MIME 确定 ZIP 下载名', () => {
    const progress = { stage: 'separating-lead', completedFrames: 0, totalFrames: 90, phaseCompletedUnits: 2, phaseTotalUnits: 5 };
    expect(progressFraction(progress)).toBe(0.4);
    expect(progressText({ state: 'running', progress, cancellationRequested: false })).toBe('分离主唱与和声 · 40%');
    expect(downloadName(null, '示例工程', 'application/zip')).toBe('示例工程.zip');
  });
  it('显示分离步骤和预计剩余时间，结束后隐藏预计剩余时间', () => {
    const progress = {
      stage: 'separating-lead', completedFrames: 0, totalFrames: 90, transparent: false,
      phaseCompletedUnits: 2, phaseTotalUnits: 5, phaseStep: 2, phaseTotalSteps: 3, phaseEtaSeconds: 65,
    };
    expect(progressText({ state: 'running', progress, cancellationRequested: false }))
      .toBe('分离主唱与和声（普通）（第 2/3 步） · 40% · 预计剩余 1:05');
    expect(progressText({ state: 'cancelled', progress, cancellationRequested: true }))
      .toBe('分离主唱与和声（普通）（第 2/3 步） · 40%');
  });
  it('在渲染设备后显示报告记录的分离设备', () => {
    const facts = exportReportFacts(report({
      audioMatrix: {
        outputMode: 'multitrack', separationDevice: 'CUDA', tracks: [], files: [],
        plan: { tracks: [], separationStages: [], stemShifts: [], videoRenderCount: 1, audioEncodeCount: 1, outputFileCount: 1 },
      },
    }));
    expect(facts.slice(-2).map((fact) => fact.label)).toEqual(['设备', '分离设备']);
    expect(facts.at(-1)?.value).toBe('CUDA');
  });
  it('透明通道取自成片报告，不能凭 MOV 文件格式推断', () => {
    const channel = (hasAlpha: boolean) => exportReportFacts(report({ format: 'transparentProRes4444', hasAlpha }))
      .find(fact => fact.label === '透明通道')?.value;
    expect(channel(true)).toContain('成片含透明通道');
    expect(channel(false)).toBe('未检测到透明通道');
    expect(exportReportFacts(report()).some(fact => fact.label === '透明通道')).toBe(false);
  });

  it('只在正式成片报告确认严格校验时显示通过的项目', () => {
    const check = (strictlyVerified: boolean) => exportReportFacts(report({ strictlyVerified }))
      .find(fact => fact.label === '成片校验')?.value;
    expect(check(true)).toContain('解码帧数、时长和编码符合要求');
    expect(check(false)).toBe('未确认通过严格校验');
  });

  it('区分原始音轨和成片音轨的实际时长；纯画面不显示源音频', () => {
    const facts = exportReportFacts(report());
    expect(facts.find((fact) => fact.label === '音轨')?.value).toContain('0:03.000');
    expect(facts.find((fact) => fact.label === '源音频')?.value).toBe('0:01.000');
    const silent = exportReportFacts(report({ audioIncluded: false, audioCodec: null, audioDurationUs: null, actualAudioDurationUs: null }));
    expect(silent.find((fact) => fact.label === '音轨')?.value).toBe('没有');
    expect(silent.some((fact) => fact.label === '源音频')).toBe(false);
  });
});

describe('导出源材质失败', () => {
  it('显示真实源、时刻、阶段与结构预算', () => {
    const text = diagnosticText({
      code: 'ImageSurfaceBudgetExceeded', severity: 'error', message: '源材质执行超过中间表面预算，导出已停止。',
      originKind: 'sourceMaterialFailure',
      sourceMaterialFailure: {
        owner: { path: 'lyricStyle.unsung.fill', region: 'fill', slot: 0,
          sourceMaterial: { packageId: 'package', revision: `sha256:${'a'.repeat(64)}`, exportId: 'ink' }, parametersJson: '{}' },
        stage: 'RenderMaterials', timeUs: '930000', code: 'ImageSurfaceBudgetExceeded',
        budget: { currentSurfaces: 62, additionalSurfaces: 4, maximumSurfaces: 64,
          currentBytes: '1000000', additionalBytes: '262144', maximumBytes: '536870912' },
      },
    });
    expect(text).toContain('lyricStyle.unsung.fill · package/ink · RenderMaterials');
    expect(text).toContain('表面 62 + 4 / 64，估算 0.95 + 0.25 / 512.00 MiB');
    expect(text).toContain('0:00.930');
  });
});

describe('导出页底部按钮模式', () => {
  it('按任务状态与修订新旧区分开始导出、重试、主下载与旧成片下载', () => {
    expect(exportFooterMode({ hasTrack: false, running: false, hasArtifact: false, stale: false })).toBe('start');
    expect(exportFooterMode({ hasTrack: true, running: true, hasArtifact: false, stale: false })).toBe('start');
    expect(exportFooterMode({ hasTrack: true, running: false, hasArtifact: false, stale: false })).toBe('retry');
    expect(exportFooterMode({ hasTrack: true, running: false, hasArtifact: true, stale: false })).toBe('download');
    expect(exportFooterMode({ hasTrack: true, running: false, hasArtifact: true, stale: true })).toBe('staleDownload');
  });
});

describe('导出失败文案', () => {
  it('命中导出与渲染已知失败码并保留未知具体任务 failureCode', () => {
    expect(failureText('WorkerExportReportBudgetExceeded', '独立导出执行器失败，未公开新的成片。')).toContain('WorkerExportReportBudgetExceeded');
    expect(failureText('ImageEffectPartialFusion', '独立导出执行器失败，未公开新的成片。')).toContain('效果叠加范围冲突');
    expect(failureText('ImageEffectPartialFusion', '独立导出执行器失败，未公开新的成片。')).toContain('ImageEffectPartialFusion');
    expect(failureText('CaptureBudgetExceeded', '独立导出执行器失败，未公开新的成片。')).toContain('CaptureBudgetExceeded');
    expect(
      jobFailureText({
        failureCode: 'AuthorCustomFail',
        error: { code: 'taskExecutionFailed', message: '独立导出执行器失败，未公开新的成片。', protocolVersion: '1' },
      }),
    ).toBe('独立导出执行器失败，未公开新的成片。（AuthorCustomFail）');
    expect(
      jobFailureText({
        error: { code: 'taskExecutionFailed', message: '独立导出执行器失败，未公开新的成片。', protocolVersion: '1' },
      }),
    ).toBe('独立导出执行器失败，未公开新的成片。');
  });
});
