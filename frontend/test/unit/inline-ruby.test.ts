import { describe, expect, it } from 'vitest';
import { computeFullTextDiff, escapeInline, inspectInlineRubyLine, parseInlineRubyLine, transferLineText } from '../../src/editor/lyrics/full-text-diff';

describe('春日向内联注音的原文范围', () => {
  it('UTF-16 偏移覆盖转义、扩展汉字、组合字符及相邻块', () => {
    const raw = '𠮷\\|{耳\\|元|み・み}{手|て}は\u3099\\{\\}\\\\';
    const line = inspectInlineRubyLine(raw);
    expect(line.plainText).toBe('𠮷|耳|元手は\u3099{}\\');
    expect(line.errors).toEqual([]);
    expect(line.rawOffsets).toHaveLength(line.plainText.length + 1);
    expect(line.rawOffsets.slice(0, 6)).toEqual([0, 1, 2, 4, 6, 8]);
    expect(line.rawOffsets.at(-1)).toBe(raw.length);
    expect(line.blocks).toHaveLength(2);
    for (const { from, separator, to, span } of line.blocks) {
      expect(raw.slice(from + 1, separator)).toBe(escapeInline(span.baseText));
      expect(raw.slice(separator + 1, to - 1)).toBe(escapeInline(span.reading));
      expect(line.rawOffsets[span.start]).toBe(from);
      expect(line.rawOffsets[span.start + span.length]).toBe(to);
    }
  });

  it('同一行报告多个问题，保留其间合法的读音和转义符', () => {
    const raw = '{朝|}{光|ひ\\}かり}空}{|あ}{昼|ひる{歌|うた}';
    const line = inspectInlineRubyLine(raw);
    expect(line.errors.map(issue => raw.slice(issue.from, issue.to))).toEqual(['{朝|}', '}', '{|あ}', '{昼|ひる']);
    expect(line.spans.map(span => span.reading)).toEqual(['ひ}かり', 'うた']);
    expect(line.rawOffsets.at(-1)).toBe(raw.length);
    expect(line.invalid).toBe(true);
    expect(computeFullTextDiff([], '前\n' + raw, { inlineRuby: true }).invalidLine).toBe(2);
  });

  it.each(['{木|き\\}', '{木|，，/}', '{木|き|ぎ}', '{木|\\a}', '{木|  }', '{{木|き}}'])('高亮与提交都拒绝未完成的标记 %s', raw => {
    expect(inspectInlineRubyLine(raw).errors.length).toBeGreaterThan(0);
    expect(parseInlineRubyLine(raw).invalid).toBe(true);
    expect(parseInlineRubyLine(escapeInline(raw))).toEqual({ plainText: raw, spans: [] });
  });
});

it('新写的重复副歌与末尾同名时保持原有的行身份匹配顺序', () => {
  const lines = ['起', '甲', '乙', '尾'].map((text, i) => ({ id: String(i), branchId: 'a', text, tokens: [], ruby: [] }));
  const repeated = computeFullTextDiff(lines, '起\n乙\n乙\n尾');
  expect(repeated.rows.map(row => row.sourceLineId)).toEqual(['0', '2', undefined, '3']);
  const inserted = computeFullTextDiff(lines, '起\n新\n甲\n乙\n尾');
  expect(inserted.rows.map(row => row.sourceLineId)).toEqual(['0', undefined, '1', '2', '3']);
});

it('跨栏保留原有单拍长读音，不覆盖手工分拍，也不携带原行时间', () => {
  const line = {
    branchId: 'main', id: 'l1', text: '朝', tokens: [{ id: 't', lineId: 'l1', text: '朝' }],
    ruby: [{ id: 'r', baseTokenId: 't', text: 'あさ', alignment: 'center' as const, gapPx: 2, relativeScale: 0.5,
      segments: [{ id: 's', text: 'あさ', time: {}, timingStatus: 'missing' as const }] }],
  };
  const incoming = transferLineText('{朝|あさ}', line, { isKanjiBase: true });
  expect(incoming).toBe('{朝|あさ・}');
  expect(computeFullTextDiff([], incoming, { inlineRuby: true }).diffLines)
    .toEqual([{ text: '朝', rubySpans: [{ start: 0, length: 1, segments: ['あさ'] }] }]);
  expect(transferLineText('{朝|あ・さ}', line, {})).toBe('{朝|あ・さ}');
});
