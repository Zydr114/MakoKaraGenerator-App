// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ObservableValue } from '../../src/client/observable';
import { useLineSplit, type LineSplit } from '../../src/editor/lyrics/useLineSplit';
import { splitSource } from '../../src/editor/model/line-split';
import type { EditorSession, EditorState } from '../../src/editor/session/editor-session';
import { toast } from '../../src/editor/ui/feedback';
import { revision } from '../../src/protocol';

vi.mock('../../src/editor/ui/feedback', () => ({ toast: vi.fn() }));
let root: Root;
let split: LineSplit;
afterEach(async () => {
  await act(async () => root.unmount());
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

async function mount() {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const row = (...parts: string[]) => ({ id: 'l', branchId: 'b', text: parts.join(''), ruby: [],
    tokens: parts.map((text, i) => ({ id: String(i), lineId: 'l', text })) });
  const line = row('晚风', '吹过');
  const source = splitSource(line);
  if (typeof source === 'string') throw new Error(source);
  const state = {
    summary: { projectSessionId: 'p', projectRevision: revision('4') }, branchId: 'b', linesRevision: revision('4'),
    selection: { lineId: 'l' }, lines: [line], syncing: false, pendingCommands: 0,
  } as unknown as EditorState;
  const state$ = new ObservableValue(state);
  const command = vi.fn();
  const supportsCommand = vi.fn(() => true);
  const select = vi.fn();
  const session = {
    get state() { return state$.get(); }, get latestRevision() { return this.state.summary.projectRevision; },
    state$, command, supportsCommand, select, waitForRefresh: vi.fn(),
  };
  function Harness() {
    split = useLineSplit(session as unknown as EditorSession);
    return null;
  }
  root = createRoot(document.createElement('div'));
  await act(async () => root.render(<Harness />));
  const click = (at: number) => act(async () => split.toggle(source, at));
  await click(2);
  return { click, state, state$, command, select, row, supportsCommand };
}

describe('行内切分草稿', () => {
  it('撤回或反向点击至初始状态不写入工程，重开默认不估算', async () => {
    const { click, command } = await mount();
    await act(async () => split.estimate(true));
    await click(1);
    await act(async () => split.undo());
    expect(split.draft?.cuts.size).toBe(0);
    await click(2);
    expect(split.draft).toBeUndefined();
    await click(1);
    expect(split.draft?.estimate).toBe(false);
    expect(command).not.toHaveBeenCalled();
  });
  it('确认切换可继续编辑或放弃，混合改动被拒绝后不回退为两次写入', async () => {
    const { click, supportsCommand, command } = await mount();
    supportsCommand.mockImplementation((type?: string) => type !== 'project.applyEdits');
    await click(1);
    expect(split.problem).toBeUndefined();
    const go = vi.fn();
    await act(async () => { split.requestSwitch(go); await split.apply(); });
    await act(async () => split.resume());
    expect(go).not.toHaveBeenCalled();
    await act(async () => split.requestSwitch(go));
    await act(async () => split.cancel());
    expect(go).toHaveBeenCalledOnce();
    expect(command).toHaveBeenCalledOnce();
    expect(command.mock.calls[0]![0].type).toBe('project.applyEdits');
  });
  it.each(['branch', 'revision', 'line', 'selection', 'readonly', 'syncing', 'pending'])('保留原草稿并禁止套用 · %s', async kind => {
    const { state, state$, command, row } = await mount();
    const next = { ...state, summary: { ...state.summary } };
    if (kind === 'branch') next.branchId = 'b2';
    if (kind === 'revision') next.summary.projectRevision = revision('6');
    if (kind === 'line') next.lines = [row('错', '行')];
    if (kind === 'selection') next.selection = { lineId: 'other' };
    if (kind === 'readonly') next.summary.isReadOnly = true;
    if (kind === 'syncing') next.syncing = true;
    if (kind === 'pending') next.pendingCommands = 1;
    await act(async () => state$.set(next));
    await act(async () => split.apply());
    expect(split.problem).toBeTruthy();
    expect(split.draft?.source.line.text).toBe('晚风吹过');
    expect(command).not.toHaveBeenCalled();
  });
  it('连按不会重复提交，排队中切轨或卸载后 guard 失效，迟到回执不跳转', async () => {
    const { state, state$, command, select } = await mount();
    let finish!: (value: unknown) => void;
    const pending = new Promise(resolve => { finish = resolve; });
    command.mockReturnValue(pending);
    const go = vi.fn();
    await act(async () => { split.requestSwitch(go); void split.apply(); void split.apply(); });
    expect(command).toHaveBeenCalledOnce();
    const { guard } = command.mock.calls[0]![1];
    expect(guard(revision('4'))).toBe(true);
    expect(guard(revision('5'))).toBe(false);
    await act(async () => state$.set({ ...state, branchId: 'b2' }));
    expect(guard(revision('4'))).toBe(false);
    await act(async () => { root.render(null); });
    state$.set(state);
    expect(guard(revision('4'))).toBe(false);
    finish({ changed: true, projectRevision: revision('5') });
    await pending;
    expect(select).not.toHaveBeenCalled();
    expect(go).not.toHaveBeenCalled();
    expect(toast).not.toHaveBeenCalled();
  });
  it('被拒后保留草稿，成功后读回最终分组才执行切换，并绑定一次撤销', async () => {
    const { click, state, state$, command, row } = await mount();
    await click(1);
    await act(async () => split.estimate(true));
    await act(async () => split.apply());
    expect(split.draft?.error).toContain('关闭估算');
    await act(async () => split.estimate(false));
    const go = vi.fn();
    const rev = revision('5');
    command.mockImplementation(() => {
      state$.set({ ...state, summary: { ...state.summary, projectRevision: rev }, linesRevision: rev, lines: [row('晚', '风吹过')] });
      return { changed: true, canUndo: true, projectRevision: rev };
    });
    await act(async () => { split.requestSwitch(go); await split.apply(); });
    expect(go).toHaveBeenCalledOnce();
    expect(split.draft).toBeUndefined();
    expect(toast).toHaveBeenCalledWith('第 1 行已切分为 2 段', expect.objectContaining({ receipt: expect.objectContaining({ revision: rev }) }));
  });
});
