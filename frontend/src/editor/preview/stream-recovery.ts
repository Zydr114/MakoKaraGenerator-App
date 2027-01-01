import { BackendError, OutcomeUnknownError } from '../../client';
import type { DesktopPreviewBridge, DesktopPreviewEvent, GpuPreviewStreamState } from '../../protocol';

export class QuarantinedStreamError extends Error {
  constructor(readonly failureCode?: string | null, message?: string) {
    super(message ?? (failureCode
      ? `GPU 预览已进入故障隔离（${failureCode}），请重启应用后重试。`
      : 'GPU 预览已进入故障隔离，请重启应用后重试。'));
  }
}

// 仅桌面宿主的 previewDisabled 是进程级终态，跨工程和工坊面板保留。单流隔离不写入此表。
const disabled = new WeakMap<DesktopPreviewBridge, QuarantinedStreamError>();

export function rememberDisabledPreview(bridge: DesktopPreviewBridge, event: DesktopPreviewEvent): void {
  if (event.previewDisabled === true && !disabled.has(bridge)) {
    disabled.set(bridge, new QuarantinedStreamError(event.failureCode, event.code));
  }
}

export function disabledPreview(bridge: DesktopPreviewBridge): QuarantinedStreamError | undefined {
  return disabled.get(bridge);
}

function isQuarantineCode(code: string | null | undefined): boolean {
  return code === 'GpuStreamQuarantined' || code === 'GpuConsumerCompletionUnknown' || code === 'GpuStreamOpenQuarantined';
}

export function isQuarantinedStream(stream: GpuPreviewStreamState): boolean {
  return stream.quarantined === true || isQuarantineCode(stream.failureCode);
}

export function quarantineError(error: unknown): QuarantinedStreamError | undefined {
  if (error instanceof QuarantinedStreamError) return error;
  if (error instanceof BackendError && isQuarantineCode(error.failureCode)) return new QuarantinedStreamError(error.failureCode);
  return undefined;
}

export function isQuotaExceededError(error: unknown): boolean {
  return error instanceof BackendError && (error.code === 'sessionQuotaExceeded' || error.status === 429);
}

export function isAuthorityAmbiguousError(error: unknown): boolean {
  return error instanceof OutcomeUnknownError || isQuotaExceededError(error) ||
    (error instanceof BackendError && error.status >= 500);
}
