// 前奏样式、命令、自动生成候选与单句属性。

import type {
  GeometryReference,
  LeadInCandidateReason,
  LeadInCandidateStatus,
  LeadInFields,
  LeadInGenerationCandidate,
  LeadInGenerationSettings,
  LineLocalTransform,
  LyricBranchRole,
  LyricBranchTimingMode,
  OrchestrationLeadIn,
  OrchestrationLeadInCommand,
  OrchestrationProgram,
  ProjectCommand,
  SceneTextAppearance,
  StaticMaterial,
  LeadInAppearanceMode,
  LeadInAnimationMode,
  LeadInDirection,
  LeadInPosition,
  LeadInRetentionMode,
  LeadInShapeKind,
  LeadInSizeMode,
  LeadInStyleSpec,
  LeadInSvgColorMode,
  LeadInVerticalAlign,
} from '../../protocol';
import { isTimed, type EditorLine } from './lyrics';
import { clipByLine, nodeName, type OrchestrationModel } from './orchestration';
import { DEFAULT_SCENE_TEXT_APPEARANCE, toStaticSceneAppearance } from './style-overrides';
import { effectivePolicy, fromSeconds, roundTo, toSeconds, type Option } from './orchestration-properties';
import { ratioDelta } from './scene-geometry';

interface LineLike {
  id: string;
  text?: string;
  startUs?: number;
  endUs?: number;
}

// ── 前奏（§14.2～§14.4） ──

export const LEAD_IN_UNSUPPORTED = '前奏提示只支持独立计时、逐字（卡拉 OK）动画的歌词轨；翻译这类跟随主歌词的歌词轨不能添加前奏倒计时。';

/** 前奏只支持独立计时且实际采用逐字动画的来源。 */
export function leadInEditBlock(branch: { timingMode: LyricBranchTimingMode; role: LyricBranchRole } | undefined, program: OrchestrationProgram): string | undefined {
  if (branch && branch.timingMode !== 'independent') return LEAD_IN_UNSUPPORTED;
  const policy = branch ? effectivePolicy(program.animationPolicy, branch.role === 'primary') : program.animationPolicy;
  return policy && policy !== 'Karaoke' ? LEAD_IN_UNSUPPORTED : undefined;
}

/** 来源的前奏，按目标句的来源顺序；目标句不在来源里的排在最后（保持读模型顺序）。 */
export function leadInsOf(program: OrchestrationProgram | undefined, lines: readonly LineLike[]): OrchestrationLeadIn[] {
  const order = new Map(lines.map((l, i) => [l.id, i]));
  const index = (l: OrchestrationLeadIn) => order.get(l.targetLineId) ?? Infinity;
  return [...(program?.leadIns ?? [])].sort((a, b) => index(a) - index(b));
}

/** 目标句是 lineId 的前奏。 */
export function leadInOfLine(program: OrchestrationProgram | undefined, lineId: string): OrchestrationLeadIn | undefined {
  return program?.leadIns?.find((l) => l.targetLineId === lineId);
}

/** 前奏的时间（微秒）；后端算不出时（目标句没有时间、起唱前不够一个时长）是 undefined。 */
export function leadInSpan(leadIn: OrchestrationLeadIn): { startUs: number; endUs: number } | undefined {
  if (leadIn.startUs === undefined || leadIn.endUs === undefined) return undefined;
  const startUs = Number(leadIn.startUs);
  const endUs = Number(leadIn.endUs);
  return Number.isFinite(startUs) && Number.isFinite(endUs) && startUs < endUs ? { startUs, endUs } : undefined;
}

/** 只定位启用且能在音频区间内看到的倒计时，避开开头闪烁与起唱边界。 */
export function leadInPreviewTime(leadIn: OrchestrationLeadIn, durationUs: number): number | undefined {
  const span = leadIn.enabled && leadInSpan(leadIn);
  if (!span) return;
  const start = Math.max(0, span.startUs);
  const end = Math.min(durationUs, span.endUs);
  if (end > start) return start + Math.floor((end - start) * .75);
}

/** 微秒（字符串或数）显示成“N 秒”。 */
export function secondsText(us: string | number): string {
  return `${toSeconds(String(us))} 秒`;
}

/** “第 N 句”；不在来源里时写 ID。 */
export function lineNumberText(lines: readonly LineLike[], lineId: string): string {
  const i = lines.findIndex((l) => l.id === lineId);
  return i < 0 ? `${lineId}（不在来源里）` : `第 ${i + 1} 句`;
}

/** “第 N 句 · 文字开头”（文字最多 max 个字，多的用省略号）。 */
export function lineLabel(lines: readonly LineLike[], lineId: string, max = 12): string {
  const line = lines.find((l) => l.id === lineId);
  const text = line?.text?.trim() ?? '';
  const short = [...text].length > max ? `${[...text].slice(0, max).join('')}…` : text;
  return short ? `${lineNumberText(lines, lineId)} · ${short}` : lineNumberText(lines, lineId);
}

export const ORIGIN_TEXT: Record<string, string> = { Manual: '手工', Generated: '自动' };
export const originText = (origin: string): string => ORIGIN_TEXT[origin] ?? origin;

/** 前奏命令失败的原因。 */
const LEAD_IN_FAILURE_TEXT: Record<string, string> = {
  SourceMissing: '歌词轨已失效。',
  UnsupportedSource: LEAD_IN_UNSUPPORTED,
  IdentityConflict: '前奏编号重复，请重试。',
  TargetStale: '这个前奏或目标句已经不在了，请重新选择。',
  LeadInTimeConflict: '前奏放不下。请缩短时长，或检查它是否与其他前奏重叠、起唱时目标句是否可见。',
  PresentationInvalid: '结果没有通过画面结构校验，没有修改。',
  PackageSvgBudgetExceeded: 'SVG 内容或复杂度超过后端预算限制。',
  PackageSvgXmlUnsafe: 'SVG 包含不安全的 XML 声明或禁止的标签/属性。',
  PackageSvgImageUnsafe: '静态内联 SVG 不允许引用外部图片资源。',
  PackageSvgSyntaxInvalid: 'SVG XML 语法无效，请检查标签与属性格式。',
};

export function leadInFailureText(failureCode: string): string | undefined {
  return LEAD_IN_FAILURE_TEXT[failureCode];
}

export type LeadInPatch = Partial<Omit<LeadInFields, 'branchId' | 'leadInId'>>;

export interface NewLeadIn {
  targetLineId: string;
  durationUs: string;
  name?: string;
  styleOverride?: LeadInStyleSpec<StaticMaterial> | null;
}

export function createLeadInCommand(branchId: string, leadInId: string, input: NewLeadIn): Extract<OrchestrationLeadInCommand, { type: 'orchestration.createLeadIn' }> {
  return {
    type: 'orchestration.createLeadIn',
    branchId,
    leadInId,
    name: input.name?.trim() || null,
    targetLineId: input.targetLineId,
    durationUs: input.durationUs,
    enabled: true,
    styleOverride: input.styleOverride ?? null,
  };
}

/** 修改前奏时发送完整字段，显式 null 清除覆写。 */
export function updateLeadInCommand(branchId: string, leadIn: OrchestrationLeadIn, patch: LeadInPatch): Extract<OrchestrationLeadInCommand, { type: 'orchestration.updateLeadIn' }> {
  const name = patch.name !== undefined ? patch.name : leadIn.name;
  return {
    type: 'orchestration.updateLeadIn',
    branchId,
    leadInId: leadIn.id,
    name: name?.trim() || null,
    targetLineId: patch.targetLineId ?? leadIn.targetLineId,
    durationUs: patch.durationUs ?? leadIn.durationUs,
    enabled: patch.enabled ?? leadIn.enabled,
    styleOverride: patch.styleOverride !== undefined
      ? patch.styleOverride
      : leadIn.styleOverride ? toStaticLeadInStyle(leadIn.styleOverride) : null,
  };
}

export function setProgramLeadInStyleCommand(branchId: string, style: LeadInStyleSpec<StaticMaterial>): Extract<OrchestrationLeadInCommand, { type: 'orchestration.setProgramLeadInStyle' }> {
  return { type: 'orchestration.setProgramLeadInStyle', branchId, style };
}

export const DEFAULT_LEAD_IN_SECONDS = 4;
export const MAX_LEAD_IN_SVG_BYTES = 64 * 1024;
export const DEFAULT_CUSTOM_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><circle cx="50" cy="50" r="40" fill="currentColor"/></svg>';

export const DEFAULT_LEAD_IN_STYLE: LeadInStyleSpec<StaticMaterial> = {
  placement: { position: 'InlinePrefix', gapMode: 'Auto', gapPx: 10, offsetXPx: 0, offsetYPx: 0 },
  retention: 'StayWithLine',
  shape: {
    kind: 'VolumeBars', count: 4, sizeMode: 'Auto', sizeRatio: 0.72, fixedSizePx: 48,
    spacingRatio: 0.22, heightRatio: 3, columnWidthRatio: 0.24, verticalAlign: 'Center',
    cornerRadiusRatio: 0.38, markTexts: [], svgXml: null, svgColorMode: 'SilhouetteStyle',
  },
  animation: {
    mode: 'BlinkThenStepFill', direction: 'LeftToRight', flashCount: 3, flashDurationRatio: 1, flashMinOpacity: 0,
    flashTransitionRatio: 0.67, featherRatio: 0.06, extinguishTransitionRatio: 0.67, slideAngleDeg: 0, slideDistancePx: 18,
    waitingTimeUs: '0', timeOffsetUs: '0',
  },
  appearance: { mode: 'Auto', custom: null, opacity: 1 },
  effects: { participateInTextEffects: true, syncSingingEmphasis: false },
};

type StaticLeadInStyle = LeadInStyleSpec<StaticMaterial>;
export type LeadInStylePatch = { [K in keyof StaticLeadInStyle]?: Partial<StaticLeadInStyle[K]> };

export function toStaticLeadInStyle(style: LeadInStyleSpec): StaticLeadInStyle {
  return {
    ...style,
    placement: { ...style.placement },
    shape: { ...style.shape, markTexts: [...style.shape.markTexts] },
    animation: { ...style.animation },
    appearance: { ...style.appearance, custom: style.appearance.custom ? toStaticSceneAppearance(style.appearance.custom) : null },
    effects: { ...style.effects },
  };
}

export function leadInStyleOf(program: OrchestrationProgram): StaticLeadInStyle {
  return toStaticLeadInStyle(program.leadInStyle ?? DEFAULT_LEAD_IN_STYLE);
}

export function normalizeLeadInStylePatch(
  style: StaticLeadInStyle,
  patch: LeadInStylePatch,
  customDefault: SceneTextAppearance<StaticMaterial> = DEFAULT_SCENE_TEXT_APPEARANCE,
): StaticLeadInStyle {
  const shape = { ...style.shape, ...patch.shape };
  if (shape.kind === 'Text') {
    const oldTexts = shape.markTexts;
    const useCountdown = patch.shape?.markTexts === undefined
      && oldTexts.every((text, index) => text === String(oldTexts.length - index));
    shape.markTexts = Array.from({ length: shape.count }, (_, index) =>
      (useCountdown ? undefined : oldTexts[index]) ?? String(shape.count - index));
  } else {
    shape.markTexts = [];
  }
  shape.svgXml = shape.kind === 'CustomSvg' ? shape.svgXml ?? DEFAULT_CUSTOM_SVG : null;
  const appearance = { ...style.appearance, ...patch.appearance };
  appearance.custom = appearance.mode === 'Custom' ? appearance.custom ?? toStaticSceneAppearance(customDefault) : null;
  return {
    placement: { ...style.placement, ...patch.placement },
    retention: patch.retention ?? style.retention,
    shape,
    animation: { ...style.animation, ...patch.animation },
    appearance,
    effects: { ...style.effects, ...patch.effects },
  };
}

const aboveDots = normalizeLeadInStylePatch(DEFAULT_LEAD_IN_STYLE, {
  placement: { position: 'AboveStart' },
  retention: 'DismissAtStart',
  shape: { kind: 'Circle' },
  animation: { mode: 'ExtinguishFade', direction: 'RightToLeft' },
});

export const LEAD_IN_STYLE_PRESETS = [
  { id: 'volumeBars', label: '行前音量柱', note: '闪烁后逐柱点亮，起唱后随行保留。', style: DEFAULT_LEAD_IN_STYLE },
  { id: 'volumeBarsWipe', label: '渐进音量柱', note: '闪烁后连续扫色，起唱后随行保留。', style: normalizeLeadInStylePatch(DEFAULT_LEAD_IN_STYLE, {
    animation: { mode: 'BlinkThenWipeFill' },
  }) },
  { id: 'aboveDots', label: '顶置圆点', note: '首字上方避让注音，从右向左逐个淡出。', style: aboveDots },
  { id: 'aboveStars', label: '顶置星标', note: '首字上方三颗星，从右向左逐个滑出。', style: normalizeLeadInStylePatch(aboveDots, {
    shape: { kind: 'Star', count: 3 }, animation: { mode: 'ExtinguishSlide' },
  }) },
  { id: 'inlineCountdownText', label: '倒数数字', note: '在行首依次淡出 3、2、1。', style: normalizeLeadInStylePatch(DEFAULT_LEAD_IN_STYLE, {
    retention: 'DismissAtStart', shape: { kind: 'Text', count: 3 }, animation: { mode: 'ExtinguishFade' },
  }) },
  { id: 'musicNotes', label: '音符', note: '行首四个音符，闪烁后逐个点亮。', style: normalizeLeadInStylePatch(DEFAULT_LEAD_IN_STYLE, {
    shape: { kind: 'MusicNote' },
  }) },
] as const;

interface LeadInOption<T extends string> extends Option<T> {
  description: string;
}

export const LEAD_IN_POSITION_OPTIONS: readonly LeadInOption<LeadInPosition>[] = [
  { value: 'InlinePrefix', label: '行首内联', description: '与歌词排在同一行，随文字布局。' },
  { value: 'AboveStart', label: '首字上方', description: '对齐首字并避让注音。' },
  { value: 'AboveCenter', label: '整行上方居中', description: '以整行居中并避让注音。' },
];
export const LEAD_IN_RETENTION_OPTIONS: readonly LeadInOption<LeadInRetentionMode>[] = [
  { value: 'StayWithLine', label: '随歌词保留', description: '起唱后仍显示，与歌词一同退场。' },
  { value: 'DismissAtStart', label: '起唱时消失', description: '目标句开始演唱时收起。' },
];
export function leadInRetention(program: OrchestrationProgram, leadIn?: OrchestrationLeadIn) {
  const style = leadIn?.styleOverride ?? program.leadInStyle ?? DEFAULT_LEAD_IN_STYLE;
  return LEAD_IN_RETENTION_OPTIONS.find(option => option.value === style.retention);
}
export const LEAD_IN_SIZE_OPTIONS: readonly LeadInOption<LeadInSizeMode>[] = [
  { value: 'Auto', label: '自动', description: '随歌词字号调整。' },
  { value: 'FixedPx', label: '固定像素', description: '以画布像素指定。' },
];
export const LEAD_IN_SHAPE_OPTIONS: readonly LeadInOption<LeadInShapeKind>[] = [
  { value: 'VolumeBars', label: '音量柱', description: '由高到低排列的竖柱。' },
  { value: 'Circle', label: '圆点', description: '等大的实心圆。' },
  { value: 'RoundedRect', label: '圆角矩形', description: '可调整圆角半径。' },
  { value: 'Capsule', label: '胶囊', description: '两端为半圆的单元。' },
  { value: 'Diamond', label: '菱形', description: '尖角朝上下左右。' },
  { value: 'Star', label: '星形', description: '五角星图形。' },
  { value: 'MusicNote', label: '音符', description: '重复排列的音符。' },
  { value: 'Text', label: '自定义文字', description: '为每个单元编辑文字。' },
  { value: 'CustomSvg', label: '自定义 SVG', description: '每个单元使用同一个静态矢量图。' },
];
export const LEAD_IN_VERTICAL_ALIGN_OPTIONS: readonly LeadInOption<LeadInVerticalAlign>[] = [
  { value: 'Top', label: '顶端', description: '各柱顶端对齐。' },
  { value: 'Center', label: '居中', description: '各柱中心对齐。' },
  { value: 'Bottom', label: '底端', description: '各柱底端对齐。' },
];
export const LEAD_IN_SVG_COLOR_OPTIONS: readonly LeadInOption<LeadInSvgColorMode>[] = [
  { value: 'SilhouetteStyle', label: '按前奏样式着色', description: '使用 SVG 轮廓和前奏配色。' },
  { value: 'OriginalColor', label: '保留 SVG 原色', description: '使用文件内的颜色。' },
];
export const LEAD_IN_ANIMATION_OPTIONS: readonly LeadInOption<LeadInAnimationMode>[] = [
  { value: 'BlinkThenStepFill', label: '闪烁后逐个点亮', description: '闪烁结束后依次点亮各单元。' },
  { value: 'BlinkThenWipeFill', label: '闪烁后连续扫色', description: '沿推进方向连续填充颜色。' },
  { value: 'ExtinguishFade', label: '逐个淡出', description: '各单元依次降低透明度。' },
  { value: 'ExtinguishSlide', label: '逐个滑出', description: '各单元依次滑动并淡出。' },
  { value: 'BlinkThenErase', label: '闪烁后连续擦除', description: '沿推进方向逐渐擦除各单元。' },
  { value: 'DiscreteSteps', label: '等分步进', description: '将时长等分，按步切换状态。' },
];
export const LEAD_IN_DIRECTION_OPTIONS: readonly LeadInOption<LeadInDirection>[] = [
  { value: 'LeftToRight', label: '从左向右', description: '从最左侧单元开始。' },
  { value: 'RightToLeft', label: '从右向左', description: '从最右侧单元开始。' },
];
export const LEAD_IN_APPEARANCE_OPTIONS: readonly LeadInOption<LeadInAppearanceMode>[] = [
  { value: 'Auto', label: '继承歌词外观', description: '继承当前行的字体、填充、描边、阴影与辉光。行首内联时共享渐变。' },
  { value: 'Custom', label: '独立外观', description: '分别设置待唱和已过两态。' },
];

export function leadInTextBlock(text: string): string | undefined {
  if (!text.trim()) return '请输入单元文字。';
  if (text.length > 64) return '每个单元最多 64 个 UTF-16 字符。';
  return undefined;
}

/**
 * 本地快速校验静态内联 SVG：拦截空串、超 64 KiB、不安全声明/脚本/外链元素以及明显语法错误；
 * 返回问题说明或 undefined。
 */
export function inlineSvgBlock(svgXml: string | null | undefined): string | undefined {
  const trimmed = svgXml?.trim() ?? '';
  if (!trimmed) return '请输入包含 <svg> 根节点的静态矢量 SVG 代码。';
  if (new TextEncoder().encode(svgXml ?? '').length > MAX_LEAD_IN_SVG_BYTES) return 'SVG 内容超过 64 KiB 限制。';
  const source = trimmed.replace(/^<\?xml\s[^?]*\?>/, '').replace(/<!--[\s\S]*?-->/g, '').trim();
  if (/<!(?:DOCTYPE|ENTITY)\b|<\?/i.test(source)) return '静态内联 SVG 不允许包含 DOCTYPE、实体声明或处理指令。';
  if (/<(?:[\w.-]+:)?(?:script|style|foreignObject|iframe|object|embed|audio|video|animate|animateTransform|animateMotion|animateColor|set|image)\b/i.test(source)) {
    return '静态内联 SVG 仅支持静态矢量图形。';
  }
  const externalReference = (value: string) =>
    !/^#[^\s]+$/.test(value.trim());
  const unsafePaint = (value: string) =>
    /\\|@import/i.test(value) || [...value.matchAll(/\burl\(([^)]*)\)/gi)].some(([, ref]) => externalReference(ref!.trim().replace(/^(['"])(.*)\1$/, '$2')));
  const unsafeReferenceText = '静态内联 SVG 只支持文档内部 #id 引用。';
  if (typeof DOMParser !== 'undefined') {
    const doc = new DOMParser().parseFromString(trimmed, 'image/svg+xml');
    if (doc.getElementsByTagName('parsererror').length > 0) return 'SVG XML 语法无效，请检查标签与引号是否闭合。';
    const root = doc.documentElement;
    if (root.localName !== 'svg') return 'SVG 根节点必须是 <svg>。';
    for (const element of [root, ...root.querySelectorAll('*')]) {
      if (element.namespaceURI !== null && element.namespaceURI !== 'http://www.w3.org/2000/svg') return '请使用标准 SVG 命名空间。';
      if (element !== root && element.localName === 'svg') return '静态内联 SVG 仅支持一个 <svg> 根节点。';
      for (const attribute of element.attributes) {
        if (/^on/i.test(attribute.localName)) return '静态内联 SVG 不允许包含事件处理属性。';
        if ((attribute.localName === 'href' && externalReference(attribute.value)) || unsafePaint(attribute.value)) return unsafeReferenceText;
      }
    }
  } else {
    if (!/^<svg(?:\s|\/?>)/.test(source) || !/(?:\/>|<\/svg>)$/.test(source)) return 'SVG 根节点必须是 <svg>。';
    if (/\bon[a-z]+\s*=/i.test(source)) return '静态内联 SVG 不允许包含事件处理属性。';
    if ([...source.matchAll(/\bhref\s*=\s*(['"])(.*?)\1/gis)].some(([, , ref]) => externalReference(ref!)) || unsafePaint(source)) return unsafeReferenceText;
  }
  return undefined;
}

/** 添加前奏的预填目标句：选中的那一句（还没有前奏时）；否则第一个有时间、还没有前奏的句子。 */
export function defaultLeadInTarget(program: OrchestrationProgram, lines: readonly LineLike[], selected: readonly string[] | undefined): string | undefined {
  const taken = new Set((program.leadIns ?? []).map((l) => l.targetLineId));
  const pick = selected?.length === 1 ? selected[0]! : undefined;
  if (pick && !taken.has(pick) && lines.some((l) => l.id === pick && isTimed(l))) return pick;
  return lines.find((l) => isTimed(l) && !taken.has(l.id))?.id;
}

const INT64_MAX = 9223372036854775807n;

/** 精确显示可编辑的非负时间，保留每一位微秒。 */
export function leadInSecondsInput(us: string): string {
  const time = BigInt(us);
  const whole = time / 1_000_000n;
  const fraction = String(time % 1_000_000n).padStart(6, '0').replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : String(whole);
}

/** 小数秒转换为非负 Int64，四舍五入到微秒。 */
export function leadInInputUs(seconds: string): string | undefined {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(seconds.trim());
  if (!match) return undefined;
  const whole = match[1]!.replace(/^0+/, '');
  if (whole.length > 13) return undefined;
  const decimals = match[2] ?? '';
  const micros = BigInt(whole + decimals.slice(0, 6).padEnd(6, '0')) + (decimals.charAt(6) >= '5' ? 1n : 0n);
  return micros <= INT64_MAX ? String(micros) : undefined;
}

export function leadInSecondsBlock(seconds: string, allowZero = false): string | undefined {
  const micros = leadInInputUs(seconds);
  if (micros === undefined) return '请输入有效的非负秒数。';
  if (micros === '0' && !allowZero) return '时长至少为 1 微秒。';
  return undefined;
}

export function newLeadInBlock(program: OrchestrationProgram, targetLineId: string | undefined, seconds: string): string | undefined {
  if (!targetLineId) return '请选择目标句。';
  if ((program.leadIns ?? []).some((l) => l.targetLineId === targetLineId)) return '这一句已经有前奏。';
  return leadInSecondsBlock(seconds);
}

/** 手工添加时只检查已知的时间边界。起点按 LeadInTiming.Anchor 取首个完整定时字，无字时间时退到行首。
 * 等待不计入活动区间。槽位调度和目标可见性仍以服务端校验为准。 */
export function leadInTimingPreview(program: OrchestrationProgram, line: EditorLine, seconds: string):
  { message: string; suggestedSeconds?: string } | { startUs: number; endUs: number } | undefined {
  const input = leadInInputUs(seconds);
  if (!input || !isTimed(line) || line.startUs < 0 || line.endUs <= line.startUs) return;
  const first = line.tokens.find(t => isTimed(t) && t.startUs >= 0 && t.endUs > t.startUs);
  const anchor = first?.startUs ?? line.startUs;
  if (!Number.isSafeInteger(anchor)) return;
  const { animation, shape } = program.leadInStyle ?? DEFAULT_LEAD_IN_STYLE;
  const wait = BigInt(animation.waitingTimeUs);
  const end = BigInt(anchor) + BigInt(animation.timeOffsetUs);
  let earliest = 0n;
  for (const cue of program.leadIns ?? []) {
    if (!cue.enabled || cue.startUs === undefined || cue.endUs === undefined || BigInt(cue.startUs) >= end) continue;
    if (BigInt(cue.endUs) > earliest) earliest = BigInt(cue.endUs);
  }
  const available = end - earliest;
  const count = BigInt(shape.count);
  if (available < count) return { message: earliest > 0n
    ? '与已有前奏之间没有足够时间，请换一个目标句。'
    : '起唱前没有足够时间，请换一个目标句或调整默认前奏样式的起唱偏移。' };
  const duration = BigInt(input);
  if (duration < wait + count) return {
    message: `时长需至少 ${leadInSecondsInput(String(wait + count))} 秒，才能容纳等待时间和 ${count} 个提示单元。`,
  };
  if (duration > wait + available) {
    const limit = leadInSecondsInput(String(wait + available));
    const boundary = earliest > 0n ? '与上个前奏重叠' : '会早于片头开始';
    return { message: `前奏放不下，${boundary}。当前时长最多 ${limit} 秒。`, suggestedSeconds: limit };
  }
  if (end <= Number.MAX_SAFE_INTEGER) return { startUs: Number(end - duration + wait), endUs: Number(end) };
}

export const GENERATION_DEFAULTS = {
  includeOpening: true,
  includeLongGaps: true,
  gapThresholdUs: '8000000',
  durationUs: fromSeconds(DEFAULT_LEAD_IN_SECONDS),
} as const;

export function initialGenerationSettings(program: OrchestrationProgram): LeadInGenerationSettings {
  const saved = program.leadInGeneration;
  return saved ? { ...saved, excludedLineIds: [...saved.excludedLineIds] } : { ...GENERATION_DEFAULTS, excludedLineIds: [] };
}

export function generationSettingsBlock(settings: LeadInGenerationSettings): string | undefined {
  const time = /^[+]?\d+$/;
  const threshold = settings.gapThresholdUs;
  const duration = settings.durationUs;
  if ((!time.test(threshold) && !/^-0+$/.test(threshold)) || BigInt(threshold) > INT64_MAX) return '间奏阈值必须是有效的非负时间。';
  if (!time.test(duration) || BigInt(duration) <= 0n || BigInt(duration) > INT64_MAX) return '前奏时长必须是有效的正时间。';
  return undefined;
}

export const CANDIDATE_STATUS_TEXT: Record<LeadInCandidateStatus, string> = { New: '新增', Update: '更新', Remove: '移除', Preserved: '保留', Skipped: '跳过' };

export const CANDIDATE_REASON_TEXT: Record<LeadInCandidateReason, string> = {
  None: '',
  MissingLineTime: '这一句没有时间',
  UnknownPrecedingTime: '前面有句子没有时间，判断不了间奏',
  TooShort: '起唱前的时间不够一个提示时长',
  NotEligible: '不是开头，前面的间奏也不够长（或没有勾选这一类）',
  ExistingManual: '已有手工前奏，不会改动',
  Disabled: '已有前奏但停用了，不会改动',
  Excluded: '已排除',
  TimingConflict: '和别的句子或前奏的时间重叠',
};

export const candidateStatusText = (status: string): string => CANDIDATE_STATUS_TEXT[status as LeadInCandidateStatus] ?? status;
export const candidateReasonText = (reason: string): string => CANDIDATE_REASON_TEXT[reason as LeadInCandidateReason] ?? reason;

/** 能勾选应用的候选：新增、更新、移除。 */
export function candidateSelectable(candidate: LeadInGenerationCandidate): boolean {
  return candidate.status === 'New' || candidate.status === 'Update' || candidate.status === 'Remove';
}

/** 默认勾选：新增和更新；移除要用户确认，默认不勾。 */
export function defaultSelection(candidates: readonly LeadInGenerationCandidate[]): string[] {
  return candidates.filter((c) => c.status === 'New' || c.status === 'Update').map((c) => c.targetLineId);
}

const SUMMARY_ORDER: readonly LeadInCandidateStatus[] = ['New', 'Update', 'Remove', 'Preserved', 'Skipped'];

/** 各状态的个数：“新增 1 · 跳过 2”，只写有的；没有候选时写“没有候选”。 */
export function candidateSummary(candidates: readonly LeadInGenerationCandidate[]): string {
  const parts = SUMMARY_ORDER.map((s) => [s, candidates.filter((c) => c.status === s).length] as const)
    .filter(([, n]) => n > 0)
    .map(([s, n]) => `${CANDIDATE_STATUS_TEXT[s]} ${n}`);
  const unknown = candidates.filter((c) => !SUMMARY_ORDER.includes(c.status as LeadInCandidateStatus)).length;
  if (unknown > 0) parts.push(`其他 ${unknown}`);
  return parts.length > 0 ? parts.join(' · ') : '没有候选';
}

/** 应用后的提示：“已应用自动生成：新增 1、更新 1”。 */
export function appliedText(candidates: readonly LeadInGenerationCandidate[], selected: readonly string[]): string {
  const chosen = new Set(selected);
  const parts = (['New', 'Update', 'Remove'] as const)
    .map((s) => [s, candidates.filter((c) => c.status === s && chosen.has(c.targetLineId)).length] as const)
    .filter(([, n]) => n > 0)
    .map(([s, n]) => `${CANDIDATE_STATUS_TEXT[s]} ${n}`);
  return parts.length > 0 ? `已应用自动生成：${parts.join('、')}` : '已保存自动生成的设置';
}

// ── 句子：本句微调与进入动画（§14.7、§14.8） ──

/** 没有微调时的初值：不偏移、不旋转、不缩放。 */
export const NO_TRANSFORM: LineLocalTransform = { offsetXRatio: 0, offsetYRatio: 0, rotationDegrees: 0, scale: 1 };

/** 本句微调：带完整的四项，只换改动的项；原来没有微调时其余取初值。 */
export function lineTransformCommand(branchId: string, lineId: string, current: LineLocalTransform | null, patch: Partial<LineLocalTransform>): OrchestrationCommandOf<'orchestration.setLineLocalTransform'> {
  const base = current ?? NO_TRANSFORM;
  return {
    type: 'orchestration.setLineLocalTransform',
    branchId,
    lineId,
    transform: {
      offsetXRatio: patch.offsetXRatio ?? base.offsetXRatio,
      offsetYRatio: patch.offsetYRatio ?? base.offsetYRatio,
      rotationDegrees: patch.rotationDegrees ?? base.rotationDegrees,
      scale: patch.scale ?? base.scale,
    },
  };
}

type OrchestrationCommandOf<T extends ProjectCommand['type']> = Extract<ProjectCommand, { type: T }>;

/**
 * 在画布上拖动句子（§14.8）：画布位移按句子的编辑参考（所在容器的参考）换成比例，加到原偏移上，保留旋转和缩放。
 * 换算不了时返回 undefined。
 */
export function lineDragTransform(current: LineLocalTransform | null, reference: GeometryReference, dx: number, dy: number): LineLocalTransform | undefined {
  const delta = ratioDelta(reference, dx, dy);
  if (!delta) return undefined;
  const base = current ?? NO_TRANSFORM;
  return { ...base, offsetXRatio: roundTo(base.offsetXRatio + delta.dx, 4), offsetYRatio: roundTo(base.offsetYRatio + delta.dy, 4) };
}

/** 句子显示在哪里：所在片段的目标容器，否则来源的默认容器。 */
export function lineContainerText(model: OrchestrationModel, program: OrchestrationProgram, lineId: string): string {
  const clip = clipByLine(program).get(lineId);
  const id = clip?.containerId ?? program.defaultContainerId;
  const node = model.byId.get(id);
  const name = node ? nodeName(model, node) : `${id}（不存在）`;
  return clip ? `${name}（片段${clip.name ? `“${clip.name}”` : ''}的目标容器）` : `${name}（默认容器）`;
}
