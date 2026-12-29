import type { AudioExportPlan, AudioMatrix, AudioMatrixTrack, AudioRecipe, ExportCapabilities, ExportFormat } from '../../protocol';
import { exportFormat } from '../model/export-format';

export interface AudioRecipeMeta {
  value: AudioRecipe;
  label: string;
  description: string;
}

export const RECIPES: readonly AudioRecipeMeta[] = [
  { value: 'original', label: '原唱', description: 'OnVocal · 原曲人声与伴奏' },
  { value: 'backing', label: '留和声伴奏', description: 'OffVocal · 伴奏 + 和声' },
  { value: 'instrumental', label: '纯伴奏', description: '仅伴奏（无和声）' },
  { value: 'guide', label: '弱导唱', description: '伴奏 + 和声 + 小声主唱' },
];

export const ORIGINAL_TRACK: AudioMatrixTrack = { recipe: 'original', semitones: 0 };

export interface AudioPreset {
  id: 'onOffVocal' | 'onOffVocalPitched';
  label: string;
  hint: string;
  tracks: readonly AudioMatrixTrack[];
  pitched?: boolean;
}

export const AUDIO_PRESETS: readonly AudioPreset[] = [
  {
    id: 'onOffVocal',
    label: 'OnVocal + OffVocal（保留和声）',
    hint: '原唱 + 留和声伴奏（共 2 条）',
    tracks: [
      { recipe: 'original', semitones: 0 },
      { recipe: 'backing', semitones: 0 },
    ],
  },
  {
    id: 'onOffVocalPitched',
    label: 'OnVocal + OffVocal ±3 Key',
    hint: '原唱 -3/+3 + 留和声伴奏 -3/+3（共 4 条）',
    tracks: [
      { recipe: 'original', semitones: -3 },
      { recipe: 'original', semitones: 3 },
      { recipe: 'backing', semitones: -3 },
      { recipe: 'backing', semitones: 3 },
    ],
    pitched: true,
  },
];

const RECIPE_ORDER: Record<AudioRecipe, number> = {
  original: 0,
  backing: 1,
  instrumental: 2,
  guide: 3,
};

export function sameTrack(a: AudioMatrixTrack | undefined, b: AudioMatrixTrack | undefined): boolean {
  return !!a && !!b && a.recipe === b.recipe && a.semitones === b.semitones;
}

export function toneLabel(tone: number): string {
  return tone === 0 ? '原调' : tone > 0 ? `+${tone}` : String(tone);
}

export function recipeLabel(recipe: AudioRecipe): string {
  return RECIPES.find((item) => item.value === recipe)?.label ?? recipe;
}

export function trackLabel(track: AudioMatrixTrack): string {
  return `${recipeLabel(track.recipe)} ${toneLabel(track.semitones)}`;
}

export function toDb(percent: number): number {
  if (percent <= 0) return -60;
  return Math.min(6, 20 * Math.log10(percent / 100));
}

export function toPercent(db: number): number {
  if (db <= -60) return 0;
  return Math.round(100 * Math.pow(10, db / 20));
}

export function gainText(percent: number): string {
  return percent === 0 ? '0% (静音)' : `${percent}% (${toDb(percent).toFixed(1)} dB)`;
}

export function defaultAudioMatrix(): AudioMatrix {
  return {
    outputMode: 'multitrack',
    tracks: [ORIGINAL_TRACK],
    stage1ModelId: 'uvr-inst-hq3',
    stage2ModelId: 'uvr-kara2',
    backingGainDb: toDb(85),
    guideGainDb: toDb(15),
  };
}

export function isPlainOriginal(tracks: readonly AudioMatrixTrack[]): boolean {
  return tracks.length === 1 && sameTrack(tracks[0], ORIGINAL_TRACK);
}

export function matchAudioPreset(tracks: readonly AudioMatrixTrack[]): AudioPreset['id'] | undefined {
  for (const preset of AUDIO_PRESETS) {
    if (
      tracks.length === preset.tracks.length &&
      preset.tracks.every((expected) => tracks.some((actual) => sameTrack(actual, expected)))
    ) {
      return preset.id;
    }
  }
  return undefined;
}

function compareTracks(a: AudioMatrixTrack, b: AudioMatrixTrack): number {
  const recipeDiff = RECIPE_ORDER[a.recipe] - RECIPE_ORDER[b.recipe];
  return recipeDiff !== 0 ? recipeDiff : a.semitones - b.semitones;
}

/**
 * 矩阵勾选增删音轨：移除时保持其余顺序；新增时按「配方顺序 → 半音升序」插入首个合适位置，
 * 避免“随机点击先后”导致音轨顺序错乱，同时不破坏用户在右侧列表里的手动调整。
 */
export function toggleMatrixTrack(tracks: readonly AudioMatrixTrack[], target: AudioMatrixTrack, checked: boolean): AudioMatrixTrack[] {
  if (!checked) return tracks.filter((item) => !sameTrack(item, target));
  if (tracks.some((item) => sameTrack(item, target))) return [...tracks];
  const insertAt = tracks.findIndex((item) => compareTracks(item, target) > 0);
  if (insertAt < 0) return [...tracks, target];
  return [...tracks.slice(0, insertAt), target, ...tracks.slice(insertAt)];
}

/** 批量切换一组音轨（整行或整列）：若当前可用格已全选则全部取消，否则补全未选格。 */
export function toggleBatchTracks(tracks: readonly AudioMatrixTrack[], batch: readonly AudioMatrixTrack[]): AudioMatrixTrack[] {
  if (!batch.length) return [...tracks];
  const allSelected = batch.every((target) => tracks.some((item) => sameTrack(item, target)));
  let next = [...tracks];
  for (const target of batch) next = toggleMatrixTrack(next, target, !allSelected);
  return next;
}

export function moveMatrixTrack(tracks: readonly AudioMatrixTrack[], index: number, delta: -1 | 1): AudioMatrixTrack[] {
  const target = index + delta;
  if (index < 0 || index >= tracks.length || target < 0 || target >= tracks.length) return [...tracks];
  const next = [...tracks];
  [next[index], next[target]] = [next[target]!, next[index]!];
  return next;
}

export function mixUsage(tracks: readonly AudioMatrixTrack[]): { usesBacking: boolean; usesGuide: boolean } {
  return {
    usesBacking: tracks.some((track) => track.recipe === 'backing' || track.recipe === 'guide'),
    usesGuide: tracks.some((track) => track.recipe === 'guide'),
  };
}

export function expectedSeparationStages(matrix: AudioMatrix): ('stage1' | 'stage2')[] {
  let stage1 = false;
  let stage2 = false;
  const gain = (db: number) => (db <= -60 ? 0 : Math.pow(10, db / 20));
  for (const track of matrix.tracks) {
    if (track.recipe === 'original') continue;
    stage1 = true;
    const backing = track.recipe === 'backing' || track.recipe === 'guide' ? gain(matrix.backingGainDb) : 0;
    const guide = track.recipe === 'guide' ? gain(matrix.guideGainDb) : 0;
    if (track.recipe === 'backing' && backing > 0) stage2 = true;
    if (track.recipe === 'guide' && backing !== guide) stage2 = true;
  }
  return stage2 ? ['stage1', 'stage2'] : stage1 ? ['stage1'] : [];
}

export function missingModelsForStages(
  audioModels: { models: readonly { model: { id: string }; available: boolean }[] } | undefined,
  matrix: AudioMatrix,
  plan: AudioExportPlan | undefined,
): ('stage1' | 'stage2')[] {
  if (!plan?.separationStages.length) return [];
  const stages: ('stage1' | 'stage2')[] = [];
  for (const stage of plan.separationStages) {
    if (stage !== 'stage1' && stage !== 'stage2') continue;
    const id = stage === 'stage1' ? matrix.stage1ModelId : matrix.stage2ModelId;
    if (!audioModels?.models.some((item) => item.model.id === id && item.available)) {
      stages.push(stage);
    }
  }
  return stages;
}

export function outputFileName(track: AudioMatrixTrack, index: number, format: ExportFormat, caps?: ExportCapabilities | null): string {
  const tone = track.semitones > 0 ? `+${track.semitones}` : track.semitones;
  return `${String(index + 1).padStart(2, '0')}-${track.recipe}-${tone}${exportFormat(format, caps).extension}`;
}
