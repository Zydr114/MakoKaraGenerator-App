import { createContext, useContext, type CSSProperties, type ReactNode } from 'react';
import type { IconName } from '../theme/icons';
import { DEFAULT_SKIN, SKINS } from '../theme/skin';
import { themeStore } from '../theme/theme-store';
import { useObservableSelector } from './hooks';

export type { IconName } from '../theme/icons';

const IconContext = createContext(SKINS[DEFAULT_SKIN].icons);

/** 每个根仅订阅一次。切换图标无需重建编辑器，门户里的弹窗也会收到更新。 */
export function IconProvider({ children }: { children: ReactNode }) {
  const skin = useObservableSelector(themeStore().state$, (state) => state.skin);
  return <IconContext value={SKINS[skin].icons}>{children}</IconContext>;
}

export function Icon(props: {
  name: IconName;
  /** 用填充版（有的话），例如当前页签。 */
  filled?: boolean;
  className?: string;
  style?: CSSProperties;
  /** 给出时作为有意义的图片朗读；缺省是装饰图标，读屏跳过。 */
  label?: string;
}) {
  const icons = useContext(IconContext);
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
