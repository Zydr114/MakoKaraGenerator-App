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
  const publishRecovering = vi.fn();
  const finished = vi.fn();
  const recorder = new BeatRecorder(session as unknown as EditorSession, vi.fn(), publishRecovering, finished);
  const audio = { state: { rate: .5 }, seek: vi.fn() };
  const undo = () => recorder.undo(audio, 3000);
  return { recorder, history, sent, audio, undo, session, publishRecovering, finished, external: () => n++ };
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

it('撤回时发布回听恢复状态，下一次落拍或 clear 时清空，并同步 undoableCount', async () => {
  const { recorder, undo, publishRecovering } = fixture();
  expect(recorder.undoableCount).toBe(0);
  recorder.tap('strike', 2e6);
  recorder.tap('strike', 5e6);

  await undo();
  expect(recorder.undoableCount).toBe(1);
  expect(publishRecovering).toHaveBeenLastCalledWith({
    target: { branchId: 'b', lineId: 'l', tokenId: '爱' },
    readyAtUs: 2e6,
    replayStartUs: 3.5e6,
    hasPrior: true,
  });

  // 补打后自动清空恢复状态
  expect(recorder.tap('strike', 5.5e6)).toBe(true);
  expect(publishRecovering).toHaveBeenLastCalledWith(null);

  // 撤回两拍到首拍时 hasPrior 为 false，readyAtUs 为该拍自身起点
  await Promise.all([undo(), undo()]);
  expect(recorder.undoableCount).toBe(0);
  expect(publishRecovering).toHaveBeenLastCalledWith({
    target: { branchId: 'b', lineId: 'l', tokenId: '我' },
    readyAtUs: 2e6,
    replayStartUs: .5e6,
    hasPrior: false,
  });

  // clear() 亦清空恢复状态
  recorder.clear();
  expect(publishRecovering).toHaveBeenLastCalledWith(null);
});

it('空栈撤回时给出明确提示，不触发回跳也不发布恢复状态', async () => {
  const { recorder, undo, audio, session, publishRecovering } = fixture();
  expect(recorder.undoableCount).toBe(0);
  await undo();
  expect(session.notify).toHaveBeenCalledWith({
    level: 'info',
    message: '本次连打无可撤回拍；如需撤销更早操作请按 Ctrl+Z。',
  });
  expect(audio.seek).not.toHaveBeenCalled();
  expect(publishRecovering).not.toHaveBeenCalled();
});

it('音频暂停时撤回仍回跳，状态栏只记录回听点，恢复播放后不残留过时操作提示', async () => {
  const { recorder, session } = fixture();
  const pausedAudio = { state: { rate: 1, playing: false }, seek: vi.fn() };
  recorder.tap('strike', 5e6);
  await recorder.undo(pausedAudio, 3000);
  expect(pausedAudio.seek).toHaveBeenCalledWith(2e6);
  expect(session.notify).toHaveBeenCalledWith({
    level: 'info',
    message: '已撤回一拍，回听起点 0:02.000。',
  });

  // 播放中撤回不触发暂停提示
  session.notify.mockClear();
  const playingAudio = { state: { rate: 1, playing: true }, seek: vi.fn() };
  recorder.tap('strike', 6e6);
  await recorder.undo(playingAudio, 3000);
  expect(playingAudio.seek).toHaveBeenCalledWith(3e6);
  expect(session.notify).not.toHaveBeenCalled();
});

it('closeOpen 仅收尾匹配的未闭合拍，不误关轮指后的下一拍且支持整拍撤回', async () => {
  const { recorder, history, sent, undo } = fixture();
  expect(recorder.tap('strike', 2e6)).toBe(true);
  const first = recorder.currentOpen?.target;
  expect(first).toEqual({ branchId: 'b', lineId: 'l', tokenId: '我' });

  // 时间未前进（如暂停态按下又松开）拒绝自动收尾，保留当前拍
  expect(recorder.closeOpen(first!, 2e6)).toBe(false);
  expect(recorder.currentOpen?.target).toEqual(first);

  // J/K 轮指抢先打下第二拍后，松开第一拍的按键不能误关第二拍
  expect(recorder.tap('strike', 3e6)).toBe(true);
  const second = recorder.currentOpen?.target;
  expect(second).toEqual({ branchId: 'b', lineId: 'l', tokenId: '爱' });
  expect(recorder.closeOpen(first!, 3.2e6)).toBe(false);
  expect(recorder.currentOpen?.target).toEqual(second);

  // 匹配第二拍且时间前进时正常收尾，重复调用返回 false 不误关第三拍
  expect(recorder.closeOpen(second!, 4e6)).toBe(true);
  expect(recorder.currentOpen).toBeUndefined();
  expect(recorder.closeOpen(second!, 4.2e6)).toBe(false);

  // 撤回时原子撤回 close + strike，并恢复到上一拍
  await undo();
  expect(history).toEqual(['beat.strike']);
  expect(sent.map(c => c.type)).toEqual(['lyrics.strikeBeat', 'lyrics.strikeBeat', 'lyrics.closeBeat', 'history.undo', 'history.undo']);
  expect(recorder.currentOpen?.target).toEqual(first);
});

it('收尾提示以成功回执为准，撤回和外部修订会使它失效', async () => {
  const { recorder, undo, finished, external } = fixture();
  recorder.tap('strike', 1000);
  recorder.tap('close', 1500);
  expect(finished).not.toHaveBeenCalled();
  await undo();
  expect(finished.mock.calls).toEqual([['l'], [null]]);
  external();
  recorder.observe();
  expect(finished).toHaveBeenLastCalledWith(null);
  const rejected = fixture(2);
  rejected.recorder.tap('strike', 1000);
  rejected.recorder.tap('close', 1500);
  await rejected.undo();
  expect(rejected.finished).not.toHaveBeenCalledWith('l');
});

it('关闭前导时不移动播放头，也不提供不存在的回听点', async () => {
  const { recorder, audio, publishRecovering } = fixture();
  recorder.tap('strike', 1e6);
  await recorder.undo(audio, 0);
  expect(audio.seek).not.toHaveBeenCalled();
  expect(publishRecovering.mock.calls.at(-1)?.[0]).not.toHaveProperty('replayStartUs');
});
