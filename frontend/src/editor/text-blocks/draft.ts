import {
  micros, type OrchestrationNode, type ProjectOrchestrationResponse, type SongField, type TextBlockEdit,
  type TextBlockRow, type TextBlockSpan, type TextBlockTiming, type TextBlockTimeMode,
} from '../../protocol';
import { formatTime } from '../model/time';
import { DEFAULT_SHADOW } from '../model/template-groups';
import { TEXT_EDGE_INSET } from './placement';

export const BUILTIN_FIELDS = [
  ['title', '歌名'], ['artist', '演唱'], ['album', '专辑'],
  ['lyricist', '作词'], ['composer', '作曲'], ['arranger', '编曲'],
] as const;

export function draftFields(fields: readonly SongField[]): SongField[] {
  return [
    ...BUILTIN_FIELDS.map(([id, name]) => fields.find(field => field.id === id) ?? { id, name, value: '' }),
    ...fields.filter(field => !BUILTIN_FIELDS.some(([id]) => id === field.id)),
  ];
}

/** 命令全量替换歌曲信息。保留原顺序，仅写入填写过或字幕实际引用的新增内置字段。 */
export function fieldsForSave(source: readonly SongField[], fields: readonly SongField[], blocks: readonly TextBlockEdit[]): SongField[] {
  const pending = new Map(fields.map(field => [field.id, field]));
  const result: SongField[] = [];
  for (const original of source) {
    const next = pending.get(original.id);
    if (!next) continue;
    result.push(next.name === original.name ? next : { ...next, name: next.name.trim() });
    pending.delete(original.id);
  }
  const used = new Set<string>();
  for (const { textBlock } of blocks) for (const row of textBlock.rows) {
    for (const span of row.spans) if (span.fieldId != null) used.add(span.fieldId);
  }
  for (const field of pending.values()) {
    if (field.value || used.has(field.id) || !BUILTIN_FIELDS.some(([id]) => id === field.id)) {
      result.push({ ...field, name: field.name.trim() });
    }
  }
  return result;
}

export function draftBlocks(nodes: readonly OrchestrationNode[]): TextBlockEdit[] {
  return nodes.flatMap(({ id, name, parentId, placement, referenceRect, textBlock }) => textBlock
    ? [{ id, name: name ?? '文本块', parentId: parentId ?? null, placement, referenceRect, textBlock }] : []);
}

export function textSpan(text = ''): TextBlockSpan {
  return { id: crypto.randomUUID(), text, style: [] };
}

export function fieldSpan(fieldId: string): TextBlockSpan {
  return { id: crypto.randomUUID(), fieldId, style: [] };
}

export function createRow(...spans: TextBlockSpan[]): TextBlockRow {
  return { id: crypto.randomUUID(), hideWhenEmpty: spans.some(span => span.fieldId != null),
    spaceAfterPx: 0, style: [], spans: spans.length ? spans : [textSpan()] };
}

export const PLAIN_PRESETS = ['corner', 'intro', 'credits', 'blank'] as const;
export type BlockPreset = typeof PLAIN_PRESETS[number];
export const PLAIN_NAMES: Record<BlockPreset, string> = { corner: '角标', intro: '片头', credits: '片尾署名', blank: '自由文字' };
export const PRESET_NAMES: Record<BlockPreset, string> = { intro: '片头信息', corner: '常驻角标', credits: '片尾署名', blank: '空白文本块' };
const PRESET_TIMING: Record<BlockPreset, TextBlockTimeMode> = { intro: 'BeforeFirstVisible', corner: 'FullDuration', credits: 'AfterLastSung', blank: 'Custom' };

const CORNER_SEPARATOR = ' / ';

/** 直接添加的模板全部使用可编辑文字，不读取或创建共享字段。 */
export function createPlainBlock(preset: BlockPreset, canvasHeight: number, parentId: string | null = null): TextBlockEdit {
  const rows = preset === 'corner' ? [createRow(textSpan(), textSpan(CORNER_SEPARATOR), textSpan())]
    : preset === 'intro' ? BUILTIN_FIELDS.map(([id, name]) =>
      id === 'title' ? createRow() : createRow(textSpan(name + '：'), textSpan()))
    : [createRow()];
  return makeBlock(preset, canvasHeight, PLAIN_NAMES[preset], parentId, rows);
}

/** 仅在新建期间按 ID 识别预填内容，避免把用户手写的同名文字当成模板。 */
export function plainTemplate(preset: BlockPreset, block: TextBlockEdit) {
  const rows = block.textBlock.rows;
  const defaults = new Map<string, string>();
  for (const row of rows) for (const span of row.spans) {
    if (span.text) defaults.set(span.id, span.text);
  }
  return { preset, defaults, titleId: preset === 'intro' ? rows[0]!.spans[0]!.id : undefined };
}
export type PlainTemplate = ReturnType<typeof plainTemplate>;

function hasInput(row: TextBlockRow, template?: PlainTemplate) {
  return row.spans.some(span => span.fieldId != null || (span.text?.trim() && span.text !== template?.defaults.get(span.id)));
}

export function hasCaptionContent(block: TextBlockEdit, template?: PlainTemplate) {
  return block.textBlock.rows.some(row => hasInput(row, template));
}

/** 片头尚未填写的标签只在编辑区显示。角标的分隔符始终按原文保留。 */
export function captionOutput(block: TextBlockEdit, template?: PlainTemplate): TextBlockEdit {
  if (template?.preset !== 'intro') return block;
  const rows = block.textBlock.rows.filter(row =>
    !row.spans.some(span => template.defaults.has(span.id)) || hasInput(row, template));
  return { ...block, textBlock: { ...block.textBlock, rows } };
}

/** 预设只引用字段 ID，改名或改值都不需要重建字幕。 */
export function createBlock(preset: BlockPreset, canvasHeight: number): TextBlockEdit {
  const rows = preset === 'blank' ? [createRow()] : preset === 'corner'
    ? [createRow(fieldSpan('artist'), textSpan(CORNER_SEPARATOR), fieldSpan('title'))]
    : BUILTIN_FIELDS.slice(1).map(([id, name]) => createRow(textSpan(name + '：'), fieldSpan(id)));
  if (preset === 'intro') rows.unshift(createRow(fieldSpan('title')));
  return makeBlock(preset, canvasHeight, PRESET_NAMES[preset], null, rows);
}

function makeBlock(preset: BlockPreset, canvasHeight: number, name: string, parentId: string | null, rows: TextBlockRow[]): TextBlockEdit {
  const px = (at1080: number) => Math.max(1, Math.round(at1080 * canvasHeight / 1080));
  const corner = preset === 'corner';
  if (preset === 'intro') {
    const title = rows[0]!;
    title.spaceAfterPx = px(18);
    title.style = [{ property: 'typography.fontSizePx', value: px(84) }, { property: 'typography.fontWeight', value: 700 }];
  }
  return {
    id: 'node/' + crypto.randomUUID(), name, parentId,
    placement: corner
      ? { x: TEXT_EDGE_INSET, y: TEXT_EDGE_INSET, anchor: 'TopLeft', rotationDegrees: 0, scale: 1 }
      : { x: .5, y: .5, anchor: 'Center', rotationDegrees: 0, scale: 1 },
    referenceRect: corner ? { widthRatio: .5, heightRatio: .14 } : { widthRatio: .8, heightRatio: .7 },
    textBlock: {
      enabled: true,
      timing: { mode: PRESET_TIMING[preset], startUs: micros(0), endUs: micros(5_000_000), startOffsetUs: micros(0), endOffsetUs: micros(0) },
      layout: { direction: 'Vertical', mainAlign: corner ? 'Start' : 'Center', crossAlign: corner ? 'Start' : 'Center', gapPx: px(12), paddingPx: px(4) },
      style: [
        { property: 'typography.fontSizePx', value: px(corner ? 32 : 42) },
        { property: 'unsung.fill', value: { kind: 'solid', color: { red: 255, green: 255, blue: 255, alpha: 255 } } },
        { property: 'unsung.shadow', value: { ...DEFAULT_SHADOW, distancePx: px(2), blurRadiusPx: px(5) } },
      ],
      rows,
    },
  };
}

export function rowContent(row: TextBlockRow, values: ReadonlyMap<string, string>) {
  const hasFields = row.spans.some(span => span.fieldId != null);
  const spans = row.spans.map(span => ({ ...span, text: span.fieldId != null ? values.get(span.fieldId) ?? '' : span.text ?? '' }));
  const visible = spans.some(span => span.text.trim())
    && (!row.hideWhenEmpty || !hasFields || spans.some(span => span.fieldId != null && span.text.trim()));
  return { spans, visible };
}

export function validateDraft(fields: SongField[], blocks: TextBlockEdit[]): string | undefined {
  if (fields.length > 256) return '歌曲信息最多可以有 256 个字段。';
  const names = new Set<string>();
  for (const field of fields) {
    const name = field.name.trim();
    if (!name || name.length > 128) return '字段名称请填写 1 至 128 个字符。';
    if (names.has(name)) return '歌曲信息中的「' + name + '」重名了。';
    if (/[\r\n\0]/.test(name + field.value)) return '「' + name + '」的名称和值只能使用单行文字。';
    if (field.value.length > 4096) return '「' + name + '」的值不能超过 4096 个字符。';
    names.add(name);
  }
  const values = new Map(fields.map(({ id, value }) => [id, value]));
  for (const { name, textBlock: { timing, rows } } of blocks) {
    if (!name.trim() || name.length > 128) return '文本块名称请填写 1 至 128 个字符。';
    if (timing.mode === 'Custom' && BigInt(timing.endUs) <= BigInt(timing.startUs)) return '「' + name + '」的结束时间需晚于开始时间。';
    if (rows.length > 256) return '「' + name + '」最多可以有 256 行。';
    let length = 0;
    for (const [index, row] of rows.entries()) {
      if (row.spans.length > 128) return '「' + name + '」第 ' + (index + 1) + ' 行最多可以有 128 个文字块。';
      for (const { text, fieldId } of row.spans) {
        if (fieldId != null && !values.has(fieldId)) return '「' + name + '」引用的歌曲字段已删除。';
        if (text && /[\r\n\0]/.test(text)) return '「' + name + '」第 ' + (index + 1) + ' 行含无效字符。';
        if (text && text.length > 4096) return '「' + name + '」第 ' + (index + 1) + ' 行的单个文字块不能超过 4096 个字符。';
        length += fieldId != null ? values.get(fieldId)!.length : text?.length ?? 0;
      }
    }
    if (length > 65_536) return '「' + name + '」展开后不能超过 65536 个字符。';
  }
}

export type TimingDefaults = ProjectOrchestrationResponse['textBlockTimingDefaults'] | undefined;

/** 首次可见、起唱、末句时间都取自后端调度。草稿只演示偏移与裁切。 */
export function timingHint(timing: TextBlockTiming, defaults: TimingDefaults): { warning?: string; range?: string } {
  const base = {
    BeforeFirstVisible: defaults?.beforeFirstVisible, BeforeFirstSung: defaults?.beforeFirstSung,
    FullDuration: defaults?.fullDuration, AfterLastSung: defaults?.afterLastSung, Custom: { ...timing, warning: null },
  }[timing.mode];
  if (!base) return {};
  if (base.warning) return { warning: base.warning };
  const duration = defaults && !defaults.fullDuration.warning ? Number(defaults.fullDuration.endUs) : Infinity;
  const start = Math.max(0, Number(base.startUs) + Number(timing.startOffsetUs));
  const end = Math.min(duration, Number(base.endUs) + Number(timing.endOffsetUs));
  return end > start ? { range: formatTime(start) + ' – ' + formatTime(end) }
    : { warning: '没有可用的显示时间。请调整偏移、歌词时间或显示模式。' };
}
