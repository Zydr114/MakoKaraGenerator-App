import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { microsToNumber, type ReviewNoteDto, type ReviewRegionDto, type ReviewRoundDto } from '../../protocol';
import type { AudioController } from '../audio/audio-controller';
import type { AppearanceTarget } from '../model/appearance-targets';
import { PreviewPanel } from '../preview/PreviewPanel';
import type { EditorSession } from '../session/editor-session';
import { Button, IconButton } from '../ui/Button';
import { confirmAction } from '../ui/dialogs';
import { Select } from '../ui/fields';
import { useObservable } from '../ui/hooks';
import { Tag } from '../ui/indicators';
import { AnnotationPreview, type PausedFrame } from './AnnotationPreview';
import { hasAttachedAgent, NO_MCP, type McpGrantStore } from './mcp-grants';
import { ReviewNotes } from './ReviewNotes';
import { ReviewPlayer, type PlayerHandle } from './ReviewPlayer';
import { frameTimeUs, type VideoPoint } from './review-geometry';
import { useReviewLineMatch } from './review-line-match';
import { forSession } from './review-registry';
import { alignmentTarget, canStartReview, invalidReview, matchesReviewSource, NO_REVIEW, reviewContent, reviewSource, type ReviewStore, type Decision } from './review-store';
import '../theme/collaboration.css';

const states = { rendering: '准备中', failed: '准备失败', pending: '待反馈', submitted: '意见已提交', approved: '协作已完成' };
const decisions = { submit: '提交意见', approve: '完成协作', align: '确认版本对齐', reopen: '重新打开' };

/** 画面页共用同一套预览、侧栏和时间轴。仅附着期间订阅审片，草稿的寿命跟随工程会话。 */
export function usePictureReview(session: EditorSession, audio: AudioController | null, grants: McpGrantStore | undefined,
  target: AppearanceTarget | undefined, trial: boolean) {
  const grantState = useObservable(grants?.state$ ?? NO_MCP);
  const attached = hasAttachedAgent(grantState);
  const writer = grantState.grants.find(grant => grant.attached && grant.allowEdit);
  const busy = !!writer?.activeRoundId && !writer.paused;
  const store = useMemo(() => grants && attached && session.supports('mcp.review') ? forSession(session, grants) : undefined,
    [session, grants, attached]);
  const state = useObservable(store?.state$ ?? NO_REVIEW);
  const [open, setOpen] = useState(false);
  const [historyId, setHistory] = useState<string>();
  const [selected, select] = useState<string>();
  const [pausedFrame, setPausedFrame] = useState<PausedFrame>();
  const player = useRef<PlayerHandle>(null);
  const rounds = state.data?.rounds ?? [];
  const head = rounds[0];
  const round = rounds.find(r => r.roundId === historyId) ?? head;
  const active = !!store && open && !busy && !trial;
  const current = session.latestRevision;
  const history = active && !!round && (round !== head || !matchesReviewSource(round, current) || !!round.film);
  const pending = round === head && round?.state === 'pending';
  const draft = round && state.drafts.get(round.roundId);
  const conflict = !!draft && (!pending || draft.base !== round?.reviewRevision);
  const editable = active && pending && !!round?.preview && !conflict && (!state.writing || !!draft);
  const content = draft ?? (round && reviewContent(round));
  const { matchingId, findLine } = useReviewLineMatch(session, store, round, pausedFrame,
    editable && !history ? draft?.notes.find(n => n.annotationId === selected) : undefined);
  const canMark = editable && !history && !!content && content.notes.length < 100;
  const canStart = !!store && !busy && canStartReview(state);
  useEffect(() => store?.watch(), [store]);
  useEffect(() => { if (!active) { setOpen(false); void store?.flush(); } }, [active, store]);
  useLayoutEffect(() => { if (history) audio?.pause(); }, [history, audio]);
  useEffect(() => { select(undefined); }, [round?.roundId]);
  if (!attached || !grants) return { active: false, history: false };

  const show = (id?: string) => {
    audio?.pause();
    setHistory(id);
    setOpen(true);
  };
  const start = async () => {
    if (!canStart || !store) return;
    show();
    if (await store.start(current)) void grants.refresh();
  };
  const toggle = () => {
    if (active) setOpen(false);
    // 失败后制作轮仍在。只查看上一轮意见时不能结束它或占用新一轮。
    else if (canStart && (!head || (head.state !== 'failed' && writer?.paused && writer.activeRoundId))) void start();
    else show();
  };
  const status = busy ? 'Agent 制作中' : writer?.paused ? '已暂停写入'
    : head ? states[head.state] : 'Agent 已连接';
  const bar = <div className="mcp-row annotation-bar">
    <Tag tone={busy ? 'warn' : 'accent'}>{status}</Tag>
    {writer && <Button size="sm" variant="ghost" isDisabled={grantState.busy || !!state.writing}
      onPress={() => void grants.setPaused(writer.grantId, !writer.paused)}>
      {writer.paused ? '恢复写入' : '暂停接管'}
    </Button>}
    {store && <Button data-testid="annotation-toggle" size="sm" variant={active ? 'tonal' : 'outlined'} icon="edit"
      aria-pressed={active} isDisabled={busy || trial || (!active && !state.data && !state.loadError)} onPress={toggle}>批注</Button>}
    {trial ? <span>退出试看后可批注</span> : busy ? <span>暂停接管后可批注</span> : active && !history && canMark ?
      <span>暂停后点选或框选画面</span> : null}
  </div>;
  if (!active || !store) return { active: false, history: false, bar };

  const mark = (frameIndex?: number, region?: ReviewRegionDto, point?: VideoPoint) => {
    if (!canMark || !content || !round || !matchesReviewSource(round, session.latestRevision)) return;
    // 编辑器的选择可能来自另一时刻。只有显式点击「关联选中项」才使用该选择。
    const note: ReviewNoteDto = {
      annotationId: crypto.randomUUID(), text: '', intent: 'change', scope: region ? 'region' : 'project',
      ...(frameIndex !== undefined && { frameIndex }), ...(region && { region }),
    };
    store.edit(round, { ...content, notes: [...content.notes, note] });
    select(note.annotationId);
    if (region) findLine(note, point);
  };
  const locate = (id: string | undefined, frame?: number) => {
    select(id);
    if (frame !== undefined) player.current?.seek(frame);
  };
  const preview = round?.preview;
  const parent = round?.parentRoundId ? rounds.find(item => item.roundId === round.parentRoundId)?.preview : undefined;
  const markers = preview && content ? content.notes.flatMap((note, index) => note.frameIndex === undefined ? [] : [{
    id: note.annotationId, timeUs: frameTimeUs(preview, note.frameIndex), label: '定位批注 ' + (index + 1),
    // 时间轴涂色覆盖终点帧完整时长。
    ...(note.endFrameIndex !== undefined && { endTimeUs: note.endFrameIndex + 1 === preview.frameCount
      ? microsToNumber(preview.durationUs) : frameTimeUs(preview, note.endFrameIndex + 1) }),
    selected: selected === note.annotationId, onSelect: () => locate(note.annotationId, note.frameIndex),
  }]) : [];
  const canvas = preview && round && content ? <AnnotationPreview key={preview.artifactId + '/' + history} parent={parent}
    session={session} store={store} audio={history ? null : audio} ref={player} history={history} preview={preview}
    revision={current} notes={content.notes} selectedId={selected} editable={canMark} markers={markers} onMark={mark} onPausedFrame={setPausedFrame} />
    : round?.film && content ? <PreviewPanel session={session} audio={null}
      replacement={{ title: '历史成片', placeholder: '', imageUrl: undefined, hint: '', content:
        <ReviewPlayer key={round.film.artifactId} ref={player} film={round.film} store={store} notes={content.notes} selectedId={selected} /> }} />
    : <PreviewPanel session={session} audio={audio} />;
  const previous = round?.state === 'failed' ? alignmentTarget(rounds) : undefined;
  const startVisible = head?.state !== 'pending' || !matchesReviewSource(head, current);
  const inspector = <aside className="review-feedback" aria-label="画面批注">
    <div className="mcp-row">
      <strong>画面批注</strong>
      {pending && <Tag tone={draft ? 'warn' : 'ok'}>{state.writing ? '保存中' : draft ? '未保存' : '仅自己可见'}</Tag>}
      <span className="spacer" />
      <IconButton icon="refresh" label="刷新批注" size="sm" onPress={() => void store.refresh()} />
    </div>
    {state.loadError && <p role="alert">暂时无法读取意见，正在重试。</p>}
    {state.writeError && <p role="alert">{state.writeError}</p>}
    {round && <Select size="sm" label="批注历史" labelPlacement="none" value={round.roundId}
      options={rounds.map((item, i) => ({ value: item.roundId, label: '第 ' + (rounds.length - i) + ' 轮 · ' + states[item.state] }))}
      onChange={show} />}
    {round !== head ? <Button size="sm" variant="ghost" onPress={() => show()}>回到最新一轮</Button>
      : startVisible && <Button size="sm" variant="tonal" icon="add" isDisabled={!canStart} onPress={() => void start()}>批注当前画面</Button>}
    {history && <p className="review-warning">{round?.film ? '正在查看旧版成片。' : '正在查看历史画面。'}
      {pending && (!canStart || round?.film) && '请先提交已有意见或完成本轮。'}</p>}
    {previous && <Button size="sm" variant="tonal" onPress={() => show(previous.roundId)}>查看上一轮意见</Button>}
    {round && content && (preview || round.film) && <>
      <ReviewNotes session={session} target={target} round={round} content={content} current={!history} editable={editable} selectedId={selected}
        pausedFrame={pausedFrame} matchingId={matchingId} onAdd={canMark ? () => mark() : undefined} onSelect={locate}
        onChange={next => store.edit(round, next)} />
      <ReviewActions session={session} round={round} store={store} conflict={conflict} />
    </>}
  </aside>;
  return { active, history, bar, canvas, inspector, markers, selected };
}

function ReviewActions({ session, round, store, conflict }: {
  session: EditorSession; round: ReviewRoundDto; store: ReviewStore; conflict: boolean;
}) {
  const state = useObservable(store.state$);
  const current = session.latestRevision;
  const latest = state.data?.rounds[0]?.roundId === round.roundId;
  const pending = latest && round.state === 'pending';
  const canAlign = alignmentTarget(state.data?.rounds)?.roundId === round.roundId;
  const draft = state.drafts.get(round.roundId);
  const content = draft ?? reviewContent(round);
  const issue = invalidReview(content, reviewSource(round)?.frameCount);
  const needsAlignment = (round.alignedRevision ?? round.projectRevision) !== current;
  const disabled = !!state.writing || !!draft || state.loadError;
  const decide = async (action: Decision) => {
    const changes = content.notes.filter(n => n.intent === 'change').length;
    const description = {
      submit: '提交后本轮意见会锁定。请在对话中通知 Agent 继续。',
      approve: (changes ? '将不再要求修改剩余的 ' + changes + ' 条批注。' : '') + '完成后仍可重新打开。',
      align: '请核对历史画面与当前工程的差异。确认后 Agent 将从当前版本继续。' +
        (latest ? '' : '其后的失败记录将被清除。'),
      reopen: '本轮意见将重新提交，Agent 可从当前版本继续。',
    }[action];
    if (await confirmAction({ headline: decisions[action] + '？', description, confirmText: decisions[action],
      danger: action === 'approve' && changes > 0 })) {
      await store.decide(round, action, current);
    }
  };
  return <footer className="review-actions">
    {conflict && <p role="alert">已有新版本，请复制本地意见再放弃草稿。</p>}
    {draft && <>
      {issue && <p role="alert">{issue}</p>}
      <div className="mcp-row">
        <Button size="sm" icon="save" variant="tonal" isDisabled={!!issue || !!state.writing || conflict}
          onPress={() => void store.flush(round.roundId)}>保存草稿</Button>
        <Button size="sm" variant="ghost" isDisabled={!!state.writing} onPress={async () => {
          if (await confirmAction({ headline: '放弃本地草稿？', confirmText: '放弃', danger: true,
            description: '恢复上次同步的批注和总体意见。' })) store.discard(round.roundId);
        }}>放弃本地草稿</Button>
      </div>
    </>}
    {pending && <div className="mcp-row">
      <Button size="sm" variant="filled" isDisabled={disabled || (!content.feedback.trim() && !content.notes.length)}
        onPress={() => void decide('submit')}>提交意见</Button>
      <Button size="sm" variant="outlined" isDisabled={disabled} onPress={() => void decide('approve')}>完成协作</Button>
    </div>}
    {canAlign && (needsAlignment ? <>
      <p>工程已变化，请核对后再继续。</p>
      <Button size="sm" variant="filled" isDisabled={disabled} onPress={() => void decide('align')}>确认版本对齐</Button>
    </> : <p>意见已提交，请通知 Agent 继续。</p>)}
    {latest && round.state === 'approved' &&
      <Button size="sm" variant="outlined" isDisabled={disabled} onPress={() => void decide('reopen')}>重新打开</Button>}
  </footer>;
}
