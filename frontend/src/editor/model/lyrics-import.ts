// 添加歌词（整体设计 §5.2）：导入文件与粘贴文本的选项、导入规划的识别结果、导入报告的整理。纯函数，不依赖 React。

import type { EditableLyricLine, LyricBranchRole, LyricsImportIssue, LyricsImportIssueKind, LyricsImportIssueSeverity, LyricsImportPlan, LyricsImportReport, TokenSplitRuleName } from '../../protocol';
import { BRANCH_ROLE_TEXT } from './branches';
import { formatTime } from './time';
import { isContentToken } from './token-semantics';

/** 文件选择器接受的扩展名（与后端 LyricsFormatCatalog.PickerExtensions 一致）。 */
export const LYRICS_FILE_ACCEPT = '.lrc,.elrc,.krl,.kra,.txt,.srt,.vtt,.ass,.ssa,.ttml,.xml,text/*';

/** 空字符串表示自动识别（发送 null）。 */
export const IMPORTER_OPTIONS: readonly { value: string; label: string }[] = [
  { value: '', label: '自动识别' },
  { value: 'lrc.enhanced', label: '增强 LRC（含逐字时间）' },
  { value: 'lrc.enhanced.bracket', label: '增强 LRC（方括号逐字时间）' },
  { value: 'krl', label: 'Kirakara KRL（逐字时间、注音与演唱者）' },
  { value: 'kasuga', label: '春日向注音（Kasuga）' },
  { value: 'nicokara3', label: 'NicoKaraMaker 3（逐字时间与 @Ruby）' },
  { value: 'lrc.plain', label: '普通 LRC（仅行级时间）' },
  { value: 'text.plain', label: '纯文本（未打轴）' },
  { value: 'srt', label: 'SRT 字幕（仅行级时间）' },
  { value: 'vtt', label: 'WebVTT 字幕（可含逐字）' },
  { value: 'ass', label: 'ASS / SSA 卡拉 OK 字幕（可含逐字）' },
  { value: 'ttml', label: 'TTML 逐字歌词（Apple Music / AMLL）' },
  { value: 'ustar', label: 'UltraStar 卡拉 OK（逐字 + 音高）' },
];

/** 空字符串表示自动识别。值是 .NET 编码名，后端不认识时按自动识别处理。 */
export const ENCODING_OPTIONS: readonly { value: string; label: string }[] = [
  { value: '', label: '自动识别' },
  { value: 'utf-8', label: 'UTF-8' },
  { value: 'gb18030', label: 'GB18030（简体中文）' },
  { value: 'big5', label: 'Big5（繁体中文）' },
  { value: 'shift_jis', label: 'Shift_JIS（日文）' },
  { value: 'euc-kr', label: 'EUC-KR（韩文）' },
  { value: 'utf-16', label: 'UTF-16 LE' },
  { value: 'utf-16BE', label: 'UTF-16 BE' },
];

export const NEW_BRANCH_ROLES = ['translation', 'annotation', 'custom'] as const;
export type NewBranchRole = (typeof NEW_BRANCH_ROLES)[number];

/** 新来源的默认名称：文件名去掉扩展名。 */
export function fileStem(fileName: string): string {
  const dot = fileName.lastIndexOf('.');
  return (dot > 0 ? fileName.slice(0, dot) : fileName).trim();
}

/** 粘贴文本会追加的行数，规则与后端一致：统一换行后跳过空白行。 */
export function pastedLineCount(text: string): number {
  return text.split(/\r\n|\r|\n/).filter((row) => row.trim() !== '').length;
}

// ── 导入规划（W5 设计 §2.6，W6 设计 §2.3）：新建工程与导入文件两个对话框共用 ──

export type PlanPurpose = 'create' | 'import' | 'allSources';

const ENCODING_LABEL = new Map(ENCODING_OPTIONS.map((o) => [o.value.toLowerCase(), o.label]));

export function encodingLabel(name: string): string {
  return ENCODING_LABEL.get(name.toLowerCase()) ?? name;
}

/** 识别结果的一行：“识别为：增强 LRC（含逐字时间） · UTF-8 · 12 行 · 逐字时间 98/100”；多来源时行数写全部来源的合计。解析失败时为 undefined。 */
export function planSummary(plan: LyricsImportPlan): string | undefined {
  const report = plan.report;
  if (plan.preparationError || !report) return undefined;
  const sources = plan.sourceBranches.length;
  const lines = sources > 1 ? `${sources} 个来源共 ${report.lineCount} 行` : `${report.lineCount} 行`;
  const parts = [`识别为：${report.importerName}`, encodingLabel(report.encodingName), lines];
  if (report.tokenCount > 0) parts.push(report.timedTokenCount === 0 ? '没有逐字时间' : `逐字时间 ${report.timedTokenCount}/${report.tokenCount}`);
  return parts.join(' · ');
}

// PlainTextImporter 逐行保留全部非空文本。其他导入器的跳过数可能含时间标签、元数据等，不能据此推断为空行。
function onlyBlankLinesSkipped(report: LyricsImportReport): boolean {
  return report.importerId === 'text.plain' && report.sourceLineCount === report.lineCount + report.skippedLineCount
    && !report.issues?.some((i) => i.severity === 'error' || i.kind === 'textWithoutTimestamp' || i.kind === 'emptyText');
}

export function skippedLinesText(report: LyricsImportReport): string {
  const count = report.skippedLineCount;
  if (!count) return '';
  return onlyBlankLinesSkipped(report) ? `略过 ${count} 个空白行` : `跳过 ${count} 行`;
}

/** 新建工程、导入文件共用。信息提示不改变检查状态，只有需要核对的内容显示警告。 */
export function planFeedback(plan: LyricsImportPlan, purpose: PlanPurpose): { notes: string[]; warn: boolean } {
  const notes: string[] = [];
  if (plan.preparationError) return { notes, warn: false };
  const { report, formatCandidates } = plan;
  // 普通 LRC 仅凭 .txt 扩展名即可成为候选。只有自动匹配和实际解析都为纯文本，且无其他候选时才消除此提示。
  const plain = plan.detectedImporterId === 'text.plain' && report?.importerId === 'text.plain'
    && formatCandidates.length === 2 && formatCandidates[0]?.importerId === 'text.plain' && formatCandidates[1]?.importerId === 'lrc.plain';
  let warn = (plan.isFormatAmbiguous && !plain) || plan.isEncodingAmbiguous;
  if (plain) notes.push('未识别到时间标签，已按纯文本读取。');
  else if (plan.isFormatAmbiguous) {
    // 自动检测候选和最后选用的导入器可能不同，不把自动识别理由当作手动改选的依据。
    const reason = report?.isFormatAmbiguous ? plan.detectionReason : undefined;
    notes.push(`格式不确定：${reason ?? '有多种可能'}。请核对所选格式。`);
  }
  if (plan.isEncodingAmbiguous) notes.push('编码不确定：预览里有乱码时请改选编码。');
  const sources = plan.sourceBranches.length;
  if (sources > 1) {
    const byPurpose = {
      create: `文件有 ${sources} 个来源，新建时会全部恢复。`,
      import: `文件有 ${sources} 个来源。可选一个来源，也可全部新增，能一次撤销。`,
      allSources: `文件有 ${sources} 个来源。这里只预览其中一个，导入后可一次撤销。`,
    };
    notes.push(byPurpose[purpose]);
  }
  // KRL 的预检标识来自文件中的角色名。提交时后端才按目标名册绑定工程 ID。
  if (report?.importerId === 'krl') {
    const names = new Set<string>();
    for (const line of plan.previewLines) {
      for (const name of line.performerIds ?? []) names.add(name);
      for (const token of line.tokens) {
        for (const name of token.performerIds ?? []) names.add(name);
      }
    }
    if (names.size) {
      const list = [...names].slice(0, 4).join('、');
      notes.push(`演唱者有${list}${names.size > 4 ? `等 ${names.size} 位` : ''}。`);
    }
  }
  if (report && report.skippedLineCount > 0) {
    const blank = onlyBlankLinesSkipped(report);
    warn ||= !blank;
    notes.push(blank ? `仅${skippedLinesText(report)}，所有非空行均已保留。` : `已${skippedLinesText(report)}，请对照原文件核对歌词。`);
  }
  // 标签损坏可能只忽略标签或合并续行，不一定会增加跳过数。只引用报告本身的诊断和行号。
  let shown = 0;
  for (const issue of report?.issues ?? []) {
    const tag = issue.kind === 'unknownTag' || issue.kind === 'malformedTag';
    const skipped = report && report.skippedLineCount > 0 && (issue.kind === 'textWithoutTimestamp' || issue.kind === 'emptyText');
    if (issue.severity !== 'error' && !tag && !skipped) continue;
    if (shown === 2) {
      notes.push('还有其他解析问题，请核对原文件。');
      break;
    }
    const where = issue.sourceLineNumber > 0 ? `源文件第 ${issue.sourceLineNumber} 行` : '文件解析';
    const message = issue.message.length > 80 ? issue.message.slice(0, 80) + '…' : issue.message;
    const note = `${where}：${message}`;
    if (notes.includes(note)) continue;
    notes.push(note);
    shown++;
    warn = true;
  }
  return { notes, warn };
}

export function planNotes(plan: LyricsImportPlan, purpose: PlanPurpose): string[] {
  return planFeedback(plan, purpose).notes;
}

export interface Choice {
  value: string;
  label: string;
}

/** “自动识别”的选项值。不用空字符串：下拉框里空值表示没有选择。 */
export const AUTO = 'auto';

/** 选项值转成请求里的值：自动识别时省略。 */
export function chosen(value: string): string | undefined {
  return value === AUTO || value === '' ? undefined : value;
}

const AUTO_CHOICE: Choice = { value: AUTO, label: '自动识别' };

/** 格式候选：识别出的候选；解析失败（没有候选）时给全部导入器。第一项总是“自动识别”。 */
export function formatChoices(plan: LyricsImportPlan | undefined): Choice[] {
  const candidates = plan?.formatCandidates ?? [];
  if (candidates.length === 0) return [AUTO_CHOICE, ...IMPORTER_OPTIONS.filter((o) => o.value)];
  return [AUTO_CHOICE, ...candidates.map((c) => ({ value: c.importerId, label: c.name }))];
}

/** 编码候选：后端给的候选名；没有时用常用编码。第一项总是“自动识别”。 */
export function encodingChoices(plan: LyricsImportPlan | undefined): Choice[] {
  const candidates = plan?.encodingCandidates ?? [];
  if (candidates.length === 0) return [AUTO_CHOICE, ...ENCODING_OPTIONS.filter((o) => o.value)];
  return [AUTO_CHOICE, ...candidates.map((c) => ({ value: c.name, label: encodingLabel(c.name) }))];
}

/** 新建工程时只在识别有疑问或失败时给出格式、编码改选；导入文件对话框总是给出。 */
export function needsFormatChoice(plan: LyricsImportPlan): boolean {
  return formatChoices(plan).length > 2 || !!plan.preparationError || plan.isFormatAmbiguous || plan.isEncodingAmbiguous;
}

// 全部导入允许新旧来源同名，只有重名时才加轨道序号，和列表顺序一致。
export function duplicateBranchNames(branches: readonly { name: string }[]): Set<string> {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const { name } of branches) {
    if (seen.has(name)) duplicates.add(name);
    seen.add(name);
  }
  return duplicates;
}

/** 来源候选：名称、角色和行数。只有一个来源时不需要选。 */
export function sourceChoices(plan: LyricsImportPlan): Choice[] {
  const duplicates = duplicateBranchNames(plan.sourceBranches);
  return plan.sourceBranches.map((b, index) => {
    const role = BRANCH_ROLE_TEXT[b.role as LyricBranchRole] ?? b.role;
    const name = duplicates.has(b.name) ? `第 ${index + 1} 轨「${b.name}」` : b.name;
    return { value: b.id, label: `${name}（${role}，${b.lineCount} 行）` };
  });
}

/**
 * 解析失败的说明。有些导入器（如 TTML）解析出错时不抛错，只在报告里记一条错误、得到空文档，
 * 后端因此报“没有可导入的行”；这时用报告里第一条错误说明原因。
 */
export function planErrorText(plan: LyricsImportPlan): string | undefined {
  const error = plan.preparationError;
  if (!error) return undefined;
  if (error.failureCode === 'UnsupportedLyricsFormat') return '无法识别这个文件的歌词格式。可以改选格式或编码再试，或换一个文件。';
  if (error.failureCode === 'EmptyImport') {
    const report = plan.report;
    const cause = report?.issues.find((issue) => issue.severity === 'error');
    if (cause) return `文件解析失败：${cause.message}`;
    if (report && report.lineCount === 0 && report.skippedLineCount > 0 && onlyBlankLinesSkipped(report)) return '文件里只有空白行。';
    if (plan.detectedImporterId === 'text.plain' && report?.importerId === 'lrc.plain') {
      return '按普通 LRC 没有读到歌词。把格式改回“自动识别”可按纯文本读取。';
    }
    return '文件里没有可以导入的歌词行。';
  }
  return error.message;
}

/**
 * 导入到主歌词时不能带关联主歌词的行（后端拒绝）。预览行就是所选来源的全部行，可以提前判断。
 * 能导入时返回 undefined。
 */
export function primaryImportBlock(plan: LyricsImportPlan, intoPrimary: boolean): string | undefined {
  if (!intoPrimary || !plan.previewLines.some((line) => line.primaryLineId)) return undefined;
  return '这个来源的行关联着主歌词，不能导入到主歌词。请作为新来源导入，或替换一个翻译来源。';
}

export interface PreviewRow {
  id: string;
  text: string;
  /** 注音：“朝（あさ）”，多个片段用“·”隔开；没有注音时省略。 */
  ruby?: string;
  /** 时间：逐字时间、部分逐字时间、只有行时间、没有时间。 */
  timing: string;
  /** 行的开始时间（m:ss.mmm）；没有时间时省略。 */
  start?: string;
}

export interface PlanStats {
  lines: number;
  /** 仅统计有正文的单元，不把空格、标点或缺一个端点的时间计入完整数。 */
  complete: number;
  partial: number;
  lineTimed: number;
  linePartial: number;
  untimed: number;
  layoutOnly: number;
}

type Coverage = Exclude<keyof PlanStats, 'lines'>;
const timed = (time: { startUs?: string; endUs?: string }) =>
  time.startUs !== undefined && time.endUs !== undefined && Number(time.startUs) >= 0 && Number(time.endUs) > Number(time.startUs);

/** 数字是当前文件切分下的正文单元数量。这里只描述时间覆盖，不能判断成片是否可导出。 */
function coverage(line: EditableLyricLine): { kind: Coverage; count: number; total: number } {
  let total = 0;
  let count = 0;
  let started = false;
  for (const token of line.tokens) {
    if (!token.text || !isContentToken(token)) continue;
    total++;
    if (token.time.startUs !== undefined || token.time.endUs !== undefined) started = true;
    if (token.timingStatus !== 'invalid' && timed(token.time)) count++;
  }
  let kind: Coverage;
  if (total === 0 && (!line.text || !isContentToken(line))) kind = 'layoutOnly';
  else if (total > 0 && count === total) kind = 'complete';
  else if (started) kind = 'partial';
  else if (line.timingStatus !== 'invalid' && timed(line.time)) kind = 'lineTimed';
  else if (line.time.startUs !== undefined || line.time.endUs !== undefined) kind = 'linePartial';
  else kind = 'untimed';
  return { kind, count, total };
}

/** 预览的前几行：正文、注音和逐字时间覆盖。 */
export function previewRows(plan: LyricsImportPlan, limit: number): PreviewRow[] {
  return plan.previewLines.slice(0, limit).map((line) => {
    const { kind, count, total } = coverage(line);
    const timing: string = {
      complete: `逐字 ${count}/${total}`,
      partial: `逐字 ${count}/${total}`,
      lineTimed: '整句时间',
      linePartial: line.time.endUs === undefined ? '仅行首' : '行时间不全',
      untimed: '没有时间',
      layoutOnly: '无正文',
    }[kind];
    const ruby = line.rubyAnnotations
      .map((r) => {
        const base = line.tokens.find((t) => t.id === r.baseTokenId)?.text ?? '';
        const text = r.segments.length > 1 ? r.segments.map((s) => s.text).join('·') : r.text;
        return `${base}（${text}）`;
      })
      .join(' ');
    const start = line.time.startUs ?? line.tokens.find((t) => t.time.startUs !== undefined)?.time.startUs;
    return { id: line.id, text: line.text, timing, ...(ruby ? { ruby } : {}), ...(start !== undefined ? { start: formatTime(Number(start)) } : {}) };
  });
}

/** 预览只覆盖当前选中的来源。后端未提供这条轨的动画策略，避免把静态翻译当成必须打轴的错误。 */
export function planStats(plan: LyricsImportPlan): PlanStats | undefined {
  if (plan.preparationError || !plan.report) return undefined;
  const stats: PlanStats = { lines: plan.previewLines.length, complete: 0, partial: 0, lineTimed: 0, linePartial: 0, untimed: 0, layoutOnly: 0 };
  for (const line of plan.previewLines) stats[coverage(line).kind]++;
  return stats;
}

export function coverageSummary(stats: PlanStats, primary: boolean): string {
  const parts: string[] = [];
  if (stats.complete || stats.partial) {
    const incomplete = stats.lines - stats.complete - stats.layoutOnly;
    parts.push(`逐字时间 · ${stats.complete} 行完整`);
    if (incomplete) parts.push(`${incomplete} 行${primary ? '待补' : '不完整'}`);
  } else {
    if (stats.lineTimed) parts.push(`${stats.lineTimed} 行只有整句时间`);
    if (stats.linePartial) parts.push(`${stats.linePartial} 行时间不全`);
    if (stats.untimed) parts.push(`${stats.untimed} 行没有时间`);
  }
  if (stats.layoutOnly) parts.push(`${stats.layoutOnly} 行无正文`);
  return parts.join('，');
}

// 推荐选项和预检解释使用同一套判断。报告只计完整时间，预览中只有一个端点的字也要保护。
export function splitRecommendation(plan: LyricsImportPlan | undefined): { rule: 'mixed' | 'none'; reason: string } {
  if (!plan || plan.preparationError || !plan.report) return { rule: 'mixed', reason: '' };
  if (plan.report.sourceFormat?.includes('[ttml.project-')) {
    return { rule: 'none', reason: '工程 TTML 保留了原有的歌词单元，建议不拆分。' };
  }
  if (plan.previewLines.some((line) => line.rubyAnnotations.length > 0)) {
    return { rule: 'none', reason: '文件含注音，建议不拆分，保留读音与原文的对应关系。' };
  }
  if (plan.report.timedTokenCount > 0 || plan.previewLines.some((line) => line.tokens.some(
    (token) => token.time.startUs !== undefined || token.time.endUs !== undefined,
  ))) {
    return { rule: 'none', reason: '文件已有逐字时间，建议不拆分，保留原有时间。' };
  }
  return { rule: 'mixed', reason: '文件没有逐字时间，建议混合拆分，方便中日文逐字、英文按词打轴。' };
}

export function recommendedSplitRule(plan: LyricsImportPlan | undefined): TokenSplitRuleName {
  return splitRecommendation(plan).rule;
}

/** 文件导入只在切分时分配已有时间。使用实际解析器，不能仅凭文件名或预览行推断全文件都没有时间。 */
export function importEstimateOption(plan: LyricsImportPlan | undefined, split: TokenSplitRuleName, requested: boolean) {
  const plain = plan?.report?.importerId === 'text.plain';
  const disabled = !plan?.report || !!plan.preparationError || plain || split === 'none';
  const description = plain ? '纯文本没有可分配的时间。导入后可在歌词页打轴。'
    : split === 'none' ? '不拆分时保留原时间。估算只用于新拆出的字词。'
    : '按已有时段分配，结果标为「估算」。';
  return { label: '按字数估算新字词的时间', description, checked: !disabled && requested, disabled };
}

// ── 导入报告 ──

export const SEVERITY_TEXT: Record<LyricsImportIssueSeverity, string> = { error: '错误', warning: '警告', info: '提示' };

export const ISSUE_KIND_TEXT: Record<LyricsImportIssueKind, string> = {
  unknownTag: '未知标签',
  malformedTag: '标签格式错误',
  textWithoutTimestamp: '没有时间标签的文字',
  emptyText: '空歌词行',
  duplicateTimestamp: '重复的时间',
  outOfOrder: '时间倒序',
  negativeTimeClamped: '负时间已改为 0',
  wordTimeOutsideLine: '逐字时间超出本行',
  wordTimesNotIncreasing: '逐字时间没有递增',
  encodingAssumed: '编码是推测的',
  lineEndFallback: '行尾时间是推定的',
  // 后端也用该分类报告标识重分配和关联保留。具体损失以原文及 discardedFeatures 为准。
  discardedFeature: '导入说明',
  formatAmbiguous: '多个候选格式',
  tokenSplitApplied: '导入后重新切分',
  tokenTextMismatch: '逐字文字与行文字不一致',
};

const NEW_LINE_TEXT: Record<LyricsImportReport['newLineKind'], string> = {
  none: '无换行',
  lineFeed: 'LF',
  carriageReturnLineFeed: 'CRLF',
  carriageReturn: 'CR',
  mixed: '混合',
};

const SEVERITY_ORDER: Record<LyricsImportIssueSeverity, number> = { error: 0, warning: 1, info: 2 };

export function issueCounts(issues: readonly LyricsImportIssue[]): Record<LyricsImportIssueSeverity, number> {
  const counts = { error: 0, warning: 0, info: 0 };
  for (const issue of issues) counts[issue.severity]++;
  return counts;
}

/** 按严重程度筛选；源文件行号的顺序保持后端给出的顺序。 */
export function filterIssues(issues: readonly LyricsImportIssue[], severity: LyricsImportIssueSeverity | 'all'): LyricsImportIssue[] {
  return severity === 'all' ? [...issues] : issues.filter((i) => i.severity === severity);
}

export function worstSeverity(a: LyricsImportIssueSeverity | undefined, b: LyricsImportIssueSeverity): LyricsImportIssueSeverity {
  return a === undefined || SEVERITY_ORDER[b] < SEVERITY_ORDER[a] ? b : a;
}

export interface ReportFact {
  label: string;
  value: string;
}

/** 报告概要：格式、编码、行与文本单元的数量，只列出有内容的项。 */
export function reportFacts(report: LyricsImportReport): ReportFact[] {
  const facts: ReportFact[] = [
    { label: '格式', value: report.importerName + (report.isFormatAmbiguous ? '（多个候选）' : '') },
  ];
  if (report.detectionReason) facts.push({ label: '识别依据', value: report.detectionReason });
  if (report.isFormatAmbiguous && report.candidateNames.length > 1) facts.push({ label: '候选格式', value: report.candidateNames.join('、') });
  facts.push({
    label: '编码',
    value: `${report.encodingName}${report.hadByteOrderMark ? '（有 BOM）' : ''} · 换行 ${NEW_LINE_TEXT[report.newLineKind]}`,
  });
  const skipped = report.skippedLineCount > 0 ? `，${skippedLinesText(report)}` : '';
  facts.push({ label: '行数', value: `源文件 ${report.sourceLineCount} 行 → 歌词 ${report.lineCount} 行${skipped}` });
  const tokenParts = [`有时间 ${report.timedTokenCount}`, `缺时间 ${report.missingTokenCount}`];
  if (report.estimatedTokenCount > 0) tokenParts.push(`估算 ${report.estimatedTokenCount}`);
  facts.push({ label: '文本单元', value: `${report.tokenCount} 个：${tokenParts.join('，')}` });
  const lineParts: string[] = [];
  if (report.mergedContinuationCount > 0) lineParts.push(`合并续行 ${report.mergedContinuationCount}`);
  if (report.derivedLineEndCount > 0) lineParts.push(`由下一行推出行尾 ${report.derivedLineEndCount}`);
  if (report.fallbackLineEndCount > 0) lineParts.push(`行尾用默认时长 ${report.fallbackLineEndCount}`);
  if (lineParts.length > 0) facts.push({ label: '行处理', value: lineParts.join('，') });
  if (report.offsetUs !== '0') facts.push({ label: '时间偏移', value: `${formatOffset(report.offsetUs)} 秒（文件里的 offset 已应用）` });
  if (report.splitLineCount > 0) {
    const estimated = report.splitEstimatedTokenCount > 0 ? `，估算 ${report.splitEstimatedTokenCount} 个时间` : '';
    facts.push({ label: '重新切分', value: `${report.splitLineCount} 行，新建 ${report.splitCreatedTokenCount} 个文本单元${estimated}` });
  }
  if (report.discardedFeatures.length > 0) facts.push({ label: '丢弃的内容', value: report.discardedFeatures.join('、') });
  return facts;
}

/** 微秒偏移（十进制字符串）转成带符号的秒，最多三位小数。 */
function formatOffset(offsetUs: string): string {
  const negative = offsetUs.startsWith('-');
  const digits = (negative ? offsetUs.slice(1) : offsetUs).padStart(7, '0');
  const whole = digits.slice(0, -6).replace(/^0+(?=\d)/, '');
  const fraction = digits.slice(-6, -3).replace(/0+$/, '');
  return `${negative ? '−' : '+'}${whole}${fraction ? `.${fraction}` : ''}`;
}

// ── 源文件对照 ──

/**
 * 报告里的实际编码名（.NET WebName）对应的 TextDecoder 标签；浏览器不支持时返回 undefined。
 * iso-8859-1 在浏览器里按 windows-1252 解码，0x80～0x9F 以外完全相同。
 */
export function decoderLabel(encodingName: string): string | undefined {
  const name = encodingName.toLowerCase();
  if (name === 'utf-16') return 'utf-16le';
  if (name === 'utf-16be') return 'utf-16be';
  if (name.startsWith('utf-32')) return undefined;
  try {
    new TextDecoder(name);
    return name;
  } catch {
    return undefined;
  }
}

/** 按源文件行号（从 1 开始）切行：CRLF、CR、LF 都算一次换行。 */
export function splitSourceLines(text: string): string[] {
  return text.split(/\r\n|\r|\n/);
}

/** 源文件很长时只显示焦点行附近的一段：返回 [start, end)（0 起下标）。 */
export function sourceWindow(total: number, focusLine: number | undefined, size: number): [number, number] {
  if (total <= size) return [0, total];
  const center = focusLine && focusLine > 0 ? Math.min(focusLine, total) - 1 : 0;
  const start = Math.max(0, Math.min(center - Math.floor(size / 2), total - size));
  return [start, start + size];
}
