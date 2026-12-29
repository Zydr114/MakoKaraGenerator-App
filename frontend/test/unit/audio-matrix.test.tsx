import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { AudioMatrixGroup, audioMatrixError } from '../../src/editor/export/AudioMatrixGroup';
import {
  AUDIO_PRESETS,
  ORIGINAL_TRACK,
  defaultAudioMatrix,
  expectedSeparationStages,
  isPlainOriginal,
  matchAudioPreset,
  missingModelsForStages,
  mixUsage,
  moveMatrixTrack,
  outputFileName,
  toDb,
  toPercent,
  toggleBatchTracks,
  toggleMatrixTrack,
} from '../../src/editor/export/audio-matrix-model';
import type { ExportState, ExportStore } from '../../src/editor/export/export-store';
import type { AudioExportPlan, AudioModelsResponse, ExportCapabilities } from '../../src/protocol';

const MODELS: AudioModelsResponse = {
  models: [
    {
      model: {
        id: 'uvr-inst-hq3',
        name: 'UVR-MDX-NET Inst HQ 3',
        sha256: 'a'.repeat(64),
        nfft: 6144,
        dimF: 3072,
        dimT: 256,
        compensation: 1.022,
        primaryStem: 'Instrumental',
        stage: 'stage1',
        downloadUrl: 'https://example.com/stage1.onnx',
      },
      available: true,
      sizeBytes: 100,
    },
    {
      model: {
        id: 'uvr-kara2',
        name: 'UVR MDXNET KARA 2',
        sha256: 'b'.repeat(64),
        nfft: 5120,
        dimF: 2048,
        dimT: 256,
        compensation: 1.065,
        primaryStem: 'Instrumental',
        stage: 'stage2',
        downloadUrl: 'https://example.com/stage2.onnx',
      },
      available: false,
      sizeBytes: 0,
    },
  ],
};

describe('audio-matrix-model', () => {
  it('定义 OnVocal+OffVocal 与 ±3 Key 两个预设并支持乱序反查匹配', () => {
    expect(AUDIO_PRESETS.map((p) => p.id)).toEqual(['onOffVocal', 'onOffVocalPitched']);
    expect(AUDIO_PRESETS[0]!.tracks).toEqual([
      { recipe: 'original', semitones: 0 },
      { recipe: 'backing', semitones: 0 },
    ]);
    expect(AUDIO_PRESETS[1]!.tracks).toEqual([
      { recipe: 'original', semitones: -3 },
      { recipe: 'original', semitones: 3 },
      { recipe: 'backing', semitones: -3 },
      { recipe: 'backing', semitones: 3 },
    ]);

    expect(matchAudioPreset([
      { recipe: 'backing', semitones: 0 },
      { recipe: 'original', semitones: 0 },
    ])).toBe('onOffVocal');
    expect(matchAudioPreset([ORIGINAL_TRACK])).toBeUndefined();
  });

  it('仅原调原唱时识别为普通单音轨导出', () => {
    expect(isPlainOriginal([ORIGINAL_TRACK])).toBe(true);
    expect(isPlainOriginal([{ recipe: 'original', semitones: 2 }])).toBe(false);
    expect(isPlainOriginal([ORIGINAL_TRACK, { recipe: 'backing', semitones: 0 }])).toBe(false);
  });

  it('矩阵勾选按规范顺序插入、支持整行/整列批量切换与手动调序', () => {
    let tracks = toggleMatrixTrack([ORIGINAL_TRACK], { recipe: 'backing', semitones: 3 }, true);
    tracks = toggleMatrixTrack(tracks, { recipe: 'backing', semitones: -3 }, true);
    expect(tracks).toEqual([
      { recipe: 'original', semitones: 0 },
      { recipe: 'backing', semitones: -3 },
      { recipe: 'backing', semitones: 3 },
    ]);

    tracks = toggleBatchTracks(tracks, [
      { recipe: 'original', semitones: -3 },
      { recipe: 'original', semitones: 0 },
      { recipe: 'original', semitones: 3 },
    ]);
    expect(tracks).toEqual([
      { recipe: 'original', semitones: -3 },
      { recipe: 'original', semitones: 0 },
      { recipe: 'original', semitones: 3 },
      { recipe: 'backing', semitones: -3 },
      { recipe: 'backing', semitones: 3 },
    ]);

    // 再切一次全选集合则整组取消
    tracks = toggleBatchTracks(tracks, [
      { recipe: 'original', semitones: -3 },
      { recipe: 'original', semitones: 0 },
      { recipe: 'original', semitones: 3 },
    ]);
    expect(tracks).toEqual([
      { recipe: 'backing', semitones: -3 },
      { recipe: 'backing', semitones: 3 },
    ]);

    expect(moveMatrixTrack(tracks, 1, -1)).toEqual([
      { recipe: 'backing', semitones: 3 },
      { recipe: 'backing', semitones: -3 },
    ]);
  });

  it('增益百分比转换安全限制在后端允许的 +6 dB 以内', () => {
    expect(toDb(0)).toBe(-60);
    expect(toDb(200)).toBe(6);
    expect(toPercent(-60)).toBe(0);
    expect(toPercent(0)).toBe(100);
  });

  it('准确识别混音滑块激活条件与各阶段缺失模型', () => {
    expect(mixUsage([ORIGINAL_TRACK])).toEqual({ usesBacking: false, usesGuide: false });
    expect(mixUsage([{ recipe: 'backing', semitones: 0 }])).toEqual({ usesBacking: true, usesGuide: false });
    expect(mixUsage([{ recipe: 'guide', semitones: 0 }])).toEqual({ usesBacking: true, usesGuide: true });

    const matrix = defaultAudioMatrix();
    const stage1Only: AudioExportPlan = {
      tracks: [{ recipe: 'instrumental', semitones: 0 }],
      separationStages: ['stage1'],
      stemShifts: [],
      videoRenderCount: 1,
      audioEncodeCount: 1,
      outputFileCount: 1,
    };
    const twoStages: AudioExportPlan = { ...stage1Only, separationStages: ['stage1', 'stage2'] };
    expect(missingModelsForStages(MODELS, matrix, stage1Only)).toEqual([]);
    expect(missingModelsForStages(MODELS, matrix, twoStages)).toEqual(['stage2']);

    expect(expectedSeparationStages({ ...matrix, tracks: [ORIGINAL_TRACK] })).toEqual([]);
    expect(expectedSeparationStages({ ...matrix, tracks: [{ recipe: 'original', semitones: 3 }] })).toEqual([]);
    expect(expectedSeparationStages({ ...matrix, tracks: [{ recipe: 'instrumental', semitones: 0 }] })).toEqual(['stage1']);
    expect(expectedSeparationStages({ ...matrix, tracks: [{ recipe: 'backing', semitones: 0 }] })).toEqual(['stage1', 'stage2']);
    expect(
      expectedSeparationStages({ ...matrix, tracks: [{ recipe: 'guide', semitones: 0 }], backingGainDb: -6, guideGainDb: -6 }),
    ).toEqual(['stage1']);
  });
});

describe('AudioMatrixGroup', () => {
  const dialog = { open: false, onOpen: vi.fn(), onClose: vi.fn() };
  const baseStore = { loadAudioModels: vi.fn() } as unknown as ExportStore;

  it('根据配置渲染普通导出、单文件多音轨与独立视频摘要', () => {
    const baseState: ExportState = {
      format: 'opaqueMp4',
      includeAudio: true,
      livePreviewEnabled: true,
      capabilities: {
        enabled: true,
        formats: ['opaqueMp4'],
        audioMatrixAvailable: true,
        rubberBandAvailable: true,
      } as unknown as ExportCapabilities,
    };

    const plainHtml = renderToStaticMarkup(
      <AudioMatrixGroup {...dialog} store={baseStore} state={baseState} hasAudio projectName="测试曲目" desktop />,
    );
    expect(plainHtml).toContain('普通单音轨导出');

    const multitrackHtml = renderToStaticMarkup(
      <AudioMatrixGroup
        {...dialog}
        store={baseStore}
        state={{
          ...baseState,
          audioMatrix: {
            ...defaultAudioMatrix(),
            tracks: [...AUDIO_PRESETS[0]!.tracks],
            defaultTrack: { recipe: 'backing', semitones: 0 },
          },
        }}
        hasAudio
        projectName="测试曲目"
        desktop
      />,
    );
    expect(multitrackHtml).toContain('单文件多音轨（共 2 轨 · 默认：留和声伴奏 原调）');

    const filesHtml = renderToStaticMarkup(
      <AudioMatrixGroup
        {...dialog}
        store={baseStore}
        state={{
          ...baseState,
          audioMatrix: {
            ...defaultAudioMatrix(),
            outputMode: 'separateFiles',
            tracks: [...AUDIO_PRESETS[0]!.tracks],
          },
          audioModels: MODELS,
          audioPlan: {
            tracks: [...AUDIO_PRESETS[0]!.tracks],
            separationStages: ['stage1', 'stage2'],
            stemShifts: [],
            videoRenderCount: 1,
            audioEncodeCount: 2,
            outputFileCount: 2,
          },
        }}
        hasAudio
        projectName="测试曲目"
        desktop
      />,
    );
    expect(filesHtml).toContain('将生成 2 个独立视频（渲染完成后选择目录保存）');
    expect(filesHtml).toContain('请在多音轨配置中准备所需的分离模型。');

    expect(audioMatrixError(baseState, true)).toBeUndefined();
  });
});


it('分文件预览采用对应预设的扩展名', () => {
  const track = { recipe: 'guide', semitones: 2 } as const;
  expect(outputFileName(track, 1, 'opaqueMp4Hevc')).toBe('02-guide-+2.mp4');
  expect(outputFileName(track, 1, 'transparentMovAnimation')).toBe('02-guide-+2.mov');
  expect(outputFileName(track, 1, 'opaqueWebmVp9')).toBe('02-guide-+2.webm');
  expect(outputFileName(track, 1, 'transparentWebmVp9')).toBe('02-guide-+2.webm');
});
