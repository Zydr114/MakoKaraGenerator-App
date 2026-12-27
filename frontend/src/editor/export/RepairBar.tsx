import { useEffect, useState, useSyncExternalStore } from 'react';
import type { Revision } from '../../protocol';
import type { AudioController } from '../audio/audio-controller';
import { estimateLineTimes } from '../model/estimate-timing';
import { nextTimingSpot, sameTimingSpot, type TimingSpot } from '../model/export-readiness';
import { isTimed, type Selection } from '../model/lyrics';
import { graphemes } from '../model/token-segments';
import type { EditorSession } from '../session/editor-session';
import { Button, IconButton } from '../ui/Button';
import { useObservable, useObservableSelector } from '../ui/hooks';
import type { ExportStore } from './export-store';
import './repair-bar.css';

export interface RepairTask {
  store: ExportStore;
  initial?: TimingSpot;
  dismiss: () => void;
  back: () => void;
}

interface RepairProps {
  task: RepairTask;
  session: EditorSession;
  audio: AudioController | null;
  recording: boolean;
  onSelect: (selection: Selection) => void;
  onEstimate: () => void;
  onEditText: (lineId: string) => void;
  onEditRange: (lineId: string) => void;
  strike: string;
  play: string;
}

const idle = () => () => {};
interface ReviewCursor { revision: Revision; count: number }

/** 仅从导出明确进入时出现。打轴过程中保留占位，但不扫描全曲、不触发跳转。 */
export function RepairBar(props: RepairProps) {
  const { audio, task, recording } = props;
  const playing = useSyncExternalStore(audio?.state$.subscribe ?? idle, () => !!audio?.playing);
  const [cursor, setCursor] = useState(task.initial);
  const [heard, setHeard] = useState<ReviewCursor>();
  return <section className="repair-bar" aria-label="修复导出问题">
    <b>导出检查</b>
    {playing || recording
      ? <span className="repair-message">{recording ? '本拍收尾并暂停' : '停下'}后继续核对，选区不会自动跳转。</span>
      : <PausedRepair {...props} cursor={cursor} setCursor={setCursor} heard={heard} setHeard={setHeard} />}
    <Button size="sm" variant="outlined" isDisabled={recording} onPress={task.back}>返回导出</Button>
    <IconButton label="结束修复，留在歌词页" icon="close" size="sm" onPress={task.dismiss} />
  </section>;
}

function PausedRepair({ task, session, audio, cursor, setCursor, onSelect, onEstimate, onEditText, onEditRange, play, strike,
  heard, setHeard }: RepairProps & {
    cursor: TimingSpot | undefined; setCursor: (spot: TimingSpot) => void;
    heard: ReviewCursor | undefined; setHeard: (value: ReviewCursor) => void;
  }) {
  const { store } = task;
  const state = useObservable(session.state$);
  useObservableSelector(store.state$, value => value.policies);
  const { estimates } = state;
  const revision = state.summary.projectRevision;
  useEffect(() => {
    if (!state.syncing && !state.pendingCommands) void store.loadPolicies(revision);
  }, [revision, state.syncing, state.pendingCommands, store]);
  const review = store.timingReview();
  if (review.status === 'checking') return <span className="repair-message" role="status">正在核对最新歌词…</span>;
  if (review.status === 'stale' || review.status === 'fallback') return <>
    <span className="repair-message" role="status">未能核对最新歌词或轨道显示方式。</span>
    <Button size="sm" onPress={() => { if (review.status === 'stale') void session.refresh(); else void store.loadPolicies(revision); }}>重新核对</Button>
  </>;
  const { problems, spots } = review;
  const targets = estimates?.revision === revision ? estimates.targets : undefined;
  if (!spots.length && targets?.length) {
    const visited = heard?.revision === revision ? heard.count : 0;
    const index = visited % targets.length;
    const finished = visited > 0 && index === 0;
    const target = targets[index]!;
    const line = state.linesByBranch[target.branchId]?.find(l => l.id === target.lineId);
    const token = line?.tokens.find(t => t.id === target.tokenId);
    if (token && isTimed(token)) {
      const chars = graphemes(token.text);
      const label = chars.slice(0, 6).join('') + (chars.length > 6 ? '…' : '');
      const listen = audio?.state.status === 'ready' && token.startUs < audio.state.durationUs;
      return <>
        <span className="repair-message" role="status">
          {finished ? `已逐个定位 ${targets.length} 处估算，可从头核对。` : `歌词问题已处理完。本次按字数估算了 ${targets.length} 处，可逐个核对。`}
          工程中记为「已修改」。
        </span>
        <Button size="sm" variant="outlined" onPress={() => {
          if (audio?.playing || store.timingReview() !== review || session.state.estimates !== estimates) return;
          session.selectBranch(target.branchId);
          onSelect({ lineId: target.lineId, tokenId: target.tokenId });
          setHeard({ revision, count: index + 1 });
          if (listen) audio.playRange(Math.max(0, token.startUs - 300_000), token.endUs + 300_000);
        }}>{finished && '重新'}{listen ? '试听' : '定位'}「{label}」 {index + 1}/{targets.length}</Button>
      </>;
    }
  }
  if (!spots.length) return <span className="repair-message" role="status">歌词问题已处理完。返回导出查看其余检查，设置已保留。</span>;

  const anchor = cursor ?? spots[0]!;
  const current = spots.find(s => sameTimingSpot(s, anchor));
  const next = nextTimingSpot(spots, anchor, state.branches ?? [], state.linesByBranch)!;
  const last = !!current && spots.length === 1;
  const visit = (spot: TimingSpot) => {
    if (audio?.playing || store.timingReview() !== review) return;
    session.selectBranch(spot.branchId);
    onSelect({ lineId: spot.lineId, ...(spot.tokenId && { tokenId: spot.tokenId }) });
    setCursor(spot);
  };
  const selected = current && state.branchId === current.branchId && state.selection?.lineId === current.lineId
    && (!current.tokenId || state.selection.tokenId === current.tokenId);
  const canEdit = () => {
    const live = session.state;
    return !!current && !audio?.playing && !live.summary.isReadOnly && store.timingReview() === review &&
      live.branchId === current.branchId && live.selection?.lineId === current.lineId &&
      (!current.tokenId || live.selection.tokenId === current.tokenId);
  };
  const line = selected ? state.lines.find(l => l.id === current.lineId) : undefined;
  const position = (spot: TimingSpot) => {
    const track = state.branches?.find(b => b.id === spot.branchId)?.name ?? '当前轨';
    const word = !spot.tokenId ? '' : spot.text ? `「${spot.text}」` : `第 ${spot.tokenNumber} 个空字`;
    return `${track} 第 ${spot.lineNumber} 句${word}`;
  };
  const plan = current?.reason === 'time' && line && isTimed(line) && current.tokenId && session.supportsCommand('lyrics.setTokenTimes')
    ? estimateLineTimes(line) : undefined;
  const skipped = plan?.skipped.find(s => s.token.id === current?.tokenId);
  const canEstimate = plan && !skipped && plan.changes.length > 0 && plan.changes.length <= 1000;
  const needsRange = current?.reason === 'time' && !current.tokenId && session.supportsCommand('lyrics.setTimeRange');
  const action = state.summary.isReadOnly ? '当前只读，可定位查看'
    : !current ? (targets?.length ? `本次已按字数估算 ${targets.length} 处` : '这处已无需修复')
    : current.reason === 'empty' ? '正文为空，请修改文字'
    : needsRange ? '缺整句时间，请在下方填写起点和终点'
    : skipped ? `${skipped.reason}，请在时间轴调整相邻边界`
    : canEstimate ? '缺时间，已有时间会保留'
    : !audio ? '缺时间，可在上方选择音频后跟打'
    : `缺时间，按 ${play} 播放，听到时按 ${strike}`;
  const message = current ? `${position(current)} · ${action}` : `${action}，下一处是${position(next)}`;
  return <>
    <span className="repair-count">剩 {problems.length} 句 · {spots.length} 处</span>
    <div className="repair-message">
      <span role="status" title={message}>{message}</span>
      {current && !selected && <Button size="sm" variant="tonal" onPress={() => visit(current)}>回到这处</Button>}
    </div>
    {current && selected && !state.summary.isReadOnly && current.reason === 'empty' && session.supportsCommand('lyrics.setLineText') &&
      <Button size="sm" variant="tonal" onPress={() => { if (canEdit()) onEditText(current.lineId); }}>编辑本句</Button>}
    {needsRange && selected && !state.summary.isReadOnly &&
      <Button size="sm" variant="tonal" onPress={() => { if (canEdit()) onEditRange(current.lineId); }}>填写本句起止</Button>}
    {canEstimate && !state.summary.isReadOnly && <Button size="sm" variant="tonal" onPress={() => {
      if (canEdit()) onEstimate();
    }}>按字数估算本句 {plan.changes.length} 处</Button>}
    {/* 最后一处保留导航键的位置，避免双击落到估算或编辑上。 */}
    <Button className="repair-next" size="sm" variant={current ? 'text' : 'tonal'} isDisabled={last}
      aria-description={last ? '只剩当前这一处' : position(next)} onPress={() => visit(next)}>下一处</Button>
  </>;
}
