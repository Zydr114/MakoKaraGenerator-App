import { useLayoutEffect, useRef, type ComponentProps, type CSSProperties } from 'react';
import type { LyricBranchTimingMode } from '../../protocol';
import { timingText } from './BranchFields';
import { shortBranchName } from '../model/branches';
import { Tabs } from '../ui/Tabs';
import { LyricEditor } from './LyricEditor';

export type QuickSource = {
  id: string; label: string; timingMode: LyricBranchTimingMode; language?: string; policy: string;
};
export type PaneSide = 'left' | 'right';

export function QuickEditPane(props: {
  source: QuickSource;
  sources: readonly QuickSource[];
  side: PaneSide | undefined;
  stacked: boolean;
  active: boolean;
  family: string | null;
  dirty: ReadonlySet<string>;
  onChoose: (id: string) => void;
  editor: Omit<ComponentProps<typeof LyricEditor>, 'label' | 'lang'>;
}) {
  const { source, side, stacked, active, editor } = props;
  const label = stacked ? (side === 'left' ? '上栏' : '下栏') : (side === 'left' ? '左栏' : '右栏');
  const tabs = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    tabs.current?.querySelector('[role=tab][aria-selected=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [source.id, side]);
  const fallback = source.language?.toLowerCase().startsWith('zh') ? 'var(--font)' : 'var(--font-ja)';
  return <section className="qe-pane" data-side={side} data-active={active || undefined} aria-label={source.label}
    style={{ '--qe-font': props.family ? `${JSON.stringify(props.family)}, ${fallback}` : fallback } as CSSProperties}>
    <div className="qe-sources" ref={tabs}>
      <Tabs label={side ? label + '分支' : '快编歌词来源'} className="qe-tabs" value={source.id} onChange={props.onChoose}
        options={props.sources.map(b => ({
          value: b.id, label: shortBranchName(b.label),
          badge: props.dirty.has(b.id) ? <span className="qe-unsaved" aria-label="未保存">●</span> : undefined,
        }))} />
    </div>
    <header className="qe-pane-head">
      <span className="qe-summary small" title={source.label}>
        <b>{source.label}</b> · {timingText[source.timingMode]} · {source.policy}
      </span>
    </header>
    <div className="qe-editor-wrap">
      <LyricEditor {...editor} lang={source.language || 'ja'} label={side ? `${label}歌词编辑器` : '全文歌词编辑器'} />
    </div>
  </section>;
}
