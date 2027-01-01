// 固定播放头状态机：管理「开启/关闭」「播放中锁定」「手动浏览脱锁（Detached）」「回到播放头复锁」。
// 纯函数，不依赖 React 或 DOM。

import {
  DEFAULT_PLAYHEAD_ANCHOR_RATIO,
  clampStart,
  endUs,
  follow,
  followFixedPlayhead,
  type Viewport,
} from './timeline';

export type FixedPlayheadMode = 'off' | 'locked' | 'detached';

export interface PlayheadFollowState {
  enabled: boolean;
  mode: FixedPlayheadMode;
  anchorRatio: number;
}

export function createPlayheadFollowState(
  enabled: boolean,
  anchorRatio = DEFAULT_PLAYHEAD_ANCHOR_RATIO,
): PlayheadFollowState {
  return {
    enabled,
    mode: enabled ? 'locked' : 'off',
    anchorRatio,
  };
}

export function setFixedPlayheadEnabled(
  state: PlayheadFollowState,
  enabled: boolean,
): PlayheadFollowState {
  if (state.enabled === enabled) return state;
  return {
    ...state,
    enabled,
    mode: enabled ? 'locked' : 'off',
  };
}

/**
 * 用户在播放期间手动滚轮平移、中键拖动或拖动 Minimap 时，进入临时自由浏览（detached）状态，
 * 绝不强行弹回；暂停期间手动浏览不进入脱锁态，保持下次播放即锁定跟随。
 */
export function onManualBrowse(
  state: PlayheadFollowState,
  playing: boolean,
): PlayheadFollowState {
  if (!state.enabled || !playing || state.mode === 'detached') return state;
  return { ...state, mode: 'detached' };
}

/** 点击「回到播放头」按钮，立即恢复锁定态。 */
export function reattachPlayhead(state: PlayheadFollowState): PlayheadFollowState {
  if (!state.enabled || state.mode === 'locked') return state;
  return { ...state, mode: 'locked' };
}

/** 用户主动 seek（例如点标尺或按快捷键跳播）时，若已开启固定播放头则复锁。 */
export function onExplicitSeek(state: PlayheadFollowState): PlayheadFollowState {
  if (!state.enabled || state.mode === 'locked') return state;
  return { ...state, mode: 'locked' };
}

/** 播放启停变化：暂停时保留用户当前的自由浏览状态，直到用户点击回锚或重新 seek。 */
export function onPlaybackStateChange(
  state: PlayheadFollowState,
  _playing: boolean,
): PlayheadFollowState {
  return state;
}

export function shouldAutoScrollFixedPlayhead(
  state: PlayheadFollowState,
  playing: boolean,
): boolean {
  return state.enabled && playing && state.mode === 'locked';
}

export function isPlayheadDetached(state: PlayheadFollowState): boolean {
  return state.enabled && state.mode === 'detached';
}

/** 从属性栏跳到屏外时保留缩放比例和前文。屏内定位不打断已有的取景。 */
export function revealPausedSeek(viewport: Viewport, us: number, durationUs: number): Viewport {
  if (durationUs <= 0 || (us >= viewport.startUs && us <= endUs(viewport))) return viewport;
  return clampStart(followFixedPlayhead(viewport, us), durationUs);
}

/**
 * 根据播放状态与固定播放头状态机计算下一帧视口：
 * - 开启固定播放头且锁定播放中：将播放头锁定在 anchorRatio 处（首尾允许留白）
 * - 开启固定播放头但已脱锁（detached）：完全尊重用户当前视口，绝不拉回
 * - 关闭固定播放头但播放中：沿用传统翻页跟随（进入边界时推进视口）
 */
export function applyPlayheadViewport(
  viewport: Viewport,
  playheadUs: number,
  playing: boolean,
  state: PlayheadFollowState,
  durationUs: number,
): Viewport {
  if (!playing) return viewport;
  if (state.enabled) {
    if (state.mode !== 'locked') return viewport;
    return followFixedPlayhead(viewport, playheadUs, state.anchorRatio);
  }
  const next = follow(viewport, playheadUs);
  return next === viewport ? viewport : clampStart(next, durationUs);
}
