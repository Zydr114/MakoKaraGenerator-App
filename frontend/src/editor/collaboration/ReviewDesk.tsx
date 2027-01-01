import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReviewNoteDto, ReviewRegionDto, ReviewRoundDto } from '../../protocol';
import type { EditorSession } from '../session/editor-session';
import { Button, IconButton } from '../ui/Button';
import { confirmAction } from '../ui/dialogs';
import { useObservable, useObservableSelector } from '../ui/hooks';
import { Tag } from '../ui/indicators';
import { GrantList } from './GrantList';
import type { McpGrantStore } from './mcp-grants';
import { ReviewNotes } from './ReviewNotes';
import { ReviewPlayer, type PlayerHandle } from './ReviewPlayer';
import { alignmentTarget, invalidReview, reviewContent, ReviewStore, type Decision, type ReviewContent } from './review-store';

const states = { rendering: '生成中', failed: '生成失败', pending: '待审', submitted: '已提交', approved: '已批准' };
const decisions = { submit: '提交修改意见', approve: '批准本轮', align: '确认版本对齐', reopen: '重新打开' };
const stores = new WeakMap<EditorSession, ReviewStore>();

function forSession(session: EditorSession, grants: McpGrantStore) {
  let store = stores.get(session);
  if (!store) {
    store = new ReviewStore(grants.collaboration, session.projectSessionId);
    stores.set(session, store);
  }
  return store;
}

export function ReviewDesk({ session, grants }: { session: EditorSession; grants: McpGrantStore }) {
  const store = useMemo(() => forSession(session, grants), [session, grants]);
  const state = useObservable(store.state$);
  const grantState = useObservable(grants.state$);
  const summary = useObservableSelector(session.state$, s => s.summary);
  const [selected, select] = useState<string>();
  const rounds = state.data?.rounds ?? [];
  const round = rounds.find(r => r.roundId === selected) ?? rounds[0];
  const previous = round?.state === 'failed' && round === rounds[0] ? alignmentTarget(rounds) : undefined;
  useEffect(() => store.watch(), [store]);
  useEffect(() => {
    if (round && !selected) select(round.roundId);
  }, [round, selected]);
  return (
    <div className="review-layout">
      <aside className="review-history">
        <div className="mcp-row">
          <strong>审片记录</strong>
          <span className="spacer" />
          <IconButton icon="refresh" label="刷新审片记录" size="sm" onPress={() => void store.refresh()} />
        </div>
        <div className="mcp-row">
          <span>{summary.name}</span>
          <Tag tone="accent">工程修订 {summary.projectRevision}</Tag>
          {summary.isDirty && <Tag tone="warn">未保存</Tag>}
        </div>
        {state.loadError && <p role="alert">暂时无法读取审片记录。正在重试。</p>}
        <nav aria-label="审片轮次" className="review-rounds">
          {rounds.map((item, i) => (
            <Button key={item.roundId} aria-current={round === item ? 'page' : false}
              variant={round === item ? 'tonal' : 'ghost'} onPress={() => select(item.roundId)}>
              第 {rounds.length - i} 轮 · R{item.projectRevision} · {states[item.state]}
            </Button>
          ))}
        </nav>
        <strong>本机连接</strong>
        <GrantList store={grants} state={grantState} attachedOnly />
        {grantState.grants.some(g => g.allowEdit) && <details>
          <summary>恢复到本轮开始前</summary>
          <p>从首页「从备份恢复…」按 MCP R 修订号查找轮前恢复点，可反复打开为独立副本。</p>
        </details>}
      </aside>
      {!round ? <div className="review-placeholder">
        <h3>{state.data ? '等待 Agent 送审' : '正在读取审片记录'}</h3>
        {state.data && <p>制作时可返回编辑查看实时变化。送审完成后，固定成片和批注将显示在此处。</p>}
      </div> : !round.film ? <div className="review-placeholder">
        <h3>第 {rounds.length - rounds.indexOf(round)} 轮 · {states[round.state]}</h3>
        <p>{round.error || round.summary}</p>
        {previous && <>
          <p>本轮未生成成片，上一轮已提交的意见仍可使用。</p>
          <Button variant="tonal" onPress={() => select(previous.roundId)}>
            {(previous.alignedRevision ?? previous.projectRevision) === summary.projectRevision
              ? '查看上一轮意见' : '查看上一轮并核对版本'}
          </Button>
        </>}
      </div> : <ReviewPanel key={round.roundId + '/' + round.film.artifactId}
        session={session} round={round} store={store} number={rounds.length - rounds.indexOf(round)} />}
    </div>
  );
}

function ReviewPanel({ session, round, store, number }: {
  session: EditorSession; round: ReviewRoundDto; store: ReviewStore; number: number;
}) {
  const state = useObservable(store.state$);
  const current = useObservableSelector(session.state$, s => s.summary.projectRevision);
  const player = useRef<PlayerHandle>(null);
  const [selected, select] = useState<string>();
  const [ready, setReady] = useState(false);
  const film = round.film!;
  const latest = state.data?.rounds[0]?.roundId === round.roundId;
  const canAlign = alignmentTarget(state.data?.rounds)?.roundId === round.roundId;
  const draft = state.drafts.get(round.roundId);
  const conflict = draft && (draft.base !== round.reviewRevision || !latest || round.state !== 'pending');
  const content = draft ?? reviewContent(round);
  const issue = invalidReview(content);
  const pending = latest && round.state === 'pending';
  const editable = pending && !conflict && (!state.writing || !!draft);
  const stale = current !== round.projectRevision;
  const needsAlignment = (round.alignedRevision ?? round.projectRevision) !== current;
  const disabled = !!state.writing || !!draft || state.loadError || !ready;
  const update = (next: ReviewContent) => store.edit(round, next);
  const mark = (frameIndex?: number, region?: ReviewRegionDto) => {
    if (!editable || content.notes.length >= 100) return;
    const note: ReviewNoteDto = {
      annotationId: crypto.randomUUID(), text: '', intent: 'change', scope: region ? 'region' : 'project',
      ...(frameIndex !== undefined && { frameIndex }), ...(region && { region }),
    };
    update({ ...content, notes: [...content.notes, note] });
    select(note.annotationId);
  };
  const decide = async (action: Decision) => {
    const changeCount = content.notes.filter(n => n.intent === 'change').length;
    const description = {
      submit: '提交后 Agent 可读取已保存的意见，本轮意见将锁定。请在对话中通知 Agent 继续。',
      approve: (changeCount ? '仍有 ' + changeCount + ' 条需修改的批注。批准表示明确豁免这些修改要求。' : '') +
        '本次批准只针对第 ' + number + ' 轮成片 R' + round.projectRevision + '。',
      align: '已核对成片与当前工程的差异。允许 Agent 以工程修订 ' + current + ' 为下一轮起点，保留现有修改。' +
        (latest ? '' : '确认后将移除后续未生成成片的失败记录。'),
      reopen: '本轮将回到已提交意见状态。确认以当前工程修订 ' + current + ' 为下一轮起点。',
    }[action];
    if (await confirmAction({ headline: decisions[action] + '？', description, confirmText: decisions[action],
      danger: action === 'approve' && changeCount > 0 })) {
      await store.decide(round, action, current);
    }
  };
  return (
    <>
      <section className="review-view">
        <div className="mcp-row">
          <h3>第 {number} 轮 · 固定成片 R{round.projectRevision}</h3>
          <Tag tone={round.state === 'approved' ? 'ok' : 'accent'}>{states[round.state]}</Tag>
          <span className="spacer" />
          <span>{film.width} × {film.height} · {Number((film.fpsNumerator / film.fpsDenominator).toFixed(3))} fps</span>
          <Tag icon={film.hasAudio ? 'headphones' : 'music_off'}>{film.hasAudio ? '有音轨' : '无音轨'}</Tag>
        </div>
        {stale && <p className="review-warning">当前工程已变为 R{current}。正在查看 R{round.projectRevision} 的成片，批注仍绑定此版本。</p>}
        <ReviewPlayer ref={player} film={film} store={store} notes={content.notes} selectedId={selected}
          canAnnotate={editable && content.notes.length < 100} onMark={mark} onReady={setReady} />
        <div className="review-summary">
          <strong>本轮制作</strong>
          <p>{round.summary}</p>
          {round.evidence && <p>依据 · {round.evidence}</p>}
          <small>送审于 {new Date(round.createdAtUtc).toLocaleString('zh-CN')} · 审片修订 {round.reviewRevision}</small>
        </div>
      </section>
      <aside className="review-feedback">
        <div className="mcp-row">
          <h3>审片意见</h3>
          <span className="spacer" />
          {pending && <Tag tone={draft ? 'warn' : 'ok'}>{state.writing ? '保存中' : draft ? '尚未保存' : '草稿已同步'}</Tag>}
        </div>
        <ReviewNotes session={session} round={round} content={content} editable={editable} selectedId={selected}
          onAdd={() => mark()} onSelect={(id, frame) => { select(id); if (frame !== undefined) player.current?.seek(frame); }}
          onChange={update} />
        <footer className="review-actions">
          {state.writeError && <p role="alert">{state.writeError}</p>}
          {conflict && <p role="alert">本轮已有新版本，本地输入未覆盖远端。请复制需要保留的内容，再放弃本地草稿。</p>}
          {draft && <>
            {issue && <p role="alert">{issue}</p>}
            <div className="mcp-row">
              <Button size="sm" icon="save" variant="tonal" isDisabled={!!issue || !!state.writing || !!conflict}
                onPress={() => void store.flush(round.roundId)}>保存草稿</Button>
              <Button size="sm" variant="ghost" isDisabled={!!state.writing} onPress={async () => {
                if (await confirmAction({ headline: '放弃本地草稿？', confirmText: '放弃', danger: true,
                  description: '恢复本轮上次同步的批注和总体意见。' })) store.discard(round.roundId);
              }}>放弃本地草稿</Button>
            </div>
          </>}
          {pending && <>
            <p>草稿自动保存，提交前仅你可见。</p>
            <div className="mcp-row">
              <Button variant="filled" isDisabled={disabled || (!content.feedback.trim() && !content.notes.length)}
                onPress={() => void decide('submit')}>提交修改意见</Button>
              <Button variant="outlined" isDisabled={disabled} onPress={() => void decide('approve')}>批准本轮</Button>
            </div>
          </>}
          {canAlign && (needsAlignment ? <>
            <p>请核对本轮成片与工程 R{current} 的差异，确认下一轮从当前修订开始。</p>
            <Button variant="filled" isDisabled={disabled} onPress={() => void decide('align')}>确认版本对齐</Button>
          </> : <p>意见已提交。请在对话中告诉 Agent 已完成审片，可以从 R{current} 继续。</p>)}
          {latest && round.state === 'approved' &&
            <Button variant="outlined" isDisabled={disabled} onPress={() => void decide('reopen')}>重新打开</Button>}
        </footer>
      </aside>
    </>
  );
}
