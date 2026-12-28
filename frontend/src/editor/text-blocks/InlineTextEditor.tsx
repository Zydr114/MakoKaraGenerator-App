import { useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import type { SceneTextBlock, SongField, TextBlockRow, TextBlockSpan } from '../../protocol';
import { Button, IconButton } from '../ui/Button';
import { Icon } from '../ui/Icon';
import { isImeKey } from '../ui/is-editing';
import { Menu, MenuItem, MenuSeparator, MenuTrigger } from '../ui/Menu';
import { Note } from '../workspace/panel';
import { createRow, fieldSpan, rowContent, textSpan } from './draft';
import type { InlineSelection } from './edit-history';
import { MAX_PIECES, MAX_ROWS, mergeText, moved, replacePieces, splitText, typeText, type InlineEdit } from './inline-edit';
import { resolveStyle, SYSTEM_STYLE } from './styles';
import '../theme/inline-text.css';

interface Props {
  block: SceneTextBlock;
  titleId?: string | undefined;
  fields: SongField[];
  selection: InlineSelection;
  onSelect: (selection: InlineSelection) => void;
  onChange: (rows: TextBlockRow[], selection: InlineSelection, group?: string) => void;
}

const ROW_MIME = 'application/x-mako-text-row';

function basicStyle({ typography: t }: typeof SYSTEM_STYLE): CSSProperties {
  const fonts = [t.fontFamilyName, ...t.fallbackFamilyNames].filter(Boolean).map(f => JSON.stringify(f));
  return {
    fontFamily: fonts.length ? [...fonts, 'sans-serif'].join(', ') : 'inherit',
    fontSize: Math.max(14, Math.min(30, Math.round(t.fontSizePx * .29 + 3))),
    fontWeight: t.isBold ? Math.max(700, t.fontWeight) : t.fontWeight,
    fontStyle: t.isItalic ? 'italic' : 'normal',
  };
}

/** 文字选区只用于编辑和拆分。属性栏始终绑定整块或整行的稳定 ID。 */
export function InlineTextEditor({ block, titleId, fields, selection, onSelect, onChange }: Props) {
  const { rows } = block;
  const root = useRef<HTMLDivElement>(null);
  const focus = useRef<number | undefined>(undefined);
  const historyFocus = useRef(false);
  const deleting = useRef(false);
  const [composing, compose] = useState<{ row: string; span: string; text: string }>();
  const [range, setRange] = useState<{ row: string; span: string; text: string; start: number; end: number }>();
  const [error, setError] = useState('');
  const songs = new Map(fields.map(field => [field.id, field]));
  const values = new Map(fields.map(field => [field.id, field.value]));
  const base = resolveStyle(SYSTEM_STYLE, block.style);
  const r = rows.findIndex(row => row.id === selection.rowId);
  const row = rows[r];
  const s = row?.spans.findIndex(span => span.id === selection.spanId) ?? -1;
  const span = row?.spans[s];
  const cursor = range && range.row === row?.id && range.span === span?.id && range.text === span?.text ? range : undefined;
  const rowLabel = '第 ' + (r + 1) + ' 行';

  // 结构编辑和键盘撤销可能移除原来的输入框。普通打字、输入法组字和调参不抢焦点。
  useLayoutEffect(() => {
    if (focus.current === undefined && !historyFocus.current) return;
    const active = root.current?.querySelector<HTMLElement>('.it-piece[data-selected=true] :is(textarea,button), .it-handle[aria-pressed=true], .it-lines > button');
    const caret = focus.current;
    focus.current = undefined;
    historyFocus.current = false;
    active?.focus();
    if (active instanceof HTMLTextAreaElement && caret !== undefined) active.setSelectionRange(caret, caret);
  });

  function apply(edit: InlineEdit | string, group?: string) {
    if (typeof edit === 'string') { setError(edit); return; }
    const line = edit.rows[edit.row];
    const part = line?.spans[edit.piece];
    focus.current = edit.caret;
    setError('');
    onChange(edit.rows, line ? { rowId: line.id, ...(part && { spanId: part.id }) } : {}, group);
  }

  function addRow(index: number) {
    if (rows.length < MAX_ROWS) apply({ rows: rows.toSpliced(index, 0, createRow()), row: index, piece: 0, caret: 0 });
  }
  function addPiece(part: TextBlockSpan, index = r >= 0 ? r : rows.length - 1, after = s) {
    const line = rows[index];
    if (!line) { apply({ rows: [createRow(part)], row: 0, piece: 0, caret: 0 }); return; }
    const source = line.spans[after];
    const blank = source?.text === '' ? source : line.spans.length === 1 && line.spans[0]?.text === '' ? line.spans[0] : undefined;
    if (blank && part.fieldId != null) {
      const at = line.spans.indexOf(blank);
      const linked = { ...part, id: blank.id, style: blank.style };
      apply({ ...replacePieces(rows, index, line.spans.with(at, linked), at), caret: 0 });
    } else if (line.spans.length < MAX_PIECES) {
      const at = after < 0 ? line.spans.length : after + 1;
      const next = { ...part, style: source?.style ?? [] };
      apply({ ...replacePieces(rows, index, line.spans.toSpliced(at, 0, next), at), caret: 0 });
    } else setError('每行最多可以有 128 块文字。');
  }
  function moveRow(from: number, to: number) {
    if (from !== to) apply({ rows: moved(rows, from, to), row: to, piece: from === r ? s : -1 });
  }
  function deleteRow(index: number, backward = false) {
    const next = rows.toSpliced(index, 1);
    const target = backward && index ? index - 1 : Math.min(index, next.length - 1);
    apply({ rows: next, row: target, piece: -1, caret: 0 });
  }
  function deletePiece(index: number, pos: number, forward = false) {
    const line = rows[index]!;
    if (line.spans.length === 1 && !index && rows.length === 1 && line.spans[0]?.text === '') return;
    if (line.spans.length === 1 && rows.length > 1) {
      const next = rows.toSpliced(index, 1);
      const left = index > 0 && (!forward || index === next.length);
      const target = left ? index - 1 : index;
      const parts = next[target]!.spans;
      apply({ rows: next, row: target, piece: left ? parts.length - 1 : 0, caret: left ? parts.at(-1)?.text?.length ?? 0 : 0 });
      return;
    }
    const parts = line.spans.length > 1 ? line.spans.toSpliced(pos, 1) : [textSpan()];
    const left = pos > 0 && (!forward || pos === parts.length);
    const target = left ? pos - 1 : pos;
    apply({ ...replacePieces(rows, index, parts, target), caret: left ? parts[target]?.text?.length ?? 0 : 0 });
  }
  function movePiece(delta: number) {
    if (row) apply({ ...replacePieces(rows, r, moved(row.spans, s, s + delta), s + delta), caret: 0 });
  }

  function type(index: number, pos: number, value: string, caret: number) {
    const edit = typeText(rows, index, pos, value, caret);
    const part = rows[index]!.spans[pos]!;
    apply(edit, typeof edit !== 'string' && edit.caret === undefined ? 'type:' + part.id : undefined);
  }
  function keyDown(e: KeyboardEvent<HTMLTextAreaElement | HTMLButtonElement>, index: number, pos?: number) {
    if (isImeKey(e.nativeEvent) || composing) return;
    if (!e.repeat) deleting.current = false;
    if ((e.ctrlKey || e.metaKey) && !e.altKey && ['z', 'y'].includes(e.key.toLowerCase())) {
      historyFocus.current = true;
      return; // 编排历史由父级处理。
    }
    const input = e.currentTarget instanceof HTMLTextAreaElement ? e.currentTarget : undefined;
    const plainKey = !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey;
    if (plainKey && (e.key === 'Backspace' || e.key === 'Delete')) {
      // 长按删字时停在空块，单次删除结构后也不能连带删除相邻内容。
      if (!input?.value || deleting.current) {
        e.preventDefault();
        e.stopPropagation();
        if (e.repeat) return;
        deleting.current = true;
        if (pos === undefined) deleteRow(index, e.key === 'Backspace');
        else deletePiece(index, pos, e.key === 'Delete');
        return;
      }
    }
    if (pos === undefined) return;
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      addPiece(textSpan(), index, pos);
      return;
    }
    if (input && e.key === 'Enter') {
      e.preventDefault();
      const { value, selectionStart: start, selectionEnd: end } = input;
      type(index, pos, value.slice(0, start) + '\n' + value.slice(end), start + 1);
      return;
    }
    if (!plainKey || (input && input.selectionStart !== input.selectionEnd)) return;
    const left = e.key === 'ArrowLeft' || e.key === 'Backspace';
    if (!left && e.key !== 'ArrowRight') return;
    if (input && input.selectionStart !== (left ? 0 : input.value.length)) return;
    const pieces = [...root.current!.querySelectorAll<HTMLElement>('.it-piece :is(textarea,button)')];
    const next = pieces[pieces.indexOf(e.currentTarget) + (left ? -1 : 1)];
    if (!next) return;
    e.preventDefault();
    next.focus();
    if (next instanceof HTMLTextAreaElement) {
      const offset = left ? next.value.length : 0;
      next.setSelectionRange(offset, offset);
    }
  }

  const canSplit = cursor && (cursor.start > 0 || cursor.end < cursor.text.length)
    && (cursor.start !== cursor.end || (cursor.start > 0 && cursor.start < cursor.text.length));
  const canMerge = span?.text != null && row?.spans[s - 1]?.text != null;
  return <div className="inline-text-editor" ref={root} onKeyUp={() => { historyFocus.current = false; deleting.current = false; }}>
    <div className="it-lines" onMouseDown={event => {
      // 行尾和最后一行下方的留白也能落笔，不额外创建空行或空块。
      if (event.button !== 0 || composing || !(event.target instanceof HTMLElement)
        || !event.target.matches('.it-lines, .it-row, .it-pieces')) return;
      const line = event.target.closest('.it-row') ?? event.currentTarget;
      const pieces = line.querySelectorAll<HTMLElement>('.it-piece :is(textarea,button)');
      const last = pieces[pieces.length - 1];
      if (!last) return;
      event.preventDefault();
      last.focus();
      if (last instanceof HTMLTextAreaElement) last.setSelectionRange(last.value.length, last.value.length);
    }}>
      {rows.map((line, index) => {
        const style = resolveStyle(base, line.style);
        const label = '第 ' + (index + 1) + ' 行';
        const hidden = line.spans.some(p => p.fieldId != null) && !rowContent(line, values).visible;
        return <div key={line.id} className="it-row" data-selected={line.id === selection.rowId}
          onDragOver={event => { if (event.dataTransfer.types.includes(ROW_MIME)) event.preventDefault(); }}
          onDrop={event => {
            const from = rows.findIndex(item => item.id === event.dataTransfer.getData(ROW_MIME));
            if (from < 0) return;
            event.preventDefault();
            moveRow(from, index);
          }}>
          <button type="button" className="it-handle" aria-label={label + '外观'} aria-pressed={r === index && !span}
            title="点选整行，拖动调整顺序，按退格或 Delete 删除行" onKeyDown={e => keyDown(e, index)}
            draggable onDragStart={event => {
              event.dataTransfer.setData(ROW_MIME, line.id);
              event.dataTransfer.effectAllowed = 'move';
            }}
            onClick={() => onSelect({ rowId: line.id })}><Icon name="drag_indicator" />{index + 1}</button>
          <div className="it-pieces">
            {line.spans.map((part, pos) => {
              const active = r === index && s === pos;
              const name = label + '第 ' + (pos + 1) + ' 块';
              const field = part.fieldId != null ? songs.get(part.fieldId) : undefined;
              const pick = () => onSelect({ rowId: line.id, spanId: part.id });
              const basic = basicStyle(resolveStyle(style, part.style));
              if (part.fieldId != null) {
                const key = field?.name || '未命名字段';
                const value = field?.value ?? '';
                const empty = !value.trim();
                return <div key={part.id} className="it-piece it-link" data-selected={active} data-empty={empty} style={basic}>
                  <button type="button" aria-label={name + '字段 ' + key} aria-pressed={active}
                    title={key + (empty ? '尚未填写' : ' · ' + value)} onClick={pick} onFocus={pick}
                    onKeyDown={e => keyDown(e, index, pos)}>
                    <Icon name="link" />{empty ? key + '（空）' : value}
                  </button>
                </div>;
              }
              const pending = composing?.row === line.id && composing.span === part.id;
              const text = pending ? composing.text : part.text ?? '';
              const placeholder = part.id === titleId ? '歌名' : '输入文字';
              const updateComposition = (value: string) => compose({ row: line.id, span: part.id, text: value });
              const commit = (input: HTMLTextAreaElement) => {
                compose(undefined);
                if (part.text !== input.value) type(index, pos, input.value, input.selectionStart);
              };
              return <div key={part.id} className="it-piece it-literal" data-selected={active} style={basic}
                data-content={text || placeholder}>
                <textarea className="it-text" aria-label={name + '文字'} placeholder={placeholder} rows={1} value={text}
                  autoFocus={!text && index === 0 && pos === 0 && !selection.rowId}
                  onFocus={pick} onClick={pick}
                  onCompositionStart={e => updateComposition(e.currentTarget.value)}
                  onCompositionEnd={e => commit(e.currentTarget)}
                  onBlur={e => { if (pending) commit(e.currentTarget); }}
                  onKeyDown={e => keyDown(e, index, pos)}
                  onSelect={({ currentTarget: input }) => setRange({ row: line.id, span: part.id, text: input.value,
                    start: input.selectionStart, end: input.selectionEnd })}
                  onChange={e => pending ? updateComposition(e.currentTarget.value) : commit(e.currentTarget)} />
              </div>;
            })}
            {!line.spans.length && <Button variant="text" size="sm" icon="add" onPress={() => addPiece(textSpan(), index, -1)}>输入文字</Button>}
          </div>
          {hidden && <span title="这一行的歌曲信息为空，画面中已隐藏"><Icon name="visibility_off" label="空行已隐藏" /></span>}
          <IconButton className="it-remove" size="sm" icon="delete" label={'删除' + label}
            onPress={() => deleteRow(index)} />
        </div>;
      })}
      {!rows.length && <Button variant="text" size="sm" icon="add" onPress={() => addRow(0)}>添加一行</Button>}
    </div>
    <div className="it-tools">
      <Button size="sm" variant="text" icon="add" onPress={() => addPiece(textSpan())}>添加一块</Button>
      <Button size="sm" variant="text" icon="content_cut" isDisabled={!canSplit}
        onPress={() => cursor && apply(splitText(rows, r, s, cursor.start, cursor.end))}>
        {cursor && cursor.start !== cursor.end ? '独立成块' : '在此拆分'}
      </Button>
      <Button size="sm" variant="text" icon="merge" isDisabled={!canMerge} aria-description="保留左边文字的外观"
        onPress={() => apply(mergeText(rows, r, s))}>向左合并</Button>
      <MenuTrigger>
        <IconButton size="sm" icon="link" label="插入歌曲信息" isDisabled={!fields.length} />
        <Menu label="插入歌曲信息" placement="top start" onAction={id => addPiece(fieldSpan(String(id)))}>
          {fields.map(field => <MenuItem key={field.id} id={field.id} description={field.value.slice(0, 64) || '未填写'}>
            {field.name || '未命名字段'}
          </MenuItem>)}
        </Menu>
      </MenuTrigger>
      <MenuTrigger>
        <IconButton size="sm" icon="more_horiz" label="更多文字操作" />
        <Menu label="更多文字操作" placement="top end">
          <MenuItem id="row-add" icon="add" disabled={rows.length >= MAX_ROWS} onAction={() => addRow(row ? r + 1 : rows.length)}>添加一行</MenuItem>
          {row && <>
            <MenuItem id="up" icon="arrow_upward" disabled={!r} onAction={() => moveRow(r, r - 1)}>{'上移' + rowLabel}</MenuItem>
            <MenuItem id="down" icon="arrow_downward" disabled={r === rows.length - 1} onAction={() => moveRow(r, r + 1)}>{'下移' + rowLabel}</MenuItem>
          </>}
          {row && span && <>
            <MenuSeparator />
            <MenuItem id="left" icon="chevron_left" disabled={!s} onAction={() => movePiece(-1)}>向左移动一块</MenuItem>
            <MenuItem id="right" icon="chevron_right" disabled={s === row.spans.length - 1} onAction={() => movePiece(1)}>向右移动一块</MenuItem>
          </>}
        </Menu>
      </MenuTrigger>
      <Button className="it-remove" size="sm" variant="ghost" icon="delete"
        isDisabled={!span || (rows.length === 1 && row?.spans.length === 1 && span.text === '')}
        onPress={() => deletePiece(r, s)}>删除当前块</Button>
    </div>
    {error && <Note error>{error}</Note>}
  </div>;
}
