import { expect, it, vi } from 'vitest';
import { revision, type ProjectCommand } from '../../src/protocol';
import type { EditorSession, CommandOptions } from '../../src/editor/session/editor-session';
import { BeatRecorder } from '../../src/editor/lyrics/beat-recorder';

function fixture(failAt = 0, noopClose = false) {
  const history: string[] = [];
  const sent: ProjectCommand[] = [];
  let n = 0;
  const session = {
    state: { branchId: 'b', lines: [{ id: 'l', branchId: 'b', ruby: [], tokens: Array.from('我爱你', text => ({ text, id: text })) }] },
    get latestRevision() { return revision(String(n)); },
    select: vi.fn(s => Object.assign(session.state, { selection: s })),
    refresh: vi.fn(), notify: vi.fn(), supportsCommand: () => true,
    undo: (opts: CommandOptions) => session.command({ type: 'history.undo' }, opts),
    async command(cmd: ProjectCommand, opts: CommandOptions) {
      if (!opts.guard?.(session.latestRevision)) return undefined;
      sent.push(cmd);
      if (failAt === sent.length) return undefined;
      const previousRevision = session.latestRevision;
      const changed = !(noopClose && cmd.type === 'lyrics.closeBeat');
      if (changed) {
        n++;
        if (cmd.type === 'history.undo') history.pop();
        else history.push(cmd.type === 'lyrics.strikeBeat' ? 'beat.strike' : 'beat.close');
      }
      return { previousRevision, projectRevision: session.latestRevision, changed, undoName: history.at(-1), canUndo: !!history.length };
    },
  };
  const recorder = new BeatRecorder(session as unknown as EditorSession, vi.fn());
  const audio = { state: { rate: .5 }, seek: vi.fn() };
  const undo = () => recorder.undo(audio, 3000);
  return { recorder, history, sent, audio, undo, session, external: () => n++ };
}

it('连打不等回执，撤回整拍后恢复上一拍并拒绝回听中的过早按键', async () => {
  const { recorder, history, sent, audio, undo, session } = fixture();
  for (const t of [2, 9, 10]) recorder.tap('strike', t * 1e6);
  recorder.tap('close', 11e6);
  await undo();
  expect(history).toEqual(['beat.strike', 'beat.strike']);
  expect(audio.seek).toHaveBeenCalledWith(8.5e6);
  expect(session.select).toHaveBeenLastCalledWith({ lineId: 'l', tokenId: '你' });
  expect(recorder.tap('strike', 8.8e6)).toBe(false);
  recorder.tap('strike', 10.5e6);
  await Promise.all([undo(), undo()]);
  expect(sent[6]).toMatchObject({ closeTarget: { tokenId: '爱' }, playheadUs: '10500000' });
  expect(audio.seek).toHaveBeenCalledTimes(2);
  expect(audio.seek).toHaveBeenLastCalledWith(7.5e6);
});

it('第二步拒绝后停下，不复听、不补发', async () => {
  const { recorder, sent, undo, audio, session } = fixture(4);
  recorder.tap('strike', 100);
  recorder.tap('close', 200);
  await undo();
  await undo();
  expect(sent).toHaveLength(4);
  expect(session.refresh).toHaveBeenCalledOnce();
  expect(audio.seek).not.toHaveBeenCalled();
});

it('无变化的收尾不增加撤销次数，外部修订使同名记录失效', async () => {
  const { recorder, sent, undo, audio, external } = fixture(0, true);
  recorder.tap('strike', 1);
  recorder.tap('strike', 100);
  recorder.tap('close', 200);
  await undo();
  expect(audio.seek).toHaveBeenCalledWith(0);
  external();
  await undo();
  expect(sent).toHaveLength(4);
});
