import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { LyricsCheck } from '../../src/editor/home/FileCheck';
import { formatChoices, needsFormatChoice, reportFacts } from '../../src/editor/model/lyrics-import';
import { micros, type EditableLyricLine, type LyricsImportPlan, type LyricsImportReport } from '../../src/protocol';

function line(timed: number): EditableLyricLine {
  const text = '夜空亮如昼';
  return {
    branchId: 'primary', id: String(timed), text, time: {}, timingStatus: 'missing', rubyAnnotations: [],
    tokens: [...text].map((c, i) => ({
      id: String(i), text: c, timingStatus: i < timed ? 'imported' : 'missing',
      time: i < timed ? { startUs: micros(i * 100), endUs: micros(i * 100 + 100) } : {},
    })),
  };
}

function makePlan(previewLines: EditableLyricLine[], overrides: Partial<LyricsImportPlan> = {}) {
  const plan: LyricsImportPlan = {
    assetId: 'asset', fileName: 'test.ttml', byteLength: 100, isFormatAmbiguous: false, hadByteOrderMark: false, isEncodingAmbiguous: false,
    formatCandidates: [], encodingCandidates: [], protocolVersion: '1',
    sourceBranches: [{ id: 'primary', name: '主歌词', role: 'primary', lineCount: previewLines.length }],
    selectedSourceBranchId: 'primary',
    report: { importerName: 'TTML', encodingName: 'utf-8', timedTokenCount: 9, skippedLineCount: 0 } as LyricsImportReport,
    previewLines, ...overrides,
  };
  return plan;
}

function checkMarkup(plan: LyricsImportPlan, purpose: 'create' | 'import' = 'create', loading = false) {
  return renderToStaticMarkup(<LyricsCheck lyrics={new File(['test'], plan.fileName)} plan={{ loading, plan }} purpose={purpose} />);
}

function preview(previewLines: EditableLyricLine[], overrides: Partial<LyricsImportPlan> = {}, loading = false) {
  return checkMarkup(makePlan(previewLines, overrides), 'create', loading).replace(/<[^>]*>/g, '');
}

describe('歌词文件检查', () => {
  it('逐字时间未录全的行独立计数，逐行显示完整时间比例', () => {
    const text = preview([line(1), line(3), line(5)]);
    expect(text).toMatch(/1\s*行完整[，\s]*2\s*行待补/);
    expect(text).toMatch(/1\/5.*3\/5.*5\/5/);
    expect(text).toContain('建议不拆分');
  });

  it('只有行首和缺终点的字不能算作完整时间，零起点合法', () => {
    const start = { ...line(0), time: { startUs: micros(0) } };
    const unfinished = line(1);
    unfinished.tokens[0]!.time = { startUs: micros(0) };
    const invalid = line(5);
    invalid.tokens[2]!.time = { startUs: micros(20), endUs: micros(20) };
    invalid.tokens[3]!.timingStatus = 'invalid';
    const text = preview([start, unfinished, invalid]);
    expect(text).toContain('0 行完整，3 行待补');
    expect(text).toMatch(/0:00.000.*仅行首.*0\/5.*3\/5/);
    expect(text).not.toContain('可以导出');
  });

  it('报告没有完整时间但包含部分端点或注音时，推荐保持原有切分并说明理由', () => {
    const report = { importerName: 'TTML', encodingName: 'utf-8', timedTokenCount: 0, skippedLineCount: 0 } as LyricsImportReport;
    const row = line(0);
    row.tokens[0]!.time = { startUs: micros(0) };
    expect(preview([row], { report })).toMatch(/逐字时间.*建议不拆分/);
    row.tokens[0]!.time = {};
    expect(preview([row], { report })).toContain('建议混合拆分');
    row.rubyAnnotations.push({ id: 'ruby', baseTokenId: '0', text: 'よる', segments: [], alignment: 'center', relativeScale: 0.5, gapPx: 0 });
    expect(preview([row], { report })).toMatch(/注音.*建议不拆分/);
  });

  it('空格、标点不列入正文分母，纯排版行不报待补', () => {
    const full = line(5);
    const punctuation = { ...line(0), text: ' ，！' };
    punctuation.tokens = [...punctuation.text].map((text, i) => ({ ...punctuation.tokens[i]!, id: 'p' + i, text }));
    full.tokens.push(...punctuation.tokens);
    full.text += punctuation.text;
    const text = preview([full, punctuation]);
    expect(text).toContain('1 行完整，1 行无正文');
    expect(text).toContain('5/5');
    expect(text).not.toContain('待补');
  });

  it('静态翻译不要求逐字打轴，多来源只显示当前来源的统计', () => {
    const sourceBranches = [
      { id: 'primary', name: '主歌词', role: 'primary', lineCount: 40 },
      { id: 'tr', name: '字幕翻译', role: 'translation', lineCount: 2 },
    ];
    const text = preview([line(0), line(1)].map((row) => ({ ...row, branchId: 'tr' })), { sourceBranches, selectedSourceBranchId: 'tr' });
    expect(text).toContain('字幕翻译 · 2 行');
    expect(text).toContain('静态显示时无需逐字时间');
    expect(text).not.toMatch(/待补|可以导出|不能导出/);
  });

  it('统计所选来源全部行，只展开前四行，重新识别期间不展示旧结果', () => {
    const lines = [1, 2, 3, 4, 5].map(line);
    const text = preview(lines);
    expect(text).toContain('1 行完整，4 行待补');
    expect(text).toContain('还有 1 行');
    expect(text).not.toContain('5/5');
    const pending = preview(lines, {}, true);
    expect(pending).toContain('正在识别');
    expect(pending).not.toMatch(/待补|夜空/);
  });
});

describe('文件检查区分自动匹配、空白行与需核对的内容', () => {
  function plain(skippedLineCount = 1) {
    const detectionReason = '扩展名 .txt，未识别到时间标签，按未打轴文本导入';
    const formatCandidates = [
      { importerId: 'text.plain', name: '纯文本（未打轴）', sourceFormat: '每个非空行作为一行歌词', reason: detectionReason },
      { importerId: 'lrc.plain', name: '普通 LRC（仅行级时间）', sourceFormat: '行时间标签', reason: '扩展名 .txt' },
    ];
    const report = {
      importerId: 'text.plain', importerName: '纯文本（未打轴）', encodingName: 'utf-8', timedTokenCount: 0,
      lineCount: 2, sourceLineCount: 2 + skippedLineCount, skippedLineCount, isFormatAmbiguous: true,
      sourceFormat: '纯文本，每个非空行作为一行歌词', offsetUs: micros(0), hadByteOrderMark: false, newLineKind: 'lineFeed',
      tokenCount: 10, missingTokenCount: 10, estimatedTokenCount: 0, mergedContinuationCount: 0, derivedLineEndCount: 0,
      fallbackLineEndCount: 0, splitLineCount: 0, splitCreatedTokenCount: 0, splitEstimatedTokenCount: 0, issueCount: 1,
      detectionReason, candidateNames: formatCandidates.map((c) => c.name), discardedFeatures: [],
      issues: [{ kind: 'formatAmbiguous', severity: 'info', sourceLineNumber: 0, rawText: 'test.txt', message: '2 个导入器都能处理这个文件' }],
    } satisfies LyricsImportReport;
    return makePlan([line(0), { ...line(0), id: 'second' }], {
      fileName: 'test.txt', detectedImporterId: 'text.plain', detectionReason, isFormatAmbiguous: true, formatCandidates, report,
    });
  }

  it.each(['create', 'import'] as const)('%s 纯文本末尾换行只提示空白行，仍能手动改选格式', (purpose) => {
    const plan = plain();
    const html = checkMarkup(plan, purpose);
    expect(html).toContain('data-state="ok"');
    expect(html).toMatch(/未识别到时间标签.*按纯文本/);
    expect(html).toContain('1 个空白行');
    expect(html).not.toMatch(/格式不确定|无法识别的行|末尾/);
    expect(needsFormatChoice(plan)).toBe(true);
    expect(formatChoices(plan).map((option) => option.value)).toEqual(['auto', 'text.plain', 'lrc.plain']);
    expect(checkMarkup(plain(0), purpose)).not.toContain('空白行');
    expect(checkMarkup(plain(3), purpose)).toContain('3 个空白行');
    expect(reportFacts(plan.report!).find((f) => f.label === '行数')?.value).toContain('1 个空白行');
  });

  it('实际存在其他候选、手动改成其他格式或编码无法确认时仍需核对', () => {
    const plan = plain();
    const encoding = checkMarkup({ ...plan, isEncodingAmbiguous: true });
    expect(encoding).toMatch(/data-state="warn".*编码不确定/);
    const formats = [...plan.formatCandidates, { importerId: 'kasuga', name: '春日向', sourceFormat: '', reason: '' }];
    expect(checkMarkup({ ...plan, formatCandidates: formats })).toMatch(/data-state="warn".*格式不确定/);
    const manual = checkMarkup({ ...plan, report: { ...plan.report!, importerId: 'lrc.plain', importerName: '普通 LRC', isFormatAmbiguous: false } });
    expect(manual).toContain('data-state="warn"');
    expect(manual).not.toMatch(/按纯文本|空白行/);
  });

  it('不推断未确认的跳过原因，实际的标签问题在跳过数为零时也能定位', () => {
    const plan = plain();
    const inconsistent = checkMarkup({ ...plan, report: { ...plan.report!, sourceLineCount: 4 } });
    expect(inconsistent).toMatch(/data-state="warn".*跳过 1 行/);
    expect(inconsistent).not.toMatch(/空白行|无法识别的行/);
    const report = {
      ...plan.report!, importerId: 'lrc.plain', importerName: '普通 LRC', skippedLineCount: 0, isFormatAmbiguous: false,
      issues: [{ kind: 'unknownTag', severity: 'warning', sourceLineNumber: 2, rawText: '[00:abc]', message: '无法识别的标签 [00:abc]，已忽略。' }],
    } satisfies LyricsImportReport;
    const malformed = checkMarkup(makePlan([line(0)], { report }));
    expect(malformed).toMatch(/data-state="warn".*第 2 行.*无法识别的标签/);
    expect(malformed).not.toContain('跳过');
    const skippedReport: LyricsImportReport = { ...report, skippedLineCount: 2, issues: [
      { kind: 'textWithoutTimestamp', severity: 'info', sourceLineNumber: 1, rawText: '标题', message: '没有时间标签，已跳过。' },
      { kind: 'emptyText', severity: 'info', sourceLineNumber: 3, rawText: '[00:03.20]', message: '该行只有时间标签、没有文本，已跳过。' },
    ] };
    const skipped = checkMarkup(makePlan([line(0)], { report: skippedReport }));
    expect(skipped).toMatch(/data-state="warn".*跳过 2 行.*第 1 行.*没有时间标签.*第 3 行.*没有文本/);
    expect(skipped).not.toContain('空白行');
  });

  it('改选普通 LRC 读不到任何歌词时，告知可以恢复到自动识别', () => {
    const plan = plain();
    const preparationError = { code: 'emptyLyrics', message: 'x', protocolVersion: '1', failureCode: 'EmptyImport' } as const;
    const manual = checkMarkup({ ...plan, preparationError,
      report: { ...plan.report!, importerId: 'lrc.plain', importerName: '普通 LRC', isFormatAmbiguous: false, lineCount: 0 } });
    expect(manual).toMatch(/data-state="error".*自动识别.*纯文本/);
    const empty = checkMarkup({ ...plan, preparationError, report: { ...plan.report!, lineCount: 0, skippedLineCount: 3 } });
    expect(empty).toMatch(/data-state="error".*只有空白行/);
  });
});
