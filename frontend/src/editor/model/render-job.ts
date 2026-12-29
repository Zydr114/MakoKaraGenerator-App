// 正式验证与导出任务的文字（W5 设计 §2.3）：阶段、进度比例、报告摘要、失败原因。纯函数，不依赖 React。

import {
  TERMINAL_JOB_STATES,
  normalizeSeverity,
  type BackendDiagnostic,
  type ExportReport,
  type JobProgress,
  type JobResponse,
  type JobState,
  type ValidationIssue,
} from '../../protocol';
import { downloadExtension, formatLabel, recordedFormat } from './export-format';
import { qualityLabel } from './export-readiness';
import { formatBytes } from './media';
import { recordedBackendText } from './render-device';
import { formatFrameRate } from './settings';
import { formatTime } from './time';
import { knownRenderFailureText } from './render-failure-text';

const STAGE_TEXT: Record<string, string> = {
  validating: '验证输入',
  probing: '读取音频',
  'preparing-audio': '准备音轨',
  'separating-vocals': '分离伴奏与人声',
  'separating-lead': '分离主唱与和声',
  'pitching-audio': '处理调性',
  'mixing-audio': '生成音轨配方',
  remuxing: '封装音轨',
  rendering: '渲染',
  muxing: '合成',
  verifying: '校验成片',
  'preparing-result': '整理结果',
  prepared: '整理结果',
  disposing: '收尾',
  committing: '发布',
  completed: '完成',
  failed: '失败',
  cancelled: '已取消',
};

const STATE_TEXT: Record<string, string> = {
  queued: '排队中',
  running: '进行中',
  committing: '正在发布',
  succeeded: '已完成',
  failed: '失败',
  cancelled: '已取消',
  unknown: '结果未知',
};

export function jobStateText(state: string): string {
  return STATE_TEXT[state] ?? state;
}

export function stageText(stage: string): string {
  return STAGE_TEXT[stage] ?? stage;
}

/** 进度的一行：“渲染 · 30/90 帧”；排队时“排队中”。 */
export function progressText(job: Pick<JobResponse, 'state' | 'progress' | 'cancellationRequested'>): string {
  if (job.cancellationRequested && !isTerminal(job.state)) return '正在取消……';
  if (job.state === 'queued') return '排队中（同一时间只跑一个任务，正在等前一个）';
  const progress = job.progress;
  if (!progress) return jobStateText(job.state);
  const stage = stageText(progress.stage);
  const frames = progress.phaseTotalUnits ? ` · ${Math.round((progress.phaseCompletedUnits ?? 0) / progress.phaseTotalUnits * 100)}%`
    : progress.totalFrames > 0 ? ` · ${progress.completedFrames}/${progress.totalFrames} 帧` : '';
  const layer = progress.transparent === undefined ? '' : progress.transparent ? '（透明）' : '（普通）';
  const step = progress.phaseStep && progress.phaseTotalSteps ? `（第 ${progress.phaseStep}/${progress.phaseTotalSteps} 步）` : '';
  const etaSeconds = progress.phaseEtaSeconds;
  const eta = etaSeconds !== undefined && Number.isFinite(etaSeconds) && !isTerminal(job.state)
    ? ` · 预计剩余 ${formatTime(etaSeconds * 1_000_000, { millis: false })}`
    : '';
  return `${stage}${layer}${step}${frames}${eta}`;
}

/** 0～1；没有帧数时为 undefined（不定进度）。 */
export function progressFraction(progress: JobProgress | undefined): number | undefined {
  if (progress?.phaseTotalUnits) return Math.min(1, (progress.phaseCompletedUnits ?? 0) / progress.phaseTotalUnits);
  if (!progress || progress.totalFrames <= 0) return undefined;
  return Math.min(1, progress.completedFrames / progress.totalFrames);
}

export function isTerminal(state: JobState): boolean {
  return TERMINAL_JOB_STATES.has(state);
}

/** 导出页底部操作区的按钮模式：有当前修订成片时突出“下载成片”并附次级“重新导出”；工程改动后突出“重新导出”并保留次级“下载旧成片”。 */
export type ExportFooterMode = 'start' | 'retry' | 'download' | 'staleDownload';

export function exportFooterMode(input: { hasTrack: boolean; running: boolean; hasArtifact: boolean; stale: boolean }): ExportFooterMode {
  if (!input.hasTrack || input.running) return 'start';
  if (input.hasArtifact) return input.stale ? 'staleDownload' : 'download';
  return 'retry';
}

const FAILURE_TEXT: Record<string, string> = {
  exportInputRejected: '工程里还有不满足导出要求的地方（例如某句或某个字没有时间、文本为空，或输出时长没有确定）。后端没有指出是哪一处（G29），请看上面的准备检查。',
  ExportInputRejected: '工程里还有不满足导出要求的地方（例如某句或某个字没有时间、文本为空，或输出时长没有确定）。请检查准备检查与工程设置。',
  WorkerExportInputRejected: '导出参数、画布尺寸、帧率或时长超出后端导出边界，请检查工程设置。',
  exportAudioUnsupported: '音频格式不受支持或文件不可用。请检查音频资源，或取消“含音轨”。',
  ExportAudioUnsupported: '音频格式不受支持或文件不可用。请检查音频资源，或取消“含音轨”。',
  WorkerExportAudioUnsupported: '音频格式或声道不受支持，或音频文件已损坏。请检查或替换音频。',
  WorkerExportAudioDecodeFailed: '音频文件无法解码，可能已损坏。请检查或替换音频。',
  WorkerExportAudioMismatch: '音频文件已变化或校验失败，请重新添加音频后再导出。',
  WorkerExportAudioTooShort: '此任务因音轨长度不足失败，请重新开始导出。',
  WorkerExportRenderFailed: '导出渲染帧时发生异常，未公开新的成片。建议先运行正式验证排查问题效果（WorkerExportRenderFailed）。',
  WorkerExportReportBudgetExceeded: '导出诊断报告超出预算限制，未公开新的成片（WorkerExportReportBudgetExceeded）。',
  WorkerExportArtifactBudgetExceeded: '导出的成片体积超出后端允许的上限，请降低画质、分辨率或时长后重试（WorkerExportArtifactBudgetExceeded）。',
  WorkerExportTimedOut: '导出执行超时，未公开新的成片（WorkerExportTimedOut）。',
  WorkerExportMediaVerificationFailed: '导出生成的视频未通过成片完整性或音画同步校验，未公开新的成片（WorkerExportMediaVerificationFailed）。',
  WorkerExportCompilationFailed: '工程中的效果脚本未能编译通过，无法导出。请检查效果包或先运行正式验证（WorkerExportCompilationFailed）。',
  WorkerExportFailed: '独立导出执行器异常退出或编码失败，未公开新的成片（WorkerExportFailed）。',
  WorkerSessionConflict: '导出执行器会话冲突，请稍后重试（WorkerSessionConflict）。',
  WorkerExportToolUnavailable: '后端缺少可用的 FFmpeg / FFprobe 导出工具（WorkerExportToolUnavailable）。',
  WorkerExportUnavailable: '后端当前未启用受保护的独立导出执行器（WorkerExportUnavailable）。',
  GroupCompositionBudgetExceeded: '画面编排的分组合成或隔离层级超出渲染预算，请精简分组嵌套或图像效果（GroupCompositionBudgetExceeded）。',
  GroupIsolationFailed: '画面编排的分组隔离渲染失败，请检查分组透明度或图像效果配置（GroupIsolationFailed）。',
  CaptureBudgetExceeded: '分组隔离或图像效果捕获尺寸超出预算限制，请检查分辨率与效果配置（CaptureBudgetExceeded）。',
  ShaderProgramFailed: '效果着色器编译或执行失败，请检查效果包或切换渲染设备后重试（ShaderProgramFailed）。',
  ImageEffectDescendantCompositionPending: '图像效果与子节点分组合成存在顺序冲突，请调整画面编排或效果绑定（ImageEffectDescendantCompositionPending）。',
  ProjectRuntimeSourceUnavailable: '工程引用的背景媒体或资源文件不可用，请检查资源状态后重试（ProjectRuntimeSourceUnavailable）。',
  ProjectRuntimeSourceChanged: '导出准备期间工程引用的媒体文件发生变化，请重新开始导出（ProjectRuntimeSourceChanged）。',
  ExportDiskBudgetExceeded: '导出临时目录或可用磁盘空间不足，请清理空间后重试（ExportDiskBudgetExceeded）。',
  validationInputRejected: '工程里还有不满足要求的地方，后端没有指出是哪一处（G29），请看上面的准备检查。',
  revisionConflict: '工程在开始前又改了，请再点一次。',
  quotaExceeded: '后端同时能跑的任务已满，请等前一个任务结束。',
  resourceTooLarge: '工程的渲染输入太大，后端拒绝了。',
  ResourceTooLarge: '工程的渲染输入太大，后端拒绝了。',
  serviceUnavailable: '后端暂时不能执行这个任务。',
  jobCancelled: '任务已取消。',
};

/** 失败原因：先查导出与渲染已知失败码表，其余用后端的 message。 */
export function failureText(code: string | undefined, message: string | undefined): string {
  return (code && (FAILURE_TEXT[code] ?? knownRenderFailureText(code))) || message || (code ? `失败（${code}）` : '失败。');
}

/** 终态任务失败原因：命中已知表返回中文说明；未知但有具体 failureCode 时附加到泛化说明后，避免吞掉根因代码。 */
export function jobFailureText(
  job: Pick<JobResponse, 'failureCode' | 'error'>,
  explicitFailureCode?: string,
): string {
  const specificCode = explicitFailureCode ?? job.failureCode ?? job.error?.failureCode;
  const code = specificCode ?? job.error?.code;
  const text = failureText(code, job.error?.message);
  if (
    specificCode &&
    specificCode !== 'TaskExecutionFailed' &&
    specificCode !== 'taskExecutionFailed' &&
    !text.includes(specificCode) &&
    !FAILURE_TEXT[specificCode] &&
    !knownRenderFailureText(specificCode)
  ) {
    return `${text}（${specificCode}）`;
  }
  return text;
}

/** 导出报告的摘要：尺寸、帧率、帧数、时长、音轨、编码、大小。 */
export function exportReportFacts(report: ExportReport): { label: string; value: string }[] {
  const duration = report.actualVideoDurationUs ?? report.derivedVideoDurationUs;
  const separationDevice = report.audioMatrix?.separationDevice;
  const verificationText =
    report.verificationMode == null
      ? (report.strictlyVerified ? '解码帧数、时长和编码符合要求' : '未确认通过严格校验')
      : report.verificationMode === 'fullDecode'
        ? (report.strictlyVerified ? '完整逐帧解码校验通过' : '未通过完整解码校验')
        : (report.isVerified
          ? `快速容器校验通过${report.verifiedPackets != null ? `（${report.verifiedPackets} 包）` : ''}`
          : '未通过容器校验');
  return [
    { label: '格式', value: `${formatLabel(report.format)}${report.videoCodec ? ` · ${report.videoCodec}` : ''}${report.pixelFormat ? ` · ${report.pixelFormat}` : ''}` },
    ...(recordedFormat(report.format)?.hasAlpha ? [{ label: '透明通道', value: report.hasAlpha ? '成片含透明通道（Alpha）' : '未检测到透明通道' }] : []),
    { label: '画面', value: `${report.width} × ${report.height}，${formatFrameRate({ numerator: report.frameRateNumerator, denominator: report.frameRateDenominator })}` },
    { label: '帧数', value: `${report.framesWritten}/${report.expectedFrames}${report.droppedFrames || report.failedFrames ? `（丢 ${report.droppedFrames}，失败 ${report.failedFrames}）` : ''}` },
    { label: '时长', value: formatTime(Number(duration)) },
    { label: '音轨', value: report.audioIncluded ? `有${report.audioCodec ? `（${report.audioCodec}）` : ''}${report.actualAudioDurationUs ? `，${formatTime(Number(report.actualAudioDurationUs))}` : ''}` : '没有' },
    ...(report.audioIncluded && report.audioDurationUs !== null ? [{ label: '源音频', value: formatTime(Number(report.audioDurationUs)) }] : []),
    ...(recordedFormat(report.format)?.supportsQuality === false ? [] : [{
      label: '质量', value: report.actualQuality === report.requestedQuality ? qualityLabel(report.actualQuality) : `${qualityLabel(report.actualQuality)}（要求${qualityLabel(report.requestedQuality)}）`,
    }]),
    { label: '大小', value: formatBytes(report.mediaSize) ?? `${report.mediaSize} B` },
    { label: '成片校验', value: verificationText },
    { label: '设备', value: recordedBackendText(report.renderBackend) },
    ...(separationDevice ? [{ label: '分离设备', value: separationDevice }] : []),
  ];
}

/** 诊断的一行：“[错误] 代码：说明（位置）”。 */
export function diagnosticText(diagnostic: BackendDiagnostic): string {
  const severity = normalizeSeverity(diagnostic.severity);
  const level = severity === 'error' ? '错误' : severity === 'warning' ? '警告' : '信息';
  const where = diagnostic.occurrence?.location;
  const location = diagnostic.location ? `（${diagnostic.location}）` : where ? `（${where.path}:${where.line}:${where.column}）` : '';
  if (diagnostic.sourceMaterialFailure) {
    const source = diagnostic.sourceMaterialFailure;
    const owner = source.owner;
    const material = owner.sourceMaterial;
    const budget = source.budget;
    const mib = (value: string) => (Number(value) / 1_048_576).toFixed(2);
    const detail = budget ? `；表面 ${budget.currentSurfaces} + ${budget.additionalSurfaces} / ${budget.maximumSurfaces}，估算 ${mib(budget.currentBytes)} + ${mib(budget.additionalBytes)} / ${mib(budget.maximumBytes)} MiB` : '';
    return `[${level}] ${diagnostic.code}：${diagnostic.message}（${owner.path} · ${material.packageId}/${material.exportId} · ${source.stage} · ${formatTime(Number(source.timeUs))}${detail}）`;
  }
  return `[${level}] ${diagnostic.code}：${diagnostic.message}${location}`;
}

/** 正式验证问题的一行：“[错误] 透明 · 0:00.033 · 代码：说明”。 */
export function validationIssueText(issue: ValidationIssue): string {
  const where = issue.location ? `（${issue.location.path}:${issue.location.line}:${issue.location.column}）` : '';
  return `[${issue.isError ? '错误' : '警告'}] ${issue.transparent ? '透明' : '普通'} · ${formatTime(Number(issue.timeUs))} · ${issue.code}${issue.message ? `：${issue.message}` : ''}${where}`;
}

/**
 * 下载的文件名：“工程名.mp4”。响应头里的名字是“MakoKara-<成片 ID>.mp4”，只在工程名为空时用；
 * 扩展名先看响应头，再看内容类型。
 */
export function downloadName(headerName: string | null, projectName: string, contentType: string): string {
  const safe = projectName.trim().replace(/[\\/:*?"<>|]+/g, '-');
  if (!safe && headerName) return headerName;
  return `${safe || 'export'}${downloadExtension(headerName, contentType)}`;
}
