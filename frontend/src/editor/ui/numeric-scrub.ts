import { useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import { useI18n } from '../i18n';
import { compareJsonNumbers, isJsonNumber } from '../model/json-text';

export interface NumericScrub {
  step: number;
  min?: number;
  max?: number;
  integer?: boolean;
}

interface Drag {
  id: number;
  input: HTMLInputElement;
  x: number;
  distance: number;
  next?: string;
}

function decimals(value: number) {
  const [mantissa, exponent] = String(value).split('e');
  return Math.max(0, (mantissa!.split('.')[1]?.length ?? 0) - Number(exponent ?? 0));
}

function adjusted(base: number, distance: number, { step, min, max, integer }: NumericScrub) {
  const ticks = Math.trunc(distance / 4);
  if (!ticks) return base;
  // 始终从按下时的值计算，保留原值的小数位，去掉 0.1 + 0.2 一类浮点尾数。
  const precision = Math.min(100, Math.max(decimals(base), decimals(step)));
  const next = Number((base + ticks * step).toFixed(precision));
  const low = min ?? -Number.MAX_SAFE_INTEGER;
  const high = max ?? Number.MAX_SAFE_INTEGER;
  return Math.max(integer ? Math.ceil(low) : low, Math.min(integer ? Math.floor(high) : high, next));
}

/** 未聚焦的数值框可横拖。预览与输入草稿分开，放开才向原控件提交一次。 */
export function useNumericScrub(raw: string, config: NumericScrub | undefined, commit: (value: string) => void) {
  const { t } = useI18n();
  const drag = useRef<Drag | null>(null);
  const [preview, setPreview] = useState<string>();
  const active = preview !== undefined;
  const cancel = (event?: PointerEvent) => {
    const d = drag.current;
    if (!d || (event && d.id !== event.pointerId)) return;
    drag.current = null;
    if (d.input.hasPointerCapture(d.id)) d.input.releasePointerCapture(d.id);
    setPreview(undefined);
  };
  useLayoutEffect(() => cancel(), [raw, config?.step, config?.min, config?.max, config?.integer]);
  useLayoutEffect(() => {
    if (!active) return;
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Shift') return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Escape') cancel();
    };
    const blur = () => cancel();
    window.addEventListener('keydown', key, true);
    window.addEventListener('blur', blur);
    return () => {
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('blur', blur);
    };
  }, [active]);

  if (!config || !Number.isFinite(config.step) || config.step <= 0) return;
  const base = Number(raw);
  // 包参数可能是 Int64 或高精度小数，不能无损往返时只允许原文编辑。
  if (!isJsonNumber(raw) || Math.abs(base) > Number.MAX_SAFE_INTEGER || compareJsonNumbers(raw, String(base)) !== 0) return;
  if (config.integer && (!Number.isInteger(base) || !Number.isInteger(config.step))) return;
  const hint = t('ui.numericScrub.hint');
  return {
    value: preview ?? raw,
    input: {
      'data-scrub': true,
      'data-scrubbing': active || undefined,
      'aria-description': hint,
      title: hint,
      onPointerDown(event: PointerEvent<HTMLInputElement>) {
        const input = event.currentTarget;
        if (drag.current || event.button !== 0 || document.activeElement === input) return;
        event.preventDefault();
        input.setPointerCapture(event.pointerId);
        drag.current = { id: event.pointerId, input, x: event.clientX, distance: 0 };
        setPreview(raw);
      },
      onPointerMove(event: PointerEvent<HTMLInputElement>) {
        const d = drag.current;
        if (!d || d.id !== event.pointerId) return;
        d.distance += (event.clientX - d.x) / (event.shiftKey ? 4 : 1);
        d.x = event.clientX;
        if (d.next === undefined && Math.abs(d.distance) < 4) return;
        const next = adjusted(base, d.distance, config);
        d.next = next === base || Math.abs(next) > Number.MAX_SAFE_INTEGER ? raw : String(next);
        setPreview(d.next);
      },
      onPointerUp(event: PointerEvent<HTMLInputElement>) {
        const d = drag.current;
        if (!d || event.pointerId !== d.id) return;
        cancel(event);
        if (d.next === undefined) {
          d.input.focus({ preventScroll: true });
          d.input.select();
        } else if (d.next !== raw) commit(d.next);
      },
      onPointerCancel: cancel,
      onLostPointerCapture: cancel,
    },
  };
}
