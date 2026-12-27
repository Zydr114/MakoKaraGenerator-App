// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ObservableValue } from '../../src/client/observable';
import { ResplitBranchDialog, ResplitLineDialog } from '../../src/editor/lyrics/ResplitDialogs';
import type { EditorSession, EditorState } from '../../src/editor/session/editor-session';
import { toast } from '../../src/editor/ui/feedback';
import { revision } from '../../src/protocol';

vi.mock('../../src/editor/ui/feedback', () => ({ toast: vi.fn() }));

let root: Root;
let container: HTMLDivElement;
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

const submit = () => document.querySelector<HTMLButtonElement>('.resplit-dialog .dfoot button.filled')!;
const estimate = () => document.querySelector<HTMLButtonElement>('.resplit-dialog .switch-btn')!;
async function mount(single = false) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const lines = ['云', '星'].map((text, i) => ({ id: 'l' + i, branchId: 'b', text, tokens: [{ id: 't' + i, text, lineId: 'l' + i }], ruby: [] }));
  const state = {
    summary: { projectSessionId: 'p', projectRevision: revision('4') }, branchId: 'b', lines,
    branches: [{ id: 'a', name: '译文' }, { id: 'b', name: '译文' }], pendingCommands: 0, syncing: false,
  } as unknown as EditorState;
  const command = vi.fn();
  const session = { state, state$: new ObservableValue(state), command };
  const onClose = vi.fn();
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
  const render = async (open = true, current = session) => act(async () => {
    current.state$.set(current.state);
    const props = { open, session: current as unknown as EditorSession, onClose };
    root.render(single ? <ResplitLineDialog {...props} line={current.state.lines[1]} />
      : <ResplitBranchDialog {...props} branchId={current.state.branchId} />);
  });
  await render();
  return { render, command, session, state, onClose };
}

describe('手动重切', () => {
  it('注明同名轨及句数，退出后清除估算意图，回执的撤销绑定对应修订', async () => {
    const { render, command, onClose } = await mount();
    expect(submit().textContent).toBe('重切「第 2 轨 · 译文」的 2 句');
    await act(async () => estimate().click());
    expect(estimate().hasAttribute('data-selected')).toBe(true);
    await render(false);
    await render();
    expect(estimate().hasAttribute('data-selected')).toBe(false);
    command.mockResolvedValue({ changed: true, canUndo: true, projectRevision: revision('5'), tokenResult: { changedLineCount: 1 } });
    await act(async () => submit().click());
    expect(command.mock.calls[0]?.[0]).toMatchObject({ type: 'lyrics.resplitBranch', branchId: 'b', estimateTimes: false });
    expect(onClose).toHaveBeenCalledOnce();
    expect(toast).toHaveBeenCalledWith(expect.stringContaining('已重切 1 句'), expect.objectContaining({
      receipt: expect.objectContaining({ revision: revision('5') }),
    }));
  });

  it.each(['project', 'revision', 'branch', 'count', 'readonly', 'session'])('变化后不能提交旧范围 · %s', async (kind) => {
    const { render, command, session, state } = await mount();
    const summary = state.summary;
    if (kind === 'project') session.state = { ...state, summary: { ...summary, projectSessionId: 'other' } };
    if (kind === 'revision') session.state = { ...state, summary: { ...summary, projectRevision: revision('5') } };
    if (kind === 'branch') session.state = { ...state, branchId: 'a' };
    if (kind === 'count') session.state = { ...state, lines: [...state.lines, state.lines[0]!] };
    if (kind === 'readonly') session.state = { ...state, summary: { ...summary, isReadOnly: true } };
    await render(true, kind === 'session' ? { ...session } : session);
    expect(submit().disabled).toBe(true);
    expect(document.querySelector('.resplit-dialog [role=alert]')).toBeTruthy();
    await act(async () => submit().click());
    expect(command).not.toHaveBeenCalled();
  });

  it('手动单句重切时不跟随新目标，保留旧草稿以供核对', async () => {
    const { session, state, render } = await mount(true);
    expect(submit().textContent).toBe('重切第 2 句');
    session.state = { ...state, lines: [...state.lines].reverse() };
    await render();
    expect(document.querySelector<HTMLInputElement>('.resplit-field input')!.value).toBe('星');
    expect(submit().disabled).toBe(true);
  });

  it('回车连按只提交一次，排队中目标变化或关闭时拦截，迟到回执不能关闭新弹窗', async () => {
    const { session, state, render, command, onClose } = await mount(true);
    let finish!: (value: unknown) => void;
    command.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    const input = document.querySelector<HTMLInputElement>('.resplit-field input')!;
    await act(async () => {
      for (let i = 0; i < 2; i++) input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(command).toHaveBeenCalledOnce();
    const [payload, { guard }] = command.mock.calls[0]!;
    expect(payload).toMatchObject({ type: 'lyrics.resplitLine', target: { branchId: 'b', lineId: 'l1' }, segments: ['星'] });
    expect(guard(revision('4'))).toBe(true);
    expect(guard(revision('5'))).toBe(false);
    session.state = { ...state, branchId: 'a' };
    expect(guard(revision('4'))).toBe(false);
    session.state = state;
    await render(false);
    await render();
    expect(guard(revision('4'))).toBe(false);
    await act(async () => finish({ changed: true, tokenResult: {} }));
    expect(onClose).not.toHaveBeenCalled();
    expect(toast).not.toHaveBeenCalled();
  });
});
