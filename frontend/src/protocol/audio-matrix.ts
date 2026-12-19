export type AudioRecipe = 'original' | 'backing' | 'instrumental' | 'guide';
export interface AudioMatrixTrack { recipe: AudioRecipe; semitones: number }
export interface AudioMatrix {
  outputMode: 'multitrack' | 'separateFiles';
  tracks: AudioMatrixTrack[];
  stage1ModelId: string;
  stage2ModelId: string;
  backingGainDb: number;
  guideGainDb: number;
  defaultTrack?: AudioMatrixTrack;
}
export interface AudioExportPlan {
  tracks: AudioMatrixTrack[];
  separationStages: string[];
  /** Shifted originals use 'mix' without separation, even alongside other recipes. */
  stemShifts: { stem: string; semitones: number }[];
  videoRenderCount: number;
  audioEncodeCount: number;
  outputFileCount: number;
}
export interface MdxModel {
  id: string;
  name: string;
  sha256: string;
  nfft: number;
  dimF: number;
  dimT: number;
  compensation: number;
  primaryStem: 'Instrumental' | 'Vocals';
  stage: 'stage1' | 'stage2';
  downloadUrl?: string | null;
}
export interface AudioModelState { model: MdxModel; available: boolean; sizeBytes: number }
export interface AudioModelsResponse { models: AudioModelState[] }
export interface AudioMatrixReport {
  outputMode: AudioMatrix['outputMode'];
  separationDevice?: string;
  defaultTrack?: AudioMatrixTrack;
  fileSet?: 'files-v1';
  plan: AudioExportPlan;
  tracks: { recipe: AudioRecipe; semitones: number; title: string; mixGain: number }[];
  files: { fileName: string; sizeBytes: number; sha256: string }[];
}
