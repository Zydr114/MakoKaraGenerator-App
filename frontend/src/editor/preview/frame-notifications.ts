import type { DesktopPreviewEvent, GpuDiagnosticsSummary, GpuPreviewStreamState } from '../../protocol';

// Worker JSON 中无诊断时是 null，IPC 传来的相同诊断也不是同一对象。
export function sameDiagnostics(a?: GpuDiagnosticsSummary | null, b?: GpuDiagnosticsSummary | null): boolean {
  if (!a || !b) return !a && !b;
  if (a === b) return true;
  return a.total === b.total && a.warningCount === b.warningCount && a.errorCount === b.errorCount
    && a.truncated === b.truncated && a.items.length === b.items.length
    && a.items.every((item, i) => {
      const other = b.items[i]!;
      return item.severity === other.severity && item.code === other.code && item.message === other.message
        && item.sourceId === other.sourceId && item.stage === other.stage;
    });
}

/**
 * 桌面 IPC 可能先于 HTTP 换源回执抵达。仅在请求在途时暂存同流事件，
 * 等回执确认实际代次。失败是终态，后到的画面不能将它覆盖。
 */
export class InputReplacementEvents {
  private readonly events = new Map<string, DesktopPreviewEvent>();

  constructor(private readonly previous: GpuPreviewStreamState) {}

  remember(event: DesktopPreviewEvent): void {
    const generation = event.inputGeneration;
    if (generation === undefined || generation === this.previous.inputGeneration
        || event.streamId !== this.previous.streamId || event.producerEpoch !== this.previous.producerEpoch) return;
    const previous = this.events.get(generation);
    if (event.type === 'failed' || (event.type === 'drawn' && event.timeUs !== undefined && previous?.type !== 'failed')
        || (event.type === 'paused-frame-dropped' && !previous)) this.events.set(generation, event);
  }

  confirmed(stream: GpuPreviewStreamState): DesktopPreviewEvent | undefined {
    if (stream.streamId === this.previous.streamId && stream.producerEpoch === this.previous.producerEpoch
        && stream.poolGeneration === this.previous.poolGeneration) return this.events.get(stream.inputGeneration);
  }
}

/** 只合并画面已经显示后的播放时间通知。原生绘制和租约释放仍然逐帧完成。 */
export class FrameNotifications {
  private previous: DesktopPreviewEvent | undefined;
  private lastMs = 0;

  shouldPublish(event: DesktopPreviewEvent, view: { status: string; diagnostics?: GpuDiagnosticsSummary }, playing: boolean): boolean {
    if (!playing) {
      this.previous = undefined;
      return true;
    }
    const now = performance.now();
    const prev = this.previous;
    if (prev && view.status === 'ready' && now - this.lastMs < 80
        && prev.streamId === event.streamId && prev.producerEpoch === event.producerEpoch
        && prev.inputGeneration === event.inputGeneration && prev.timelineResetId === event.timelineResetId
        && prev.controlSeq === event.controlSeq && sameDiagnostics(view.diagnostics, event.diagnostics)) return false;
    this.previous = event;
    this.lastMs = now;
    return true;
  }
}
