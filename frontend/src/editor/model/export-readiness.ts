// 导出准备检查（W5 设计 §2.3）：由设置、摘要、资源、歌词和导出能力算出每一项检查，以及总帧数与正式验证的默认帧数。
// 纯函数，不依赖 React。歌词时间按后端的导出领域检查重算（G29：后端拒绝时不说是哪句），规则见 ProjectValidator。

import type { ExportCapabilities, ExportFormat, ExportQuality, ExportVideoEncoder, LyricBranchRole, LyricBranchTimingMode, ProjectResource, Revision } from '../../protocol';
import { exportFormat, formatLabel } from './export-format';
import type { EditorLine } from './lyrics';
import { formatBytes, resourceStatusText, resourceUsable } from './media';
import { formatFrameRate } from './settings';
import { US_PER_SECOND, formatTime, type FrameRate } from './time';
import { isContentToken } from './token-semantics';

export type CheckLevel = 'ok' | 'info' | 'warning' | 'block';

export type SettingsGroup = 'project' | 'canvas' | 'background' | 'audio' | 'duration' | 'motionBlur';

/** 修复入口：工程设置弹窗的某一组，或歌词页的某一句（有字的问题时选中第一个有问题的字）。 */
export type CheckFix =
  | { kind: 'settings'; group: SettingsGroup }
  | { kind: 'lyrics'; branchId: string; lineId: string; tokenId?: string }
  | { kind: 'estimates'; revision: Revision };

export interface ReadinessCheck {
  id: string;
  level: CheckLevel;
  title: string;
  text: string;
  fix?: CheckFix;
}

export const QUALITY_OPTIONS: { value: ExportQuality; label: string }[] = [
  { value: 'draft', label: '草稿' },
  { value: 'standard', label: '标准' },
  { value: 'high', label: '高' },
];

export const VIDEO_ENCODER_OPTIONS: { value: ExportVideoEncoder; label: string }[] = [
  { value: 'auto', label: '自动（优先硬件）' },
  { value: 'nvenc', label: 'NVIDIA NVENC' },
  { value: 'vaapi', label: 'AMD/Intel VAAPI' },
  { value: 'amf', label: 'AMD AMF' },
  { value: 'qsv', label: 'Intel QSV' },
  { value: 'software', label: '软件编码' },
];

export function qualityLabel(quality: string): string {
  return QUALITY_OPTIONS.find((o) => o.value === quality)?.label ?? quality;
}

/** 总帧数，规则与后端相同：max(1, round(时长 × 帧率))，远离零取整。 */
export function totalFrames(outputDurationUs: number, rate: FrameRate): number {
  const exact = (outputDurationUs * rate.numerator) / (rate.denominator * US_PER_SECOND);
  return Math.max(1, Math.sign(exact) * Math.round(Math.abs(exact)));
}

/** 正式验证默认检查的帧数：min(总帧数, 每种输出的上限)。 */
export function defaultValidationFrames(total: number, maxFramesPerOutput: number): number {
  return Math.max(1, Math.min(total, maxFramesPerOutput));
}

// ── 歌词时间 ──

export interface TimingBranch {
  id: string;
  name: string;
  role: LyricBranchRole;
  timingMode: LyricBranchTimingMode;
  /** 编排里给来源指定的动画策略（Karaoke／Static／FollowPrimary）；没指定时按角色：主歌词逐字，其他静态。 */
  animationPolicy?: string | null | undefined;
}

/** 定位凭稳定 ID，顺序只在目标删除/修复后找下一处时作参考。 */
export interface TimingSpot {
  branchId: string;
  branchIndex: number;
  lineId: string;
  lineNumber: number;
  tokenId?: string;
  tokenNumber?: number;
  text: string;
  reason: 'empty' | 'time';
}

export interface TimingProblem {
  spots: TimingSpot[];
  branchId: string;
  lineId: string;
  /** 1 起的行号（来源里的顺序）。 */
  lineNumber: number;
  text: string;
  missingLineTime: boolean;
  /** 缺时间的字数。 */
  missingTokens: number;
  /** 空字（或空行文本）。 */
  emptyTexts: number;
  /** 第一个有问题的字。 */
  tokenId?: string;
}

/**
 * 按后端导出检查（ProjectValidator，Export 上下文）找出会阻断导出的句子：
 * 行文本为空；行没有时间（跟随主歌词、关联了主歌词行且自己没有时间的除外）；
 * 字文本为空；字没有时间（无时间的纯空白/标点排版元素，以及静态来源里没有时间的字不算）。没有字的行在静态来源里不检查字。
 */
export function timingProblems(branches: readonly TimingBranch[], linesByBranch: Readonly<Record<string, readonly EditorLine[]>>): TimingProblem[] {
  const problems: TimingProblem[] = [];
  for (const [branchIndex, branch] of branches.entries()) {
    const policy = branch.animationPolicy ?? (branch.role === 'primary' ? 'Karaoke' : 'Static');
    const isStatic = policy === 'Static';
    const followPrimary = branch.timingMode === 'followPrimary';
    (linesByBranch[branch.id] ?? []).forEach((line, index) => {
      const lineTimed = line.startUs !== undefined && line.endUs !== undefined;
      const missingLineTime = !lineTimed && !(followPrimary && line.primaryLineId);
      let emptyTexts = line.text === '' ? 1 : 0;
      let missingTokens = 0;
      const position = { branchId: branch.id, branchIndex, lineId: line.id, lineNumber: index + 1 };
      const spots: TimingSpot[] = [];
      if (!isStatic || line.tokens.length > 0) {
        for (const [tokenIndex, token] of line.tokens.entries()) {
          const empty = token.text === '';
          const timed = token.startUs !== undefined && token.endUs !== undefined;
          const hasAnyTime = token.startUs !== undefined || token.endUs !== undefined;
          const untimedNonContent =
            !empty &&
            !hasAnyTime &&
            (token.status === undefined || token.status === 'missing') &&
            !isContentToken(token);
          const missing = !timed && !untimedNonContent && (!isStatic || hasAnyTime);
          if (empty) emptyTexts++;
          if (missing) missingTokens++;
          if (empty || missing) spots.push({ ...position, tokenId: token.id, tokenNumber: tokenIndex + 1,
            text: token.text, reason: empty ? 'empty' : 'time' });
        }
      }
      if (missingLineTime || missingTokens > 0 || emptyTexts > 0) {
        // 跟打或补字会同时补上行时间。仅剩行问题时才需要单独定位整句。
        if (!spots.length) spots.push({ ...position, text: line.text, reason: line.text === '' ? 'empty' : 'time' });
        const tokenId = spots[0]!.tokenId;
        problems.push({ branchId: branch.id, lineId: line.id, lineNumber: index + 1, text: line.text, missingLineTime,
          missingTokens, emptyTexts, spots, ...(tokenId ? { tokenId } : {}) });
      }
    });
  }
  return problems;
}

export function timingProblemText(problems: readonly TimingProblem[], branchName: (id: string) => string): string {
  const first = problems[0]!;
  const lines = problems.length;
  const tokens = problems.reduce((n, p) => n + p.missingTokens, 0);
  const untimedLines = problems.filter((p) => p.missingLineTime).length;
  const empty = problems.reduce((n, p) => n + p.emptyTexts, 0);
  const parts = [
    untimedLines > 0 ? `${untimedLines} 句没有时间` : undefined,
    tokens > 0 ? `${tokens} 个字没有时间` : undefined,
    empty > 0 ? `${empty} 处文本为空` : undefined,
  ].filter(Boolean);
  const at = first.spots[0]!;
  const word = at.tokenId ? at.text ? `「${at.text}」` : `第 ${at.tokenNumber} 个空字` : '';
  const where = `先修「${branchName(first.branchId)}」第 ${first.lineNumber} 句${word}`;
  return `${lines} 句待修，${parts.join('，')}。${where}。`;
}

export type TimingLocation = Pick<TimingSpot, 'branchId' | 'lineId' | 'tokenId'>;
export function sameTimingSpot(spot: TimingLocation, cursor: TimingLocation): boolean {
  return spot.branchId === cursor.branchId && spot.lineId === cursor.lineId && spot.tokenId === cursor.tokenId;
}

/** 不以旧数组下标推进。当前问题已消失时，使用最新行序，删除目标则从原位置继续，末尾回绕。 */
export function nextTimingSpot(spots: readonly TimingSpot[], cursor: TimingSpot, branches: readonly TimingBranch[],
  lines: Readonly<Record<string, readonly EditorLine[]>>): TimingSpot | undefined {
  if (!spots.length) return;
  const current = spots.findIndex(s => sameTimingSpot(s, cursor));
  if (current !== -1) return spots[(current + 1) % spots.length];
  const branchIndex = branches.findIndex(b => b.id === cursor.branchId);
  const branch = lines[cursor.branchId] ?? [];
  const lineIndex = branch.findIndex(l => l.id === cursor.lineId);
  const tokenIndex = branch[lineIndex]?.tokens.findIndex(t => t.id === cursor.tokenId) ?? -1;
  return spots.find(s => {
    if (branchIndex === -1) return s.branchIndex >= cursor.branchIndex;
    if (s.branchIndex !== branchIndex) return s.branchIndex > branchIndex;
    if (lineIndex === -1) return s.lineNumber >= cursor.lineNumber;
    if (s.lineNumber !== lineIndex + 1) return s.lineNumber > lineIndex + 1;
    if (s.tokenNumber === undefined) return true;
    return s.tokenNumber >= (tokenIndex === -1 ? cursor.tokenNumber ?? 1 : tokenIndex + 1);
  }) ?? spots[0];
}

// ── 准备检查 ──

export interface ReadinessInput {
  /** 还没读到时为 undefined；读取失败时为 null。 */
  capabilities: ExportCapabilities | null | undefined;
  capabilitiesError?: string;
  format: ExportFormat;
  includeAudio: boolean;
  canvasWidth: number;
  canvasHeight: number;
  frameRate: FrameRate;
  outputDurationUs?: number;
  hasAudio: boolean;
  /** 资源清单还没读到时为 null。 */
  resources: readonly ProjectResource[] | null;
  audioResource?: ProjectResource;
  /** 有背景媒体时才有。 */
  backgroundResource?: ProjectResource;
  hasBackgroundMedia: boolean;
  timing: readonly TimingProblem[];
  timingStatus?: 'ready' | 'checking' | 'fallback' | 'stale';
  branchName: (id: string) => string;
  /** 正式验证：没做过、当前修订通过、当前修订未通过、验证的是旧修订。 */
  validation: 'none' | 'running' | 'passed' | 'failed' | 'stale';
}

const ok = (id: string, title: string, text: string): ReadinessCheck => ({ id, level: 'ok', title, text });

export function readinessChecks(input: ReadinessInput): ReadinessCheck[] {
  const checks: ReadinessCheck[] = [];
  const caps = input.capabilities;
  const profile = exportFormat(input.format, caps);

  // 导出可用、格式可用
  if (caps === undefined) checks.push({ id: 'capabilities', level: 'info', title: '导出能力', text: '正在读取后端的导出能力……' });
  else if (caps === null) checks.push({ id: 'capabilities', level: 'block', title: '导出能力', text: input.capabilitiesError ?? '读取导出能力失败。' });
  else if (!caps.enabled) checks.push({ id: 'capabilities', level: 'block', title: '导出能力', text: caps.disabledReason?.message ?? '后端的导出不可用。' });
  else if (!profile.enabled) checks.push({ id: 'capabilities', level: 'block', title: '格式', text: `这台后端不支持${formatLabel(input.format)}。` });
  else checks.push(ok('capabilities', '导出能力', `可以导出${formatLabel(input.format)}。`));

  // 输出时长
  const duration = input.outputDurationUs;
  if (duration === undefined || duration <= 0) {
    checks.push({ id: 'duration', level: 'block', title: '输出时长', text: '输出时长还没有确定。', fix: { kind: 'settings', group: 'duration' } });
  } else {
    checks.push(ok('duration', '输出时长', `${formatTime(duration)}，共 ${totalFrames(duration, input.frameRate)} 帧。`));
  }

  // 歌词时间
  if (input.timingStatus === 'checking') {
    checks.push({ id: 'timing', level: 'info', title: '歌词时间', text: '正在核对最新歌词与各轨显示方式…' });
  } else if (input.timingStatus === 'stale') {
    checks.push({ id: 'timing', level: 'block', title: '歌词时间', text: '未能同步到最新修订，请重新核对歌词。' });
  } else if (input.timing.length > 0) {
    const first = input.timing[0]!;
    checks.push({ id: 'timing', level: 'block', title: '歌词时间', text: timingProblemText(input.timing, input.branchName), fix: { kind: 'lyrics', branchId: first.branchId, lineId: first.lineId, ...(first.tokenId ? { tokenId: first.tokenId } : {}) } });
  } else if (input.timingStatus !== 'fallback') {
    checks.push(ok('timing', '歌词时间', '已按各轨的显示方式核对歌词时间与正文。'));
  }

  if (input.timingStatus === 'fallback') {
    checks.push({ id: 'timing-policy', level: 'warning', title: '轨道显示方式', text: '未读到当前编排，暂按主歌词逐字、其他轨静态检查。可重新核对歌词。' });
  }

  // 画布
  const { canvasWidth: w, canvasHeight: h } = input;
  if (w < profile.minWidth || h < profile.minHeight) {
    checks.push({ id: 'canvas', level: 'block', title: '画布', text: `${profile.label} 至少需要 ${profile.minWidth} × ${profile.minHeight}，现在是 ${w} × ${h}。`, fix: { kind: 'settings', group: 'canvas' } });
  } else if (profile.requiresEvenDimensions && (w % 2 !== 0 || h % 2 !== 0)) {
    checks.push({ id: 'canvas', level: 'block', title: '画布', text: `${formatLabel(input.format)} 要求宽高都是偶数，现在是 ${w} × ${h}。`, fix: { kind: 'settings', group: 'canvas' } });
  } else {
    checks.push(ok('canvas', '画布', `${w} × ${h}，${formatFrameRate(input.frameRate)}。`));
  }

  // 部署限制：只检查能力里给了值的项
  if (caps) {
    const limits: string[] = [];
    const frames = duration && duration > 0 ? totalFrames(duration, input.frameRate) : undefined;
    if (caps.maxFrames != null && frames !== undefined && frames > caps.maxFrames) limits.push(`帧数最多 ${caps.maxFrames}（现在 ${frames}）`);
    if (caps.maxDurationUs != null && duration !== undefined && duration > Number(caps.maxDurationUs)) limits.push(`时长最多 ${formatTime(Number(caps.maxDurationUs))}`);
    const durationExceeded = limits.length > 0;
    const fps = input.frameRate.numerator / input.frameRate.denominator;
    if (caps.maxFrameRate != null && fps > caps.maxFrameRate) limits.push(`帧率最多 ${caps.maxFrameRate} fps`);
    if (caps.maxCanvasWidth != null && w > caps.maxCanvasWidth) limits.push(`宽度最多 ${caps.maxCanvasWidth}`);
    if (caps.maxCanvasHeight != null && h > caps.maxCanvasHeight) limits.push(`高度最多 ${caps.maxCanvasHeight}`);
    if (limits.length > 0) checks.push({ id: 'limits', level: 'block', title: '部署限制', text: `超出这台后端的限制：${limits.join('；')}。`,
      fix: { kind: 'settings', group: durationExceeded ? 'duration' : 'canvas' } });
  }

  // 音轨：没有音频时自动不含音轨
  if (!input.hasAudio) {
    checks.push({ id: 'audio', level: 'info', title: '音轨', text: '工程没有音频，只导出画面。', fix: { kind: 'settings', group: 'audio' } });
  } else if (!profile.supportsAudio) {
    checks.push({ id: 'audio', level: 'info', title: '音轨', text: '当前后端对该格式仅支持纯画面导出。' });
  } else if (input.includeAudio) {
    const audio = input.audioResource;
    if (audio && (!resourceUsable(audio) || audio.preparationStatus === 'unavailable')) {
      checks.push({ id: 'audio', level: 'block', title: '音轨', text: `音频${audio.preparationStatus === 'unavailable' ? '无法准备' : resourceStatusText(audio)}，不能放进成片。可以替换音频，或取消“含音轨”。`, fix: { kind: 'settings', group: 'audio' } });
    } else {
      const size = audio ? formatBytes(audio.sizeBytes) : undefined;
      checks.push(ok('audio', '音轨', `包含音频${size ? `（${size}）` : ''}。音轨较短时尾部补静音，较长时截断至成片结束。`));
    }
  } else {
    checks.push({ id: 'audio', level: 'info', title: '音轨', text: '不含音轨，只导出画面。' });
  }

  // 背景媒体
  if (input.hasBackgroundMedia && !profile.hasAlpha) {
    const bg = input.backgroundResource;
    if (input.resources === null) checks.push({ id: 'background', level: 'info', title: '背景媒体', text: '正在读取资源状态……' });
    else if (!bg || !resourceUsable(bg)) checks.push({ id: 'background', level: 'block', title: '背景媒体', text: `背景媒体${bg ? resourceStatusText(bg) : '找不到'}，不能导出。可以替换或移除。`, fix: { kind: 'settings', group: 'background' } });
    else checks.push(ok('background', '背景媒体', '背景媒体可用。'));
  }

  // 正式验证
  const validation: Record<ReadinessInput['validation'], ReadinessCheck> = {
    none: { id: 'validation', level: 'info', title: '正式验证', text: '可选试渲染，分别检查普通和透明画面的开头。' },
    running: { id: 'validation', level: 'info', title: '正式验证', text: '正在验证……' },
    passed: ok('validation', '正式验证', '当前修订验证通过。'),
    failed: { id: 'validation', level: 'warning', title: '正式验证', text: '当前修订验证没有通过，导出可能失败。可以先看下面的问题。' },
    stale: { id: 'validation', level: 'info', title: '正式验证', text: '上次验证之后又有修改，可以重新验证。' },
  };
  checks.push(validation[input.validation]);
  return checks;
}

export function blocked(checks: readonly ReadinessCheck[]): boolean {
  return checks.some((c) => c.level === 'block');
}
