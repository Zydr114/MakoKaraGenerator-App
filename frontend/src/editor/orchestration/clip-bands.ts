// 时间轴片段轨的色块（编排页可编辑，外观页只读，W7 设计 §2.7）：颜色按目标容器区分。

import type { OrchestrationClip } from '../../protocol';
import type { EditorLine } from '../model/lyrics';
import { clipName, clipTimeSpan } from '../model/orchestration';
import type { TimelineBand } from '../timeline/Timeline';
export { clipColors, textBlockBand } from '../model/unified-tracks';

/** 片段轨的颜色种数，与 Timeline 的调色板和 .band-N 样式一致。 */
export const BAND_COLORS = 4;

/** 片段轨的色块：没有时间的片段不画。clips 按 clipsOf 排好序，没有名称的按序号命名。 */
export function clipBands(clips: readonly OrchestrationClip[], lines: readonly EditorLine[], colors: ReadonlyMap<string, number>, selected: ReadonlySet<string>): TimelineBand[] {
  return clips.flatMap((clip, i) => {
    const span = clipTimeSpan(clip, lines);
    return span ? [{ id: clip.id, ...span, label: clipName(clip, i + 1), color: colors.get(clip.containerId) ?? 0, selected: selected.has(clip.id) }] : [];
  });
}
