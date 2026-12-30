import { useLayoutEffect, useRef, type KeyboardEvent, type Ref } from 'react';
import type { LyricBranchTimingMode } from '../../protocol';
import { TIMING_MODE_TEXT } from '../model/branches';
import { Button } from '../ui/Button';
import { Menu, MenuItem, MenuTrigger } from '../ui/Menu';
import type { FullTextDiffResult } from './full-text-diff';

type Source = { id: string; label: string; timingMode: LyricBranchTimingMode };
export type PaneSide = 'left' | 'right';

export function QuickEditPane(props: {
  source: Source;
  sources: readonly Source[];
  side: PaneSide | undefined;
  otherId: string | undefined;
  active: boolean;
  diff: FullTextDiffResult | undefined;
  text: string;
  inlineRuby: boolean;
  readOnly: boolean;
  editorRef: Ref<HTMLTextAreaElement>;
  onChoose: (id: string) => void;
  onMove: () => void;
  onChange: (text: string) => void;
  onKeyDown: (e: KeyboardEvent<HTMLTextAreaElement>) => void;
}) {
  const { source, side, diff, active, text } = props;
  const gutter = useRef<HTMLDivElement>(null);
  const syncScroll = () => {
    const el = gutter.current;
    if (el?.nextElementSibling) el.scrollTop = el.nextElementSibling.scrollTop;
  };
  useLayoutEffect(syncScroll, [side, !!diff]);
  const label = side === 'left' ? '左栏' : '右栏';
  const destination = side === 'left' ? '右栏' : '左栏';

  // 隐藏的来源保留同一个 textarea，切换标签和分屏时浏览器原生选区、滚动与撤销栈均可沿用。
  return (
    <section className="qe-pane" hidden={!diff} data-side={side} data-active={active || undefined} aria-label={source.label}>
      {side && <header className="qe-pane-head">
        <MenuTrigger>
          <Button className="qe-source" variant="ghost" size="sm" trailingIcon="arrow_drop_down"
            aria-label={`${label}来源：${source.label}`}>
            <span>{source.label}</span>
          </Button>
          <Menu label={`${label}来源`} selectionMode="single" selectedKeys={[source.id]} onAction={id => props.onChoose(String(id))}>
            {props.sources.map(s => (
              <MenuItem key={s.id} id={s.id} disabled={s.id === props.otherId}
                description={s.id === props.otherId ? `已在${destination}打开` : TIMING_MODE_TEXT[s.timingMode]}>
                {s.label}
              </MenuItem>
            ))}
          </Menu>
        </MenuTrigger>
        <span className="spacer" />
        <Button variant="text" size="sm" isDisabled={props.readOnly || !text} onPress={props.onMove}
          aria-description="将当前行或选中的整行追加到另一栏末尾，不带时间"
          {...(side === 'left' ? { trailingIcon: 'chevron_right' } : { icon: 'chevron_left' })}>
          移至{destination}
        </Button>
      </header>}
      <div className="qe-editor-wrap">
        {diff && <div className="qe-gutter" ref={gutter} aria-hidden>
          {(diff.rows.length ? diff.rows : [{ newLineIndex: 0, status: 'unchanged' }]).map(row => (
            <div key={row.newLineIndex} className={`qe-gline st-${row.status}`}>
              <span className="qe-gmark">{row.status === 'added' ? '+' : row.status === 'modified' ? '~' : ''}</span>
              <span className="qe-gnum">{row.newLineIndex + 1}</span>
            </div>
          ))}
        </div>}
        <textarea
          ref={props.editorRef}
          className="qe-textarea"
          value={text}
          readOnly={props.readOnly}
          spellCheck={false}
          wrap="off"
          aria-label={side ? `${label}歌词编辑器` : '全文歌词编辑器'}
          aria-describedby={props.inlineRuby ? 'qe-ruby-help' : undefined}
          aria-invalid={!!diff?.invalidLine}
          placeholder="每行一句歌词，未改动的部分会保留时间和注音"
          onFocus={() => { if (!active) props.onChoose(source.id); }}
          onChange={e => props.onChange(e.target.value)}
          onScroll={syncScroll}
          onKeyDown={props.onKeyDown}
        />
      </div>
    </section>
  );
}
