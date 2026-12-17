import { memo, useEffect, useRef, type MouseEvent, type PointerEvent } from 'react';
import { PerformerDots } from './PerformersPopover';
import type { PerformerMarkers } from '../model/performers';
import type { PerformerDto, TimingStatus } from '../../protocol';
import { TIMING_STATUS_TEXT, type EditorLine } from '../model/lyrics';
import { formatTime } from '../model/time';
import { cls } from '../ui/cls';
import { List, type Key } from '../ui/collections';
import { Icon, type IconName } from '../ui/Icon';
import { Tag } from '../ui/indicators';

/** 行列表里附加的说明：时间位置的替代文字（“跟随 第 3 行”）和正文下的一行（关联的主歌词或翻译）。 */
export interface LineNote {
  time?: string;
  extra?: string;
}

/** 行高固定（两行文字），长列表按它虚拟滚动；行间距与 collections.css 的 .list 一致。 */
const ROW = 50;
const GAP = 2;

/**
 * 左栏行列表（整体设计 §5.2，界面改版稿件 #lyrics）：单击选中这一行来编辑；Ctrl／⌘ 点击加选，Shift 点击连选，
 * 选了两行以上就是多选（批量删除）。多选开关打开后单击就是勾选，正在编辑的行不变。
 * 右键一行：选中它并在指针处打开行操作菜单。长列表虚拟滚动。
 */
export const LineList = memo(function LineList(props: {
  lines: readonly EditorLine[];
  selectedLineId?: string | undefined;
  marked: ReadonlySet<string>;
  performerMarkers: PerformerMarkers;
  multi: boolean;
  dragSelect?: boolean | undefined;
  highlightCurrentLine?: boolean | undefined;
  notes?: ReadonlyMap<string, LineNote> | undefined;
  onSelect: (lineId: string) => void;
  onMark: (marked: ReadonlySet<string>) => void;
  onAssignPerformers?: (line: EditorLine, index: number, anchor: HTMLElement) => void;
  onContextMenu?: (lineId: string, at: { x: number; y: number }, anchor: HTMLElement) => void;
}) {
  const container = useRef<HTMLDivElement>(null);
  const drag = useRef<{ pointerId: number; anchor: number; current: number; x: number; y: number; moved: boolean } | null>(null);
  const suppressClick = useRef(false);
  const autoScrollFrame = useRef<number | null>(null);
  const { lines, notes, multi, marked } = props;
  const rows = lines.map((line, index) => ({ id: line.id, line, index }));

  // 选中的行不在视野里时滚过去（虚拟滚动时不在视野里的行没有渲染，按行高算位置）。
  useEffect(() => {
    if (props.highlightCurrentLine === false) return;
    const list = container.current?.querySelector<HTMLElement>('.list');
    const index = props.selectedLineId ? lines.findIndex((l) => l.id === props.selectedLineId) : -1;
    if (!list || index < 0) return;
    const top = index * (ROW + GAP);
    if (top < list.scrollTop) list.scrollTop = top;
    else if (top + ROW > list.scrollTop + list.clientHeight) list.scrollTop = top + ROW - list.clientHeight;
  }, [props.selectedLineId, props.highlightCurrentLine]);
  useEffect(() => () => {
    if (autoScrollFrame.current !== null) cancelAnimationFrame(autoScrollFrame.current);
  }, []);

  const selectedKeys = multi || marked.size > 0 ? [...marked]
    : props.highlightCurrentLine !== false && props.selectedLineId ? [props.selectedLineId] : [];
  const change = (keys: Set<Key>) => {
    const ids = [...keys].map(String);
    if (multi || ids.length > 1) {
      props.onMark(new Set(ids));
      return;
    }
    if (marked.size > 0) props.onMark(new Set());
    if (ids[0]) props.onSelect(ids[0]);
  };

  const contextMenu = (event: MouseEvent) => {
    const anchor = (event.target as HTMLElement).closest<HTMLElement>('[data-line-id]');
    const id = anchor?.dataset.lineId;
    if (!id || !props.onContextMenu) return;
    event.preventDefault();
    props.onContextMenu(id, { x: event.clientX, y: event.clientY }, anchor);
  };

  const listElement = () => container.current?.querySelector<HTMLElement>('.list');
  const lineIndexAt = (x: number, y: number) => {
    const row = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-line-id]');
    const hit = row?.dataset.lineId ? lines.findIndex(line => line.id === row.dataset.lineId) : -1;
    if (hit >= 0) return hit;
    const list = listElement();
    if (!list) return -1;
    const index = Math.floor((list.scrollTop + y - list.getBoundingClientRect().top - 4) / (ROW + GAP));
    return Math.max(0, Math.min(lines.length - 1, index));
  };
  const selectDragRange = (index: number) => {
    const active = drag.current;
    if (!active || index < 0 || active.current === index) return;
    active.current = index;
    active.moved = true;
    const start = Math.min(active.anchor, index);
    const end = Math.max(active.anchor, index);
    props.onMark(new Set(lines.slice(start, end + 1).map(line => line.id)));
  };
  const continueAutoScroll = () => {
    if (autoScrollFrame.current !== null) return;
    const step = () => {
      autoScrollFrame.current = null;
      const active = drag.current;
      const list = listElement();
      if (!active?.moved || !list) return;
      const rect = list.getBoundingClientRect();
      const direction = active.y < rect.top + 32 ? -1 : active.y > rect.bottom - 32 ? 1 : 0;
      if (!direction) return;
      list.scrollTop += direction * 8;
      selectDragRange(lineIndexAt(active.x, active.y));
      autoScrollFrame.current = requestAnimationFrame(step);
    };
    autoScrollFrame.current = requestAnimationFrame(step);
  };
  const pointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (!props.dragSelect || event.button !== 0 || event.pointerType === 'touch'
      || !(event.target instanceof Element) || event.target.closest('button, a, input, [role="button"]')) return;
    const row = event.target.closest<HTMLElement>('[data-line-id]');
    const index = row ? lines.findIndex(line => line.id === row.dataset.lineId) : -1;
    if (index < 0) return;
    drag.current = { pointerId: event.pointerId, anchor: index, current: index, x: event.clientX, y: event.clientY, moved: false };
  };
  const pointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const active = drag.current;
    if (!active || active.pointerId !== event.pointerId) return;
    if (!active.moved && Math.hypot(event.clientX - active.x, event.clientY - active.y) < 5) return;
    if (!active.moved) event.currentTarget.setPointerCapture(event.pointerId);
    active.x = event.clientX;
    active.y = event.clientY;
    selectDragRange(lineIndexAt(event.clientX, event.clientY));
    continueAutoScroll();
    event.preventDefault();
  };
  const pointerUp = (event: PointerEvent<HTMLDivElement>) => {
    const active = drag.current;
    if (!active || active.pointerId !== event.pointerId) return;
    if (active.moved && event.type === 'pointerup') suppressClick.current = true;
    drag.current = null;
    if (autoScrollFrame.current !== null) cancelAnimationFrame(autoScrollFrame.current);
    autoScrollFrame.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };
  const clickCapture = (event: MouseEvent<HTMLDivElement>) => {
    if (!suppressClick.current) return;
    suppressClick.current = false;
    event.preventDefault();
    event.stopPropagation();
  };

  return (
    <div className={cls('line-list', multi && 'multi', props.dragSelect && 'drag-select')}
      ref={container} onContextMenu={contextMenu} onPointerDown={pointerDown} onPointerMove={pointerMove}
      onPointerUp={pointerUp} onPointerCancel={pointerUp} onClickCapture={clickCapture}>
      <List
        label="歌词行"
        items={rows}
        textValue={(r) => `${r.index + 1} ${r.line.text}`}
        selectionMode="multiple"
        selectionBehavior={multi ? 'toggle' : 'replace'}
        selectedKeys={selectedKeys}
        onSelectionChange={change}
        rowSize={ROW}
        rowClassName={(r) => cls('line-row', props.highlightCurrentLine !== false && r.line.id === props.selectedLineId && 'editing',
          !r.line.status || r.line.status === 'missing' ? 'untimed' : undefined)}
      >
        {(r, state) => <LineRow people={props.performerMarkers.lines.get(r.id)} line={r.line} index={r.index} note={notes?.get(r.id)}
          checked={multi ? state.isSelected : undefined} onAssign={props.onAssignPerformers} />}
      </List>
    </div>
  );
});

function LineRow(props: { people: readonly PerformerDto[] | undefined; line: EditorLine; index: number; note?: LineNote | undefined; checked: boolean | undefined; onAssign?: ((line: EditorLine, index: number, anchor: HTMLElement) => void) | undefined }) {
  const { line, note } = props;
  const time = note?.time ?? (line.startUs !== undefined ? formatTime(line.startUs) : '未打轴');
  return (
    <span className="ll" data-line-id={line.id}>
      {props.checked !== undefined && <span className={cls('ll-check', props.checked && 'on')}>{props.checked && <Icon name="check" />}</span>}
      <span className="ll-n">{props.index + 1}</span>
      {props.onAssign ? <button type="button" className="ll-performer" aria-haspopup="dialog"
        aria-label={`分配第 ${props.index + 1} 行演唱者`} title="点击分配演唱者"
        onClick={event => { event.stopPropagation(); props.onAssign?.(line, props.index, event.currentTarget); }}>
        {props.people?.length ? <PerformerDots people={props.people} inherited={line.performerIds === undefined} /> : <span aria-hidden>+</span>}
      </button> : <PerformerDots people={props.people} inherited={line.performerIds === undefined} />}
      <span className="ll-body">
        <span className="ll-text" lang="ja">
          {line.text || '（空行）'}
        </span>
        <span className="ll-sub">
          <span className="ll-note">{note?.extra}</span>
          <span className="ll-time">{time}</span>
        </span>
      </span>
      {line.status && !note?.time ? <StatusIcon status={line.status} /> : <span className="status-icon" />}
    </span>
  );
}

/** 时间状态图标（整体设计 §5.2）：已确认／已修改、估算或导入、未打轴、无效；悬停显示文字。 */
const STATUS_ICON: Record<TimingStatus, { icon: IconName; filled?: boolean; tone: 'ok' | 'warn' | 'error' | 'none' }> = {
  confirmed: { icon: 'check_circle', filled: true, tone: 'ok' },
  edited: { icon: 'check_circle', filled: true, tone: 'ok' },
  estimated: { icon: 'contrast', tone: 'warn' },
  imported: { icon: 'contrast', tone: 'warn' },
  missing: { icon: 'radio_button_unchecked', tone: 'none' },
  invalid: { icon: 'error', filled: true, tone: 'error' },
};

export function StatusIcon(props: { status: TimingStatus; className?: string }) {
  const text = TIMING_STATUS_TEXT[props.status];
  const { icon, filled, tone } = STATUS_ICON[props.status];
  return (
    <span className={cls('status-icon', `tone-${tone}`, props.className)} title={text} role="img" aria-label={text}>
      <Icon name={icon} filled={!!filled} />
    </span>
  );
}

/** 时间状态标签（行编辑区标题、时间栏）：颜色同状态图标。 */
export function StatusTag(props: { status: TimingStatus }) {
  const { tone } = STATUS_ICON[props.status];
  return <Tag tone={tone === 'none' ? 'neutral' : tone}>{TIMING_STATUS_TEXT[props.status]}</Tag>;
}

/** 列表底部的统计：已确认（含已修改）、估算或导入、未打轴、无效。 */
export function statusCounts(lines: readonly EditorLine[]): { ok: number; partial: number; missing: number; invalid: number } {
  const counts = { ok: 0, partial: 0, missing: 0, invalid: 0 };
  for (const line of lines) {
    const tone = line.status ? STATUS_ICON[line.status].tone : 'none';
    if (tone === 'ok') counts.ok++;
    else if (tone === 'warn') counts.partial++;
    else if (tone === 'error') counts.invalid++;
    else counts.missing++;
  }
  return counts;
}
