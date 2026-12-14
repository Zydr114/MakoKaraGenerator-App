// 区分启动时的默认选择与用户后续的选择导航，避免初始 Token 把时间轴强行滚走。

export interface TimelineSelectionFollowState {
  initialized: boolean;
  lastFollowedKey?: string | undefined;
}

export function advanceTimelineSelectionFollow(
  state: TimelineSelectionFollowState,
  selectionKey: string | undefined,
  playing: boolean,
): { state: TimelineSelectionFollowState; shouldFollow: boolean } {
  if (!selectionKey) return { state, shouldFollow: false };

  if (!state.initialized) {
    return { state: { initialized: true, lastFollowedKey: selectionKey }, shouldFollow: false };
  }

  if (selectionKey === state.lastFollowedKey || playing) {
    return { state, shouldFollow: false };
  }

  return { state: { initialized: true, lastFollowedKey: selectionKey }, shouldFollow: true };
}
