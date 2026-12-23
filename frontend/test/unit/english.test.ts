import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { getLineTokenMeta } from '../../src/editor/lyrics/stage-wipe-engine';
import type { EditorLine } from '../../src/editor/model/lyrics';
import { analyzeEnglishWord, parseCmu, splitPronunciation } from '../../src/editor/phonetics/english';
import { planLinePhonetics } from '../../src/editor/phonetics/planner';
import { singingSegments } from '../../src/editor/phonetics/singing';
import { DEFAULT_TIMING_PREFERENCES } from '../../src/editor/phonetics/timing-preferences';

const FIXTURE_CMU = `
;;; CMUdict sample fixture with variants, comments and whitespace
beautiful B Y UW1 T AH0 F AH0 L
music   M Y UW1 Z IH0 K # inline comment
don't D OW1 N T
couldn't K UH1 D AH0 N T
couldn't(2) K UH1 D AH0 N
rock'n'roll R AA1 K AH0 N R OW1 L
yeah Y AE1
again AH0 G EH1 N
again(2) AH0 G EY1 N
tonight T AH0 N AY1 T
tonight(2) T UW0 N AY1 T
little L IH1 T AH0 L
everybody EH1 V R IY0 B AA2 D IY0
people P IY1 P AH0 L
heartbeat HH AA1 R T B IY2 T
hello HH AH0 L OW1
hello(2) HH EH0 L OW1
dreaming D R IY1 M IH0 NG
yesterday Y EH1 S T ER0 D EY2
every EH1 V ER0 IY0
every(2) EH1 V R IY0
family F AE1 M AH0 L IY0
family(2) F AE1 M L IY0
fire F AY1 ER0
fire(2) F AY1 R
lonely L OW1 N L IY0
cafe K AE0 F EY1
wrong AE0 IH0
`;

describe('英文音节切分（english.ts）', () => {
  const dict = parseCmu(FIXTURE_CMU);

  it('解析主发音与编号变体、兼容注释与空白，保留原文全角/组合重音/撇号与标点', () => {
    expect(dict.get('again')).toEqual(['AH0 G EH1 N', 'AH0 G EY1 N']);
    expect(dict.get('every')).toEqual(['EH1 V ER0 IY0', 'EH1 V R IY0']);
    expect(dict.get('music')).toEqual(['M Y UW1 Z IH0 K']);

    const split = (w: string) => splitPronunciation(w, dict);
    expect(split('ＭＵＳＩＣ')).toEqual(['ＭＵ', 'ＳＩＣ']);
    expect(split('Don’t')).toEqual(['Don’t']);
    expect(split('couldn’t')).toEqual(['could', 'n’t']);
    expect(split('rock’n’roll')).toEqual(['rock', '’n’', 'roll']);
    expect(split('cafe\u0301')).toEqual(['ca', 'fe\u0301']);
    expect(split('U.S.A.')).toEqual(['U.S.A.']);
    expect(split('unknown')).toEqual(['unknown']);
    expect(split('wrong')).toEqual(['wrong']);

    const original = 'きょう世界Beautiful（Yeah）';
    const parts = singingSegments(original, DEFAULT_TIMING_PREFERENCES, [], split);
    expect(parts).toEqual(['きょ', 'う', '世', '界', 'Beau', 'ti', 'ful', '（', 'Yeah', '）']);
    expect(parts.join('')).toBe(original);
  });

  it('核心演唱可读性词集：正确切分 again/tonight/little/everybody/people/heartbeat/hello/dreaming/yesterday/lonely', () => {
    expect(splitPronunciation('again', dict)).toEqual(['a', 'gain']);
    expect(splitPronunciation('tonight', dict)).toEqual(['to', 'night']);
    expect(splitPronunciation('little', dict)).toEqual(['lit', 'tle']);
    expect(splitPronunciation('everybody', dict)).toEqual(['eve', 'ry', 'bo', 'dy']);
    expect(splitPronunciation('people', dict)).toEqual(['peo', 'ple']);
    expect(splitPronunciation('heartbeat', dict)).toEqual(['heart', 'beat']);
    expect(splitPronunciation('beautiful', dict)).toEqual(['beau', 'ti', 'ful']);
    expect(splitPronunciation('music', dict)).toEqual(['mu', 'sic']);
    expect(splitPronunciation('hello', dict)).toEqual(['hel', 'lo']);
    expect(splitPronunciation('dreaming', dict)).toEqual(['dream', 'ing']);
    expect(splitPronunciation('yesterday', dict)).toEqual(['yes', 'ter', 'day']);
    expect(splitPronunciation('lonely', dict)).toEqual(['lone', 'ly']);
  });

  it('区分单音节、未收录、对齐失败与多音节变体冲突（every/family/fire 保留不同音节数候选）', () => {
    expect(analyzeEnglishWord('yeah', dict).status).toBe('monosyllable');
    expect(analyzeEnglishWord('unknownword', dict).status).toBe('unknown');
    expect(analyzeEnglishWord('wrong', dict).status).toBe('align-failed');

    for (const word of ['every', 'family', 'fire']) {
      const res = analyzeEnglishWord(word, dict);
      expect(res.status).toBe('variant-conflict');
      expect(res.parts).toEqual([word]);
      const counts = new Set(res.candidates.map((c) => c.length));
      expect(counts.size).toBeGreaterThanOrEqual(2);
    }
  });

  it('保护已有人工切点：关闭开关、词典缺词或建议冲突时不把 to / night 合回或静默覆盖；仅注音不改动英文', () => {
    // 1. 开关关闭时，singingSegments 保留已有词内切点 to / night
    expect(singingSegments('tonight', DEFAULT_TIMING_PREFERENCES, ['to', 'night'])).toEqual(['to', 'night']);

    // 2. 词典未收录时，即使开启英文切分也保留已有词内切点
    const split = (w: string, existing?: readonly string[]) =>
      splitPronunciation(w, dict, existing ? { existingParts: existing } : undefined);
    expect(singingSegments('starlight', { ...DEFAULT_TIMING_PREFERENCES, englishSyllables: true }, ['star', 'light'], split)).toEqual([
      'star',
      'light',
    ]);

    // 3. 已有非平凡人工切点与建议不同时，按冲突保护不批量覆盖
    const conflict = analyzeEnglishWord('tonight', dict, { existingParts: ['ton', 'ight'] });
    expect(conflict.status).toBe('protected');
    expect(conflict.conflict).toBe(true);
    expect(conflict.parts).toEqual(['ton', 'ight']);
    expect(conflict.proposedParts).toEqual(['to', 'night']);

    // 4. planner 中「仅注音」不改变英文切点，「切分并注音」开启英文开关产出 Beau/ti/ful + 空格 + Mu/sic 并统计英文词数
    const enLine: EditorLine = {
      id: 'en1',
      branchId: 'main',
      text: 'Beautiful Music',
      tokens: [
        { id: 't0', lineId: 'en1', text: 'Beautiful' },
        { id: 't1', lineId: 'en1', text: ' ' },
        { id: 't2', lineId: 'en1', text: 'Music' },
      ],
      ruby: [],
    };
    const furiganaOnly = planLinePhonetics({
      line: enLine,
      lineIndex: 0,
      action: 'furigana',
      prefs: { ...DEFAULT_TIMING_PREFERENCES, englishSyllables: true },
      overrides: [],
      userDictionary: [],
      dictAvailability: { japanese: true, english: true },
      englishDict: dict,
    });
    expect(furiganaOnly.tokens.map((t) => t.text)).toEqual(['Beautiful', ' ', 'Music']);

    const prepared = planLinePhonetics({
      line: enLine,
      lineIndex: 0,
      action: 'prepare',
      prefs: { ...DEFAULT_TIMING_PREFERENCES, englishSyllables: true },
      overrides: [],
      userDictionary: [],
      dictAvailability: { japanese: true, english: true },
      englishDict: dict,
    });
    expect(prepared.tokens.map((t) => t.text)).toEqual(['Beau', 'ti', 'ful', ' ', 'Mu', 'sic']);
    expect(prepared.stats.english).toEqual({ splitWords: 2, preservedWords: 0, pendingWords: 0 });
  });

  it('打轴态相邻拉丁音节词元连写不插空格，跨空格词元仍保持词间空隙', () => {
    const tokens = ['Beau', 'ti', 'ful', ' ', 'could', 'n’t', ' ', 'rock', '’n’', 'roll'];
    const line: EditorLine = {
      id: 's1',
      branchId: 'main',
      text: tokens.join(''),
      tokens: tokens.map((text, i) => ({ id: `s-${i}`, lineId: 's1', text })),
      ruby: [],
    };
    const meta = getLineTokenMeta(line);
    // Beau -> ti -> ful 连写
    expect(meta[0]?.hasNextLatin).toBe(true);
    expect(meta[1]?.hasNextLatin).toBe(true);
    expect(meta[2]?.hasNextLatin).toBe(false); // 后面是空格
    // could -> n’t 连写
    expect(meta[4]?.hasNextLatin).toBe(true);
    expect(meta[5]?.isLatin).toBe(true);
    // rock -> ’n’ -> roll 连写
    expect(meta[7]?.hasNextLatin).toBe(true);
    expect(meta[8]?.isLatin).toBe(true);
    expect(meta[8]?.hasNextLatin).toBe(true);
  });

  it('本地真实 CMUdict 覆盖率与人工核对集回归校验（无本地文件时自动跳过）', () => {
    const localCmuPath = resolve(import.meta.dirname, '../../../.local/cmudict-benchmark/cmudict.dict');
    if (!existsSync(localCmuPath)) return;

    const fullDict = parseCmu(readFileSync(localCmuPath, 'utf8'));
    let multiSylKeys = 0;
    let splitMulti = 0;
    let budgetExceeded = 0;
    for (const [key, prons] of fullDict) {
      if (!/^[a-z]+$/.test(key)) continue;
      const pv = prons[0]!.split(' ').filter((p) => /[012]$/.test(p)).length;
      if (pv < 2) continue;
      multiSylKeys++;
      const res = analyzeEnglishWord(key, fullDict);
      if (res.status === 'split') splitMulti++;
      else if (res.status === 'budget-exceeded') budgetExceeded++;
    }
    // 相对 65.9% 基线显著提升，且无超预算失控
    expect(splitMulti / multiSylKeys).toBeGreaterThan(0.92);
    expect(budgetExceeded).toBe(0);

    // 人工核对集
    const curatedExpected: Array<[string, string[]]> = [
      ['again', ['a', 'gain']],
      ['tonight', ['to', 'night']],
      ['little', ['lit', 'tle']],
      ['people', ['peo', 'ple']],
      ['heartbeat', ['heart', 'beat']],
      ['beautiful', ['beau', 'ti', 'ful']],
      ['music', ['mu', 'sic']],
      ['hello', ['hel', 'lo']],
      ['dreaming', ['dream', 'ing']],
      ['yesterday', ['yes', 'ter', 'day']],
      ['lonely', ['lone', 'ly']],
      ["couldn't", ['could', "n't"]],
      ["rock'n'roll", ['rock', "'n'", 'roll']],
    ];
    for (const [word, expected] of curatedExpected) {
      expect(splitPronunciation(word, fullDict), word).toEqual(expected);
    }
  });

  it('新导入 LRC 的逐字符默认切分（如 Y/e/a/h、b/e/a/u/t/i/f/u/l）不误判为人工切点，仍可正常合并与切分', () => {
    const dict = parseCmu(['beautiful B Y UW1 T AH0 F AH0 L', 'yeah Y AE1'].join('\n'));
    const perCharBeautiful = analyzeEnglishWord('beautiful', dict, {
      existingParts: ['b', 'e', 'a', 'u', 't', 'i', 'f', 'u', 'l'],
    });
    expect(perCharBeautiful.status).toBe('split');
    expect(perCharBeautiful.parts).toEqual(['beau', 'ti', 'ful']);
    expect(perCharBeautiful.conflict).toBeUndefined();

    const perCharYeah = analyzeEnglishWord('Yeah', dict, {
      existingParts: ['Y', 'e', 'a', 'h'],
    });
    expect(perCharYeah.status).toBe('monosyllable');
    expect(perCharYeah.parts).toEqual(['Yeah']);
  });
});
