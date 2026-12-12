import type { ProjectEditCommand } from '../../protocol';
import type { EditorLine } from '../model/lyrics';
import { lineHasChildTiming } from '../lyrics/timing-keymap';
import { buildFuriganaRubyEdits, matchesFuriganaTokens, type FuriganaSpan, type LineFuriganaPlan } from './japanese-furigana';
import { validSegments, type AnalysisRun } from './singing';

/** 在原文 UTF-16 坐标上替换读音区间内的切点，未触及的切点原样保留。 */
export function planReading(line: EditorLine, spans: FuriganaSpan[]): LineFuriganaPlan | undefined {
  if (lineHasChildTiming(line) || spans.map(s => s.surface).join('') !== line.text) return;
  const cuts = new Set([0, line.text.length]);
  let pos = 0;
  for (const token of line.tokens) {
    if (!line.text.startsWith(token.text, pos)) return;
    cuts.add(pos += token.text.length);
  }
  const ruby = new Map<number, string[]>();
  pos = 0;
  for (const span of spans) {
    const end = pos + span.surface.length;
    if (span.rubySegments?.length && (span.source === 'user-dict' || /^\p{Script=Han}+$/u.test(span.surface))) {
      for (let p = pos + 1; p < end; p++) cuts.delete(p);
      cuts.add(pos).add(end);
      ruby.set(pos, span.rubySegments);
    }
    pos = end;
  }
  if (!ruby.size) return;
  const plan: LineFuriganaPlan = { tokenTexts: [], rubyByTokenIndex: new Map() };
  pos = 0;
  for (const end of [...cuts].sort((a,b) => a-b).slice(1)) {
    const segments = ruby.get(pos);
    if (segments) plan.rubyByTokenIndex.set(plan.tokenTexts.length, segments);
    plan.tokenTexts.push(line.text.slice(pos, end));
    pos = end;
  }
  return validSegments(line.text, plan.tokenTexts) ? plan : undefined;
}

export async function annotate(run: AnalysisRun, spans: FuriganaSpan[][]) {
  const { session, branch } = run;
  const plans = run.lines.flatMap((line, i) => {
    const plan = planReading(line, spans[i] ?? []);
    return plan ? [{ line, plan }] : [];
  });
  const resplits: Extract<ProjectEditCommand, { type: 'lyrics.resplitLine' }>[] = [];
  for (const { line, plan } of plans) {
    if (!matchesFuriganaTokens(line, plan)) resplits.push({ type: 'lyrics.resplitLine', target: { branchId: branch, lineId: line.id }, segments: plan.tokenTexts, estimateTimes: false });
  }
  if (!run.current()) throw new Error('分析期间工程已变化，未写入。');
  const applied = await run.write(resplits);
  const changed = new Set(resplits.slice(0, applied).map(e => e.target.lineId));
  const fresh = () => session.linesOf(branch);
  if (applied === resplits.length && run.current()) {
    const edits = buildFuriganaRubyEdits(plans, fresh(), new Set());
    await run.write(edits);
  }
  // 中断后只报告读回的事实。未确认的批次不自动重试。
  const result = { 完成: 0, 仅重切: 0, 部分注音: 0, 跳过: run.skipped + run.lines.length - plans.length, 待核对: 0 };
  const remaining = buildFuriganaRubyEdits(plans, fresh(), new Set());
  for (const { line, plan } of plans) {
    const current = fresh().find(l => l.id === line.id);
    const missing = remaining.filter(e => e.target.lineId === line.id).length;
    if (!run.current() || !current || current.text !== line.text || lineHasChildTiming(current) || !matchesFuriganaTokens(current, plan)) result.待核对++;
    else if (!missing) result.完成++;
    else if (missing < plan.rubyByTokenIndex.size) result.部分注音++;
    else if (changed.has(line.id)) result.仅重切++;
    else result.待核对++;
  }
  return Object.entries(result).filter(([,n]) => n).map(([label,n]) => `${label} ${n} 行`).join('，') || '没有可注音的歌词';
}
