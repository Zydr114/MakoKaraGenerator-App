import {
  microsToNumber, PLACEMENT_ANCHORS,
  type LineTarget, type LyricBranchSummary, type OrchestrationPlacement, type PlacementAnchor,
  type ProjectSettings, type TemplateLibraryId,
} from '../../protocol';
import { isTimed, type EditorLine } from './lyrics';
import { parseSegments, SEPARATOR } from './token-segments';

export type MetadataPositionPreset = 'introCenterTop' | 'center' | 'topLeft' | 'topCenter' | 'bottomRight' | 'custom';
export type MetadataTimeKind = 'intro' | 'fullDuration' | 'custom';
export interface MetadataTemplate {
  scope: 'branch' | 'line';
  libraryId: TemplateLibraryId;
  templateId: string;
  libraryRevision: string;
  name: string;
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
  text: string;
  template: MetadataTemplate | null;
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

function introBlock(title: string, endUs: number): MetadataBlockDraft {
  return {
    id: 'intro', enabled: true, targetBranchId: null, name: '片头信息',
    positionPreset: 'introCenterTop', placement: { ...METADATA_PLACEMENTS.introCenterTop },
    timeKind: 'intro', startUs: 0, endUs,
    text: [title, '演唱：|歌手甲| ／ |歌手乙', '专辑名'].join('\n'), template: null,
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
      text: '歌手甲・歌手乙 / ' + title, template: null },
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
      timeKind: 'custom', startUs: 0, endUs: times.introEnd, text: '', template: null },
  ] };
}

export interface ParsedMetadataLine {
  text: string;
  segments: string[];
  error?: string;
}

export function parseMetadataLines(input: string): ParsedMetadataLine[] {
  const lines: ParsedMetadataLine[] = [];
  input.split(/\r\n|[\r\n]/).forEach((raw, i) => {
    if (!raw.trim()) return;
    if (!raw.includes(SEPARATOR)) {
      lines.push({ text: raw, segments: [] });
      return;
    }
    const text = raw.replaceAll(SEPARATOR, '');
    const split = parseSegments(raw, text);
    if (!text.trim() || !split.ok) {
      const reason = split.ok ? '去掉切分符后正文为空' : split.error;
      lines.push({ text, segments: [], error: `第 ${i + 1} 行：${reason}。` });
    } else {
      lines.push({ text, segments: split.segments });
    }
  });
  return lines;
}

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
    const lines = parseMetadataLines(block.text);
    const textErrors = lines.flatMap(line => line.error ? [line.error] : []);
    if (!lines.length) errors[path + '.text'] = '请至少输入一行正文。';
    else if (textErrors.length) errors[path + '.text'] = textErrors.join(' ');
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
