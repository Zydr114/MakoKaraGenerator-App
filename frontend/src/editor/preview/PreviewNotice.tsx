import { useState } from 'react';
import type { GpuDiagnosticsSummary } from '../../protocol';
import { Button } from '../ui/Button';
import { cls } from '../ui/cls';
import { Dialog } from '../ui/Dialog';
import { Icon } from '../ui/Icon';

/** 画面外只占一行。打开详情时留住这一帧的完整错误，后续播放恢复也能继续读取。 */
export function PreviewNotice({ error, measurementError, diagnostics, waitingForFrame, onRetry, onRetryMeasurement }: {
  error?: string | undefined;
  measurementError?: string | undefined;
  diagnostics?: GpuDiagnosticsSummary | undefined;
  waitingForFrame?: boolean;
  onRetryMeasurement?: (() => void) | undefined;
  onRetry?: (() => void) | undefined;
}) {
  const [details, setDetails] = useState<string>();
  const message = error || measurementError;
  const waiting = waitingForFrame ? '新画面尚未显示，已自动重试一次。' : undefined;
  const counts = diagnostics?.total ? `渲染诊断 · ${diagnostics.warningCount} 个警告，${diagnostics.errorCount} 个错误` : undefined;
  const summary = message === 'GraphOutputBudgetExceeded'
    ? '效果输出超出预算（GraphOutputBudgetExceeded）' : message || waiting || counts;
  if (!summary && !details) return null;
  const failed = !!(message || diagnostics?.errorCount);
  const close = () => setDetails(undefined);
  const showDetails = () => {
    const lines = [error, measurementError, waiting, counts];
    for (const item of diagnostics?.items ?? []) {
      const context = [item.code, item.stage, item.sourceId].filter(Boolean).join(' · ');
      lines.push(`${context}\n${item.message}`);
    }
    if (diagnostics?.truncated) lines.push('其余诊断已省略。');
    setDetails([...new Set(lines.filter(Boolean))].join('\n\n'));
  };

  return <>
    {summary && <div className={cls('preview-notice', failed && 'preview-error', measurementError && 'canvas-status err')}>
      <Icon name={failed ? 'error' : 'warning'} filled />
      <span className="preview-notice-summary" role={failed ? 'alert' : 'status'}>{summary}</span>
      <Button size="sm" variant="text" onPress={showDetails} aria-label="查看预览详情" aria-haspopup="dialog">详情</Button>
      {measurementError && onRetryMeasurement && <Button size="sm" variant="text" onPress={onRetryMeasurement}>重新测量</Button>}
      {onRetry && <Button size="sm" variant="text" className="preview-retry" onPress={onRetry}>重试</Button>}
    </div>}
    <Dialog open={!!details} title="预览详情" onClose={close}
      actions={<Button variant="filled" onPress={close}>关闭</Button>}>
      <div className="preview-notice-detail">{details}</div>
    </Dialog>
  </>;
}
