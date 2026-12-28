import type { CSSProperties } from 'react';
import type { IconName } from '../theme/icons';
import { SKINS } from '../theme/skin';
import { useSkin } from '../theme/SkinProvider';

export type { IconName } from '../theme/icons';

export function Icon(props: {
  name: IconName;
  /** 用填充版（有的话），例如当前页签。 */
  filled?: boolean;
  className?: string;
  style?: CSSProperties;
  /** 给出时作为有意义的图片朗读；缺省是装饰图标，读屏跳过。 */
  label?: string;
}) {
  const icons = SKINS[useSkin().id].icons;
  const filled = props.filled ? icons.paths[`${props.name}-fill`] : undefined;
  return (
    <svg
      className={props.className ? `ic ${props.className}` : 'ic'}
      style={props.style}
      viewBox={icons.viewBox}
      {...(props.label ? { role: 'img', 'aria-label': props.label } : { 'aria-hidden': true })}
    >
      <path d={filled ?? icons.paths[props.name]} {...(filled ? undefined : icons.line)} />
    </svg>
  );
}
