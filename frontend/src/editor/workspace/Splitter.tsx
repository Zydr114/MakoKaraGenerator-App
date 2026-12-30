import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { useI18n } from '../i18n';
import { cls } from '../ui/cls';

/**
 * 分隔条：role=separator，指针拖动、方向键（Shift 大步）、Home／End、双击恢复默认。
 * sign：指针往右（往下）移动时值是增（1）还是减（-1）。
 */
export function Splitter(props: {
  className: string;
  orientation: 'vertical' | 'horizontal';
  label: string;
  value: number;
  min: number;
  max: number;
  sign: 1 | -1;
  start: () => number;
  onChange: (px: number) => void;
  onCommit: () => void;
  onReset: () => void;
}) {
  const { t } = useI18n();
  const drag = useRef<{ id: number; origin: number; start: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const vertical = props.orientation === 'vertical';
  const coord = (event: PointerEvent) => (vertical ? event.clientX : event.clientY);

  useEffect(() => {
    if (!dragging) return;
    document.documentElement.dataset.resizing = vertical ? 'col' : 'row';
    return () => {
      delete document.documentElement.dataset.resizing;
    };
  }, [dragging, vertical]);

  const end = () => {
    if (!drag.current) return;
    drag.current = null;
    setDragging(false);
    props.onCommit();
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const step = event.shiftKey ? 40 : 8;
    const keys: Record<string, number> = vertical ? { ArrowLeft: -step, ArrowRight: step } : { ArrowUp: -step, ArrowDown: step };
    let next: number | undefined;
    if (event.key in keys) next = props.value + props.sign * keys[event.key]!;
    else if (event.key === 'Home') next = props.min;
    else if (event.key === 'End') next = props.max;
    // 拦截未使用的方向键、Delete 和未被播放快捷键接管的空格。
    if (next === undefined && !event.key.startsWith('Arrow') && event.key !== ' ' && event.key !== 'Delete') return;
    event.preventDefault();
    event.stopPropagation();
    if (next === undefined) return;
    props.onChange(next);
    props.onCommit();
  };

  return (
    <div
      className={cls('splitter', props.className, dragging && 'dragging')}
      role="separator"
      aria-orientation={props.orientation}
      aria-label={props.label}
      aria-valuenow={props.value}
      aria-valuemin={props.min}
      aria-valuemax={props.max}
      tabIndex={0}
      title={t('workspace.splitter.title')}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { id: event.pointerId, origin: coord(event), start: props.start() };
        setDragging(true);
      }}
      onPointerMove={(event) => {
        const d = drag.current;
        if (!d || d.id !== event.pointerId) return;
        props.onChange(d.start + props.sign * (coord(event) - d.origin));
      }}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
      onDoubleClick={() => {
        props.onReset();
        props.onCommit();
      }}
      onKeyDown={onKeyDown}
    />
  );
}
