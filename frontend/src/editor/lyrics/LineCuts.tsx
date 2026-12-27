import { useLayoutEffect, useRef, type KeyboardEvent } from 'react';
import type { ObservableValue } from '../../client/observable';
import { useObservable } from '../ui/hooks';
import { cutHint, type SplitSource } from '../model/line-split';
import { isCjkCodePoint } from '../model/token-semantics';
import { Button } from '../ui/Button';
import { Switch } from '../ui/choices';
import { Icon } from '../ui/Icon';
import type { LineSplit } from './useLineSplit';

export interface CutRow {
  source: SplitSource;
  controller: LineSplit;
  preview: ObservableValue<number | undefined>;
}

export function splitKey(event: KeyboardEvent, controller: LineSplit) {
  const key = event.key;
  const target = event.target as HTMLElement;
  const at = Number(target.dataset.cut);
  const mod = event.ctrlKey || event.metaKey;
  if (at && (key === 'ArrowLeft' || key === 'ArrowRight')) {
    const next = at + (key === 'ArrowLeft' ? -1 : 1);
    target.closest('.stage-line')?.querySelector<HTMLButtonElement>('[data-cut="' + next + '"]')?.focus();
  } else if (mod && key === 'Enter') {
    if (!event.repeat) void controller.apply();
  } else if (mod && key.toLowerCase() === 'z' && !event.shiftKey) {
    controller.undo();
  } else if (key === 'Escape') {
    if (controller.draft?.switchTo) controller.resume();
    else if (controller.draft) controller.cancel();
    else target.closest<HTMLElement>('.lyrics-stage-shell')?.focus();
  } else if (at && key === ' ') {
    if (!event.repeat) target.click();
  } else return;
  event.preventDefault();
  event.stopPropagation();
}

/** 切点跟随左字换行，原词元外壳继续负责选字、拖选、注音和演唱者标记。 */
export function CutText({ row, index }: { row: CutRow; index: number }) {
  const { source, controller, preview } = row;
  const { chars, tokenStarts } = source;
  const start = tokenStarts[index] ?? 0;
  const end = tokenStarts[index + 1] ?? chars.length;
  const cuts = controller.draft?.cuts ?? source.original;
  return chars.slice(start, end).map((char, i) => {
    const at = start + i + 1;
    const next = chars[at];
    const cut = cuts.has(at);
    const narrow = next && !isCjkCodePoint(char.codePointAt(0)!) && !isCjkCodePoint(next.codePointAt(0)!);
    return <span key={at} className="cut-unit">
      {/^\s+$/u.test(char) ? <span className="cut-space">{char}</span> : char}
      {next && <button type="button" className={narrow ? 'cut-gap narrow' : 'cut-gap'}
        data-cut={at} aria-pressed={cut} tabIndex={at === 1 ? 0 : -1}
        aria-label={('第 ' + at + ' 字后，「' + char + '」和「' + next + '」之间，' + (cut ? '取消切点' : '增加切点')).replace(/「\s+」/gu, '「空格」')}
        aria-disabled={controller.locked || !!controller.draft?.switchTo}
        onClick={e => { e.stopPropagation(); controller.toggle(source, at); }}
        onDoubleClick={e => e.stopPropagation()}
        onMouseEnter={() => preview.set(at)} onMouseLeave={() => preview.set(undefined)}
        onFocus={() => preview.set(at)} onBlur={() => preview.set(undefined)}
      />}
    </span>;
  });
}

export function CutHeading({ row, preview, reason }: {
  row: CutRow | undefined;
  preview: ObservableValue<number | undefined>;
  reason: string | undefined;
}) {
  const at = useObservable(preview);
  const draft = row?.controller.draft;
  const hint = row && at && at < row.source.chars.length
    ? cutHint(row.source.chars, draft?.cuts ?? row.source.original, at)
    : reason ?? (draft ? '切分未应用' : '点击字间竖线，增加或取消切点');
  return <div className="cut-heading">
    <span role="status" title={hint}>{hint}</span>
    {row && <span className="cut-keys">← → 选择切点　空格 切换</span>}
  </div>;
}

export function CutCount({ row }: { row: CutRow }) {
  return <span className="cut-count" aria-live="polite">
    <Icon name="content_cut" />{(row.controller.draft?.cuts ?? row.source.original).size + 1} 段
  </span>;
}

export function CutActions({ controller, detached = false }: { controller: LineSplit; detached?: boolean }) {
  const { draft, busy, problem, locked } = controller;
  const panel = useRef<HTMLDivElement>(null);
  const switching = draft?.switchTo;
  useLayoutEffect(() => {
    if (!switching) return;
    panel.current?.scrollIntoView?.({ block: 'nearest' });
    panel.current?.querySelector<HTMLButtonElement>('.cut-resume')?.focus({ preventScroll: true });
  }, [switching]);
  if (!draft) return null;
  const { plan } = draft;
  return <div ref={panel} className="cut-actions" data-split-controls="" role="group" aria-label="切分草稿"
    onKeyDown={e => splitKey(e, controller)}>
    {detached && <div className="cut-summary">第 {draft.index + 1} 行原草稿　{typeof plan === 'string'
      ? draft.source.line.text : plan.segments.map((text, i) => <span key={i}>「{text}」</span>)}</div>}
    {typeof plan !== 'string' && !!plan.warnings.length && <div className="cut-warning">
      {plan.command.type === 'project.applyEdits' && '先合并再拆开。'}{plan.warnings.join('。')}。
    </div>}
    {!busy && (problem || draft.error) && <div role="alert" className="errline">{problem || draft.error}</div>}
    {switching && <div role="status">第 {draft.index + 1} 行的切分尚未应用，要先应用再切换吗？</div>}
    <div className="cut-buttons">
      <Switch label="估算新段时间" checked={draft.estimate} onChange={controller.estimate} disabled={locked || !!switching} />
      {switching && <Button className="cut-resume" variant="text" size="sm" onPress={controller.resume} isDisabled={busy}>继续编辑</Button>}
      <Button variant="text" size="sm" onPress={controller.cancel} isDisabled={busy}>{switching ? '放弃并切换' : '取消'}</Button>
      <Button className="cut-apply" variant="filled" size="sm" isDisabled={!!problem || busy} onPress={() => void controller.apply()}>
        {busy ? '应用中…' : switching ? '应用并切换' : '应用'}
      </Button>
    </div>
  </div>;
}
