import { describe, expect, it, vi } from 'vitest';
import { draftRubyRange, missingReading, planDraftRuby, type DraftRubyTarget } from '../../src/editor/lyrics/draft-ruby';
import { computeFullTextDiff, parseInlineRubyLine } from '../../src/editor/lyrics/full-text-diff';
import type { FuriganaSpan } from '../../src/editor/phonetics/japanese-furigana';
import { singingDefaults } from '../../src/editor/phonetics/mora-splitter';
import type { FuriganaAnalyzerService } from '../../src/editor/phonetics/pipeline';

const target = (text: string, options?: Partial<DraftRubyTarget>): DraftRubyTarget => ({
  text, branchId: 'vocal', language: 'ja', singing: singingDefaults, from: 0, to: 0, ...options,
});
const dictionary = [{ surface: '空', segments: ['そ', 'ら'] }, { surface: '声', segments: ['こえ'] }];
const part = (surface: string, ...rubySegments: string[]): FuriganaSpan => ({
  surface, rubySegments, isKanji: !!rubySegments.length, source: rubySegments.length ? 'kuromoji' : 'none',
});
const analyzer = (...lines: FuriganaSpan[][]): FuriganaAnalyzerService => ({
  analyzeLinesDetailed: vi.fn(async () => lines.map(spans => ({ spans, morphemeSurfaces: [] }))),
});

describe('全文快编草稿自动注音', () => {
  it('按 UTF-16 偏移选整行，右端落在下一行开头不多选，保留空行', async () => {
    const draft = target('𠮷の空\n空\n\n声\n空', { from: 9, to: 5 });
    expect(draftRubyRange(draft, 'selection')).toEqual({ first: 1, last: 3 });
    expect((await planDraftRuby(draft, 'selection', dictionary, false)).text).toBe('𠮷の空\n{空|そら}\n\n{声|こえ・}\n空');
    expect((await planDraftRuby(draft, 'line', dictionary, false)).text).toBe('𠮷の空\n{空|そら}\n\n声\n空');
  });

  it('用户词典保留单拍与自定义分拍，已注音、转义、字面反斜线和代理对原样保留', async () => {
    const raw = '𠮷\\{\\|\\}{風|か,ぜ}{海|う・み}空\\声';
    const plan = await planDraftRuby(target(raw), 'branch', dictionary, false);
    expect(plan).toMatchObject({ count: 2, protectedCount: 2, needsDictionary: true });
    expect(plan.text).toBe('𠮷\\{\\|\\}{風|か,ぜ}{海|う・み}{空|そら}\\\\{声|こえ・}');
    const parsed = parseInlineRubyLine(plan.text);
    expect(parsed.plainText).toBe(parseInlineRubyLine(raw).plainText);
    expect(parsed.spans.map(s => s.segments)).toEqual([['か', 'ぜ'], ['う', 'み'], ['そ', 'ら'], ['こえ']]);
    const again = await planDraftRuby(target(plan.text), 'branch', dictionary, false);
    expect(again.count).toBe(0);
    expect(again.text).toBe(plan.text);
  });

  it('纯用户词典无需启动分词器，读音里的花括号与竖线不会切断标记', async () => {
    const service = analyzer();
    const entries = [{ surface: '空', segments: ['あ', '|', '{', '}'] }];
    const plan = await planDraftRuby(target('空{声|こ・え}'), 'branch', entries, true, service);
    expect(service.analyzeLinesDetailed).not.toHaveBeenCalled();
    expect(parseInlineRubyLine(plan.text).spans[0]?.segments).toEqual(entries[0]!.segments);
    expect(plan.needsDictionary).toBe(false);
  });

  it('只分析所选行，遮盖中文，参考下一行正文，跳过跨手工注音边界的结果', async () => {
    const service = analyzer([part('   '), part('青空', 'あ', 'お', 'ぞ', 'ら'), part('の'), part('声', 'こ', 'え')]);
    const draft = target('我爱你{青|あ・お}空の声\n\n{君|きみ}が', { from: 2, to: 2 });
    const plan = await planDraftRuby(draft, 'line', [], true, service);
    expect(service.analyzeLinesDetailed).toHaveBeenCalledWith(['   青空の声'], expect.objectContaining({
      singing: draft.singing, nextContextsPerLine: ['君が'], maskedRangesPerLine: [[expect.objectContaining({ start: 0, end: 3 })]],
    }));
    expect(plan.text).toBe('我爱你{青|あ・お}空の{声|こえ}\n\n{君|きみ}が');
    expect(plan.count).toBe(1);
  });

  it('先对齐原行再应用语言覆盖，插行不会使强制日语移到别的歌词', async () => {
    const service = analyzer([part('空', 'そ', 'ら')]);
    const draft = target('新\n空\n日', {
      languages: { project: 'zh', 'branch:vocal': 'en', 'line:vocal:target': 'ja' },
      lines: [{ branchId: 'vocal', id: 'target', text: '空', tokens: [], ruby: [] }],
    });
    const plan = await planDraftRuby(draft, 'branch', [], true, service);
    expect(service.analyzeLinesDetailed).toHaveBeenCalledWith(['空'], expect.anything());
    expect(plan.text).toBe('新\n{空|そら}\n日');
  });

  it('中文、英语和语言待确认的共用汉字都不触发自动注音', async () => {
    const service = analyzer();
    await expect(planDraftRuby(target('我的心\nhello world\n世界', { language: 'zh' }), 'branch', [], true, service))
      .resolves.toMatchObject({ count: 0, needsDictionary: false });
    await expect(planDraftRuby(target('{世界|せかい}', { language: null }), 'branch', [], true, service))
      .resolves.toMatchObject({ count: 0, protectedCount: 1, ambiguousLines: 0, needsDictionary: false });
    await expect(planDraftRuby(target('世界', { language: null }), 'branch', [], true, service))
      .resolves.toMatchObject({ count: 0, ambiguousLines: 1, needsDictionary: false });
    expect(service.analyzeLinesDetailed).not.toHaveBeenCalled();
  });

  it('只拦截范围内的无效标记，分词漏行和正文漂移不会写回', async () => {
    const draft = target('空\n{君|');
    await expect(planDraftRuby(draft, 'branch', [], true, analyzer())).rejects.toThrow('第 2 行');
    await expect(planDraftRuby(draft, 'line', [], true, analyzer())).rejects.toThrow('不完整');
    await expect(planDraftRuby(draft, 'line', [], true, analyzer([part('風', 'か', 'ぜ')]))).rejects.toThrow('不符');
    await expect(planDraftRuby(draft, 'line', dictionary, false)).resolves.toMatchObject({ text: '{空|そら}\n{君|' });
  });
});

it('未注音跳转只提示明确的日语汉字，忽略已有注音和中文覆盖', () => {
  const draft = target('空へ\n{雨|あめ}の{日|ひ}');
  const { rows } = computeFullTextDiff([], draft.text, { inlineRuby: true });
  expect(missingReading(rows, 0, draft)).toBe(true);
  expect(missingReading(rows, 1, draft)).toBe(false);
  expect(missingReading(rows, 0, { ...draft, languages: { 'branch:vocal': 'zh' } })).toBe(false);
});
