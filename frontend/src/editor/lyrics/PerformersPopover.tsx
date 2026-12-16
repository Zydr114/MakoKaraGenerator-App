import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Dialog as AriaDialog, DialogTrigger, Heading, Popover } from 'react-aria-components';
import type { PerformerDto, SetLyricPerformersCommand } from '../../protocol';
import { nextDefaultPerformerColor, resolvePerformerList, summarizePerformerAssignment, type PerformerScope } from '../model/performers';
import { formatColor, parseColor } from '../model/settings';
import type { EditorSession, EditorState } from '../session/editor-session';
import { Button, IconButton } from '../ui/Button';
import { Checkbox, Segmented } from '../ui/choices';
import { toast } from '../ui/feedback';
import { ColorPickerPopover, CommitField, TextField } from '../ui/fields';
import { Tag } from '../ui/indicators';
import './performers-popover.css';

export type PerformerEntry = { anchor: Element; scope: PerformerScope };
export type OpenPerformerEntry = (entry: PerformerEntry) => void;

export function PerformerDots({ people = [], inherited = false }: { people?: readonly PerformerDto[] | undefined; inherited?: boolean }) {
  const names = people.map(p => p.name).join('、');
  return <span className="performer-dots" data-inherited={inherited} role={names ? 'img' : undefined}
    aria-label={names || undefined} title={names || undefined}>
    {people.slice(0, 3).map(p => <i key={p.id} style={{ backgroundColor: formatColor(p.color) }} />)}
  </span>;
}

export async function assignPerformers(session: EditorSession, command: SetLyricPerformersCommand, message: string, undo: () => void) {
  if (command.targets.length > 1000) {
    toast('一次最多分配 1000 个目标，请缩小选择范围');
    return;
  }
  const response = await session.command(command);
  if (response?.changed) toast(message, { label: '撤销', run: undo });
  return response;
}

interface PanelProps {
  state: EditorState;
  session: EditorSession;
  scopes: readonly PerformerScope[];
  onUndo: () => void;
}

export function PerformersPopover(props: PanelProps & { entry: PerformerEntry | null; closeEntry: () => void }) {
  const { state, entry } = props;
  const placement = { className: 'performer-popover', offset: 6, placement: 'bottom start' as const, containerPadding: 12 };
  return <>
    <DialogTrigger>
      <Button variant="ghost" size="sm" isDisabled={!props.session.supports('project-sessions.performers.read')}>
        <PerformerDots people={state.performers} />演唱者 <span className="tnum">{state.performers.length}</span>
      </Button>
      <Popover {...placement}><PerformerAssignContent {...props} /></Popover>
    </DialogTrigger>
    {entry && <Popover {...placement} isOpen triggerRef={{ current: entry.anchor }}
      onOpenChange={open => { if (!open) props.closeEntry(); }}>
      <PerformerAssignContent {...props} scopes={[entry.scope]} />
    </Popover>}
  </>;
}

export function PerformerAssignContent(props: PanelProps) {
  const [requested, setRequested] = useState<PerformerScope['value']>();
  const [view, setView] = useState<'assign' | 'manage'>(props.state.performers.length ? 'assign' : 'manage');
  const scope = props.scopes.find(s => s.value === requested) ?? props.scopes[0]!;
  return <AriaDialog aria-label={view === 'assign' ? '分配演唱者' : '管理演唱者'} className="performer-dialog">
    <header>
      <div className="performer-dialog-title">
        <Heading slot="title">{view === 'assign' ? '分配演唱者' : '管理演唱者'}</Heading>
        <span>{view === 'assign' ? scope.label : '名称与代表色'}</span>
      </div>
      <Segmented label="演唱者操作" size="sm" value={view} options={[
        { value: 'assign', label: '分配' }, { value: 'manage', label: `名单管理 · ${props.state.performers.length}` },
      ]} onChange={setView} />
    </header>
    {view === 'assign' && <Segmented className="performer-scope" label="分配范围" size="sm" value={scope.value} options={props.scopes} onChange={setRequested} />}
    <RosterAssignment {...props} scope={scope} view={view} onAdded={() => setView('assign')} />
  </AriaDialog>;
}

function RosterAssignment({ session, state, scope, view, onAdded, onUndo }: PanelProps & { scope: PerformerScope; view: 'assign' | 'manage'; onAdded: () => void }) {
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
  const [recentlyAdded, setRecentlyAdded] = useState<string>();
  const [name, setName] = useState('');
  const [customColor, setCustomColor] = useState<string>();
  const color = customColor ?? nextDefaultPerformerColor(performers);
  const busy = state.summary.isReadOnly || state.pendingCommands > 0 || state.syncing;
  const selected = resolvePerformerList(performers, draft ?? summary.checkedIds).map(p => p.id);
  const canAssign = !busy && summary.count > 0 && summary.count === scope.targets.length && session.supportsCommand('lyrics.setPerformers');
  const canAdd = !busy && session.supportsCommand('performers.add') && performers.length < 64;

  const assign = async (action: { mode: 'set'; performerIds: string[] } | { mode: 'clear' | 'inherit' }) => {
    const response = await assignPerformers(session, { type: 'lyrics.setPerformers', targets: scope.targets, ...action },
      action.mode === 'set' ? `${scope.label}已分配演唱者` : action.mode === 'clear' ? `${scope.label}已设为无演唱者` : `${scope.label}已恢复继承`, onUndo);
    if (response) { setDraft(undefined); setRecentlyAdded(undefined); }
  };
  const add = async () => {
    const parsed = parseColor(color);
    if (!canAdd || !name.trim() || name.trim().length > 64 || !parsed.ok) return;
    const id = globalThis.crypto?.randomUUID?.() ?? `performer-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    if (await session.command({ type: 'performers.add', id, name: name.trim(), color: parsed.value })) {
      setDraft([...selected.filter(value => value !== id), id]);
      setRecentlyAdded(id);
      setName('');
      setCustomColor(undefined);
      onAdded();
    }
  };
  const move = (index: number, delta: number) => {
    const ids = performers.map(p => p.id);
    [ids[index], ids[index + delta]] = [ids[index + delta]!, ids[index]!];
    void session.command({ type: 'performers.reorder', performerIds: ids });
  };
  const status = { inherit: '继承', clear: '显式无演唱者', set: '已分配', mixed: '混合分配' } as const;
  return <>
    {view === 'assign' && <p className="performer-guidance">
      选择一位或多位演唱者，再点“应用分配”。点编号可立即分配单人。{recentlyAdded && <span> 新演唱者已加入选择。</span>}
    </p>}
    {view === 'manage' && <p className="performer-guidance">在这里添加和维护名单。新建后会自动选中，并带回当前分配范围。</p>}
    <section className="performer-roster" data-view={view} aria-label="演唱者名册">
      {view === 'assign' && <div className="performer-assignment-status">
        <Tag>{summary.kind ? status[summary.kind] : '未分配'}</Tag>
        {selected.length > 0 && <span>已选 {selected.length} 位</span>}
      </div>}
      {!performers.length && <p>{view === 'assign' ? '名单为空。切到“名单管理”添加第一位演唱者。' : '添加第一位演唱者，即可为歌词分色。'}</p>}
      {performers.map((p, i) => {
        const checked = selected.includes(p.id);
        const updateDisabled = busy || view === 'assign' || !session.supportsCommand('performers.update');
        const single = () => void assign({ mode: 'set', performerIds: [p.id] });
        return <div className="performer-row" key={p.id}>
          {view === 'assign' ? <>
            <Checkbox label={<span className="performer-sr">选择{p.name}</span>} checked={checked}
              indeterminate={!draft && summary.indeterminate(p.id)} disabled={!canAssign}
              onChange={() => { setDraft(checked ? selected.filter(id => id !== p.id) : [...selected, p.id]); setRecentlyAdded(undefined); }} />
            <Button variant="ghost" size="sm" className="performer-number" aria-label={`只分配给${p.name}`}
              isDisabled={!canAssign} onPress={single}>{i < 9 ? i + 1 : '·'}</Button>
          </> : <span className="performer-order" aria-label={`顺序 ${i + 1}`}>{i + 1}</span>}
          <ColorPickerPopover label={`${p.name}的代表色`} value={formatColor(p.color)} isDisabled={updateDisabled}
            {...(view === 'assign' ? { className: 'roster-color-readonly' } : {})}
            onCommit={hex => {
              const next = parseColor(hex);
              if (next.ok && formatColor(next.value) !== formatColor(p.color))
                void session.command({ type: 'performers.update', performerId: p.id, color: next.value });
            }} />
          {view === 'manage' ? <CommitField label={`演唱者名称（${p.name}）`} labelPlacement="none" size="sm" value={p.name}
            disabled={updateDisabled} validate={v => !v.trim() || v.trim().length > 64 ? '名称需为 1–64 个字符' : undefined}
            onCommit={v => void session.command({ type: 'performers.update', performerId: p.id, name: v.trim() })} /> : <span className="performer-name">{p.name}</span>}
          {view === 'manage' && <>
          <IconButton size="sm" icon="arrow_upward" label={`上移${p.name}`} isDisabled={busy || i === 0 || !session.supportsCommand('performers.reorder')} onPress={() => move(i, -1)} />
          <IconButton size="sm" icon="arrow_downward" label={`下移${p.name}`} isDisabled={busy || i + 1 === performers.length || !session.supportsCommand('performers.reorder')} onPress={() => move(i, 1)} />
          <IconButton size="sm" icon="delete" label={`删除${p.name}`} isDisabled={busy || !session.supportsCommand('performers.remove')}
            onPress={() => void session.command({ type: 'performers.remove', performerId: p.id }).then(r => {
              if (r?.changed) toast(`已删除演唱者「${p.name}」`, { label: '撤销', run: onUndo });
            })} />
          </>}
        </div>;
      })}
    </section>
    {view === 'manage' && <div className="performer-add">
      <TextField label="新增演唱者名称" labelPlacement="none" size="sm" placeholder="新增演唱者名称…" autoFocus={!performers.length}
        value={name} onChange={setName} onEnter={() => void add()} disabled={!canAdd} />
      <ColorPickerPopover label="新演唱者的代表色" value={color} isDisabled={!canAdd} onCommit={setCustomColor} />
      <Button variant="tonal" size="sm" icon="add" isDisabled={!canAdd || !name.trim() || name.trim().length > 64} onPress={() => void add()}>添加</Button>
    </div>}
    {view === 'assign' && <footer ref={footer}>
      <Button variant="text" size="sm" isDisabled={!canAssign} onPress={() => void assign({ mode: 'inherit' })}>{scope.value === 'branch' ? '清除分支默认' : '恢复继承'}</Button>
      <Button variant="text" size="sm" isDisabled={!canAssign} onPress={() => void assign({ mode: 'clear' })}>设为无演唱者</Button>
      <Button variant="filled" size="sm" isDisabled={!canAssign || !selected.length || (!draft && performers.some(p => summary.indeterminate(p.id)))} onPress={() => void assign({ mode: 'set', performerIds: selected })}>应用分配</Button>
    </footer>}
  </>;
}
