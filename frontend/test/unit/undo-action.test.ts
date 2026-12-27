import { expect, it, vi } from 'vitest';
import { revision } from '../../src/protocol';
import type { CommandOptions, EditorSession } from '../../src/editor/session/editor-session';
import { undoAction } from '../../src/editor/session/undo-action';

it('反馈的撤销绑定原回执，过期、只读、排队或无法撤销时不写工程', () => {
  const session = {
    latestRevision: revision('5'), state: { summary: { isReadOnly: false, canUndo: true }, pendingCommands: 0 },
    undo: vi.fn<(options: CommandOptions) => void>(), notify: vi.fn(),
  };
  const action = undoAction(session as unknown as EditorSession, revision('5'));
  action.run();
  expect(session.undo).toHaveBeenCalledOnce();
  const guard = session.undo.mock.calls[0]![0].guard!;
  expect(guard(revision('5'))).toBe(true);
  expect(guard(revision('6'))).toBe(false);
  session.state.pendingCommands = 1;
  action.run();
  session.state.pendingCommands = 0;
  session.state.summary.isReadOnly = true;
  action.run();
  session.state.summary.isReadOnly = false;
  session.state.summary.canUndo = false;
  action.run();
  session.state.summary.canUndo = true;
  session.latestRevision = revision('6');
  action.run();
  expect(session.undo).toHaveBeenCalledOnce();
  expect(session.notify).toHaveBeenCalledTimes(4);
});
