import { createContext, useContext, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from 'react';
import { Button as AriaButton } from 'react-aria-components';
import { useI18n } from '../i18n';
import { Button, IconButton } from '../ui/Button';
import { cls } from '../ui/cls';
import { Icon } from '../ui/Icon';
import { isEditing } from '../ui/is-editing';
import { InspectorBar, useInspectorFrame, type InspectorControls } from './FloatingInspector';
import { isOverlaySide, NARROW_WIDTH, widthMode, type LayoutPage, type PinPlacement, type Side, type WidthMode } from './layout-prefs';

export interface WorkSide {
  /** 栏名：写在窄条上，也是窄条按钮、分隔条的可访问名称。 */
  label: string;
  content: ReactNode;
  /** 可选的精简控件，完整内容在切换时保持挂载。 */
  quickPanel?: ReactNode;
  /** 受控面板（快编歌词行）由用户决定是否收起，不随窗口断点自动折叠。 */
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

type Placement = 'docked' | 'rail' | 'overlay' | 'floating' | 'bottom' | 'none';

function subscribeResize(notify: () => void) {
  window.addEventListener('resize', notify);
  return () => window.removeEventListener('resize', notify);
}

/** 断点切换后重置临时覆盖栏，保留常驻栏的偏好。 */
export function useSidePanels(page: LayoutPage, keepRight: boolean) {
  const mode = useSyncExternalStore(subscribeResize, () => widthMode(window.innerWidth, page, keepRight));
  const narrow = useSyncExternalStore(subscribeResize, () => window.innerWidth < NARROW_WIDTH);
  const windowHeight = useSyncExternalStore(subscribeResize, () => window.innerHeight);
  const initial = mode === 'rightOverlay' ? 'right' : null;
  const [state, setState] = useState<{ mode: WidthMode; open: Side | null }>({ mode, open: initial });
  if (state.mode !== mode) setState({ mode, open: initial });
  return {
    mode, narrow, windowHeight, open: state.open,
    setOpen: (side: Side | null) => setState({ mode, open: side }),
  };
}

export function placement(side: Side, panel: WorkSide | undefined, mode: WidthMode, open: Side | null): Placement {
  if (!panel) return 'none';
  if (!panel.onCollapsedChange && isOverlaySide(mode, side)) return open === side ? 'overlay' : 'rail';
  return panel.collapsed ? 'rail' : 'docked';
}

function stopPanelShortcuts(event: KeyboardEvent) {
  if (event.key === ' ' || event.key === 'Delete' || event.key.startsWith('Arrow')) event.stopPropagation();
}

export function SidePanel({ side, panel, where, mode, setOpen, stage, joined, inspector, onPin, onQuickPanel, quickStrip, onInspector }: {
  side: Side;
  panel: WorkSide;
  where: Placement;
  mode: WidthMode;
  setOpen: (side: Side | null) => void;
  stage?: boolean;
  joined?: boolean;
  inspector?: InspectorControls | undefined;
  onPin?: ((placement: PinPlacement) => void) | undefined;
  onQuickPanel?: ((show: boolean) => void) | undefined;
  quickStrip?: boolean;
  onInspector?: ((show: boolean) => void) | undefined;
}) {
  const { t } = useI18n();
  const { style, frame, area, setDraft } = useInspectorFrame(inspector);
  const folded = where === 'floating' && inspector?.prefs.folded;
  const regionId = useId();
  const region = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const setVisible = (show: boolean) => {
    if (onPin && where !== 'docked') onPin(show ? 'overlay' : 'rail');
    else if (panel.onCollapsedChange) panel.onCollapsedChange(!show);
    else if (isOverlaySide(mode, side)) setOpen(show ? side : null);
  };
  const hide = useRef(() => setVisible(false));
  hide.current = () => setVisible(false);
  const api = useRef({ hide: () => hide.current() });
  const expanded = where === 'overlay';
  const peeking = !!onPin && expanded;
  const quick = where === 'bottom';
  const hidden = where === 'rail' || where === 'none';
  // 右侧窄条在内容之后。键盘展开后把焦点移到面板开头，便于继续 Tab。
  useLayoutEffect(() => {
    if (peeking && document.activeElement === opener.current) region.current?.focus();
  }, [peeking]);
  const collapse = () => {
    setVisible(false);
    opener.current?.focus();
  };
  const rail = (where === 'rail' || expanded) && (
    <AriaButton ref={opener} className={cls('work-rail', side, expanded && 'on')} aria-label={panel.label}
      aria-expanded={expanded} aria-controls={regionId} onKeyDown={stopPanelShortcuts} onPress={() => setVisible(!expanded)}>
      <Icon name={(side === 'left') === expanded ? 'chevron_left' : 'chevron_right'} />
      <span className="rail-label">{panel.label}</span>
    </AriaButton>
  );

  // 窄条始终位于最外侧，保留键盘导航顺序。断点切换时不卸载内容。
  return <>
    {side === 'left' && rail}
    {quickStrip && (
      <section className="work-side quick-strip" aria-label={t('workspace.side.quickPanelAria', { label: panel.label })} onKeyDown={stopPanelShortcuts}>
        <div className="quick-body">{panel.quickPanel}</div>
        {onInspector && <Button className="quick-toggle" icon="tune" aria-controls={regionId} aria-expanded={!hidden}
          onPress={() => onInspector(hidden)}>
          {t('workspace.side.detailedParams')}
        </Button>}
      </section>
    )}
    <div
      ref={region} id={regionId}
      className={cls('work-side', side, where, stage && 'stage-zone', joined && 'joins', folded && 'folded')}
      style={style}
      hidden={hidden}
      {...(expanded || inspector || onPin || onQuickPanel || quickStrip ? { role: 'region', 'aria-label': panel.label } : {})}
      tabIndex={peeking ? -1 : undefined}
      onKeyDown={peeking ? event => {
        if (event.target === event.currentTarget) stopPanelShortcuts(event);
        if (event.key !== 'Escape' || event.defaultPrevented || isEditing(event.nativeEvent)) return;
        event.preventDefault();
        event.stopPropagation();
        collapse();
      } : undefined}
    >
      {onQuickPanel && <div className="quick-bar" onKeyDown={stopPanelShortcuts}>
        <div className="inspector-title"><span>{panel.label}</span></div>
        <Button size="sm" variant="text" icon={quick ? 'splitscreen' : 'tune'}
          onPress={() => onQuickPanel(!quick)}>
          {quick ? t('workspace.side.detailedParams') : t('workspace.side.quickPanel')}
        </Button>
      </div>}
      {quick && <div className="quick-body">{panel.quickPanel}</div>}
      {onPin && <div className="pin-bar" onKeyDown={stopPanelShortcuts}>
        <div className="inspector-title"><span>{panel.label}</span></div>
        <Button size="sm" variant="text" icon="keep" aria-label={t(expanded ? 'workspace.side.pinAria' : 'workspace.side.unpinAria', { label: panel.label })}
          onPress={() => onPin(expanded ? 'docked' : 'overlay')}>
          {expanded ? t('workspace.side.pin') : t('workspace.side.unpin')}
        </Button>
        {expanded && <IconButton label={t('workspace.side.collapseAria', { label: panel.label })} icon="chevron_right" size="sm" onPress={collapse} />}
      </div>}
      {inspector && <InspectorBar label={panel.label} controls={inspector} frame={frame} area={area} setDraft={setDraft} />}
      <SideContext.Provider value={api.current}>{panel.content}</SideContext.Provider>
    </div>
    {side === 'right' && rail}
  </>;
}
