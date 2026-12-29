import { rememberColor } from '../model/color-palette';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Dialog as AriaDialog, DialogTrigger, Heading, Popover } from 'react-aria-components';
import type { PerformerDto, SetLyricPerformersCommand } from '../../protocol';
import { nextDefaultPerformerColor, resolvePerformerList, summarizePerformerAssignment, type PerformerScope } from '../model/performers';
import { formatColor, parseColor } from '../model/settings';
import type { EditorSession, EditorState } from '../session/editor-session';
import { Button, IconButton } from '../ui/Button';
import { Checkbox, Segmented } from '../ui/choices';
import { undoAction } from '../session/undo-action';
import { toast } from '../ui/feedback';
import { ColorPickerPopover, CommitField, TextField } from '../ui/fields';
import { useObservableSelector } from '../ui/hooks';
import { Tag } from '../ui/indicators';

const NOOP_SOURCE = { subscribe: () => () => undefined, get: () => undefined as EditorState | undefined };

function useSessionBusy(session: EditorSession, fallback: EditorState): boolean {
  const source = session.state$ ?? NOOP_SOURCE;
  const live = useObservableSelector(source, (s) => (s ? s.pendingCommands > 0 || s.syncing : undefined));
  return live ?? (fallback.pendingCommands > 0 || fallback.syncing);
}

export type PerformerEntry = { anchor: Element; scope: PerformerScope };
export type OpenPerformerEntry = (entry: PerformerEntry) => void;

export function PerformerDots({ people = [], inherited = false }: { people?: readonly PerformerDto[] | undefined; inherited?: boolean }) {
  const names = people.map(p => p.name).join('、');
  return <span className="performer-dots" data-inherited={inherited} role={names ? 'img' : undefined}
    aria-label={names || undefined} title={names || undefined}>
    {people.slice(0, 3).map(p => <i key={p.id} style={{ backgroundColor: formatColor(p.color) }} />)}
  </span>;
}

export async function assignPerformers(session: EditorSession, command: SetLyricPerformersCommand, message: string) {
  if (command.targets.length > 1000) {
    toast('一次最多分配 1000 个目标，请缩小选择范围');
    return;
  }
  const response = await session.command(command);
  if (response?.changed) toast(message, undoAction(session, response.projectRevision));
  return response;
}

interface PanelProps {
  state: EditorState;
  session: EditorSession;
  scopes: readonly PerformerScope[];
}

export function PerformersPopover(props: PanelProps & { hideTrigger?: boolean; entry: PerformerEntry | null; closeEntry: () => void }) {
  const { state, entry } = props;
  const placement = { className: 'performer-popover', offset: 6, placement: 'bottom start' as const, containerPadding: 12 };
  return <>
    {!props.hideTrigger && <DialogTrigger>
      <Button variant="ghost" size="sm" isDisabled={!props.session.supports('project-sessions.performers.read')}>
        <PerformerDots people={state.performers} />演唱者 <span className="tnum">{state.performers.length}</span>
      </Button>
      <Popover {...placement}><PerformerAssignContent {...props} /></Popover>
    </DialogTrigger>}
    {entry && <Popover {...placement} isOpen triggerRef={{ current: entry.anchor }}
      onOpenChange={open => { if (!open) props.closeEntry(); }}>
      <PerformerAssignContent {...props} scopes={[entry.scope]} />
    </Popover>}
  </>;
}

export function PerformerAssignContent(props: PanelProps) {
  const [requested, setRequested] = useState<PerformerScope['value']>();
  const scope = props.scopes.find(s => s.value === requested) ?? props.scopes[0]!;
  return <AriaDialog aria-label="演唱者" className="performer-dialog">
    <header>
      <Heading slot="title">演唱者</Heading>
      <Segmented label="分配范围" size="sm" value={scope.value} options={props.scopes} onChange={setRequested} />
    </header>
    <RosterAssignment key={scope.value} {...props} scope={scope} />
  </AriaDialog>;
}

function RosterAssignment({ session, state, scope, manage = false }: PanelProps & { scope: PerformerScope; manage?: boolean }) {
  const { performers } = state;
  const footer = useRef<HTMLElement>(null);
  // A pending command can disable the focused button. Keep Escape and Tab in this dialog.
  useLayoutEffect(() => {
    if (document.activeElement === document.body)
      footer.current?.closest<HTMLElement>('[role="dialog"]')?.focus({ preventScroll: true });
  });

  const branch = state.branches?.find(b => b.id === state.branchId);
  const summary = useMemo(() => summarizePerformerAssignment(scope.targets, branch, state.lines), [scope.targets, branch, state.lines]);
  const [draft, setDraft] = useState<readonly string[]>();
  const [name, setName] = useState('');
  const [customColor, setCustomColor] = useState<string>();
  const color = customColor ?? nextDefaultPerformerColor(performers);
  const sessionBusy = useSessionBusy(session, state);
  const busy = state.summary.isReadOnly || sessionBusy;
  const selected = resolvePerformerList(performers, draft ?? summary.checkedIds).map(p => p.id);
  const canAssign = !busy && summary.count > 0 && summary.count === scope.targets.length && session.supportsCommand('lyrics.setPerformers');
  const canAdd = !busy && session.supportsCommand('performers.add') && performers.length < 64;

  const assign = async (action: { mode: 'set'; performerIds: string[] } | { mode: 'clear' | 'inherit' }) => {
    const response = await assignPerformers(session, { type: 'lyrics.setPerformers', targets: scope.targets, ...action },
      action.mode === 'set' ? `${scope.label}已分配演唱者` : action.mode === 'clear' ? `${scope.label}已设为无演唱者` : `${scope.label}已恢复继承`);
    if (response) setDraft(undefined);
  };
  const add = async () => {
    const parsed = parseColor(color);
    if (!canAdd || !name.trim() || name.trim().length > 64 || !parsed.ok) return;
    const id = globalThis.crypto?.randomUUID?.() ?? `performer-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    if (await session.command({ type: 'performers.add', id, name: name.trim(), color: parsed.value })) {
      if (customColor) rememberColor(color);
      setDraft([...selected.filter(value => value !== id), id]);
      setName('');
      setCustomColor(undefined);
    }
  };
  const move = (index: number, delta: number) => {
    const ids = performers.map(p => p.id);
    [ids[index], ids[index + delta]] = [ids[index + delta]!, ids[index]!];
    void session.command({ type: 'performers.reorder', performerIds: ids });
  };
  const status = { inherit: '继承', clear: '显式无演唱者', set: '已分配', mixed: '混合分配' } as const;
  return <>
    {!manage && <section className="performer-roster" aria-label="演唱者名册">
      <div className="performer-assignment-status">
        <Tag>{summary.kind ? status[summary.kind] : '未分配'}</Tag>
        {selected.length > 0 && <span>已选 {selected.length} 位</span>}
      </div>
      {!performers.length && <p>暂无演唱者</p>}
      {performers.map((p, i) => {
        const checked = selected.includes(p.id);
        const single = () => void assign({ mode: 'set', performerIds: [p.id] });
        return <div className="performer-row" key={p.id}>
          <Checkbox label={<span className="performer-sr">选择{p.name}</span>} checked={checked}
            indeterminate={!draft && summary.indeterminate(p.id)} disabled={!canAssign}
            onChange={() => setDraft(checked ? selected.filter(id => id !== p.id) : [...selected, p.id])} />
          <Button variant="ghost" size="sm" className="performer-number" aria-label={`只分配给${p.name}`}
            isDisabled={!canAssign} onPress={single}>{i < 9 ? i + 1 : '·'}</Button>
          <i className="performer-swatch" aria-hidden style={{ backgroundColor: formatColor(p.color) }} />
          <span className="performer-name">{p.name}</span>
        </div>;
      })}
    </section>}
    <details className="performer-manager" open={manage || !performers.length}>
      <summary hidden={manage}>管理演唱者</summary>
      <section className="performer-manager-list" aria-label="演唱者名册管理">
        {performers.map((p, i) => {
          const updateDisabled = busy || !session.supportsCommand('performers.update');
          return <div className="performer-row" key={p.id}>
            <ColorPickerPopover label={`${p.name}的代表色`} value={formatColor(p.color)} isDisabled={updateDisabled}
              onCommit={hex => {
                const next = parseColor(hex);
                if (next.ok && formatColor(next.value) !== formatColor(p.color))
                  void session.command({ type: 'performers.update', performerId: p.id, color: next.value })
                    .then(result => { if (result?.changed) rememberColor(hex); });
              }} />
            <CommitField label={`演唱者名称（${p.name}）`} labelPlacement="none" size="sm" value={p.name}
              disabled={updateDisabled} validate={v => !v.trim() || v.trim().length > 64 ? '名称需为 1–64 个字符' : undefined}
              onCommit={v => void session.command({ type: 'performers.update', performerId: p.id, name: v.trim() })} />
            <IconButton size="sm" icon="arrow_upward" label={`上移${p.name}`} isDisabled={busy || i === 0 || !session.supportsCommand('performers.reorder')} onPress={() => move(i, -1)} />
            <IconButton size="sm" icon="arrow_downward" label={`下移${p.name}`} isDisabled={busy || i + 1 === performers.length || !session.supportsCommand('performers.reorder')} onPress={() => move(i, 1)} />
            <IconButton size="sm" icon="delete" label={`删除${p.name}`} isDisabled={busy || !session.supportsCommand('performers.remove')}
              onPress={() => void session.command({ type: 'performers.remove', performerId: p.id }).then(r => {
                if (r?.changed) toast(`已删除演唱者「${p.name}」`, undoAction(session, r.projectRevision));
              })} />
          </div>;
        })}
      </section>
      <div className="performer-add">
        <TextField label="新增演唱者名称" labelPlacement="none" size="sm" placeholder="新增演唱者名称…" autoFocus={!performers.length}
          value={name} onChange={setName} onEnter={() => void add()} disabled={!canAdd} />
        <ColorPickerPopover label="新演唱者的代表色" value={color} isDisabled={!canAdd} onCommit={setCustomColor} />
        <Button variant="tonal" size="sm" icon="add" isDisabled={!canAdd || !name.trim() || name.trim().length > 64} onPress={() => void add()}>添加</Button>
      </div>
    </details>
    {!manage && <footer ref={footer}>
      <Button variant="text" size="sm" isDisabled={!canAssign} onPress={() => void assign({ mode: 'inherit' })}>{scope.value === 'branch' ? '清除分支默认' : '恢复继承'}</Button>
      <Button variant="text" size="sm" isDisabled={!canAssign} onPress={() => void assign({ mode: 'clear' })}>设为无演唱者</Button>
      <Button variant="filled" size="sm" isDisabled={!canAssign || !selected.length || (!draft && performers.some(p => summary.indeterminate(p.id)))} onPress={() => void assign({ mode: 'set', performerIds: selected })}>应用分配</Button>
    </footer>}
  </>;
}

/** Keep the active selection visible while working down a song. */
export function PerformerStrip(props: PanelProps & { disabled?: boolean }) {
  const { state, session, scopes } = props;
  const scope = scopes[0]!;
  const branch = state.branches?.find(b => b.id === state.branchId);
  const summary = useMemo(() => summarizePerformerAssignment(scope.targets, branch, state.lines), [scope, branch, state.lines]);
  const sessionBusy = useSessionBusy(session, state);
  const disabled = props.disabled || state.summary.isReadOnly || sessionBusy ||
    !session.supportsCommand('lyrics.setPerformers') || !summary.count || summary.count !== scope.targets.length || scope.value === 'branch';
  const status = scope.value === 'branch' ? '选择歌词' :
    ({ inherit: '继承', set: '已分配', clear: '无演唱者', mixed: '混合' } as const)[summary.kind ?? 'inherit'];
  return <div className="performer-strip" inert={props.disabled} role="group" aria-label="演唱者分色">
    <span className="performer-target" role="status">
      <strong>{scope.value === 'branch' ? '演唱者' : scope.label}</strong>
      <small>{status}</small>
    </span>
    <div className="performer-actions">
      <DialogTrigger>
        <Button size="sm" variant="tonal" icon={state.performers.length ? 'tune' : 'add'}>
          {state.performers.length ? '管理演唱者' : '添加演唱者'}
        </Button>
        <Popover className="performer-popover" offset={6} placement="bottom start" containerPadding={12}>
          <AriaDialog aria-label="管理演唱者" className="performer-dialog">
            <Heading slot="title">管理演唱者</Heading>
            <RosterAssignment {...props} scope={scope} manage />
          </AriaDialog>
        </Popover>
      </DialogTrigger>
      <Button variant="text" size="sm" isDisabled={disabled} onPress={() => void assignPerformers(session,
        { type: 'lyrics.setPerformers', targets: scope.targets, mode: 'inherit' }, scope.label + '已恢复继承')}>恢复继承</Button>
      <Button variant="text" size="sm" isDisabled={disabled} onPress={() => void assignPerformers(session,
        { type: 'lyrics.setPerformers', targets: scope.targets, mode: 'clear' }, scope.label + '已设为无演唱者')}>无演唱者</Button>
      <DialogTrigger>
        <Button variant="ghost" size="sm" aria-label="更多分配范围" icon="more_horiz" />
        <Popover className="performer-popover" offset={6} placement="bottom start" containerPadding={12}>
          <PerformerAssignContent {...props} />
        </Popover>
      </DialogTrigger>
    </div>
    {state.performers.length ?
      <div className="performer-choices">
        {state.performers.map((person, i) => {
          const checked = summary.checked(person.id);
          const partial = summary.indeterminate(person.id);
          const mode = checked ? 'remove' : 'add';
          const action = checked ? '移除' : '加入';
          return <button type="button" key={person.id} disabled={disabled} aria-pressed={partial ? 'mixed' : checked}
            title={action + person.name + (partial ? '（部分选中）' : '') + (i < 9 ? ` · 按 ${i + 1} 只分配给此人` : '')}
            onClick={() => void assignPerformers(session, { type: 'lyrics.setPerformers', targets: scope.targets, mode, performerIds: [person.id] },
              scope.label + ' · ' + action + person.name)}>
            <i style={{ background: formatColor(person.color) }} />
            <span>{person.name}</span>{i < 9 && <kbd aria-hidden>{i + 1}</kbd>}
          </button>;
        })}
      </div>
    : <span className="performer-empty">添加演唱者后，选择歌词即可分色</span>}
  </div>;
}
