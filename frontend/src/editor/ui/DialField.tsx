import { useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';
import { useI18n } from '../i18n';
import { cls } from './cls';
import '../theme/dial.css';

interface DialFieldProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  format: (value: number) => string;
  onCommit: (value: number) => void;
  disabled?: boolean;
  className?: string;
}

const marks = Array.from({ length: 21 }, (_, i) => i);

function snap(value: number, min: number, max: number, step: number) {
  if (value <= min) return min;
  if (value >= max) return max;
  const n = min + Math.round((value - min) / step) * step;
  // 消除小数步进产生的浮点尾数，整数保留原精度。
  return Math.max(min, Math.min(max, Number.isInteger(n) ? n : Number(n.toPrecision(15))));
}

/** 旋钮采用垂直相对拖动。手势内只更新读数，松手时一次提交。 */
export function DialField({ label, value, min, max, step, format, onCommit, disabled, className }: DialFieldProps) {
  const { t } = useI18n();
  const hint = t('ui.dial.hint');
  const drag = useRef<{ id: number; y: number; raw: number; next: number } | null>(null);
  const [preview, setPreview] = useState<number>();
  const locked = disabled || !(max > min && step > 0);
  const shown = preview ?? value;
  const text = format(shown);
  const fraction = max > min ? Math.max(0, Math.min(1, (shown - min) / (max - min))) : 0;
  const cancel = () => {
    drag.current = null;
    setPreview(undefined);
  };
  useLayoutEffect(cancel, [value, min, max, step, locked]);

  const end = (event: PointerEvent) => {
    const d = drag.current;
    if (!d || d.id !== event.pointerId) return;
    cancel();
    if (!locked && event.type === 'pointerup' && d.next !== value) onCommit(d.next);
  };
  const keyDown = (event: KeyboardEvent) => {
    let next: number;
    switch (event.key) {
      case 'Escape':
        if (!drag.current) return;
        event.stopPropagation();
        event.preventDefault();
        cancel();
        return;
      case 'ArrowUp': case 'ArrowRight': next = value + step; break;
      case 'ArrowDown': case 'ArrowLeft': next = value - step; break;
      case 'PageUp': next = value + step * 10; break;
      case 'PageDown': next = value - step * 10; break;
      case 'Home': next = min; break;
      case 'End': next = max; break;
      // 阻止误删和未被播放快捷键接管的空格滚动页面。
      case 'Delete': case ' ':
        event.stopPropagation();
        event.preventDefault();
        return;
      default: return;
    }
    event.stopPropagation();
    event.preventDefault();
    if (locked || drag.current) return;
    const adjusted = snap(next, min, max, step);
    if (adjusted !== value) onCommit(adjusted);
  };

  return (
    <span
      className={cls('dial-field', className)}
      role="slider"
      tabIndex={locked ? -1 : 0}
      aria-label={label}
      aria-orientation="vertical"
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={shown}
      aria-valuetext={text}
      aria-description={hint}
      aria-disabled={locked}
      data-dragging={preview !== undefined || undefined}
      title={hint}
      onKeyDown={keyDown}
      onBlur={cancel}
      onPointerDown={event => {
        if (locked || event.button !== 0 || drag.current) return;
        event.preventDefault();
        event.currentTarget.focus({ preventScroll: true });
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { id: event.pointerId, y: event.clientY, raw: value, next: value };
        setPreview(value);
      }}
      onPointerMove={event => {
        const d = drag.current;
        if (!d || d.id !== event.pointerId || d.y === event.clientY) return;
        // 分段累积未取整的增量，拖动中按下 Shift 时保持连续，碰边后反向拖动立即生效。
        const delta = (d.y - event.clientY) * (max - min) / (event.shiftKey ? 1400 : 140);
        d.y = event.clientY;
        d.raw = Math.max(min, Math.min(max, d.raw + delta));
        d.next = snap(d.raw, min, max, step);
        setPreview(d.next);
      }}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
    >
      <span className="dial-face" aria-hidden>
        <svg viewBox="0 0 54 54">
          {marks.map(i => (
            <path key={i} transform={`rotate(${i * 13.5 - 135} 27 27)`}
              className={cls(i % 5 === 0 && 'major', i <= fraction * 20 && 'lit')}
              d={i % 5 === 0 ? 'M27 1v4' : 'M27 1v2.5'} />
          ))}
        </svg>
        <span className="dial-cap" style={{ '--dial-angle': `${fraction * 270 - 135}deg` } as CSSProperties} />
      </span>
      <span className="dial-value" aria-hidden>{text}</span>
    </span>
  );
}
