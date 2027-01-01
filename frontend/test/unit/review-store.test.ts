import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { sha256Hex, type BinaryResult, type MakoClient } from '../../src/client';
import { micros, revision, type CollaborationResponse, type ReviewFilmDto, type ReviewRoundDto } from '../../src/protocol';
import { readReviewMedia } from '../../src/editor/collaboration/review-media';
import { alignmentTarget, invalidReview, reviewContent, ReviewStore } from '../../src/editor/collaboration/review-store';

const film: ReviewFilmDto = {
  artifactId: 'film', width: 640, height: 360, fpsNumerator: 30, fpsDenominator: 1, frameCount: 3,
  durationUs: micros(100000), sizeBytes: '3', sha256: 'ab'.repeat(32), mimeType: 'video/webm', hasAudio: true,
};
const round: ReviewRoundDto = {
  roundId: 'r', projectRevision: revision('7'), reviewRevision: revision('1'), state: 'pending',
  summary: '首轮', createdAtUtc: new Date(0).toISOString(), film, notes: [], replies: [],
};
const snapshot = (props: Partial<ReviewRoundDto> = {}): CollaborationResponse => ({
  projectSessionId: 'p', projectRevision: revision('8'), rounds: [{ ...round, ...props }], protocolVersion: '1',
});
const read = vi.fn<MakoClient['collaboration']['read']>();
const change = vi.fn<MakoClient['collaboration']['change']>();
let store: ReviewStore;
beforeEach(async () => {
  vi.useFakeTimers();
  read.mockReset().mockResolvedValue(snapshot());
  change.mockReset();
  store = new ReviewStore({ read, change, media: vi.fn(), frame: vi.fn() }, 'p');
  await store.refresh();
});
afterEach(() => { vi.useRealTimers(); });

it('首次批注选中服务端返回的最新轮，重复进入同修订继续编辑且保留已有意见', async () => {
  const preview = { ...film, sourceSha256: film.sha256 };
  read.mockResolvedValueOnce({ ...snapshot(), rounds: [] });
  await store.refresh();
  const next = snapshot({ roundId: 'new', preview, projectRevision: revision('8') });
  delete next.rounds[0]!.film;
  change.mockResolvedValueOnce(next);
  const active = await store.start(revision('8'));
  expect(change).toHaveBeenCalledWith('p', {
    action: 'start', expectedRevision: '8', roundId: expect.any(String), expectedReviewRevision: '0',
  });
  expect(active).toBe(next.rounds[0]);
  store.edit(active!, { feedback: '继续调整', notes: [] });
  expect(await store.start(revision('8'))).toBe(active);
  expect(await store.start(revision('9'))).toBeUndefined();
  expect(change).toHaveBeenCalledOnce();
  change.mockResolvedValueOnce({ ...next, rounds: [{ ...active!, feedback: '继续调整', reviewRevision: revision('2') }] });
  await store.flush();
  await store.start(revision('9'));
  expect(change).toHaveBeenCalledTimes(2);
  change.mockResolvedValueOnce({ ...next, rounds: [{ ...active!, state: 'submitted', reviewRevision: revision('3') }] });
  await store.decide(store.state$.get().data!.rounds[0]!, 'submit', revision('8'));
  expect(alignmentTarget(store.state$.get().data?.rounds)?.preview).toBe(preview);
});

it('拒绝将另一修订的主动批注回执当作当前画面', async () => {
  change.mockResolvedValueOnce(snapshot({ preview: { ...film, sourceSha256: film.sha256 } }));
  expect(await store.start(revision('8'))).toBeUndefined();
  expect(store.state$.get().writeError).toBeTruthy();
});

it('区间要求整数起点和更晚的有效终点，拒绝向宿主发送越界草稿', async () => {
  const note = { annotationId: 'n', text: '动态', intent: 'change', scope: 'project' } as const;
  for (const interval of [{ endFrameIndex: 2 }, { frameIndex: 1, endFrameIndex: 1 },
    { frameIndex: 1, endFrameIndex: 0 }, { frameIndex: -1 }, { frameIndex: 3 },
    { frameIndex: 0.1, endFrameIndex: 2 }, { frameIndex: 0, endFrameIndex: 2.1 }, { frameIndex: 0, endFrameIndex: 3 }]) {
    const draft = { feedback: '', notes: [{ ...note, ...interval }] };
    expect(invalidReview(draft, film.frameCount)).toBeTruthy();
    store.edit(round, draft);
    await store.flush();
  }
  expect(change).not.toHaveBeenCalled();
  expect(invalidReview({ feedback: '', notes: [note, { ...note, frameIndex: 2 },
    { ...note, frameIndex: 0, endFrameIndex: 2 }] }, film.frameCount)).toBeUndefined();
});

it('主动批注回执匹配重开后的来源修订，保留已恢复的待审轮，原会话同号修订不再命中', async () => {
  const preview = { ...film, sourceSha256: film.sha256 };
  const restored = snapshot({ preview, alignedRevision: revision('0') });
  delete restored.rounds[0]!.film;
  restored.projectRevision = revision('0');
  change.mockResolvedValue(restored);
  const active = await store.start(revision('0'));
  expect(active).toBe(restored.rounds[0]);
  expect(await store.start(revision('0'))).toBe(active);
  expect(change).toHaveBeenCalledOnce();
  expect(await store.start(revision('7'))).toBeUndefined();
  expect(change).toHaveBeenCalledTimes(2);
  expect(store.state$.get().writeError).toBeTruthy();
});

it('自动保存后继续输入，首份回执仅推进后续草稿的版本，不能清理仍在编辑的内容', async () => {
  let finish!: (value: CollaborationResponse) => void;
  change.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce(snapshot({ reviewRevision: revision('3'), feedback: '第二次输入' }));
  store.edit(round, { feedback: '首次输入', notes: [] });
  await vi.advanceTimersByTimeAsync(600);
  expect(change).toHaveBeenCalledWith('p', { roundId: 'r', expectedReviewRevision: '1', action: 'draft', notes: [], feedback: '首次输入' });
  store.edit(round, { feedback: '第二次输入', notes: [] });
  finish(snapshot({ reviewRevision: revision('2'), feedback: '首次输入' }));
  await vi.advanceTimersByTimeAsync(1);
  expect(store.state$.get().drafts.get('r')).toMatchObject({ base: '2', feedback: '第二次输入' });
  await vi.advanceTimersByTimeAsync(600);
  expect(change).toHaveBeenLastCalledWith('p', expect.objectContaining({ expectedReviewRevision: '2', feedback: '第二次输入' }));
  expect(store.state$.get().drafts.size).toBe(0);
});

it('外部审片修订变更后保留输入，不重放草稿或决定。放弃只移除本地输入', async () => {
  store.edit(round, { feedback: '本地', notes: [] });
  read.mockResolvedValueOnce(snapshot({ reviewRevision: revision('2'), feedback: '另一端' }));
  await store.refresh();
  await vi.advanceTimersByTimeAsync(600);
  await store.flush('r');
  await store.decide(round, 'submit', revision('8'));
  expect(change).not.toHaveBeenCalled();
  expect(store.state$.get().drafts.get('r')?.feedback).toBe('本地');
  store.discard('r');
  expect(store.state$.get().data?.rounds[0]?.feedback).toBe('另一端');
});

it('离页立即发送有效草稿。失败须手动重试，迟到的轮询不能倒退审片修订', async () => {
  let finish!: (value: CollaborationResponse) => void;
  read.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const stop = store.watch();
  change.mockRejectedValueOnce(new Error('network')).mockResolvedValueOnce(snapshot({ reviewRevision: revision('2') }));
  store.edit(round, { feedback: '待重试', notes: [] });
  stop();
  await vi.advanceTimersByTimeAsync(1500);
  expect(change).toHaveBeenCalledTimes(1);
  expect(store.state$.get().writeError).toBeTruthy();
  await store.flush('r');
  finish(snapshot());
  await vi.advanceTimersByTimeAsync(1);
  expect(store.state$.get().drafts.size).toBe(0);
  expect(store.state$.get().data?.rounds[0]?.reviewRevision).toBe('2');
});

it('新轮次出现时旧批注不可写入，历史审批不能移到新成片上', async () => {
  const next = snapshot();
  next.rounds.unshift({ ...round, roundId: 'next', state: 'rendering' });
  read.mockResolvedValueOnce(next);
  await store.refresh();
  store.edit(round, { feedback: '错误轮次', notes: [] });
  await store.decide(round, 'approve', revision('8'));
  expect(change).not.toHaveBeenCalled();
  expect(store.state$.get().drafts.size).toBe(0);
});

it('新轮送审失败后可以对齐最新已提交成片，按回执移除连续的失败记录', async () => {
  const prior = snapshot({ state: 'submitted', feedback: '修改布局' });
  const submitted = prior.rounds[0]!;
  const failed: ReviewRoundDto = {
    roundId: 'failed', state: 'failed', summary: '未生成', createdAtUtc: new Date(0).toISOString(),
    notes: [], replies: [], projectRevision: revision('8'), reviewRevision: revision('1'),
  };
  prior.rounds.unshift({ ...failed, roundId: 'retry' }, failed);
  read.mockResolvedValueOnce(prior);
  await store.refresh();
  expect(alignmentTarget(store.state$.get().data?.rounds)).toBe(submitted);
  change.mockResolvedValueOnce(snapshot({ ...submitted, alignedRevision: revision('9'), reviewRevision: revision('2') }));
  await store.decide(submitted, 'align', revision('9'));
  expect(change).toHaveBeenCalledWith('p', { roundId: 'r', expectedReviewRevision: '1', action: 'align', expectedRevision: '9' });
  expect(store.state$.get().data?.rounds).toMatchObject([{ roundId: 'r', alignedRevision: '9', feedback: '修改布局' }]);
});

it.each(['rendering', 'pending', 'approved', 'submitted'] as const)('新轮为 %s 时，禁止越过该轮对齐历史意见', async state => {
  const history = snapshot({ state: 'submitted' });
  const old = history.rounds[0]!;
  history.rounds.unshift({ ...round, roundId: 'new', state });
  read.mockResolvedValueOnce(history);
  await store.refresh();
  expect(alignmentTarget(history.rounds)?.roundId).toBe(state === 'submitted' ? 'new' : undefined);
  await store.decide(old, 'align', revision('9'));
  expect(change).not.toHaveBeenCalled();
});

it.each(['submit', 'approve', 'align', 'reopen'] as const)('人类操作 %s 固定轮次和审片修订，只有版本对齐和重开携带当前工程修订', async action => {
  const state = action === 'align' ? 'submitted' : action === 'reopen' ? 'approved' : 'pending';
  const current = { ...round, state, feedback: '意见' } as ReviewRoundDto;
  read.mockResolvedValueOnce(snapshot(current));
  await store.refresh();
  change.mockResolvedValueOnce(snapshot({ reviewRevision: revision('2') }));
  await store.decide(current, action, revision('8'));
  expect(change).toHaveBeenCalledWith('p', {
    roundId: 'r', expectedReviewRevision: '1', action, ...(['align', 'reopen'].includes(action) && { expectedRevision: '8' }),
  });
});

it('不完整的单句、区域和效果目标以及空意见不可作为草稿提交', () => {
  const note = { annotationId: 'one', text: '改这里', scope: 'line', intent: 'change' } as const;
  expect(invalidReview(reviewContent({ ...round, notes: [note] }))).toContain('歌词行');
  expect(invalidReview({ feedback: '', notes: [{ ...note, scope: 'application' }] })).toContain('应用');
  expect(invalidReview({ feedback: '', notes: [{ ...note, scope: 'region' }] })).toContain('框选');
  expect(invalidReview({ feedback: '', notes: [{ ...note, text: ' ' }] })).toContain('2000');
  expect(invalidReview({ feedback: '', notes: [{ ...note, branchId: 'p', lineId: 'l' }] })).toBeUndefined();
  expect(invalidReview({ feedback: '', notes: [{ ...note, scope: 'project', tokenId: 't' }] })).toContain('歌词行');
  expect(invalidReview({ feedback: '', notes: [{ ...note, scope: 'project', clipId: '' }] })).toContain('关联');
});

function part(blob: Blob, options: Partial<BinaryResult> = {}): BinaryResult {
  return {
    blob, status: 200, contentType: film.mimeType, contentLength: blob.size, contentRange: null, etag: null,
    fileName: null, previewExpiresAt: null, ...options,
  };
}

it('短片认证读取后复核大小、类型与内容摘要，取消后不再请求', async () => {
  const blob = new Blob(['abc'], { type: film.mimeType });
  const good = { ...film, sha256: await sha256Hex(blob) };
  const signal = new AbortController().signal;
  const request = vi.fn(async () => part(blob));
  const source = await readReviewMedia(good, request, signal, vi.fn());
  expect(await source.blob.text()).toBe('abc');
  await source.release();
  await expect(readReviewMedia(film, request, signal, vi.fn())).rejects.toThrow('摘要');
  await expect(readReviewMedia(good, request, AbortSignal.abort(), vi.fn())).rejects.toThrow();
  expect(request).toHaveBeenCalledTimes(2);
});

it('长片按固定摘要分段，收到不一致的 Range 或制品时拒绝拼接', async () => {
  const source = { ...film, sizeBytes: '100000000' };
  const signal = new AbortController().signal;
  const read = vi.fn(async () => part({ size: 16777216 } as Blob, {
    status: 206, contentRange: 'bytes 0-16777215/100000000', etag: '"another-film"',
  }));
  await expect(readReviewMedia(source, read, signal, vi.fn())).rejects.toThrow('分段');
  expect(read).toHaveBeenCalledWith({ signal, range: 'bytes=0-16777215', ifRange: '"' + film.sha256 + '"' });
});
