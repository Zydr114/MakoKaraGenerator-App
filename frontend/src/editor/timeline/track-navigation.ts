import type { AppearanceStore } from '../appearance/appearance-store';
import type { AudioController } from '../audio/audio-controller';
import type { ContentTrack } from '../model/unified-tracks';
import type { OrchestrationStore } from '../orchestration/orchestration-store';
import type { PictureSelection } from '../picture/picture-selection';
import type { Page } from '../shell/AppBar';

export type TimelineBandFocus = { kind: 'node' | 'clip' | 'leadIn'; id: string; branchId: string };
const focused = new WeakMap<AudioController, TimelineBandFocus>();

/** 只有当前挂载的波形可提供跳转目标。卸载、改选、删除或时间失效后立即撤销。 */
export function registerBandFocus(audio: AudioController, track: ContentTrack, id: string, branchId: string) {
  if (track.branch || !track.bands.some(band => band.id === id)) return;
  const target: TimelineBandFocus = {
    id, branchId: track.branchId ?? branchId,
    kind: track.kind === 'textBlock' ? 'node' : track.kind === 'clip' ? 'clip' : 'leadIn',
  };
  focused.set(audio, target);
  return () => { if (focused.get(audio) === target) focused.delete(audio); };
}

/** 仅普通页签跳转跟随波形，不覆盖“调整本句”、从样式库返回等带有明确目标的入口。 */
export function followBandOnTab(
  audio: AudioController, page: Page, orchestration: OrchestrationStore, appearance: AppearanceStore, picture: PictureSelection,
) {
  const target = focused.get(audio);
  if (!target) return;
  const { kind, branchId, id } = target;
  if (page === 'orchestration') orchestration.projectSelection(branchId, { kind, id });
  if (page === 'picture') picture.request({ kind: 'band', target });
  if (page === 'appearance') {
    if (kind === 'leadIn') return appearance.requireReselection('前奏的时间与样式请到编排页编辑。');
    appearance.setOrchestration(orchestration.state.model);
    appearance.projectTargets([kind === 'node' ? { kind, nodeId: id, includeDescendants: false } : { kind, branchId, clipId: id }]);
  }
}
