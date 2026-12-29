import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { SidePanel, type WorkSide, placement, useSidePanels } from './SidePanel';
import { Splitter } from './Splitter';
import { PreviewHintSlot } from './StatusBar';
import { useSkin } from '../theme/SkinProvider';
import { workspaceLayout } from '../theme/layout';
import { useWorkspaceSizes } from './useWorkspaceSizes';
import { TimelineHeight } from '../timeline/timeline-size';
import { cls } from '../ui/cls';
import { Icon } from '../ui/Icon';
import {
  clampSide,
  clampTimeline,
  initialSide,
  NARROW_WIDTH,
  RAIL_WIDTH,
  SIDE_LIMITS,
  TIMELINE_LIMITS,
  type LayoutPage,
  type PinPlacement,
} from './layout-prefs';
import '../theme/workspace.css';

export { useWorkSide, type WorkSide } from './SidePanel';

/** 左栏或左侧窄条始终占满时间轴上方的高度，不受快捷面板开关影响，避免临界尺寸来回切换。 */
function useQuickPanelSpace(grid: RefObject<HTMLDivElement | null>, enabled: boolean, leftDocked: boolean, minHeight: number) {
  const [fits, setFits] = useState(true);
  useLayoutEffect(() => {
    if (!enabled) return;
    const side = grid.current?.querySelector<HTMLElement>(leftDocked ? '.work-side.left' : '.work-rail.left');
    if (!side) return;
    const check = () => setFits(side.clientHeight >= minHeight);
    check();
    const observer = new ResizeObserver(check);
    observer.observe(side);
    return () => observer.disconnect();
  }, [enabled, grid, leftDocked, minHeight]);
  return enabled && fits;
}

export interface WorkLayoutProps {
  page: LayoutPage;
  /** 页面根节点的类名（workspace、orchestration、appearance、picture、library），冒烟脚本靠它找页面。 */
  className: string;
  /** 幕后那一块：歌词页合并中右栏时中栏即画布；编排、外观也是中栏（连成 T 形或右侧无缝拼接）。 */
  stage: 'center' | 'right';
  left: WorkSide;
  center: ReactNode;
  /** 可选右栏：歌词页重构后合并中右栏给动态画布，不传 right 即铺满右侧全部宽度。 */
  right?: WorkSide | undefined;
  /** 面板上面的一整条（样式库的返回栏）。 */
  top?: ReactNode;
  /** 底部区：播放条、时间轴等；样式库没有底部区，幕后那一块不往下拼接。 */
  dock?: ReactNode;
  /** 底部区里有时间轴时才能拖高度。 */
  timeline?: boolean;
  status: ReactNode;
  /** 不占位置的东西（对话框）。 */
  children?: ReactNode;
}

/**
 * 工作区布局（界面改版 §2.6）：左栏、中栏、右栏三块面板，下面一整条底部区，最下面是状态栏。
 * - 面板之间的缝就是分隔条：拖动改宽度，双击恢复默认，按风格和页面记在本机；
 * - 幕后那一块向下伸进缝里，和底部区连成一整块，接缝处补内凹圆角；
 * - 窗口变窄时栏改为覆盖面板：平时是一条 40px 的窄条，点开浮在中栏上；拼接退化为单独的底部区。
 */
export function WorkLayout(props: WorkLayoutProps) {
  const { page } = props;
  const skin = useSkin();
  const layout = workspaceLayout(skin.layout, page);
  const { sizes, latest, resize, commit } = useWorkspaceSizes(skin.id, page, layout);
  // 受控收起和临时定宽优先。联动布局始终停靠右栏，包括快捷控件因高度不足或数据加载而暂时不可用时。
  const flexible = props.stage === 'center' && !!props.right && props.right.width === undefined && !props.right.onCollapsedChange
    && !props.right.collapsed;
  const linked = flexible && layout.quickPanel === 'linked' && !sizes.inspector && !sizes.pin;
  const { mode, narrow, pictureHeight, open, setOpen } = useSidePanels(page, linked);
  const short = pictureHeight !== undefined && pictureHeight <= 800;
  const [target, setTarget] = useState<HTMLSpanElement | null>(null);
  const hintSlot = useMemo(() => short ? { target, setTarget } : null, [short, target]);
  const left = placement('left', props.left, mode, open);
  const baseRight = placement('right', props.right, mode, open);
  const center = useRef<HTMLDivElement>(null);
  // 画面页中等宽度只允许左侧覆盖。暂时停靠右栏，不覆盖宽屏时记住的浮窗或固定偏好。
  const adjustable = baseRight === 'docked' && flexible && (page !== 'picture' || mode === 'docked');
  const inspector = adjustable ? sizes.inspector : undefined;
  const pin = adjustable ? sizes.pin : undefined;
  const setPin = (pin: PinPlacement) => { resize({ pin }); commit(); };
  const grid = useRef<HTMLDivElement>(null);
  const dismiss = useEffectEvent(() => setPin('rail'));
  useEffect(() => {
    const node = grid.current;
    if (!node || pin !== 'overlay') return;
    // 共享预览由工作区外的 React 门户挂载。按 DOM 边界监听，既包含预览又排除弹出菜单。
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Element && !event.target.closest('.work-side.right, .work-rail.right')) dismiss();
    };
    node.addEventListener('pointerdown', outside, true);
    return () => node.removeEventListener('pointerdown', outside, true);
  }, [pin]);
  const hasDock = props.dock !== undefined;
  const persistent = linked || sizes.showInspector !== undefined;
  // 画面页还要容纳画布工具和预览标题。联动区让位后右栏内的分组选择器会接替它。
  const fits = useQuickPanelSpace(grid, flexible && hasDock && props.right?.quickPanel != null
    && (page !== 'picture' || (!short && !narrow))
    && (persistent || (adjustable && left === 'docked' && sizes.showQuickPanel !== undefined)),
    left === 'docked', page === 'picture' ? 480 : 340);
  const canSwitch = fits && !persistent;
  const quick = canSwitch && sizes.showQuickPanel;
  const strip = fits && persistent;
  const setInspector = (showInspector: boolean) => {
    if (!adjustable) return setOpen(showInspector ? 'right' : null);
    resize({ showInspector });
    commit();
  };
  const hideRight = strip && adjustable && sizes.showInspector === false;
  const right = hideRight ? 'none' : quick ? 'bottom' : inspector?.floating ? 'floating' : pin ?? baseRight;
  const hasRight = right !== 'none' && right !== 'floating' && right !== 'bottom';
  const fullRight = hasDock && !strip && layout.dock === 'beforeRight' && right === 'docked';
  const joined = hasDock && !quick && !strip && (layout.dock ?? 'joined') === 'joined' && (props.stage === 'center' || right === 'docked')
    ? props.stage : null;
  const rightWidth = props.right?.width ?? sizes.right;
  const style = {
    '--left': `${left === 'docked' ? sizes.left : RAIL_WIDTH}px`,
    '--right': `${right === 'docked' ? rightWidth : RAIL_WIDTH}px`,
    '--left-w': `${sizes.left}px`,
    '--right-w': `${rightWidth}px`,
  } as CSSProperties;

  const dock = useRef<HTMLDivElement>(null);
  // 640px 高的画面页给时间轴画布 196px，其余留给外壳、可能换行的播控与预览。
  // 只约束当前显示和分隔条，不把临时上限写入本机偏好。
  const timelineMax = pictureHeight === undefined ? TIMELINE_LIMITS.max : clampTimeline(pictureHeight - (640 - 196));
  const requested = sizes.timeline ?? (short ? 196 : undefined);
  const timeline = requested === undefined ? undefined : Math.min(requested, timelineMax);
  const timelineHeightCache = useRef<number>(TIMELINE_LIMITS.min);
  const timelineNow = () => {
    const measured = dock.current?.querySelector('.timeline-canvas')?.clientHeight;
    if (measured && measured > 0) timelineHeightCache.current = Math.round(measured);
    return timelineHeightCache.current;
  };

  return (
    <div className={cls('work-layout', props.className)} data-width={mode}>
      {narrow && (
        <div className="work-banner" role="status">
          <Icon name="aspect_ratio" />
          窗口宽度不足 {NARROW_WIDTH} 像素，部分内容会显示不全。
        </div>
      )}
      {props.top && <div className="work-top">{props.top}</div>}
      <div ref={grid} className={cls('work', !hasDock && 'no-dock', !hasRight && 'no-right', fullRight && 'full-height-right', (quick || strip) && 'with-quick-panel')} style={style}>
        <SidePanel side="left" panel={props.left} where={left} mode={mode} setOpen={setOpen} />
        {left === 'docked' && (
          <Splitter
            key={skin.id + page + 'left'}
            className="col left"
            orientation="vertical"
            label={`调整${props.left.label}宽度`}
            value={sizes.left}
            min={SIDE_LIMITS.left.min}
            max={SIDE_LIMITS.left.max}
            sign={1}
            start={() => latest.current.left}
            onChange={(px) => resize({ left: clampSide('left', px) })}
            onCommit={commit}
            onReset={() => resize({ left: initialSide(page, 'left', layout) })}
          />
        )}
        <div ref={center} className={cls('work-center', props.stage === 'center' && 'stage-zone', joined === 'center' && 'joins')}>
          <PreviewHintSlot value={hintSlot}>{props.center}</PreviewHintSlot>
        </div>
        {props.right && right === 'docked' && props.right.width === undefined && (
          <Splitter
            key={skin.id + page + 'right'}
            className="col right"
            orientation="vertical"
            label={`调整${props.right.label}宽度`}
            value={sizes.right}
            min={SIDE_LIMITS.right.min}
            max={SIDE_LIMITS.right.max}
            sign={-1}
            start={() => latest.current.right}
            onChange={(px) => resize({ right: clampSide('right', px) })}
            onCommit={commit}
            onReset={() => resize({ right: initialSide(page, 'right', layout) })}
          />
        )}
        {props.right && (
          <SidePanel side="right" panel={props.right} where={right} mode={mode} setOpen={setOpen}
            onPin={pin && setPin}
            quickStrip={strip}
            onInspector={strip && !linked ? setInspector : undefined}
            onQuickPanel={canSwitch ? showQuickPanel => { resize({ showQuickPanel }); commit(); } : undefined}
            inspector={inspector && {
              center, prefs: inspector, initialWidth: initialSide(page, 'right', layout),
              save: next => { resize({ inspector: next }); commit(); },
            }}
            stage={props.stage === 'right'} joined={joined === 'right'} />
        )}
        {hasDock && (
          <div ref={dock} className={cls('work-dock', 'stage-zone', joined && `join-${joined}`, !hasRight && joined === 'center' && 'join-no-right')}>
            {joined === 'center' && (
              <>
                <i className="fillet l" aria-hidden />
                {hasRight && <i className="fillet r" aria-hidden />}
              </>
            )}
            {joined === 'right' && <i className="fillet l" aria-hidden />}
            {props.timeline && (
              <Splitter
                key={skin.id + page + 'timeline'}
                className="row"
                orientation="horizontal"
                label="调整时间轴高度"
                value={timeline ?? Math.min(timelineHeightCache.current, timelineMax)}
                min={TIMELINE_LIMITS.min}
                max={timelineMax}
                sign={-1}
                start={() => timeline ?? timelineNow()}
                onChange={(px) => resize({ timeline: Math.min(clampTimeline(px), timelineMax) })}
                onCommit={commit}
                onReset={() => resize({ timeline: undefined })}
              />
            )}
            <TimelineHeight.Provider value={timeline}>{props.dock}</TimelineHeight.Provider>
          </div>
        )}
      </div>
      <PreviewHintSlot value={hintSlot}>{props.status}</PreviewHintSlot>
      {props.children}
    </div>
  );
}
