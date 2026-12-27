import { useEffect, useSyncExternalStore } from 'react';
import type { AudioController } from '../audio/audio-controller';
import type { CheckFix } from '../model/export-readiness';
import type { EditorSession } from '../session/editor-session';
import { Button } from '../ui/Button';
import { useObservableSelector, useObservableShallow } from '../ui/hooks';
import type { ExportStore } from './export-store';

const idle = () => () => {};

/** 两页共用同一份进度。歌词侧栏只提供本轨入口，跨轨核对保留在导出检查。 */
export function EstimateReviewButton({ store, session, audio, onFix }: {
  store: ExportStore;
  session: EditorSession;
  /** 仅歌词页传入，无音频时为 null。 */
  audio?: AudioController | null;
  onFix: (target: CheckFix) => void;
}) {
  const local = audio !== undefined;
  const playing = useSyncExternalStore(audio?.state$.subscribe ?? idle, () => !!audio?.playing);
  const { branchId, estimates } = useObservableShallow(session.state$, s => ({
    branchId: s.branchId,
    estimates: !s.syncing && !s.pendingCommands && !s.refreshFailed && s.estimates?.revision === s.summary.projectRevision
      ? s.estimates : undefined,
  }));
  useObservableSelector(store.state$, s => s.policies);
  useObservableSelector(store.state$, s => s.estimateVisits);
  const cursor = store.estimateCursor;
  const eligible = estimates && cursor && (!local || cursor.target.branchId === branchId);
  const revision = eligible ? estimates.revision : undefined;
  useEffect(() => {
    if (local && !playing && revision !== undefined) void store.loadPolicies(revision);
  }, [store, revision, local, playing]);
  if (!eligible || revision === undefined) return null;
  const review = store.timingReview();
  if (review.status !== 'ready' || review.spots.length || review.revision !== revision) return null;
  return <Button variant={local ? 'tonal' : 'text'} size="sm" isDisabled={playing}
    aria-description="定位到待核对的字，不会自动播放或修改时间"
    onPress={() => {
      if (audio?.playing || session.state.estimates !== estimates || store.estimateCursor?.target !== cursor.target ||
        (local && session.state.branchId !== branchId) || store.timingReview() !== review) return;
      onFix({ kind: 'estimates', revision });
    }}>
    {cursor.finished ? '从头核对估算' : cursor.index ? `继续核对估算 · ${cursor.index + 1}/${estimates.targets.length}` : '逐个核对估算'}
  </Button>;
}
