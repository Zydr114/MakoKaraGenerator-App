import { describe, expect, it } from 'vitest';
import { micros, type LyricBranchSummary } from '../../src/protocol';
import type { EditorLine } from '../../src/editor/model/lyrics';
import {
  createBlankBlockPreset, createIntroAndWatermarkPreset, createIntroOnlyPreset, findFullDurationCustomLines,
  METADATA_PLACEMENTS, nonEmptySegments, resolveLineText, validateMetadataDraft, type MetadataPresetContext,
} from '../../src/editor/model/metadata-creator';

function line(id: string, startUs?: number, endUs?: number): EditorLine {
  return { id, branchId: 'primary', text: id, tokens: [], ruby: [],
    ...(startUs !== undefined && { startUs }), ...(endUs !== undefined && { endUs }) };
}

const context: MetadataPresetContext = {
  settings: { name: '夜空', outputDurationUs: micros(120_000_000), audioDurationUs: micros(90_000_000) },
  primaryLines: [line('未打轴'), line('首句', 6_000_000, 10_000_000), line('末句', 30_000_000, 40_000_000)],
};

describe('静态元数据草稿', () => {
  it('从首句起点推导片头，角标优先取成片时长，并分别设置字号、锚点和未唱色', () => {
    const draft = createIntroAndWatermarkPreset(context);
    const [intro, corner] = draft.blocks;
    expect(draft.fullDurationSource).toBe('output');
    expect(draft.blocks.map(b => [b.timeKind, b.startUs, b.endUs])).toEqual([['intro', 0, 6_000_000], ['fullDuration', 0, 120_000_000]]);
    expect(intro!.placement).toMatchObject({ x: .5, y: .35, anchor: 'Center' });
    expect(corner!.placement).toMatchObject({ x: .04, y: .04, anchor: 'TopLeft' });
    expect(intro!.lines.map(l => [resolveLineText(l), l.fontSizePx])).toEqual([
      ['夜空', 64], ['演唱：歌手甲 ／ 歌手乙', 36], ['专辑名', 28],
    ]);
    const segments = intro!.lines[1]!.segments;
    expect(segments.map(s => s.style.kind)).toEqual(['inherit', 'solidColor', 'inherit', 'solidColor']);
    expect(segments[1]!.style).not.toEqual(segments[3]!.style);
    expect(createIntroOnlyPreset(context).blocks).toEqual([intro]);
    expect(validateMetadataDraft(draft.blocks)).toEqual({});
  });

  it('成片未设置时依次使用正的音频时长、最后一条定时主行终点、90 秒回退', () => {
    const primaryLines = [...context.primaryLines, line('未定时尾行')];
    const audio = createIntroAndWatermarkPreset({ primaryLines, settings: { name: '', audioDurationUs: micros(50_000_000) } });
    expect([audio.fullDurationSource, audio.blocks[1]!.endUs]).toEqual(['audio', 50_000_000]);
    const lyrics = createIntroAndWatermarkPreset({ primaryLines, settings: { name: '', audioDurationUs: micros(0) } });
    expect([lyrics.fullDurationSource, lyrics.blocks[1]!.endUs]).toEqual(['lyrics', 40_000_000]);
    const fallback = createIntroAndWatermarkPreset({ primaryLines: [line('只有起点', 1_000_000)] });
    expect(fallback.fullDurationSource).toBe('fallback');
    expect(fallback.blocks.map(b => b.endUs)).toEqual([8_000_000, 90_000_000]);
    const immediate = createIntroOnlyPreset({ primaryLines: [line('零起点', 0, 5_000_000), line('第二句', 12_000_000, 20_000_000)] });
    expect(immediate.blocks[0]!.endUs).toBe(8_000_000);
  });

  it('空白区块只有一行待填写正文，预设位置使用协议坐标和锚点', () => {
    const { blocks } = createBlankBlockPreset(context);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]!.lines.map(resolveLineText)).toEqual(['']);
    expect(validateMetadataDraft(blocks)).toHaveProperty(['blocks.0.lines.0.text']);
    expect(Object.values(METADATA_PLACEMENTS).map(p => [p.anchor, p.x, p.y, p.rotationDegrees, p.scale])).toEqual([
      ['Center', .5, .35, 0, 1], ['Center', .5, .5, 0, 1], ['TopLeft', .04, .04, 0, 1],
      ['TopCenter', .5, .04, 0, 1], ['BottomRight', .96, .94, 0, 1],
    ]);
  });

  it('分色拼接保留空格分隔词元；空片段独立报错，可定位后修正', () => {
    const [block] = createIntroOnlyPreset(context).blocks;
    const row = block!.lines[1]!;
    row.segments[2]!.text = ' ';
    row.segments.push({ id: 'empty', text: '', style: { kind: 'inherit' } });
    expect(resolveLineText(row)).toBe('演唱：歌手甲 歌手乙');
    expect(nonEmptySegments(row.segments).map(s => s.text)).toEqual(['演唱：', '歌手甲', ' ', '歌手乙']);
    expect(Object.keys(validateMetadataDraft([block!]))).toEqual(['blocks.0.lines.1.segments.4.text']);
    row.segments = nonEmptySegments(row.segments);
    expect(validateMetadataDraft([block!])).toEqual({});
    row.segments = [];
    expect(Object.keys(validateMetadataDraft([block!]))).toEqual(['blocks.0.lines.1.segments']);
  });

  it('按字段标出非法时间、位置、字号、空块名、空正文和空行列表，仅检查启用区块', () => {
    const blank = createBlankBlockPreset(context).blocks[0]!;
    blank.lines[0]!.fontSizePx = 0;
    blank.startUs = -1;
    blank.endUs = -1;
    blank.placement = { ...blank.placement, x: NaN, y: Infinity, scale: 0 };
    expect(Object.keys(validateMetadataDraft([blank])).sort()).toEqual([
      'endUs', 'lines.0.fontSizePx', 'lines.0.text', 'name', 'placement.scale', 'placement.x', 'placement.y', 'startUs',
    ].map(key => 'blocks.0.' + key));
    const valid = createIntroOnlyPreset(context).blocks[0]!;
    expect(Object.keys(validateMetadataDraft([{ ...valid, lines: [], endUs: .5 }])).sort()).toEqual(['blocks.0.endUs', 'blocks.0.lines']);
    expect(validateMetadataDraft([valid, { ...blank, enabled: false }])).toEqual({});
    expect(Object.keys(validateMetadataDraft([{ ...valid, enabled: false }]))).toEqual(['blocks']);
  });

  it('90 秒角标只在成片时长变化时需要同步，8 秒片头始终排除', () => {
    const branches: LyricBranchSummary[] = [
      { id: 'intro', name: '片头', role: 'custom', timingMode: 'independent', lineCount: 3 },
      { id: 'corner', name: '角标', role: 'custom', timingMode: 'independent', lineCount: 3 },
      { id: 'trans', name: '翻译', role: 'translation', timingMode: 'independent', lineCount: 1 },
      { id: 'follow', name: '关联', role: 'custom', timingMode: 'followPrimary', lineCount: 1 },
    ];
    const previous = line('角标', 0, 90_000_000);
    const linesByBranch = { intro: ['标题', '歌手', '专辑'].map(id => line(id, 0, 8_000_000)),
      corner: [previous, line('晚起点', 1, 90_000_000), line('无时间')],
      trans: [previous], follow: [previous] };
    const watermark = [{ branchId: 'corner', lineId: '角标' }];
    expect(findFullDurationCustomLines(branches, linesByBranch, 90_000_000)).toEqual([]);
    expect(findFullDurationCustomLines(branches, linesByBranch, 120_000_000)).toEqual(watermark);
    expect(findFullDurationCustomLines(branches, linesByBranch, 60_000_000)).toEqual(watermark);
    expect(findFullDurationCustomLines(branches, linesByBranch, undefined)).toEqual([]);
  });

  it.each([
    [25_000_000, 12_500_000],
    [120_000_000, 30_000_000],
  ])('成片时长 %i 微秒时，包含恰好达到长跨度阈值的行', (duration, threshold) => {
    const branch: LyricBranchSummary = { id: 'info', name: '元数据', role: 'custom', timingMode: 'independent', lineCount: 2 };
    const lines = { info: [line('低于阈值', 0, threshold - 1), line('达到阈值', 0, threshold)] };
    expect(findFullDurationCustomLines([branch], lines, duration)).toEqual([{ branchId: 'info', lineId: '达到阈值' }]);
  });
});
