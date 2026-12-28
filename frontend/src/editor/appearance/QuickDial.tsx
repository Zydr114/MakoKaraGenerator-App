import type { ComponentProps } from 'react';
import { DialField } from '../ui/DialField';
import { NumberField } from '../ui/fields';

type QuickDialProps = Pick<ComponentProps<typeof NumberField>,
  'label' | 'value' | 'min' | 'max' | 'greaterThan' | 'integer' | 'suffix' | 'disabled' | 'onCommit'> & {
  /** 旋钮的常用行程；输入框仍接受属性的完整合法范围。 */
  travel: readonly [number, number];
  step?: number;
};

/** 输入框与旋钮使用相同的显示单位。拖动时覆盖读数，不把手势中间值写进输入草稿。 */
export function QuickDial({ travel, step = 1, ...field }: QuickDialProps) {
  const { label, value, suffix, disabled = false, onCommit } = field;
  return <div className="quick-dial">
    <DialField label={label} value={value} min={Math.min(value, travel[0])} max={Math.max(value, travel[1])}
      step={step} format={n => String(n) + (suffix ?? '')} disabled={disabled} onCommit={onCommit} />
    <NumberField {...field} label={label + '数值'} labelPlacement="none" size="sm" />
  </div>;
}
