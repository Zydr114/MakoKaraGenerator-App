import { useState } from 'react';
import { FontPickerButton } from '../library/FontFields';
import { Button, IconButton } from '../ui/Button';
import { Menu, MenuItem, MenuTrigger } from '../ui/Menu';
import { Switch } from '../ui/choices';
import { Select } from '../ui/fields';
import type { FullTextDiffResult } from './full-text-diff';
import type { LyricIssue } from './LyricEditor';

const STORE = 'mako.lyrics.quickEdit.font';
interface FontPrefs { family: string | null; size: number }

function readFont(): FontPrefs {
  try {
    const value = JSON.parse(localStorage.getItem(STORE) || '{}') as Partial<FontPrefs>;
    return {
      family: typeof value.family === 'string' && value.family.trim() ? value.family.trim() : null,
      size: value.size && Number.isInteger(value.size) && value.size >= 12 && value.size <= 36 ? value.size : 18,
    };
  } catch { return { family: null, size: 18 }; }
}

export function useEditorFont() {
  const [font, set] = useState(readFont);
  function update(patch: Partial<FontPrefs>) {
    const prefs = { ...font, ...patch };
    set(prefs);
    try { localStorage.setItem(STORE, JSON.stringify(prefs)); } catch { /* 禁用本地存储时仍可在本次编辑中使用。 */ }
  }
  return { font, controls: <div className="qe-font" role="group" aria-label="快编字体，仅影响本机编辑器">
    <FontPickerButton label="编辑器字体" disabled={false} placeholder="默认字体" value={font.family}
      onCommit={family => update({ family })} />
    <IconButton size="sm" icon="zoom_out" label="缩小字号" isDisabled={font.size <= 12} onPress={() => update({ size: font.size - 1 })} />
    <span className="small">{font.size}px</span>
    <IconButton size="sm" icon="zoom_in" label="增大字号" isDisabled={font.size >= 36} onPress={() => update({ size: font.size + 1 })} />
  </div> };
}

export function SplitTools(props: {
  split: boolean; onSplit: (enabled: boolean) => void;
  linked: boolean; onLinked: (enabled: boolean) => void;
  insert: boolean; onInsert: (insert: boolean) => void;
  onSwap: () => void;
}) {
  return <>
    <Switch label="分屏" checked={props.split} onChange={props.onSplit} />
    {props.split && <>
      <IconButton size="sm" icon="swap_horiz" label="交换两栏" onPress={props.onSwap} />
      <Switch label="关联滚动" checked={props.linked} onChange={props.onLinked} />
      <Select label="跨栏位置" size="sm" value={props.insert ? 'insert' : 'end'} labelPlacement="side"
        onChange={value => props.onInsert(value === 'insert')}
        options={[{ value: 'end', label: '末尾' }, { value: 'insert', label: '光标行后' }]} />
    </>}
  </>;
}

export function ErrorList({ issues, onJump }: { issues: readonly LyricIssue[]; onJump: (issue: LyricIssue) => void }) {
  const first = issues[0];
  if (!first) return null;
  return <div className="qe-ruby-help small" role="alert">
    <Button variant="text" size="sm" danger onPress={() => onJump(first)}>第 {first.line} 行 · {first.message}</Button>
    {issues.length > 1 && <MenuTrigger>
      <Button size="sm" danger trailingIcon="arrow_drop_down">{issues.length} 处错误</Button>
      <Menu label="注音格式错误" onAction={id => onJump(issues[Number(id)]!)}>
        {issues.map((issue, i) => <MenuItem key={i} id={String(i)}>第 {issue.line} 行 · {issue.message}</MenuItem>)}
      </Menu>
    </MenuTrigger>}
  </div>;
}

export function DiffPreview({ diff, onJump }: { diff: FullTextDiffResult; onJump: (line: number) => void }) {
  const changed = diff.rows.filter(row => row.status !== 'unchanged');
  return <aside className="qe-diff-side" aria-label="变更预览">
    <div className="qe-diff-head">
      <strong>当前分支变更</strong>
      <span className="faint small">预计保留 {diff.stats.estimatedPreservedTokens} 个词元时间，重置 {diff.stats.estimatedResetTokens} 个</span>
    </div>
    <div className="qe-diff-list">
      {!changed.length && !diff.removedLines.length && <p className="faint small qe-diff-empty">当前分支没有改动。</p>}
      {changed.map(row => <button key={row.newLineIndex} className={`qe-diff-item st-${row.status}`} onClick={() => onJump(row.newLineIndex + 1)}>
        <span className="qe-diff-badge">第 {row.newLineIndex + 1} 行 · {row.status === 'added' ? '新增' : '修改'}</span>
        {row.previousText !== undefined && <span className="qe-diff-old">− {row.previousText || '（空行）'}</span>}
        <span className="qe-diff-new">+ {row.displayText || '（空行）'}</span>
      </button>)}
      {diff.removedLines.map(rem => <button key={rem.lineId} className="qe-diff-item st-removed" onClick={() => onJump(Math.min(diff.rows.length || 1, rem.lineIndex + 1))}>
        <span className="qe-diff-badge">原第 {rem.lineIndex + 1} 行 · 删除</span>
        <span className="qe-diff-old">− {rem.text || '（空行）'}</span>
      </button>)}
    </div>
  </aside>;
}
