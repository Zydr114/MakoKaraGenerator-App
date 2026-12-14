// 主线程与声学分析 Web Worker 之间的强类型通信协议（带代际号防竞态）。

export const STFT_FFT_SIZE = 2048;
export const STFT_HOP_SIZE = 256;
export const STFT_BAND_COUNT = 128;
export const STFT_TILE_DURATION_SEC = 10;
export const STFT_TILE_DURATION_US = STFT_TILE_DURATION_SEC * 1_000_000;
export const STFT_OVERVIEW_COLUMNS = 1024;
export const STFT_MIN_HZ = 60;
export const STFT_MAX_HZ = 12_000;
/** 频谱矩阵中字节 0..255 对应的固定存储 dB 区间，主线程切换色带/增益无需重算 FFT。 */
export const SPECTROGRAM_STORAGE_MIN_DB = -120;
export const SPECTROGRAM_STORAGE_MAX_DB = 0;

export const PITCH_FRAME_SIZE = 2048;
export const PITCH_HOP_SIZE = 512;
export const PITCH_MIN_HZ = 70;
export const PITCH_MAX_HZ = 1200;
export const PITCH_MIN_CLARITY = 0.85;

export type AudioAnalysisSource = 'mix' | 'vocal';

export interface WaveformPyramidLevel {
  bucketSamples: number;
  min: Float32Array;
  max: Float32Array;
  rms: Float32Array;
}

export interface WaveformPyramidData {
  source: AudioAnalysisSource;
  sampleRate: number;
  sampleCount: number;
  channelCount: number;
  mono: WaveformPyramidLevel[];
  stereo?: [WaveformPyramidLevel[], WaveformPyramidLevel[]] | undefined;
}

export interface PcmSliceData {
  requestId: number;
  source: AudioAnalysisSource;
  startSample: number;
  sampleRate: number;
  /** 每点对应的原始样本步长（1 表示原始真实采样点）。 */
  strideSamples: number;
  mono: Float32Array;
  left?: Float32Array | undefined;
  right?: Float32Array | undefined;
}

export interface SpectrogramMatrix {
  startUs: number;
  endUs: number;
  columns: number;
  bands: number;
  /** 按列主序存储：data[col * bands + band]，band=0 为最低 Mel 频带，取值 0..255 对应 [-120, 0] dB。 */
  data: Uint8Array;
}

export interface PitchContourData {
  timesUs: Float64Array;
  freqsHz: Float32Array;
  clarities: Float32Array;
}

export type AudioAnalysisRequest =
  | {
      type: 'init';
      generation: number;
      sampleRate: number;
      /** 最多 2 声道（单声道或立体声 L/R），以 Transferable 传入。 */
      channels: Float32Array[];
    }
  | {
      type: 'requestWaveform';
      generation: number;
      source: AudioAnalysisSource;
    }
  | {
      type: 'requestPcmSlice';
      generation: number;
      requestId: number;
      source: AudioAnalysisSource;
      startSample: number;
      endSample: number;
      maxPoints: number;
    }
  | {
      type: 'requestSpectrogramOverview';
      generation: number;
    }
  | {
      type: 'requestSpectrogramTile';
      generation: number;
      tileIndex: number;
    }
  | {
      type: 'requestOnsets';
      generation: number;
    }
  | {
      type: 'requestPitch';
      generation: number;
    }
  | {
      type: 'reset';
      generation: number;
    };

export type AudioAnalysisResponse =
  | {
      type: 'ready';
      generation: number;
      sampleRate: number;
      sampleCount: number;
      channelCount: number;
    }
  | {
      type: 'waveform';
      generation: number;
      pyramid: WaveformPyramidData;
    }
  | {
      type: 'pcmSlice';
      generation: number;
      slice: PcmSliceData;
    }
  | {
      type: 'spectrogramOverview';
      generation: number;
      matrix: SpectrogramMatrix;
    }
  | {
      type: 'spectrogramTile';
      generation: number;
      tileIndex: number;
      matrix: SpectrogramMatrix;
    }
  | {
      type: 'onsets';
      generation: number;
      onsetsUs: Float64Array;
    }
  | {
      type: 'pitch';
      generation: number;
      contour: PitchContourData;
    }
  | {
      type: 'error';
      generation: number;
      message: string;
    };
