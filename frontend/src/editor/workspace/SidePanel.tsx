import { createContext, useContext, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Button as AriaButton } from 'react-aria-components';
import { cls } from '../ui/cls';
import { Icon } from '../ui/Icon';
import { InspectorBar, useInspectorFrame, type InspectorControls } from './FloatingInspector';
import { isOverlaySide, NARROW_WIDTH, widthMode, type LayoutPage, type Side, type WidthMode } from './layout-prefs';

export interface WorkSide {
  /** 栏名：写在窄条上，也是窄条按钮、分隔条的可访问名称。 */
  label: string;
  content: ReactNode;
  /** 常驻时也能收起成窄条（歌词页的逐字预览）；受控，和 onCollapsedChange 一起给。 */
  collapsed?: boolean;
  onCollapsedChange?: (collapsed: boolean) => void;
  /** 暂时定宽（样式库作者草稿的源码页签）：常驻时不能拖，也不改本机记的宽度。 */
  width?: number | undefined;
}

interface SideApi {
  hide: () => void;
}
const SideContext = createContext<SideApi | undefined>(undefined);

/** 栏里的内容收起自己所在的栏：常驻可收起时收成窄条，覆盖面板时关上。不在栏里时是 undefined。 */
export function useWorkSide(): SideApi | undefined {
  return useContext(SideContext);
}

type Placement = 'docked' | 'rail' | 'overlay' | 'floating' | 'none';

function subscribeResize(notify: () => void) {
  window.addEventListener('resize', notify);
  return () => window.removeEventListener('resize', notify);
}

/** 断点切换后重置临时覆盖栏，保留常驻栏的偏好。 */
export function useSidePanels(page: LayoutPage) {
  const mode = useSyncExternalStore(subscribeResize, () => widthMode(window.innerWidth, page));
  const narrow = useSyncExternalStore(subscribeResize, () => window.innerWidth < NARROW_WIDTH);
  const initial = mode === 'rightOverlay' ? 'right' : null;
  const [state, setState] = useState<{ mode: WidthMode; open: Side | null }>({ mode, open: initial });
  if (state.mode !== mode) setState({ mode, open: initial });
  return {
    mode, narrow, open: state.open,
    setOpen: (side: Side | null) => setState({ mode, open: side }),
  };
}

export function placement(side: Side, panel: WorkSide | undefined, mode: WidthMode, open: Side | null): Placement {
  if (!panel) return 'none';
  if (isOverlaySide(mode, side)) return open === side ? 'overlay' : 'rail';
  return panel.collapsed ? 'rail' : 'docked';
}

export function SidePanel({ side, panel, where, mode, setOpen, stage, joined, inspector }: {
  side: Side;
  panel: WorkSide;
  where: Placement;
  mode: WidthMode;
  setOpen: (side: Side | null) => void;
  stage?: boolean;
  joined?: boolean;
  inspector?: InspectorControls | undefined;
}) {
  const { style, frame, area, setDraft } = useInspectorFrame(inspector);
  const folded = where === 'floating' && inspector?.prefs.folded;
  const setVisible = (show: boolean) => {
    if (isOverlaySide(mode, side)) setOpen(show ? side : null);
    else panel.onCollapsedChange?.(!show);
  };
  const hide = useRef(() => setVisible(false));
  hide.current = () => setVisible(false);
  const api = useRef({ hide: () => hide.current() });
  const expanded = where === 'overlay';
  const rail = (where === 'rail' || expanded) && (
    <AriaButton className={cls('work-rail', side, expanded && 'on')} aria-label={panel.label} aria-expanded={expanded}
      onPress={() => setVisible(!expanded)}>
      <Icon name={(side === 'left') === expanded ? 'chevron_left' : 'chevron_right'} />
      <span className="rail-label">{panel.label}</span>
    </AriaButton>
  );

  // 窄条始终位于最外侧，保留键盘导航顺序。断点切换时不卸载内容。
  return <>
    {side === 'left' && rail}
    <div
      className={cls('work-side', side, where, stage && 'stage-zone', joined && 'joins', folded && 'folded')}
      style={style}
      hidden={where === 'rail'}
      {...(expanded || inspector ? { role: 'region', 'aria-label': panel.label } : {})}
    >
      {inspector && <InspectorBar label={panel.label} controls={inspector} frame={frame} area={area} setDraft={setDraft} />}
      <SideContext.Provider value={api.current}>{panel.content}</SideContext.Provider>
    </div>
    {side === 'right' && rail}
  </>;
}
