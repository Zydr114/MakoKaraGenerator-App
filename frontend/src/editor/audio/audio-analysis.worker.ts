// 声学分析 Web Worker：后台异步计算 Peak+RMS 金字塔、人声滤波、高清分块 STFT、Onset 瞬态与 F0 音高轮廓。

import {
  buildRmsPyramid,
  computeOnsetsUs,
  computePitchContour,
  computeStftSpectrogram,
  computeVocalFocus,
  computeVocalFocusStereo,
  mixToMono,
} from './audio-analysis-dsp';
import {
  STFT_BAND_COUNT,
  STFT_FFT_SIZE,
  STFT_HOP_SIZE,
  STFT_MAX_HZ,
  STFT_MIN_HZ,
  STFT_OVERVIEW_COLUMNS,
  STFT_TILE_DURATION_SEC,
  type AudioAnalysisRequest,
  type AudioAnalysisResponse,
  type PitchContourData,
  type SpectrogramMatrix,
  type WaveformPyramidData,
} from './audio-analysis-protocol';

interface WorkerState {
  generation: number;
  sampleRate: number;
  channels: Float32Array[];
  mono: Float32Array;
  vocalMono?: Float32Array | undefined;
  vocalStereo?: [Float32Array, Float32Array] | undefined;
  mixPyramid?: WaveformPyramidData | undefined;
  vocalPyramid?: WaveformPyramidData | undefined;
  overview?: SpectrogramMatrix | undefined;
  onsetsUs?: Float64Array | undefined;
  pitch?: PitchContourData | undefined;
}

let state: WorkerState | undefined;

const workerScope = globalThis as unknown as {
  postMessage: (message: AudioAnalysisResponse, transfer?: Transferable[]) => void;
  addEventListener: (type: 'message', listener: (event: MessageEvent<AudioAnalysisRequest>) => void) => void;
};

function respond(message: AudioAnalysisResponse, transfer: Transferable[] = []): void {
  workerScope.postMessage(message, transfer);
}

function getVocalMono(current: WorkerState): Float32Array {
  if (!current.vocalMono) {
    current.vocalMono = computeVocalFocus(current.channels, current.sampleRate);
  }
  return current.vocalMono;
}

function getVocalStereo(current: WorkerState): [Float32Array, Float32Array] | undefined {
  if (current.channels.length < 2) return undefined;
  if (!current.vocalStereo) {
    current.vocalStereo = computeVocalFocusStereo(current.channels, current.sampleRate);
  }
  return current.vocalStereo;
}

function clonePyramid(pyramid: WaveformPyramidData): { cloned: WaveformPyramidData; transfer: Transferable[] } {
  const transfer: Transferable[] = [];
  const cloneLevels = (levels: WaveformPyramidData['mono']) =>
    levels.map((level) => {
      const min = level.min.slice();
      const max = level.max.slice();
      const rms = level.rms.slice();
      transfer.push(min.buffer, max.buffer, rms.buffer);
      return { bucketSamples: level.bucketSamples, min, max, rms };
    });

  const mono = cloneLevels(pyramid.mono);
  const stereo: WaveformPyramidData['stereo'] = pyramid.stereo
    ? [cloneLevels(pyramid.stereo[0]), cloneLevels(pyramid.stereo[1])]
    : undefined;

  return {
    cloned: {
      source: pyramid.source,
      sampleRate: pyramid.sampleRate,
      sampleCount: pyramid.sampleCount,
      channelCount: pyramid.channelCount,
      mono,
      ...(stereo ? { stereo } : {}),
    },
    transfer,
  };
}

function sliceChannel(channel: Float32Array, start: number, end: number, stride: number): Float32Array {
  const clampedStart = Math.max(0, Math.min(channel.length, start));
  const clampedEnd = Math.max(clampedStart, Math.min(channel.length, end));
  if (stride <= 1) return channel.slice(clampedStart, clampedEnd);
  const count = Math.ceil((clampedEnd - clampedStart) / stride);
  const out = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    out[i] = channel[clampedStart + i * stride] ?? 0;
  }
  return out;
}

function handleMessage(req: AudioAnalysisRequest): void {
  if (req.type === 'reset') {
    state = undefined;
    return;
  }

  if (req.type === 'init') {
    const mono = mixToMono(req.channels);
    state = {
      generation: req.generation,
      sampleRate: req.sampleRate,
      channels: req.channels,
      mono,
    };
    respond({
      type: 'ready',
      generation: req.generation,
      sampleRate: req.sampleRate,
      sampleCount: mono.length,
      channelCount: req.channels.length,
    });
    return;
  }

  if (!state || state.generation !== req.generation) return;

  try {
    switch (req.type) {
      case 'requestWaveform': {
        if (req.source === 'mix') {
          if (!state.mixPyramid) {
            const monoLevels = buildRmsPyramid(state.mono);
            const stereo =
              state.channels.length >= 2
                ? ([buildRmsPyramid(state.channels[0]!), buildRmsPyramid(state.channels[1]!)] as [
                    typeof monoLevels,
                    typeof monoLevels,
                  ])
                : undefined;
            state.mixPyramid = {
              source: 'mix',
              sampleRate: state.sampleRate,
              sampleCount: state.mono.length,
              channelCount: state.channels.length,
              mono: monoLevels,
              ...(stereo ? { stereo } : {}),
            };
          }
          const { cloned, transfer } = clonePyramid(state.mixPyramid);
          respond({ type: 'waveform', generation: req.generation, pyramid: cloned }, transfer);
        } else {
          if (!state.vocalPyramid) {
            const vocal = getVocalMono(state);
            const vocalStereo = getVocalStereo(state);
            const monoLevels = buildRmsPyramid(vocal);
            const stereo = vocalStereo
              ? ([buildRmsPyramid(vocalStereo[0]), buildRmsPyramid(vocalStereo[1])] as [
                  typeof monoLevels,
                  typeof monoLevels,
                ])
              : undefined;
            state.vocalPyramid = {
              source: 'vocal',
              sampleRate: state.sampleRate,
              sampleCount: vocal.length,
              channelCount: vocalStereo ? 2 : 1,
              mono: monoLevels,
              ...(stereo ? { stereo } : {}),
            };
          }
          const { cloned, transfer } = clonePyramid(state.vocalPyramid);
          respond({ type: 'waveform', generation: req.generation, pyramid: cloned }, transfer);
        }
        break;
      }

      case 'requestPcmSlice': {
        const sourceMono = req.source === 'vocal' ? getVocalMono(state) : state.mono;
        const startSample = Math.max(0, Math.min(sourceMono.length, Math.floor(req.startSample)));
        const endSample = Math.max(startSample, Math.min(sourceMono.length, Math.ceil(req.endSample)));
        const span = Math.max(1, endSample - startSample);
        const stride = Math.max(1, Math.floor(span / Math.max(64, req.maxPoints)));
        const mono = sliceChannel(sourceMono, startSample, endSample, stride);
        const transfer: Transferable[] = [mono.buffer];

        let left: Float32Array | undefined;
        let right: Float32Array | undefined;
        if (req.source === 'mix' && state.channels.length >= 2) {
          left = sliceChannel(state.channels[0]!, startSample, endSample, stride);
          right = sliceChannel(state.channels[1]!, startSample, endSample, stride);
          transfer.push(left.buffer, right.buffer);
        } else if (req.source === 'vocal') {
          const vocalStereo = getVocalStereo(state);
          if (vocalStereo) {
            left = sliceChannel(vocalStereo[0], startSample, endSample, stride);
            right = sliceChannel(vocalStereo[1], startSample, endSample, stride);
            transfer.push(left.buffer, right.buffer);
          }
        }

        respond(
          {
            type: 'pcmSlice',
            generation: req.generation,
            slice: {
              requestId: req.requestId,
              source: req.source,
              startSample,
              sampleRate: state.sampleRate,
              strideSamples: stride,
              mono,
              ...(left && right ? { left, right } : {}),
            },
          },
          transfer,
        );
        break;
      }

      case 'requestSpectrogramOverview': {
        if (!state.overview) {
          state.overview = computeStftSpectrogram(state.mono, state.sampleRate, {
            startSample: 0,
            endSample: state.mono.length,
            fftSize: STFT_FFT_SIZE,
            hopSize: STFT_HOP_SIZE,
            bandCount: STFT_BAND_COUNT,
            minHz: STFT_MIN_HZ,
            maxHz: STFT_MAX_HZ,
            maxColumns: STFT_OVERVIEW_COLUMNS,
          });
        }
        const copy = state.overview.data.slice();
        respond(
          {
            type: 'spectrogramOverview',
            generation: req.generation,
            matrix: { ...state.overview, data: copy },
          },
          [copy.buffer],
        );
        break;
      }

      case 'requestSpectrogramTile': {
        const tileSamples = Math.round(STFT_TILE_DURATION_SEC * state.sampleRate);
        const startSample = req.tileIndex * tileSamples;
        const endSample = Math.min(state.mono.length, startSample + tileSamples);
        const matrix = computeStftSpectrogram(state.mono, state.sampleRate, {
          startSample,
          endSample,
          fftSize: STFT_FFT_SIZE,
          hopSize: STFT_HOP_SIZE,
          bandCount: STFT_BAND_COUNT,
          minHz: STFT_MIN_HZ,
          maxHz: STFT_MAX_HZ,
        });
        respond(
          {
            type: 'spectrogramTile',
            generation: req.generation,
            tileIndex: req.tileIndex,
            matrix,
          },
          [matrix.data.buffer],
        );
        break;
      }

      case 'requestOnsets': {
        if (!state.onsetsUs) {
          state.onsetsUs = computeOnsetsUs(state.mono, state.sampleRate);
        }
        const copy = state.onsetsUs.slice();
        respond({ type: 'onsets', generation: req.generation, onsetsUs: copy }, [copy.buffer]);
        break;
      }

      case 'requestPitch': {
        if (!state.pitch) {
          // 传入原始立体声/单声道，由频域 Mid/Side 软掩蔽与多谐波 Viterbi 提取完整 80-1100Hz 人声 F0
          state.pitch = computePitchContour(state.channels, state.sampleRate);
        }
        const timesUs = state.pitch.timesUs.slice();
        const freqsHz = state.pitch.freqsHz.slice();
        const clarities = state.pitch.clarities.slice();
        respond(
          {
            type: 'pitch',
            generation: req.generation,
            contour: { timesUs, freqsHz, clarities },
          },
          [timesUs.buffer, freqsHz.buffer, clarities.buffer],
        );
        break;
      }
    }
  } catch (error) {
    respond({
      type: 'error',
      generation: req.generation,
      message: error instanceof Error ? error.message : String(error),
    });
  }
}

workerScope.addEventListener('message', (event) => {
  handleMessage(event.data);
});
