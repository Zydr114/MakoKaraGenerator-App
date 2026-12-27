import { memo, useEffect, useMemo, useRef, type MouseEvent } from 'react';
import { lineTimingStatus, type LineTimingContext, type LineTimingStatus } from './timing-guide';
import { useLyricDrag } from './useLyricDrag';
import { extendLineMarks } from './edit-selection';
import { PerformerDots } from './PerformersPopover';
import type { PerformerMarkers } from '../model/performers';
import type { PerformerDto, TimingStatus } from '../../protocol';
import { TIMING_STATUS_TEXT, type EditorLine } from '../model/lyrics';
import { formatTime } from '../model/time';
import { Button } from '../ui/Button';
import { cls } from '../ui/cls';
import { List, type Key } from '../ui/collections';
import { Icon, type IconName } from '../ui/Icon';
import { Tag } from '../ui/indicators';

/** 行列表里附加的说明：时间位置的替代文字（“跟随 第 3 行”）和正文下的一行（关联的主歌词或翻译）。 */
export interface LineNote {
  time?: string;
  extra?: string;
}

interface LineItem {
  id: string;
  line: EditorLine;
  index: number;
  editing: boolean;
  status: LineTimingStatus | undefined;
  note: LineNote | undefined;
  people: readonly PerformerDto[] | undefined;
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
  timing?: LineTimingContext;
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
  const drag = useLyricDrag(props.lines, !!props.dragSelect);
  const { lines, notes, multi, marked } = props;
  // GridList 按 item 身份复用内容。换句或收尾时只更新受影响的行，避免同步重建整首歌词。
  const items = useMemo(() => new WeakMap<EditorLine, LineItem>(), [multi, props.onAssignPerformers]);
  const editingId = props.highlightCurrentLine === false ? undefined : props.selectedLineId;
  const rows = useMemo(() => lines.map((line, index) => {
    const status = lineTimingStatus(line, props.timing);
    const editing = line.id === editingId;
    const note = notes?.get(line.id);
    const people = props.performerMarkers.lines.get(line.id);
    const prev = items.get(line);
    if (prev && prev.index === index && prev.status === status && prev.editing === editing && prev.people === people &&
      prev.note?.time === note?.time && prev.note?.extra === note?.extra) return prev;
    const row = { id: line.id, line, index, status, editing, note, people };
    items.set(line, row);
    return row;
  }), [lines, props.timing, editingId, notes, props.performerMarkers.lines, items]);

  // 选中的行不在视野里时滚过去（虚拟滚动时不在视野里的行没有渲染，按行高算位置）。
  useEffect(() => {
    if (drag.active.current) return;
    const list = container.current?.querySelector<HTMLElement>('.list');
    const index = props.selectedLineId ? lines.findIndex((l) => l.id === props.selectedLineId) : -1;
    if (!list || index < 0) return;
    const top = index * (ROW + GAP);
    if (top < list.scrollTop) list.scrollTop = top;
    else if (top + ROW > list.scrollTop + list.clientHeight) list.scrollTop = top + ROW - list.clientHeight;
  }, [props.selectedLineId, props.highlightCurrentLine]);
  const selectedKeys = useMemo(
    () => (multi || marked.size > 0 ? [...marked] : props.selectedLineId ? [props.selectedLineId] : []),
    [multi, marked, props.selectedLineId],
  );
  const change = (keys: Set<Key>) => {
    if (drag.active.current) return;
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

  const beginSelection = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || event.pointerType === 'touch' || !(event.target instanceof Element) || event.target.closest('button, input')) return;
    const list = container.current?.querySelector<HTMLElement>('.list');
    const first = event.target.closest<HTMLElement>('[data-line-id]')?.dataset.lineId;
    if (!first || !list) return;
    const index = lines.findIndex(line => line.id === first);
    const anchor = event.shiftKey && !multi ? lines.findIndex(line => line.id === props.selectedLineId) : -1;
    const start = anchor >= 0 ? anchor : index;
    const extra = event.ctrlKey || event.metaKey ? marked : undefined;
    if (anchor >= 0 && index >= 0) {
      // 受控 GridList 重建后丢失内部锚点。沿用舞台的当前行，防止 Shift 只勾到两端。
      event.preventDefault();
      event.stopPropagation();
      drag.consumed.current = true;
      props.onMark(extendLineMarks(lines, start, index, extra));
    }
    if (!props.dragSelect) return;
    let previous = index;
    drag.start(event, list, (hit, _, y) => {
      const row = hit.closest<HTMLElement>('[data-line-id]');
      const pos = y + list.scrollTop - list.getBoundingClientRect().top;
      const end = row ? lines.findIndex(line => line.id === row.dataset.lineId)
        : Math.max(0, Math.min(lines.length - 1, Math.floor((pos - 4) / (ROW + GAP))));
      if (end === previous || end < 0) return;
      previous = end;
      props.onMark(extendLineMarks(lines, start, end, extra));
    });
  };

  return (
    <div className={cls('line-list', multi && 'multi', props.dragSelect && 'drag-select',
      props.highlightCurrentLine === false && !marked.size && 'no-current')}
      ref={container} onContextMenu={contextMenu}
      onPointerDownCapture={event => { drag.onPointerDownCapture(); beginSelection(event); }} onClickCapture={drag.onClickCapture}>
      <List
        label="歌词行"
        items={rows}
        textValue={(r) => `${r.index + 1} ${r.line.text}`}
        selectionMode="multiple"
        selectionBehavior={multi ? 'toggle' : 'replace'}
        selectedKeys={selectedKeys}
        onSelectionChange={change}
        rowSize={ROW}
        rowClassName={(r) => cls('line-row', r.editing && 'editing',
          !r.status || r.status === 'missing' ? 'untimed' : undefined)}
      >
        {(r, state) => <LineRow people={r.people} line={r.line} status={r.status} index={r.index} note={r.note}
          checked={multi ? state.isSelected : undefined} onAssign={props.onAssignPerformers} />}
      </List>
    </div>
  );
});

function LineRow(props: { status: LineTimingStatus | undefined; people: readonly PerformerDto[] | undefined; line: EditorLine; index: number; note?: LineNote | undefined; checked: boolean | undefined; onAssign?: ((line: EditorLine, index: number, anchor: HTMLElement) => void) | undefined }) {
  const { line, note, status } = props;
  const time = note?.time ?? (line.startUs !== undefined ? formatTime(line.startUs) : '未打轴');
  return (
    <span className="ll" data-line-id={line.id}>
      {props.checked !== undefined && <span className={cls('ll-check', props.checked && 'on')}>{props.checked && <Icon name="check" />}</span>}
      <span className="ll-n">{props.index + 1}</span>
      {props.onAssign ? (
        <Button
          variant="ghost"
          size="sm"
          className="ll-performer"
          aria-haspopup="dialog"
          aria-label={`分配第 ${props.index + 1} 行演唱者`}
          onPress={(event) => props.onAssign?.(line, props.index, event.target as HTMLElement)}
        >
          {props.people?.length ? <PerformerDots people={props.people} inherited={line.performerIds === undefined} /> : <span aria-hidden>+</span>}
        </Button>
      ) : (
        <PerformerDots people={props.people} inherited={line.performerIds === undefined} />
      )}
      <span className="ll-body">
        <span className="ll-text" lang="ja">
          {line.text || '（空行）'}
        </span>
        <span className="ll-sub">
          <span className="ll-note">
            {(status === 'open' || status === 'ending' || status === 'recovering' || status === 'incomplete') &&
              <span className="ll-progress">{STATUS_TEXT[status]}</span>}
            {note?.extra}
          </span>
          <span className="ll-time">{time}</span>
        </span>
      </span>
      {status && !note?.time ? <StatusIcon status={status} /> : <span className="status-icon" />}
    </span>
  );
}

/** 时间状态图标（整体设计 §5.2）：已确认／已修改、估算或导入、未打轴、无效；悬停显示文字。 */
const STATUS_TEXT: Record<LineTimingStatus, string> = {
  ...TIMING_STATUS_TEXT,
  incomplete: '时间待补',
  open: '打轴中',
  ending: '待收尾',
  recovering: '待补打',
  importedReady: '导入 · 时间完整',
  following: '跟随主歌词',
};

const STATUS_ICON: Record<LineTimingStatus, { icon: IconName; filled?: boolean; tone: 'ok' | 'warn' | 'error' | 'none' }> = {
  incomplete: { icon: 'pending', tone: 'warn' },
  open: { icon: 'schedule', tone: 'warn' },
  ending: { icon: 'schedule', tone: 'warn' },
  recovering: { icon: 'settings_backup_restore', tone: 'warn' },
  importedReady: { icon: 'check_circle', tone: 'ok' },
  following: { icon: 'link', tone: 'none' },
  confirmed: { icon: 'check_circle', filled: true, tone: 'ok' },
  edited: { icon: 'check_circle', filled: true, tone: 'ok' },
  estimated: { icon: 'contrast', tone: 'warn' },
  imported: { icon: 'contrast', tone: 'warn' },
  missing: { icon: 'radio_button_unchecked', tone: 'none' },
  invalid: { icon: 'error', filled: true, tone: 'error' },
};

export function StatusIcon(props: { status: LineTimingStatus; className?: string }) {
  const text = STATUS_TEXT[props.status];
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
