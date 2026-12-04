import {
  microsToNumber, PLACEMENT_ANCHORS,
  type LineTarget, type LyricBranchSummary, type OrchestrationPlacement, type PlacementAnchor,
  type ProjectSettings, type StyleColor, type TemplateLibraryId,
} from '../../protocol';
import { isTimed, type EditorLine } from './lyrics';

export type MetadataPositionPreset = 'introCenterTop' | 'center' | 'topLeft' | 'topCenter' | 'bottomRight' | 'custom';
export type MetadataTimeKind = 'intro' | 'fullDuration' | 'custom';
export type MetadataStyleChoice =
  | { kind: 'inherit' }
  | { kind: 'template'; libraryId: TemplateLibraryId; templateId: string; templateRevision: string; name: string }
  | { kind: 'solidColor'; color: StyleColor };

export interface MetadataSegmentDraft {
  id: string;
  text: string;
  style: MetadataStyleChoice;
}

export interface MetadataLineDraft {
  id: string;
  mode: 'plain' | 'segmented';
  text: string;
  segments: MetadataSegmentDraft[];
  lineTemplate: Extract<MetadataStyleChoice, { kind: 'inherit' | 'template' }>;
  fontSizePx: number | null;
}

export interface MetadataBlockDraft {
  id: string;
  enabled: boolean;
  name: string;
  targetBranchId: string | null;
  positionPreset: MetadataPositionPreset;
  placement: OrchestrationPlacement;
  timeKind: MetadataTimeKind;
  startUs: number;
  endUs: number;
  lines: MetadataLineDraft[];
}

export interface MetadataPresetContext {
  settings?: Pick<ProjectSettings, 'name' | 'outputDurationUs' | 'audioDurationUs'> | undefined;
  primaryLines: readonly EditorLine[];
}

export interface MetadataPresetDraft {
  blocks: MetadataBlockDraft[];
  fullDurationSource: 'output' | 'audio' | 'lyrics' | 'fallback';
}

export const METADATA_PLACEMENTS = {
  introCenterTop: { x: .5, y: .35, anchor: 'Center', rotationDegrees: 0, scale: 1 },
  center: { x: .5, y: .5, anchor: 'Center', rotationDegrees: 0, scale: 1 },
  topLeft: { x: .04, y: .04, anchor: 'TopLeft', rotationDegrees: 0, scale: 1 },
  topCenter: { x: .5, y: .04, anchor: 'TopCenter', rotationDegrees: 0, scale: 1 },
  bottomRight: { x: .96, y: .94, anchor: 'BottomRight', rotationDegrees: 0, scale: 1 },
} as const satisfies Record<Exclude<MetadataPositionPreset, 'custom'>, OrchestrationPlacement & { anchor: PlacementAnchor }>;

function presetTimes({ settings, primaryLines }: MetadataPresetContext) {
  let firstStart: number | undefined;
  let lastEnd: number | undefined;
  for (const line of primaryLines) {
    if (!isTimed(line) || line.startUs < 0 || line.endUs <= line.startUs) continue;
    firstStart ??= line.startUs;
    lastEnd = line.endUs;
  }
  const introEnd = firstStart || 8_000_000;
  const output = settings?.outputDurationUs === undefined ? 0 : microsToNumber(settings.outputDurationUs);
  const audio = settings ? microsToNumber(settings.audioDurationUs) : 0;
  if (output > 0) return { introEnd, fullEnd: output, source: 'output' as const };
  if (audio > 0) return { introEnd, fullEnd: audio, source: 'audio' as const };
  if (lastEnd !== undefined) return { introEnd, fullEnd: lastEnd, source: 'lyrics' as const };
  return { introEnd, fullEnd: 90_000_000, source: 'fallback' as const };
}

function plainLine(id: string, text: string, fontSizePx: number | null): MetadataLineDraft {
  return { id, mode: 'plain', text, segments: [], lineTemplate: { kind: 'inherit' }, fontSizePx };
}

function introBlock(title: string, endUs: number): MetadataBlockDraft {
  return {
    id: 'intro', enabled: true, targetBranchId: null, name: '片头信息',
    positionPreset: 'introCenterTop', placement: { ...METADATA_PLACEMENTS.introCenterTop },
    timeKind: 'intro', startUs: 0, endUs,
    lines: [
      plainLine('title', title, 64),
      { ...plainLine('singers', '', 36), mode: 'segmented', segments: [
        { id: 'prefix', text: '演唱：', style: { kind: 'inherit' } },
        { id: 'singer-a', text: '歌手甲', style: { kind: 'solidColor', color: { red: 255, green: 170, blue: 110, alpha: 255 } } },
        { id: 'separator', text: ' ／ ', style: { kind: 'inherit' } },
        { id: 'singer-b', text: '歌手乙', style: { kind: 'solidColor', color: { red: 118, green: 205, blue: 255, alpha: 255 } } },
      ] },
      plainLine('album', '专辑名', 28),
    ],
  };
}

export function createIntroAndWatermarkPreset(context: MetadataPresetContext): MetadataPresetDraft {
  const times = presetTimes(context);
  const title = context.settings?.name.trim() || '歌曲标题';
  return { fullDurationSource: times.source, blocks: [
    introBlock(title, times.introEnd),
    { id: 'watermark', enabled: true, targetBranchId: null, name: '常驻角标',
      positionPreset: 'topLeft', placement: { ...METADATA_PLACEMENTS.topLeft },
      timeKind: 'fullDuration', startUs: 0, endUs: times.fullEnd,
      lines: [plainLine('credit', '歌手甲・歌手乙 / ' + title, 28)] },
  ] };
}

export function createIntroOnlyPreset(context: MetadataPresetContext): MetadataPresetDraft {
  const times = presetTimes(context);
  return { fullDurationSource: times.source, blocks: [introBlock(context.settings?.name.trim() || '歌曲标题', times.introEnd)] };
}

export function createBlankBlockPreset(context: MetadataPresetContext): MetadataPresetDraft {
  const times = presetTimes(context);
  return { fullDurationSource: times.source, blocks: [
    { id: 'blank', enabled: true, targetBranchId: null, name: '',
      positionPreset: 'center', placement: { ...METADATA_PLACEMENTS.center },
      timeKind: 'custom', startUs: 0, endUs: times.introEnd, lines: [plainLine('line', '', null)] },
  ] };
}

export function resolveLineText(line: MetadataLineDraft): string {
  return line.mode === 'plain' ? line.text : line.segments.map(segment => segment.text).join('');
}

/** 纯空格可以是两个歌手之间的分隔词元，重切时须原样保留。 */
export function nonEmptySegments(segments: readonly MetadataSegmentDraft[]): MetadataSegmentDraft[] {
  return segments.filter(segment => segment.text.length > 0);
}

/** 键为当前草稿的字段路径，例如 blocks.0.lines.1.segments.2.text。 */
export function validateMetadataDraft(blocks: readonly MetadataBlockDraft[]): Record<string, string> {
  const errors: Record<string, string> = {};
  if (!blocks.some(block => block.enabled)) errors.blocks = '至少启用一个区块。';
  blocks.forEach((block, i) => {
    if (!block.enabled) return;
    const path = 'blocks.' + i;
    if (!block.name.trim()) errors[path + '.name'] = '请输入区块名称。';
    if (!Number.isSafeInteger(block.startUs) || block.startUs < 0) errors[path + '.startUs'] = '起点必须是非负整数微秒。';
    if (!Number.isSafeInteger(block.endUs) || block.endUs <= block.startUs) errors[path + '.endUs'] = '终点必须是晚于起点的整数微秒。';
    for (const key of ['x', 'y', 'rotationDegrees'] as const) {
      if (!Number.isFinite(block.placement[key])) errors[path + '.placement.' + key] = '请输入有限数值。';
    }
    if (!PLACEMENT_ANCHORS.some(anchor => anchor === block.placement.anchor)) errors[path + '.placement.anchor'] = '请选择有效锚点。';
    if (!Number.isFinite(block.placement.scale) || block.placement.scale <= 0) errors[path + '.placement.scale'] = '缩放必须大于零。';
    if (!block.lines.length) errors[path + '.lines'] = '至少添加一行。';
    block.lines.forEach((line, j) => {
      const row = path + '.lines.' + j;
      if (!resolveLineText(line).trim()) errors[row + (line.mode === 'plain' ? '.text' : '.segments')] = '请输入行正文。';
      if (line.fontSizePx !== null && (!Number.isFinite(line.fontSizePx) || line.fontSizePx <= 0)) errors[row + '.fontSizePx'] = '字号必须大于零。';
      if (line.mode === 'segmented') line.segments.forEach((segment, k) => {
        if (!segment.text.length) errors[row + '.segments.' + k + '.text'] = '请填写或删除空片段。';
      });
    });
  });
  return errors;
}

/** 时间区间只能筛出候选，源行没有持久化的“全片时长”标记。 */
export function findFullDurationCustomLines(
  branches: readonly LyricBranchSummary[],
  linesByBranch: Readonly<Record<string, readonly EditorLine[]>>,
  outputDurationUs: number | undefined,
): LineTarget[] {
  if (outputDurationUs === undefined || !Number.isSafeInteger(outputDurationUs) || outputDurationUs <= 0) return [];
  const minSpanUs = Math.min(outputDurationUs * 0.5, 30_000_000);
  return branches.filter(branch => branch.role === 'custom' && branch.timingMode === 'independent')
    .flatMap(branch => (linesByBranch[branch.id] ?? [])
      .filter(line => isTimed(line) && line.startUs === 0 && line.endUs >= minSpanUs && line.endUs !== outputDurationUs)
      .map(line => ({ branchId: branch.id, lineId: line.id })));
}
