import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { useI18n } from '../i18n';
import { framePoint, pixelAt, type FrozenFrame, type Point } from '../model/frame-sample';
import { formatColor } from '../model/settings';
import { Button } from './Button';
import { isImeKey } from './is-editing';

interface Sampling {
  frame?: FrozenFrame;
  error?: string;
}

/** 在弹窗自己的焦点域内只绘制快照。指针移动只读字节数组和 11×11 的放大区。 */
export function FrameSampler({ sample, finish }: { sample: Sampling; finish: (value?: string) => void }) {
  const { t } = useI18n();
  const root = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const lens = useRef<HTMLCanvasElement>(null);
  const [point, setPoint] = useState<Point>({ x: 0, y: 0 });
  const pixels = sample.frame?.pixels;
  const value = pixels ? formatColor(pixelAt(pixels, point)) : undefined;
  useLayoutEffect(() => {
    root.current?.focus();
    if (pixels) {
      canvas.current?.getContext('2d')?.putImageData(pixels, 0, 0);
      setPoint({ x: Math.floor(pixels.width / 2), y: Math.floor(pixels.height / 2) });
    }
  }, [pixels]);
  useLayoutEffect(() => {
    const context = lens.current?.getContext('2d');
    if (!canvas.current || !context) return;
    context.clearRect(0, 0, 110, 110);
    context.imageSmoothingEnabled = false;
    context.drawImage(canvas.current, point.x - 5, point.y - 5, 11, 11, 0, 0, 110, 110);
  }, [point, pixels]);

  return <div tabIndex={0} ref={root} className="frame-sampler" role="group" aria-label={t('ui.frameSampler.ariaLabel')}
    onKeyDownCapture={event => {
      if (event.target !== root.current && event.key !== 'Escape') return;
      event.stopPropagation();
      if (isImeKey(event.nativeEvent)) return;
      if (event.key === 'Escape') { event.preventDefault(); finish(); return; }
      if (!pixels || event.target !== root.current) return;
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); finish(value); return; }
      const step = event.shiftKey ? 10 : 1;
      const dx = event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0;
      const dy = event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0;
      if (!dx && !dy) return;
      event.preventDefault();
      setPoint({ x: Math.min(pixels.width - 1, Math.max(0, point.x + dx)), y: Math.min(pixels.height - 1, Math.max(0, point.y + dy)) });
    }}>
    <span className="hint" role="status">{sample.error ?? sample.frame?.label ?? t('ui.frameSampler.freezing')}</span>
    {pixels && <>
      <div className="pixel-source">
        <canvas ref={canvas} width={pixels.width} height={pixels.height} aria-label={t('ui.frameSampler.frozenFrameAria')}
          onPointerMove={event => {
            const p = framePoint(event.currentTarget.getBoundingClientRect(), pixels, event.clientX, event.clientY);
            if (p) setPoint(p);
          }}
          onClick={event => {
            const p = framePoint(event.currentTarget.getBoundingClientRect(), pixels, event.clientX, event.clientY);
            if (p) finish(formatColor(pixelAt(pixels, p)));
          }} />
        <i style={{ left: (point.x + .5) / pixels.width * 100 + '%', top: (point.y + .5) / pixels.height * 100 + '%' }} />
      </div>
      <div className="sample-detail">
        <div className="sample-lens"><canvas width="110" height="110" ref={lens} aria-hidden /></div>
        <div>
          <span className="color-picker-swatch" style={{ '--picker-color': value } as CSSProperties} />
          <output>{value}</output>
          <div className="hint">X {point.x}　Y {point.y}</div>
        </div>
      </div>
      <span className="hint">{t('ui.frameSampler.hint')}</span>
    </>}
    <div className="picker-actions">
      <Button size="sm" variant="text" onPress={() => finish()}>{t('ui.frameSampler.cancel')}</Button>
      {pixels && <Button size="sm" variant="filled" onPress={() => finish(value)}>{t('ui.frameSampler.pick')}</Button>}
    </div>
  </div>;
}
