import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { MakoClient } from '../../src/client';
import { McpGrantStore } from '../../src/editor/collaboration/mcp-grants';
import { forSession, hasPendingReview, prepareReviewClose } from '../../src/editor/collaboration/review-registry';
import type { ReviewStore } from '../../src/editor/collaboration/review-store';
import type { EditorSession } from '../../src/editor/session/editor-session';
import { micros, revision, type CollaborationResponse, type ReviewRoundDto } from '../../src/protocol';

const round: ReviewRoundDto = {
  roundId: 'r', projectRevision: revision('3'), reviewRevision: revision('1'), state: 'pending',
  summary: '', createdAtUtc: new Date(0).toISOString(), notes: [], replies: [],
  preview: { artifactId: 'snapshot', width: 640, height: 360, fpsNumerator: 30, fpsDenominator: 1,
    frameCount: 30, durationUs: micros(1_000_000), sourceSha256: 'ab'.repeat(32), hasAudio: true },
};
const snapshot = (version: string, feedback = ''): CollaborationResponse => ({
  projectSessionId: 'p', projectRevision: round.projectRevision, protocolVersion: '1',
  rounds: [{ ...round, feedback, reviewRevision: revision(version) }],
});
let store: ReviewStore;
let session: EditorSession;
const read = vi.fn<MakoClient['collaboration']['read']>();
const change = vi.fn<MakoClient['collaboration']['change']>();
const discard = vi.fn<() => Promise<boolean>>();

beforeEach(async () => {
  vi.useFakeTimers();
  read.mockReset().mockResolvedValue(snapshot('1'));
  change.mockReset();
  discard.mockReset().mockResolvedValue(false);
  session = { projectSessionId: 'p', isDisposed: false } as EditorSession;
  const grants = new McpGrantStore({ collaboration: { read, change } } as unknown as MakoClient, 'p');
  store = forSession(session, grants);
  await store.refresh();
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

it('工程干净时批注仍触发关窗保护，关闭工程会跳过自动保存延时', async () => {
  expect(hasPendingReview(session)).toBe(false);
  store.edit(round, { notes: [], feedback: '新意见' });
  expect(hasPendingReview(session)).toBe(true);
  const other = { projectSessionId: 'p' } as EditorSession;
  expect(hasPendingReview(other)).toBe(false);
  expect(await prepareReviewClose(other, discard)).toBe(true);
  expect(change).not.toHaveBeenCalled();
  change.mockResolvedValueOnce(snapshot('2', '新意见'));
  expect(await prepareReviewClose(session, discard)).toBe(true);
  expect(change).toHaveBeenCalledExactlyOnceWith('p', expect.objectContaining({ action: 'draft', feedback: '新意见' }));
  expect(hasPendingReview(session)).toBe(false);
  expect(discard).not.toHaveBeenCalled();
});

it('关闭时等待在途保存并按新回执的审片版本追加保存，禁止提前关闭或重复提交', async () => {
  let finish!: (value: CollaborationResponse) => void;
  change.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce(snapshot('3', '追加'));
  store.edit(round, { notes: [], feedback: '首次输入' });
  await vi.advanceTimersByTimeAsync(600);
  store.edit(round, { notes: [], feedback: '追加' });
  const closed = vi.fn();
  const closing = prepareReviewClose(session, discard).then(closed);
  await vi.advanceTimersByTimeAsync(600);
  expect(closed).not.toHaveBeenCalled();
  expect(hasPendingReview(session)).toBe(true);
  expect(change).toHaveBeenCalledOnce();
  finish(snapshot('2', '首次输入'));
  await closing;
  expect(closed).toHaveBeenCalledExactlyOnceWith(true);
  expect(change).toHaveBeenLastCalledWith('p', expect.objectContaining({ expectedReviewRevision: '2', feedback: '追加' }));
  await vi.advanceTimersByTimeAsync(600);
  expect(change).toHaveBeenCalledTimes(2);
  expect(hasPendingReview(session)).toBe(false);
  expect(discard).not.toHaveBeenCalled();
});

it.each(['失败', '冲突', '未填完整'])('保存%s时必须明确放弃，用户取消和工程关闭失败都保留本地输入', async reason => {
  store.edit(round, { notes: [], feedback: reason === '未填完整' ? '字'.repeat(4001) : '本地' });
  if (reason === '冲突') {
    read.mockResolvedValueOnce(snapshot('2', '另一端的意见'));
    await store.refresh();
  }
  change.mockRejectedValueOnce(new Error('网络异常'));
  expect(await prepareReviewClose(session, discard)).toBe(false);
  expect(hasPendingReview(session)).toBe(true);
  const draft = store.state$.get().drafts.get('r');
  discard.mockResolvedValueOnce(true);
  expect(await prepareReviewClose(session, discard)).toBe(true);
  expect(discard).toHaveBeenCalledTimes(2);
  expect(store.state$.get().drafts.get('r')).toBe(draft);
  expect(change).toHaveBeenCalledTimes(reason === '失败' ? 1 : 0);
});

it('放弃确认仅覆盖弹框前的草稿，用户在确认期间新增的输入不允许丢失', async () => {
  store.edit(round, { feedback: '字'.repeat(4001), notes: [] });
  discard.mockImplementationOnce(async () => {
    store.edit(round, { feedback: '补充意见', notes: [] });
    return true;
  });
  expect(await prepareReviewClose(session, discard)).toBe(false);
  expect(store.state$.get().drafts.get('r')?.feedback).toBe('补充意见');
});
