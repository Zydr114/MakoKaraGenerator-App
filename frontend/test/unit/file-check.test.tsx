import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { LyricsCheck } from '../../src/editor/home/FileCheck';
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

function preview(previewLines: EditableLyricLine[], overrides: Partial<LyricsImportPlan> = {}, loading = false) {
  const plan: LyricsImportPlan = {
    assetId: 'asset', fileName: 'test.ttml', byteLength: 100, isFormatAmbiguous: false, hadByteOrderMark: false, isEncodingAmbiguous: false,
    formatCandidates: [], encodingCandidates: [], protocolVersion: '1',
    sourceBranches: [{ id: 'primary', name: '主歌词', role: 'primary', lineCount: previewLines.length }],
    selectedSourceBranchId: 'primary',
    report: { importerName: 'TTML', encodingName: 'utf-8', timedTokenCount: 9, skippedLineCount: 0 } as LyricsImportReport,
    previewLines, ...overrides,
  };
  return renderToStaticMarkup(<LyricsCheck lyrics={new File(['test'], 'test.ttml')} plan={{ loading, plan }} />).replace(/<[^>]*>/g, '');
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
