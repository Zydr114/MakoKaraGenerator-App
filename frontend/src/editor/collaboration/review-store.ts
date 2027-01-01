import { BackendError, ObservableValue, type MakoClient } from '../../client';
import { revision } from '../../protocol';
import type { CollaborationResponse, ReviewChangeRequest, ReviewNoteDto, ReviewRoundDto, Revision } from '../../protocol';

export interface ReviewContent { notes: ReviewNoteDto[]; feedback: string }
interface Draft extends ReviewContent { base: Revision }
interface ReviewState {
  data: CollaborationResponse | undefined;
  drafts: ReadonlyMap<string, Draft>;
  writing: string | undefined;
  loadError: boolean;
  writeError: string | undefined;
}
export const NO_REVIEW = new ObservableValue<ReviewState>({
  data: undefined, drafts: new Map(), writing: undefined, loadError: false, writeError: undefined,
});
export type Decision = Exclude<ReviewChangeRequest['action'], 'draft' | 'start'>;

export function reviewSource(round: Pick<ReviewRoundDto, 'preview' | 'film'>) {
  return round.preview ?? round.film;
}

/**
 * 工程重开后修订从 0 重新计数。待审轮只有通过来源指纹核验时才会有 alignedRevision。
 * 已提交轮的对齐也可能只是允许从新版本继续制作，不能据此将旧快照当作当前画面。
 */
export function matchesReviewSource(round: ReviewRoundDto, current: Revision): boolean {
  if (round.state === 'pending') return (round.alignedRevision ?? round.projectRevision) === current;
  return round.alignedRevision === undefined && round.projectRevision === current;
}

/** 旧版视频仍可提交、完成。开启当前版本之前，不能丢弃另一版本尚未提交的意见。 */
export function canStartReview(state: ReviewState) {
  const head = state.data?.rounds[0];
  if (!state.data || state.writing || state.loadError || head?.state === 'rendering') return false;
  return head?.state !== 'pending' || (!state.drafts.has(head.roundId) && !head.feedback?.trim() && !head.notes.length);
}

/** 与宿主一致，只能越过开头连续的失败记录。正在生成或已有新成片时，禁止对齐更早的意见。 */
export function alignmentTarget(rounds: readonly ReviewRoundDto[] = []): ReviewRoundDto | undefined {
  const current = rounds.find(round => round.state !== 'failed');
  return current?.state === 'submitted' && reviewSource(current) ? current : undefined;
}

export function reviewContent(round: ReviewRoundDto): ReviewContent {
  return { notes: round.notes, feedback: round.feedback ?? '' };
}

export function invalidReview(content: ReviewContent, frameCount = Infinity) {
  if (content.feedback.length > 4000) return '总体意见最多 4000 字。';
  if (content.notes.length > 100) return '每轮最多 100 条批注。';
  for (const [index, note] of content.notes.entries()) {
    const name = '批注 ' + (index + 1);
    if (!note.text.trim() || note.text.length > 2000) return name + ' 请输入 1 至 2000 字。';
    if ([note.branchId, note.lineId, note.applicationId, note.recipeId, note.nodeId, note.tokenId, note.clipId]
      .some(id => id !== undefined && (!id.trim() || id.length > 256))) {
      return name + ' 关联对象无效，请重新选择。';
    }
    const { frameIndex: start, endFrameIndex: end } = note;
    if (start !== undefined && (!Number.isSafeInteger(start) || start < 0 || start >= frameCount)) return name + ' 起点超出画面范围。';
    if (end !== undefined && (start === undefined || !Number.isSafeInteger(end) || end <= start || end >= frameCount)) {
      return name + ' 请选择起点之后的有效终点。';
    }
    if ((note.region && start === undefined) || (note.scope === 'region' && !note.region)) return name + ' 请在暂停画面内框选区域。';
    if ((note.branchId || note.lineId || note.tokenId || note.scope === 'line') && (!note.branchId?.trim() || !note.lineId?.trim())) {
      return name + ' 请重新选择歌词行。';
    }
    if ((note.recipeId || note.scope === 'application') && !note.applicationId?.trim()) return name + ' 请重新选择效果应用。';
  }
}

/** 仅由拥有该工程的 GUI 访问。轮次切换保留本地输入，独立审片修订控制写入。 */
export class ReviewStore {
  readonly state$ = new ObservableValue(NO_REVIEW.get());
  private reading?: AbortController;
  private timer?: ReturnType<typeof setTimeout>;
  private matching?: { roundId: string; saveDue: boolean };

  constructor(readonly api: MakoClient['collaboration'], readonly sessionId: string) {}

  watch() {
    void this.refresh();
    const poll = setInterval(() => void this.refresh(), 3000);
    return () => {
      clearInterval(poll);
      this.reading?.abort();
      delete this.reading;
      // 离开画面工作区时仍要写入已输入的有效草稿。
      void this.flush();
    };
  }

  async refresh() {
    if (this.reading || this.state$.get().writing) return;
    const request = new AbortController();
    this.reading = request;
    try {
      const data = await this.api.read(this.sessionId, request.signal);
      if (request.signal.aborted) return;
      if (data.projectSessionId !== this.sessionId) throw new Error('工程会话不匹配');
      this.state$.update(s => ({ ...s, data, loadError: false }));
    } catch {
      if (!request.signal.aborted) this.state$.update(s => ({ ...s, loadError: true }));
    } finally {
      if (this.reading === request) delete this.reading;
    }
  }

  edit(round: ReviewRoundDto, content: ReviewContent) {
    const state = this.state$.get();
    const draft = state.drafts.get(round.roundId);
    if (round.state !== 'pending' || state.data?.rounds[0]?.roundId !== round.roundId || (state.writing && !draft)) return;
    const drafts = new Map(state.drafts);
    drafts.set(round.roundId, { ...content, base: draft?.base ?? round.reviewRevision });
    this.state$.set({ ...state, drafts });
    if (!state.writeError) this.schedule();
  }

  discard(id: string) {
    const state = this.state$.get();
    if (state.writing) return;
    const drafts = new Map(state.drafts);
    drafts.delete(id);
    this.state$.set({ ...state, drafts, writeError: undefined });
  }

  /** 冷启动测量可能晚于草稿定时器。只短暂合并本轮的自动保存，手动保存和离开时的 flush 始终立即执行。 */
  waitForLineMatch(roundId: string) {
    const match = this.matching = { roundId, saveDue: false };
    const release = () => {
      clearTimeout(limit);
      if (this.matching !== match) return;
      delete this.matching;
      if (match.saveDue && this.state$.get().data?.rounds[0]?.roundId === roundId) void this.flush();
    };
    const limit = setTimeout(release, 3000);
    return release;
  }

  private schedule() {
    clearTimeout(this.timer);
    if (this.matching) this.matching.saveDue = false;
    this.timer = setTimeout(() => {
      if (this.matching && this.state$.get().data?.rounds[0]?.roundId === this.matching.roundId) {
        this.matching.saveDue = true;
      } else void this.flush();
    }, 550);
  }

  async flush(id?: string) {
    const state = this.state$.get();
    if (state.writing || (!id && state.writeError)) return;
    const round = state.data?.rounds[0];
    if (!round || round.state !== 'pending' || (id && id !== round.roundId)) return;
    const draft = state.drafts.get(round.roundId);
    if (!draft || draft.base !== round.reviewRevision || invalidReview(draft, reviewSource(round)?.frameCount)) return;
    await this.write(round, { action: 'draft', feedback: draft.feedback, notes: draft.notes }, draft);
  }

  async start(expectedRevision: Revision) {
    const state = this.state$.get();
    const head = state.data?.rounds[0];
    if (head?.preview && head.state === 'pending' && matchesReviewSource(head, expectedRevision)) return head;
    if (!canStartReview(state)) return;
    return this.write({ roundId: crypto.randomUUID(), reviewRevision: revision('0') }, { action: 'start', expectedRevision });
  }

  async decide(round: ReviewRoundDto, action: Decision, expectedRevision: Revision) {
    const state = this.state$.get();
    const current = action === 'align' ? alignmentTarget(state.data?.rounds) : state.data?.rounds[0];
    const requiredState = action === 'align' ? 'submitted' : action === 'reopen' ? 'approved' : 'pending';
    if (state.writing || state.drafts.has(round.roundId) || !current || current.roundId !== round.roundId ||
        current.reviewRevision !== round.reviewRevision || !reviewSource(current) ||
        reviewSource(current)?.artifactId !== reviewSource(round)?.artifactId ||
        current.state !== round.state || current.state !== requiredState) {
      this.state$.set({ ...state, writeError: '审片状态已变化，请确认最新版本后重试。' });
      return;
    }
    await this.write(round, action === 'align' || action === 'reopen' ? { action, expectedRevision } : { action });
  }

  private async write(round: Pick<ReviewRoundDto, 'roundId' | 'reviewRevision' | 'preview' | 'film'>,
    input: Omit<ReviewChangeRequest, 'roundId' | 'expectedReviewRevision' | 'metadata'>, sent?: Draft) {
    this.reading?.abort();
    delete this.reading;
    const id = round.roundId;
    this.state$.update(s => ({ ...s, writing: id, writeError: undefined }));
    try {
      const data = await this.api.change(this.sessionId, { ...input, roundId: id, expectedReviewRevision: round.reviewRevision });
      const saved = input.action === 'start' ? data.rounds[0] : data.rounds.find(r => r.roundId === id);
      if (data.projectSessionId !== this.sessionId || !saved || (input.action === 'start'
        ? !saved.preview || saved.state !== 'pending' || !input.expectedRevision || !matchesReviewSource(saved, input.expectedRevision)
        : reviewSource(saved)?.artifactId !== reviewSource(round)?.artifactId)) {
        throw new Error('审片回执与操作对象不符。');
      }
      const state = this.state$.get();
      const drafts = new Map(state.drafts);
      const local = drafts.get(id);
      if (sent && local) {
        if (sent === local) drafts.delete(id);
        else drafts.set(id, { ...local, base: saved.reviewRevision });
      }
      this.state$.set({ ...state, data, drafts, writing: undefined, loadError: false });
      if (drafts.size) this.schedule();
      return saved;
    } catch (error) {
      const reason = error instanceof BackendError ? error.message : '无法确认保存结果，已保留本地输入。';
      this.state$.update(s => ({ ...s, writing: undefined, writeError: reason }));
      void this.refresh();
    }
  }
}
