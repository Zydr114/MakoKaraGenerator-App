import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type RefObject } from 'react';
import { useI18n } from '../i18n';
import { Button, IconButton } from '../ui/Button';
import { Icon } from '../ui/Icon';
import { adjustInspector, fitInspector, type FrameSize, type InspectorAction } from './inspector-frame';
import { defaultInspector, type InspectorPrefs } from './layout-prefs';

export interface InspectorControls {
  center: RefObject<HTMLDivElement | null>;
  prefs: InspectorPrefs;
  initialWidth: number;
  save: (prefs: InspectorPrefs) => void;
}

/** 仅浮动时测量活动区域。时间轴变高、侧栏变宽也会影响可用空间。 */
function useFrameSize(center: InspectorControls['center'] | undefined) {
  const [area, setArea] = useState<FrameSize>();
  useLayoutEffect(() => {
    const node = center?.current;
    if (!node) return;
    const measure = () => {
      const width = node.clientWidth;
      const height = node.clientHeight;
      setArea(last => last?.width === width && last.height === height ? last : { width, height });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [center]);
  return area;
}

/** 只在侧栏内预览拖动，松手后再更新偏好，避免每帧重绘整个工作区。 */
export function useInspectorFrame(controls: InspectorControls | undefined) {
  const area = useFrameSize(controls?.prefs.floating ? controls.center : undefined);
  const [draft, setDraft] = useState<InspectorPrefs>();
  const prefs = controls?.prefs;
  useLayoutEffect(() => setDraft(undefined), [prefs, area]);
  if (!controls || !prefs?.floating || !area) return {};
  const frame = fitInspector(draft ?? prefs, area);
  const style: CSSProperties = {
    top: frame.top, right: frame.right, width: frame.width,
    height: frame.folded ? 'auto' : frame.height,
  };
  return { style, frame, area, setDraft };
}

interface Gesture {
  pointer: number;
  x: number;
  y: number;
  start: InspectorPrefs;
  next?: InspectorPrefs;
}

export function InspectorBar({ label, controls, frame, area, setDraft }: {
  label: string;
  controls: InspectorControls;
  frame: InspectorPrefs | undefined;
  area: FrameSize | undefined;
  setDraft: ((next: InspectorPrefs | undefined) => void) | undefined;
}) {
  const { t } = useI18n();
  const { prefs, save, initialWidth } = controls;
  const drag = useRef<Gesture | null>(null);
  const cancel = (event?: PointerEvent) => {
    if (event && drag.current?.pointer !== event.pointerId) return;
    drag.current = null;
    setDraft?.(undefined);
  };
  useEffect(() => {
    drag.current = null;
    if (!prefs.floating) return;
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || !drag.current) return;
      event.preventDefault();
      event.stopPropagation();
      cancel();
    };
    window.addEventListener('keydown', escape, true);
    return () => window.removeEventListener('keydown', escape, true);
  }, [area, prefs, setDraft]);

  const reset = () => save(defaultInspector(true, initialWidth));
  const commit = (action: InspectorAction, start: InspectorPrefs, next: InspectorPrefs) => {
    // 只保存拖动改变的轴，避免把临时适配小窗口的尺寸或位置写入偏好。
    const axes = action === 'move' ? ['right', 'top'] as const : ['width', 'height'] as const;
    const updated = { ...prefs };
    for (const axis of axes) {
      if (next[axis] !== start[axis]) updated[axis] = next[axis];
    }
    save(updated);
  };
  const handle = (action: InspectorAction) => {
    const name = action === 'move' ? t('workspace.inspector.move') : t('workspace.inspector.resize');
    const hint = t('workspace.inspector.dragHint');
    return {
      role: 'group',
      tabIndex: 0,
      'aria-label': `${label} · ${name}`,
      'aria-description': hint,
      title: hint,
      onDoubleClick: reset,
      onPointerDown(event: PointerEvent) {
        if (!frame || event.button !== 0 || drag.current) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { pointer: event.pointerId, start: frame, x: event.clientX, y: event.clientY };
      },
      onPointerMove(event: PointerEvent) {
        const d = drag.current;
        if (!d || d.pointer !== event.pointerId || !area) return;
        d.next = adjustInspector(d.start, area, action, event.clientX - d.x, event.clientY - d.y);
        setDraft?.(d.next);
      },
      onPointerUp(event: PointerEvent) {
        const d = drag.current;
        if (!d || d.pointer !== event.pointerId) return;
        drag.current = null;
        if (d.next) commit(action, d.start, d.next);
      },
      onPointerCancel: cancel,
      onLostPointerCapture: cancel,
      onKeyDown(event: KeyboardEvent) {
        if (event.key === ' ' || event.key === 'Delete') {
          event.stopPropagation();
          event.preventDefault();
          return;
        }
        if (!frame || !area) return;
        const step = event.shiftKey ? 40 : 8;
        const dx = event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0;
        const dy = event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0;
        if (!dx && !dy && event.key !== 'Home') return;
        event.stopPropagation();
        event.preventDefault();
        if (event.key === 'Home') reset();
        else commit(action, frame, adjustInspector(frame, area, action, dx, dy));
      },
    };
  };

  return <>
    <div className="inspector-bar" onKeyDown={e => {
      if (e.key === ' ' || e.key === 'Delete' || e.key.startsWith('Arrow')) e.stopPropagation();
    }}>
      <div className="inspector-title" {...(prefs.floating ? handle('move') : {})}>
        {prefs.floating && <Icon name="drag_indicator" />}
        <span>{label}</span>
      </div>
      {prefs.floating && <IconButton
        size="sm" icon={prefs.folded ? 'keyboard_arrow_down' : 'keyboard_arrow_up'}
        label={t(prefs.folded ? 'workspace.inspector.expand' : 'workspace.inspector.collapse', { label })} aria-expanded={!prefs.folded}
        onPress={() => save({ ...prefs, folded: !prefs.folded })} />}
      <Button size="sm" variant="text" icon={prefs.floating ? 'keep' : 'open_in_new'}
        aria-label={t(prefs.floating ? 'workspace.inspector.dockAria' : 'workspace.inspector.floatAria', { label })}
        onPress={() => save({ ...prefs, floating: !prefs.floating, folded: false })}>
        {prefs.floating ? t('workspace.inspector.dock') : t('workspace.inspector.float')}
      </Button>
    </div>
    {prefs.floating && !prefs.folded && <div className="inspector-resize" {...handle('resize')} />}
  </>;
}
