import { STYLE } from './appearance';
import { micros, type ProjectOrchestrationResponse } from '../../src/protocol';

/** 没有歌词时间与成片时长时，编排仍返回空歌曲字段和每个自动时段的诊断。 */
export function emptySong(): Pick<ProjectOrchestrationResponse, 'songFields' | 'textBlockPresetStyles' | 'textBlockTimingDefaults'> {
  const missing = { startUs: micros(0), endUs: micros(0), warning: '尚未设置时间' };
  return {
    songFields: [],
    textBlockPresetStyles: { intro: STYLE, corner: STYLE, credits: STYLE, blank: STYLE },
    textBlockTimingDefaults: {
      beforeFirstVisible: { ...missing }, beforeFirstSung: { ...missing },
      fullDuration: { ...missing }, afterLastSung: { ...missing },
    },
  };
}
