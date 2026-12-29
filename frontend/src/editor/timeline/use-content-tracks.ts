import { useEffect, useMemo } from 'react';
import { ObservableValue } from '../../client';
import { buildContentTracks, type ContentTrack } from '../model/unified-tracks';
import type { OrchestrationState, OrchestrationStore } from '../orchestration/orchestration-store';
import type { EditorSession } from '../session/editor-session';
import { useObservableShallow } from '../ui/hooks';

const NO_STRUCTURE = new ObservableValue<OrchestrationState>({ status: 'unsupported', branchId: '' });

/** 只关注轨道内容与修订，点选、播放或更换检查器都不重新投影全曲。 */
export function useContentTracks(session: EditorSession, store: OrchestrationStore | null): {
  tracks: readonly ContentTrack[];
  status?: string | undefined;
} {
  const source = useObservableShallow(session.state$, s => ({
    branches: s.branches,
    primaryBranchId: s.primaryBranchId,
    branchId: s.branches ? undefined : s.branchId,
    linesByBranch: s.linesByBranch,
  }));
  const structure = useObservableShallow(store?.state$ ?? NO_STRUCTURE, s => ({
    model: s.model,
    status: s.status,
    updating: s.trackTimesPending,
  }));
  useEffect(() => store?.watchTrackTimes(), [store]);
  return useMemo(() => {
    const { model, status, updating } = structure;
    const stale = updating ? 'timing' : status === 'error' || status === 'loading' ? 'all' : undefined;
    return {
      tracks: buildContentTracks(source, model, stale),
      status: status === 'unsupported' ? '当前后端不支持编排轨道'
        : status === 'error' ? '编排轨道读取失败'
        : stale === 'timing' ? '编排时间更新中'
        : status === 'loading' ? '正在读取编排轨道' : undefined,
    };
  }, [source, structure]);
}
