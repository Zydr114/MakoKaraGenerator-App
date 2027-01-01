import { BackendError, ObservableValue, type MakoClient } from '../../client';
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
export type Decision = Exclude<ReviewChangeRequest['action'], 'draft'>;

/** 与宿主一致，只能越过开头连续的失败记录。正在生成或已有新成片时，禁止对齐更早的意见。 */
export function alignmentTarget(rounds: readonly ReviewRoundDto[] = []): ReviewRoundDto | undefined {
  const current = rounds.find(round => round.state !== 'failed');
  return current?.state === 'submitted' && current.film ? current : undefined;
}

export function reviewContent(round: ReviewRoundDto): ReviewContent {
  return { notes: round.notes, feedback: round.feedback ?? '' };
}

export function invalidReview(content: ReviewContent) {
  if (content.feedback.length > 4000) return '总体意见最多 4000 字。';
  if (content.notes.length > 100) return '每轮最多 100 条批注。';
  for (const [index, note] of content.notes.entries()) {
    const name = '批注 ' + (index + 1);
    if (!note.text.trim() || note.text.length > 2000) return name + ' 请输入 1 至 2000 字。';
    if ([note.branchId, note.lineId, note.applicationId, note.recipeId].some(id => id !== undefined && (!id.trim() || id.length > 256))) {
      return name + ' 对象 ID 须为 1 至 256 字。';
    }
    if ((note.region && note.frameIndex === undefined) || (note.scope === 'region' && !note.region)) return name + ' 请在暂停画面内框选区域。';
    if ((note.branchId || note.lineId || note.scope === 'line') && (!note.branchId?.trim() || !note.lineId?.trim())) {
      return name + ' 请填写来源和歌词行 ID。';
    }
    if ((note.recipeId || note.scope === 'application') && !note.applicationId?.trim()) return name + ' 请填写应用 ID。';
  }
}

/** 仅由拥有该工程的 GUI 访问。轮次切换保留本地输入，独立审片修订控制写入。 */
export class ReviewStore {
  readonly state$ = new ObservableValue<ReviewState>({
    data: undefined, drafts: new Map(), writing: undefined, loadError: false, writeError: undefined,
  });
  private reading?: AbortController;
  private timer?: ReturnType<typeof setTimeout>;

  constructor(readonly api: MakoClient['collaboration'], readonly sessionId: string) {}

  watch() {
    void this.refresh();
    const poll = setInterval(() => void this.refresh(), 3000);
    return () => {
      clearInterval(poll);
      this.reading?.abort();
      delete this.reading;
      // 已输入的有效草稿即使离开协作页也要落到工程所有者的私有草稿区。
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

  private schedule() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), 550);
  }

  async flush(id?: string) {
    const state = this.state$.get();
    if (state.writing || (!id && state.writeError)) return;
    const round = state.data?.rounds[0];
    if (!round || round.state !== 'pending' || (id && id !== round.roundId)) return;
    const draft = state.drafts.get(round.roundId);
    if (!draft || draft.base !== round.reviewRevision || invalidReview(draft)) return;
    await this.write(round, { action: 'draft', feedback: draft.feedback, notes: draft.notes }, draft);
  }

  async decide(round: ReviewRoundDto, action: Decision, expectedRevision: Revision) {
    const state = this.state$.get();
    const current = action === 'align' ? alignmentTarget(state.data?.rounds) : state.data?.rounds[0];
    const requiredState = action === 'align' ? 'submitted' : action === 'reopen' ? 'approved' : 'pending';
    if (state.writing || state.drafts.has(round.roundId) || !current || current.roundId !== round.roundId ||
        current.reviewRevision !== round.reviewRevision || !current.film || current.film.artifactId !== round.film?.artifactId ||
        current.state !== round.state || current.state !== requiredState) {
      this.state$.set({ ...state, writeError: '审片状态已变化，请确认最新版本后重试。' });
      return;
    }
    await this.write(round, action === 'align' || action === 'reopen' ? { action, expectedRevision } : { action });
  }

  private async write(round: ReviewRoundDto,
    input: Omit<ReviewChangeRequest, 'roundId' | 'expectedReviewRevision' | 'metadata'>, sent?: Draft) {
    this.reading?.abort();
    delete this.reading;
    const id = round.roundId;
    this.state$.update(s => ({ ...s, writing: id, writeError: undefined }));
    try {
      const data = await this.api.change(this.sessionId, { ...input, roundId: id, expectedReviewRevision: round.reviewRevision });
      const saved = data.rounds.find(r => r.roundId === id);
      if (data.projectSessionId !== this.sessionId || !saved || saved.film?.artifactId !== round.film?.artifactId) {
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
    } catch (error) {
      const reason = error instanceof BackendError ? error.message : '无法确认保存结果，已保留本地输入。';
      this.state$.update(s => ({ ...s, writing: undefined, writeError: reason }));
      void this.refresh();
    }
  }
}
