import type { ComponentProps } from 'react';
import { useSkin } from '../theme/SkinProvider';
import { NumberField } from './fields';

/** 检查器内的可调数值。其他表单（如导出尺寸和时间码）保留普通输入行为。 */
export function InspectorNumberField({ step = 1, ...field }: Omit<ComponentProps<typeof NumberField>, 'scrub'> & { step?: number }) {
  const scrub = useSkin().layout.inspector?.numberControl === 'scrub';
  return <NumberField {...field} scrub={scrub ? { step } : undefined} />;
}
