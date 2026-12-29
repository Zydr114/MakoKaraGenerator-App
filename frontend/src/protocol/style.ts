// 六层静态样式的底层读写（合同 1.8.0 起，规范 §6.11）、模板库共用的规范样式形状（§13）与最终静态样式的来源解释（合同 1.37.0，规范 §17.6）。
// 合同 1.50.0 起样式是两态：未唱（unsung）与已唱（sung，描边、阴影、辉光可跟随未唱），另有擦除边缘（wipe）；
// 模板属性与解析来源使用 49 个属性；工程样式额外支持 5 条颜色表达式路径。

import type { Revision } from './int64';
import type { PerformerDto } from './performers';

/** 49 个模板属性和解析来源的规范顺序（OpenAPI StylePropertyPath）。 */
export const STYLE_PROPERTY_PATHS = [
  'typography.fontFamilyName',
  'typography.fallbackFamilyNames',
  'typography.fontSizePx',
  'typography.fontWeight',
  'typography.isBold',
  'typography.isItalic',
  'typography.letterSpacingPx',
  'ruby.relativeScale',
  'ruby.gapPx',
  'unsung.fill',
  'sung.fill',
  'unsung.strokes',
  'sung.strokes',
  'unsung.shadow',
  'unsung.shadow.color',
  'unsung.shadow.gradient',
  'unsung.shadow.opacity',
  'unsung.shadow.angleDegrees',
  'unsung.shadow.distancePx',
  'unsung.shadow.blurRadiusPx',
  'unsung.shadow.spreadPx',
  'sung.shadow',
  'sung.shadow.color',
  'sung.shadow.gradient',
  'sung.shadow.opacity',
  'sung.shadow.angleDegrees',
  'sung.shadow.distancePx',
  'sung.shadow.blurRadiusPx',
  'sung.shadow.spreadPx',
  'unsung.glow',
  'unsung.glow.color',
  'unsung.glow.opacity',
  'unsung.glow.blurRadiusPx',
  'unsung.glow.spreadPx',
  'sung.glow',
  'sung.glow.color',
  'sung.glow.opacity',
  'sung.glow.blurRadiusPx',
  'sung.glow.spreadPx',
  'wipe.featherRatio',
  'wipe.highlight',
  'wipe.highlight.color',
  'wipe.highlight.widthRatio',
  'wipe.highlight.opacity',
  'wipe.highlight.blend',
  'verticalCenterRatio',
  'horizontalAlignment',
  'opacity',
  'scale',
] as const;
export type StylePropertyPath = (typeof STYLE_PROPERTY_PATHS)[number];

export const STYLE_COLOR_EXPRESSION_PATHS = [
  'unsung.shadow.colorExpression',
  'sung.shadow.colorExpression',
  'unsung.glow.colorExpression',
  'sung.glow.colorExpression',
  'wipe.highlight.colorExpression',
] as const;
export type StyleColorExpressionPath = (typeof STYLE_COLOR_EXPRESSION_PATHS)[number];
export type StyleWirePropertyPath = StylePropertyPath | StyleColorExpressionPath;

export type StyleTarget =
  | { kind: 'project' }
  | { kind: 'branch'; branchId: string }
  | { kind: 'clip'; branchId: string; clipId: string }
  | { kind: 'node'; nodeId: string }
  | { kind: 'line'; branchId: string; lineId: string }
  | { kind: 'token'; branchId: string; lineId: string; tokenId: string };

/** 一项写入或本层覆写，value 的形状由 property 决定。 */
export type StyleChange =
  | { property: StylePropertyPath; value: unknown }
  | { property: StyleColorExpressionPath; value: string | null };

export type StyleCommand =
  | { type: 'styles.patch'; targets: StyleTarget[]; changes: StyleChange[] }
  | { type: 'styles.restore'; targets: StyleTarget[]; properties: StyleWirePropertyPath[] };

export interface StyleCommandResult {
  changedTargetCount: number;
}

/** 0..255 的整数分量。 */
export interface StyleColor {
  red: number;
  green: number;
  blue: number;
  alpha: number;
}

export interface StyleGradientStop {
  /** 0..1。 */
  offset: number;
  color: StyleColor;
}

interface StyleGradientGeometry {
  kind: 'linear' | 'radial';
  angleDegrees: number;
  /** 径向时 0..1；线性时也必须给出（原样保留）。 */
  centerX: number;
  centerY: number;
  /** 径向时必须大于 0。 */
  radiusX: number;
  radiusY: number;
  /** 1.50.0 起没有 progress。 */
  coordinateSpace: 'canvas' | 'line' | 'glyph';
  colorSpace: 'linearRgb' | 'hsv' | 'oklch';
  huePath: 'shorter' | 'longer' | 'increasing' | 'decreasing';
}

export type StaticStyleGradient = StyleGradientGeometry & { stops: StyleGradientStop[]; stopsExpression?: null };

export type StyleGradient =
  | StaticStyleGradient
  | (StyleGradientGeometry & { stops?: []; stopsExpression: string });

export type StaticMaterial =
  | { kind: 'solid'; color: StyleColor }
  | { kind: 'gradient'; gradient: StyleGradient }
  | { kind: 'expression'; expression: string };
/** 工程注册的固定包材质及完整参数对象文本。 */
export interface PackageMaterial {
  kind: 'package';
  packageId: string;
  revision: string;
  exportId: string;
  parametersJson: string;
}
export type StyleMaterial = StaticMaterial | PackageMaterial;

export interface StyleTypography {
  /** null 表示后端默认字体。 */
  fontFamilyName: string | null;
  fallbackFamilyNames: string[];
  fontSizePx: number;
  /** 100..900。 */
  fontWeight: number;
  isBold: boolean;
  isItalic: boolean;
  letterSpacingPx: number;
}

/** 一层描边；1.50.0 起没有 position。 */
export interface StyleStroke<M = StyleMaterial> {
  material: M;
  widthPx: number;
  join: 'miter' | 'round' | 'bevel';
}

/** 一侧最多 4 层描边，第 0 层是最内层；任一层都可引用工程内的固定包材质。 */
export const MAX_STROKE_LAYERS = 4;

export interface StyleShadow {
  color: StyleColor;
  colorExpression?: string | null;
  /** 可选渐变；非空时替代纯色着色。 */
  gradient: StyleGradient | null;
  /** 0..1。 */
  opacity: number;
  angleDegrees: number;
  distancePx: number;
  /** 有限非负值，逻辑像素；为 0 时绘制硬边阴影。 */
  blurRadiusPx: number;
  /** 有限非负值，逻辑像素；整体轮廓向外扩张距离。 */
  spreadPx: number;
}

export interface StyleGlow {
  color: StyleColor;
  colorExpression?: string | null;
  /** 有限值，0..1。 */
  opacity: number;
  /** 有限非负值，逻辑像素。 */
  blurRadiusPx: number;
  /** 有限非负值，逻辑像素。 */
  spreadPx: number;
}

/** 已唱一侧可跟随未唱：follow 不带 value；set 必须带 value。 */
export type StyleFollow<T> = { kind: 'follow' } | { kind: 'set'; value: T };

/** 未唱一侧的外观。shadow／glow 为 null 表示明确关闭；strokes 为空数组表示不描边。 */
export interface StyleAppearance<M = StyleMaterial> {
  fill: M;
  strokes: StyleStroke<M>[];
  shadow: StyleShadow | null;
  glow: StyleGlow | null;
}

/** 已唱一侧的外观：填充必填，描边、阴影、辉光可跟随未唱。set 的 null 表示已唱一侧关闭。 */
export interface StyleSungAppearance<M = StyleMaterial> {
  fill: M;
  strokes: StyleFollow<StyleStroke<M>[]>;
  shadow: StyleFollow<StyleShadow | null>;
  glow: StyleFollow<StyleGlow | null>;
}

export type StyleWipeHighlightBlend = 'normal' | 'screen' | 'add';

/** 擦除前沿的高亮带：作用于填充与描边。 */
export interface StyleWipeHighlight {
  color: StyleColor;
  colorExpression?: string | null;
  /** 按字号的比例，大于 0、至多 2。 */
  widthRatio: number;
  /** 0..1。 */
  opacity: number;
  blend: StyleWipeHighlightBlend;
}

/** 擦除边缘：featherRatio 按字号的比例 0..2，0 是硬边；highlight 为 null 表示没有高亮带。 */
export interface StyleWipe {
  featherRatio: number;
  highlight: StyleWipeHighlight | null;
}

export type HorizontalAlignment = 'left' | 'center' | 'right';

/** 完整规范样式（两态）。 */
export interface CanonicalStyle<M = StyleMaterial> {
  typography: StyleTypography;
  /** null 使用歌词中该注音的原始值。 */
  ruby: { relativeScale: number | null; gapPx: number | null };
  unsung: StyleAppearance<M>;
  sung: StyleSungAppearance<M>;
  wipe: StyleWipe;
  /** 0..1。 */
  verticalCenterRatio: number;
  horizontalAlignment: HorizontalAlignment;
  /** 0..1。 */
  opacity: number;
  /** 大于 0。 */
  scale: number;
}

/** GET .../style：按目标静态继承，模板分配见 resolved-style。 */
export interface ProjectColorsResponse {
  projectSessionId: string;
  projectRevision: Revision;
  colors: { color: StyleColor; source: string }[];
}

export interface ProjectStyleResponse {
  projectSessionId: string;
  projectRevision: Revision;
  target: StyleTarget;
  baseline: CanonicalStyle;
  /** 本层真实覆盖；缺少的属性表示继承。 */
  local: StyleChange[];
  staticHierarchy: CanonicalStyle;
  /** 只说明工程里有分配（含停用的、不作用于此目标的），不证明这个目标被覆盖。 */
  hasPresetApplications: boolean;
  resolution: 'staticHierarchy';
  protocolVersion: string;
}

/** 最终静态样式所在的上下文：nodePath 从根到 Runtime 的文字叶（最后一个是 textNodeId）。 */
export interface ResolvedLineStyleContext {
  branchId: string;
  lineId: string;
  tokenId: string | null;
  clipId: string | null;
  containerId: string;
  nodeId: string;
  textNodeId: string;
  nodePath: string[];
  contextKind: 'container' | 'scheduledSlot';
}

export type ResolvedStyleContext = ResolvedLineStyleContext | ({
  lineId: null;
  tokenId: null;
  textNodeId: null;
  nodePath: string[];
} & (
  | { contextKind: 'project'; branchId: null; nodeId: null; clipId: null; containerId: null }
  | { contextKind: 'branch'; branchId: string; nodeId: null; clipId: null; containerId: null }
  | { contextKind: 'clip'; branchId: string; nodeId: string; clipId: string; containerId: string }
  | { contextKind: 'node'; branchId: string | null; nodeId: string; clipId: null; containerId: null }
));

/** 行查询的 clipId 和 nodeId 只核对归属。 */
export type ResolvedStyleQuery =
  | { targetKind: 'project' }
  | { targetKind: 'branch'; branchId: string }
  | { targetKind: 'clip'; branchId: string; clipId: string }
  | { targetKind: 'node'; nodeId: string }
  | ResolvedLineStyleQuery;

export interface ResolvedLineStyleQuery {
  branchId: string;
  lineId: string;
  tokenId?: string;
  clipId?: string;
  nodeId?: string;
}

/**
 * 工程、来源、节点、片段、行、文字各层覆盖与模板分配叠加后的静态样式，以及 49 个属性路径各自最后来自哪里（按路径表顺序）。
 * sourcePath 是工程里的持久路径，例如 styleOverride、lyrics.branches.<b>.lines.<l>.styleOverride、presetApplications.<id>.snapshot.style。
 * 不运行动画、脚本与字体测量，finalPixelAppearance 恒为 false。
 */
export interface ProjectResolvedStyleResponse {
  projectSessionId: string;
  projectRevision: Revision;
  context: ResolvedStyleContext;
  /** 按来源层级合并，保留编辑与另存模板所需的全部表达式。 */
  definition: CanonicalStyle;
  evaluationDiagnostics: { propertyPath: string; code: string; message: string }[];
  /** 已按有效演唱者求值。 */
  style: CanonicalStyle;
  hasExpressions: boolean;
  effectivePerformers: PerformerDto[];
  sources: { property: StylePropertyPath; sourcePath: string }[];
  resolution: 'staticPresetHierarchy';
  finalPixelAppearance: false;
  protocolVersion: '1';
}
