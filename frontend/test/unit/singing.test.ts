import { describe, expect, it } from 'vitest';
import {
  analyzeLineLanguage,
  neighborTextsForLine,
  normalizeLanguageTag,
  resolveLanguageOverride,
} from '../../src/editor/phonetics/language';
import { AnalysisRun, singingSegments, validSegments, languageFor, readingText } from '../../src/editor/phonetics/singing';
import { detectSingingPreset, formatPresetExample, SINGING_PRESETS, splitJapaneseMora } from '../../src/editor/phonetics/mora-splitter';
import {
  DEFAULT_TIMING_PREFERENCES as prefs,
  loadLanguageOverrides,
  pruneDeletedBranchOverrides,
  resolveLanguageProjectKey,
  saveLanguageOverrides,
} from '../../src/editor/phonetics/timing-preferences';
import { detectLineDictionaryNeeds, planLinePhonetics } from '../../src/editor/phonetics/planner';
import type { EditorSession } from '../../src/editor/session/editor-session';

it.each(['きゃ/く','ファ/イ/ト','ス/ター','きょ/う','せ/ん/せ/い','ほ/ん/と/う','お/お/き/い','か/わ/い/い','き/っ/て','ほ/ん',
  'きょ/う/世/界/beautiful/（/Yeah/）', 'ｷｮ/ｳ/ /DON’T/ /café/！/中/文','か/、/ぁ/ /き/。/ょ'])('原文字素和演唱边界 %s', pattern => {
  const expected = pattern.split('/');
  expect(singingSegments(expected.join(''), prefs)).toEqual(expected);
});

const merged = { ...prefs, singing: { ...prefs.singing, long: true, repeat: true } };

it('预设与自定义规则，长音和重复元音只延长一次', () => {
  expect(detectSingingPreset(prefs.singing)).toBe('standard');
  for (const [id, rules] of Object.entries(SINGING_PRESETS)) expect(detectSingingPreset({ ...rules })).toBe(id);
  expect(detectSingingPreset(merged.singing)).toBe('custom');
  expect(splitJapaneseMora('ああああでいいきょうう', merged)).toEqual(['ああ','ああ','でい','い','きょう','う']);
  expect(splitJapaneseMora('きょうん', { singing: SINGING_PRESETS.compact })).toEqual(['きょうん']);
  expect(splitJapaneseMora('きゃー', { singing: SINGING_PRESETS.mora })).toEqual(['き','ゃ','ー']);
});

it.each([
  ['見/て/いる','見/て/い/る'], ['それで/いい','そ/れ/で/いい'], ['君/に/言い/たい','君/に/言/い/た/い'],
  ['涙/が/溢れる','涙/が/溢/れ/る'], ['あの/海','あ/の/海'], ['あの/うみ','あ/の/う/み'], ['きょう/うたう','きょう/う/た/う'],
])('演唱切分尊重词界 %s', (pattern, expected) => {
  const morphemeSurfaces = pattern.split('/');
  expect(singingSegments(morphemeSurfaces.join(''), merged, [], undefined, { morphemeSurfaces })).toEqual(expected.split('/'));
});

it('仅切分保护已有熟字训注音，忽略无效或重叠的保护区间', () => {
  const tokens = ['今日','大人','二人','ている'].map((text,i) => ({ text, id: String(i) }));
  const ruby = tokens.slice(0,3).map(t => ({ baseTokenId: t.id, segments: [] }));
  const line = { id: 'l', text: '今日大人二人ている', tokens, ruby };
  const run = new AnalysisRun({ state: { lines: [line] } } as unknown as EditorSession, 'branch');
  expect(run.split(merged, undefined, new Map([['l', ['今日大人二人','て','いる']]]))).toMatchObject([
    { segments: ['今日','大人','二人','て','い','る'] },
  ]);
  expect(singingSegments('𠮷abcきょう', merged, [], undefined, {
    morphemeSurfaces: ['𠮷abcきょ','い'], preserveRanges: [{ start:3,end:5 },{ start:1,end:3 },{ start:4,end:6 }],
  })).toEqual(['𠮷','a','bc','きょう']);
});

it.each(['目的 の場所','他人、誰か','我慢 できない','我々 の未来'])('含假名或日语特征的日文汉字不误遮盖 %s', text => {
  expect(readingText(text, [])).toBe(text);
  expect(analyzeLineLanguage(text).summary.kind).toBe('ja');
});

it('日语旧字体结合同行、相邻行与来源语言判断，保留原文并保护明确中文与手动设置', () => {
  for (const result of [
    analyzeLineLanguage('午前二時 水銀燈'),
    analyzeLineLanguage('水銀燈', { neighborTexts: ['朝が來る'] }),
    analyzeLineLanguage('水銀燈', { branchLanguage: 'ja-JP' }),
    analyzeLineLanguage('體と魂'),
    analyzeLineLanguage('學校の聲'),
  ]) {
    expect(result.summary.kind, result.text).toBe('ja');
    expect(result.maskedText).toBe(result.text);
    expect(result.hasEligibleJapanese).toBe(true);
  }
  for (const result of [
    analyzeLineLanguage('水銀燈'),
    analyzeLineLanguage('水銀燈', { neighborTexts: ['我們的愛'] }),
    analyzeLineLanguage('午後二時 水銀燈', { branchLanguage: 'zh-Hant' }),
    analyzeLineLanguage('體と魂', { overrides: { line: 'zh' } }),
    analyzeLineLanguage('我們的聲音', { branchLanguage: 'ja' }),
  ]) {
    expect(result.hasEligibleJapanese, result.text).toBe(false);
  }
  expect(analyzeLineLanguage('我愛你、燈を消す').maskedText).toBe('   、燈を消す');
});

it.each(['了解！','運命的！','的了我他会没着云泪愿','世界'])('无语境中日共用汉字标为待确认不静默注日语，有日语语境时完整保留 %s', text => {
  const noContext = analyzeLineLanguage(text);
  expect(noContext.summary.kind).toBe('ambiguous');
  expect(noContext.hasEligibleJapanese).toBe(false);
  expect(noContext.hasAmbiguousHan).toBe(true);

  const jaContext = analyzeLineLanguage(text, { branchLanguage: 'ja' });
  expect(jaContext.summary.kind).toBe('ja');
  expect(jaContext.hasEligibleJapanese).toBe(true);
  expect(readingText(text, [], 'ja')).toBe(text);
});

it('各类合并可单独关闭，语言覆盖按层级解析', () => {
  expect(singingSegments('きゃんきって', { ...prefs, singing: { ...prefs.singing, yoon: false, nasal: true, stop: true } })).toEqual(['き','ゃん','きっ','て']);
  expect(singingSegments('きょう', { ...prefs, groupKana: false })).toEqual(['き','ょ','う']);
  expect(validSegments('が', ['か','゙'])).toBe(false);
  expect(languageFor('世界', ['auto', 'zh','ja'])).toBe('zh');
  expect(languageFor('世界', [], 'ja')).toBe('ja');
  expect(languageFor('世界', [])).toBe('auto');
});

it('混合歌词仅向日语分析器提交日语片段，保留 UTF-16 范围', () => {
  expect(readingText('我爱你，きょう世界', [])).toBe('   ，きょう世界');
  expect(readingText('我爱你，きょう世界', ['ja'])).toBe('我爱你，きょう世界');
  expect(readingText('我爱你，きょう世界', ['zh'])).toBe('   ，きょう  ');
  expect(readingText('𠮷爱你，きょう世界', [])).toBe('    ，きょう世界');
  expect(languageFor('世界', [], 'ZH-CN')).toBe('zh');
  expect(languageFor('你かな', [], 'zh')).toBe('ja');
});

describe('片段级语言识别与混合语言处理（§2.1 & §2.2）', () => {
  it('Hello world 无来源语言识别为英语，不请求日语注音，仅由英文开关决定音节切分', () => {
    const analysis = analyzeLineLanguage('Hello world');
    expect(analysis.summary.kind).toBe('en');
    expect(analysis.summary.label).toBe('英语');
    expect(analysis.hasEligibleJapanese).toBe(false);
    expect(analysis.hasEligibleEnglish).toBe(true);

    const needsOff = detectLineDictionaryNeeds('Hello world', false, 'prepare', prefs, analysis.maskedText, [], analysis);
    expect(needsOff).toMatchObject({ needsJapanese: false, needsEnglish: false });

    const needsOn = detectLineDictionaryNeeds(
      'Hello world',
      false,
      'prepare',
      { ...prefs, englishSyllables: true },
      analysis.maskedText,
      [],
      analysis,
    );
    expect(needsOn).toMatchObject({ needsJapanese: false, needsEnglish: true });
  });

  it('我們的愛 与 心中的光 无来源语言判定为中文，不静默写日语读音', () => {
    for (const text of ['我們的愛', '心中的光']) {
      const analysis = analyzeLineLanguage(text);
      expect(analysis.summary.kind).toBe('zh');
      expect(analysis.hasEligibleJapanese).toBe(false);
      expect(analysis.maskedText).toBe(' '.repeat(text.length));
    }
  });

  it('无标点混合行「我爱你君の声」拆分为中文「我爱你」与日语「君の声」，只为日语段生成读音', () => {
    const analysis = analyzeLineLanguage('我爱你君の声');
    expect(analysis.summary.kind).toBe('mixed');
    expect(analysis.summary.label).toBe('中日混合');
    expect(analysis.segments.map((s) => [s.text, s.language, s.allowJapaneseRuby])).toEqual([
      ['我爱你', 'zh', false],
      ['君の声', 'ja', true],
    ]);
    expect(analysis.maskedText).toBe('   君の声');
    expect(analysis.maskedRanges).toEqual([
      { start: 0, end: 3, kind: 'skipped-language', reason: '中文片段' },
    ]);
  });

  it('「君の声 Beautiful Music」识别为日英混合，日语与英文独立处理并保留原空白', () => {
    const analysis = analyzeLineLanguage('君の声 Beautiful Music');
    expect(analysis.summary.kind).toBe('mixed');
    expect(analysis.summary.label).toBe('日英混合');
    expect(analysis.hasEligibleJapanese).toBe(true);
    expect(analysis.hasEligibleEnglish).toBe(true);
    expect(analysis.segments.map((s) => [s.text, s.language])).toEqual([
      ['君の声', 'ja'],
      [' ', 'neutral'],
      ['Beautiful', 'en'],
      [' ', 'neutral'],
      ['Music', 'en'],
    ]);
  });

  it('来源语言标签规范化兼容 zh_CN / zh-Hant-TW / ja_JP / en_US', () => {
    expect(normalizeLanguageTag('zh_CN')).toBe('zh');
    expect(normalizeLanguageTag('zh-Hant-TW')).toBe('zh');
    expect(normalizeLanguageTag('JA_JP')).toBe('ja');
    expect(normalizeLanguageTag('en_US')).toBe('en');

    expect(analyzeLineLanguage('世界', { branchLanguage: 'zh_CN' }).summary.kind).toBe('zh');
    expect(analyzeLineLanguage('世界', { branchLanguage: 'zh-CN' }).summary.kind).toBe('zh');
    expect(analyzeLineLanguage('世界', { branchLanguage: 'ja_JP' }).summary.kind).toBe('ja');
    expect(analyzeLineLanguage('世界', { branchLanguage: '' }).summary.kind).toBe('ambiguous');
  });

  it('中性内容（123…、♪！？）与暂不支持语言（纯韩文）保留原文且不请求任何词典', () => {
    for (const [text, expectedKind] of [
      ['123…', 'neutral'],
      ['안녕하세요', 'unsupported'],
      ['♪！？', 'neutral'],
    ] as const) {
      const analysis = analyzeLineLanguage(text);
      expect(analysis.summary.kind).toBe(expectedKind);
      expect(analysis.hasEligibleJapanese).toBe(false);
      expect(analysis.hasEligibleEnglish).toBe(false);
      const needs = detectLineDictionaryNeeds(
        text,
        false,
        'prepare',
        { ...prefs, englishSyllables: true },
        analysis.maskedText,
        [],
        analysis,
      );
      expect(needs).toEqual({ needsJapanese: false, needsEnglish: false, wantsJapaneseMorphemes: false });
    }
  });

  it('单拉丁字母、缩写词（U.S.A.）与强制日语下的纯拉丁串不误请求词典或套日语注音', () => {
    for (const text of ['a', 'X', 'U.S.A.', 'TV']) {
      const analysis = analyzeLineLanguage(text);
      expect(analysis.hasEligibleEnglish).toBe(false);
      expect(analysis.hasEligibleJapanese).toBe(false);
    }
    const forcedJaLatin = analyzeLineLanguage('Beautiful Music', { overrides: ['ja'] });
    expect(forcedJaLatin.hasEligibleJapanese).toBe(false);
    expect(forcedJaLatin.hasEligibleEnglish).toBe(true);
  });

  it('三级覆盖继承说明清晰，相邻行弱证据在当前行与整个来源下产出完全一致的结果', () => {
    expect(resolveLanguageOverride({ line: 'zh', branch: 'ja', project: 'en' })).toEqual({
      effective: 'zh',
      source: 'line',
      label: '当前行强制中文',
    });
    expect(resolveLanguageOverride({ line: 'auto', branch: 'ja', project: 'en' })).toEqual({
      effective: 'ja',
      source: 'branch',
      label: '继承来源设置：强制日语',
    });
    expect(resolveLanguageOverride({ line: 'auto', branch: 'auto', project: 'en' })).toEqual({
      effective: 'en',
      source: 'project',
      label: '继承工程设置：强制英语',
    });

    const branchLines = [
      { id: 'l1', branchId: 'main', text: '君の声', tokens: [{ id: 't1', lineId: 'l1', text: '君の声' }], ruby: [] },
      { id: 'l2', branchId: 'main', text: '世界', tokens: [{ id: 't2', lineId: 'l2', text: '世界' }], ruby: [] },
    ];
    const neighbors = neighborTextsForLine(branchLines, 1);
    const singlePlan = planLinePhonetics({
      line: branchLines[1]!,
      lineIndex: 1,
      action: 'prepare',
      prefs,
      overrides: [],
      neighborTexts: neighbors,
      userDictionary: [],
      dictAvailability: { japanese: true, english: false },
    });
    const branchPlan = planLinePhonetics({
      line: branchLines[1]!,
      lineIndex: 1,
      action: 'prepare',
      prefs,
      overrides: [],
      neighborTexts: neighborTextsForLine(branchLines, 1),
      userDictionary: [],
      dictAvailability: { japanese: true, english: false },
    });
    expect(singlePlan.languageAnalysis.summary.kind).toBe('ja');
    expect(singlePlan.languageAnalysis).toEqual(branchPlan.languageAnalysis);
  });

  it('工程语言覆盖按稳定路径/会话 ID 隔离：同名工程互不串用，重新打开路径保留，删来源自动清理', () => {
    const unsavedA = resolveLanguageProjectKey({ projectSessionId: 'sess-a', hasPath: false });
    const unsavedB = resolveLanguageProjectKey({ projectSessionId: 'sess-b', hasPath: false });
    expect(unsavedA).toEqual({ key: 'session:sess-a', persistent: false });
    expect(unsavedB).toEqual({ key: 'session:sess-b', persistent: false });
    expect(unsavedA.key).not.toBe(unsavedB.key);

    // 同名未保存工程互不串用
    saveLanguageOverrides(unsavedA.key, { project: 'zh', 'branch:b1': 'en', 'line:b1:l1': 'ja' }, { persistent: false });
    expect(loadLanguageOverrides(unsavedA.key, { persistent: false })).toEqual({
      project: 'zh',
      'branch:b1': 'en',
      'line:b1:l1': 'ja',
    });
    expect(loadLanguageOverrides(unsavedB.key, { persistent: false })).toEqual({});

    // 不同路径的同名已保存工程隔离，重新打开同路径可恢复
    const savedA = resolveLanguageProjectKey({ projectSessionId: 's1', hasPath: true, displayPath: '/songs/a/song.mkg' });
    const savedB = resolveLanguageProjectKey({ projectSessionId: 's2', hasPath: true, displayPath: '/songs/b/song.mkg' });
    expect(savedA.persistent).toBe(true);
    expect(savedA.key).not.toBe(savedB.key);

    // 删除来源后清理失效的 branch 与 line 覆盖，保留工程级和有效来源覆盖
    const pruned = pruneDeletedBranchOverrides(
      { project: 'ja', 'branch:b1': 'zh', 'line:b1:l1': 'en', 'branch:deleted': 'zh', 'line:deleted:l9': 'en' },
      new Set(['b1']),
    );
    expect(pruned).toEqual({ project: 'ja', 'branch:b1': 'zh', 'line:b1:l1': 'en' });

    // 清理测试写入
    saveLanguageOverrides(unsavedA.key, {}, { persistent: false });
  });
});

describe('词界与演唱切点区分、预设示例一致性与字素保真（§5）', () => {
  it('紧凑模式允许动词意志形合拍（行 / こう、見 / よう），同时严格保留硬词界（見 / て / い / る、あ / の / う / み）', () => {
    const compact = { ...prefs, singing: SINGING_PRESETS.compact };
    const standard = { ...prefs, singing: SINGING_PRESETS.standard };

    // 动词意志形：NAIST-jdic 切分为 行こ(動詞) + う(助動詞)
    expect(
      singingSegments('行こう', compact, [], undefined, {
        morphemes: [
          { surface_form: '行こ', pos: '動詞' },
          { surface_form: 'う', pos: '助動詞' },
        ],
      }),
    ).toEqual(['行', 'こう']);
    expect(
      singingSegments('行こう', standard, [], undefined, {
        morphemes: [
          { surface_form: '行こ', pos: '動詞' },
          { surface_form: 'う', pos: '助動詞' },
        ],
      }),
    ).toEqual(['行', 'こ', 'う']);

    expect(
      singingSegments('見よう', compact, [], undefined, {
        morphemes: [
          { surface_form: '見よ', pos: '動詞' },
          { surface_form: 'う', pos: '助動詞' },
        ],
      }),
    ).toEqual(['見', 'よう']);

    // 非意志形硬词界：見ている、あのうみ 绝不跨词界合拍
    expect(
      singingSegments('見ている', compact, [], undefined, {
        morphemes: [
          { surface_form: '見', pos: '動詞' },
          { surface_form: 'て', pos: '助詞' },
          { surface_form: 'いる', pos: '動詞' },
        ],
      }),
    ).toEqual(['見', 'て', 'い', 'る']);

    expect(
      singingSegments('あのうみ', compact, [], undefined, {
        morphemes: [
          { surface_form: 'あの', pos: 'フィラー' },
          { surface_form: 'うみ', pos: '名詞' },
        ],
      }),
    ).toEqual(['あ', 'の', 'う', 'み']);
  });

  it('预设示例由实际规则生成并与分拍器输出严格一致（含 音楽 → おん | が | く）', () => {
    expect(formatPresetExample('standard')).toBe('見ている → 見 | て | い | る');
    expect(formatPresetExample('compact')).toBe('音楽 → おん | が | く');
    expect(formatPresetExample('mora')).toBe('きゃー → き | ゃ | ー');
    expect(splitJapaneseMora('おんがく', { singing: SINGING_PRESETS.compact })).toEqual(['おん', 'が', 'く']);
  });

  it('所有预设满足原文拼接、非空与字素边界校验（半角假名、组合浊点、中英日混合、表情、手工切点）', () => {
    const samples = [
      'ｷｮｳｶﾞｰ',
      'か\u3099ーは\u309a',
      '我爱你君の声 Beautiful Music',
      '👨‍👩‍👧‍👦きょう🎵世界',
      'tonight',
    ];
    for (const presetId of ['standard', 'compact', 'mora'] as const) {
      const p = { ...prefs, groupKana: presetId !== 'mora', singing: SINGING_PRESETS[presetId] };
      for (const sample of samples) {
        const existing = sample === 'tonight' ? ['to', 'night'] : [];
        const parts = singingSegments(sample, p, existing);
        expect(validSegments(sample, parts), `${presetId}:${sample}`).toBe(true);
        expect(parts.every((part) => part.length > 0)).toBe(true);
        if (sample === 'tonight') expect(parts).toEqual(['to', 'night']);
      }
    }
    // 组合浊点在无 singing 规则路径下也不拆分基字与组合音标
    expect(splitJapaneseMora('か\u3099ー')).toEqual(['か\u3099', 'ー']);
  });

  it('无标点中日混合多区间识别：支持中文位于开头、中间、末尾、多次切换以及紧邻假名，且不拆坏日语送假名', () => {
    const cases: Array<[string, Array<[string, string, boolean]>]> = [
      [
        '我爱你君の声',
        [
          ['我爱你', 'zh', false],
          ['君の声', 'ja', true],
        ],
      ],
      [
        '君の声我爱你',
        [
          ['君の声', 'ja', true],
          ['我爱你', 'zh', false],
        ],
      ],
      [
        '我爱你あの空',
        [
          ['我爱你', 'zh', false],
          ['あの空', 'ja', true],
        ],
      ],
      [
        '君の声我爱你君の声',
        [
          ['君の声', 'ja', true],
          ['我爱你', 'zh', false],
          ['君の声', 'ja', true],
        ],
      ],
      [
        '光る我爱你光る',
        [
          ['光る', 'ja', true],
          ['我爱你', 'zh', false],
          ['光る', 'ja', true],
        ],
      ],
      [
        '愛してる我爱你',
        [
          ['愛してる', 'ja', true],
          ['我爱你', 'zh', false],
        ],
      ],
    ];

    for (const [text, expected] of cases) {
      const analysis = analyzeLineLanguage(text);
      expect(analysis.segments.map((s) => s.text).join(''), text).toBe(text);
      expect(analysis.maskedText.length, text).toBe(text.length);
      expect(
        analysis.segments.map((s) => [s.text, s.language, s.allowJapaneseRuby]),
        text,
      ).toEqual(expected);
      expect(analysis.summary.kind, text).toBe('mixed');
    }
  });

  it('修正中文特征词表与繁体字表误伤：永遠/一切/不要/所有/不能/一起/飾らない/栄養/這い上がる 等在日语语境下正确识别为日语，明确中文场景不受影响', () => {
    // 1. 来源语言为 ja 时，中日共用词（永遠/一切/不要/所有/不能/一起）均为日语且允许注音
    for (const word of ['永遠', '一切', '不要', '所有', '不能', '一起']) {
      const jaRes = analyzeLineLanguage(word, { branchLanguage: 'ja' });
      expect(jaRes.summary.kind, `ja:${word}`).toBe('ja');
      expect(jaRes.hasEligibleJapanese, `ja:${word}`).toBe(true);

      // 无任何语境时进入待确认，不强判为中文
      const autoRes = analyzeLineLanguage(word);
      expect(autoRes.summary.kind, `auto:${word}`).toBe('ambiguous');
      expect(autoRes.hasAmbiguousHan, `auto:${word}`).toBe(true);

      // 来源语言为 zh 时判定为中文
      const zhRes = analyzeLineLanguage(word, { branchLanguage: 'zh' });
      expect(zhRes.summary.kind, `zh:${word}`).toBe('zh');
      expect(zhRes.hasEligibleJapanese, `zh:${word}`).toBe(false);
    }

    // 2. 含日语假名的常见日语歌词词组（即使未设 branchLanguage）完整保持日语，不得拆出中文段
    for (const phrase of [
      '永遠不滅の愛',
      '永遠君と',
      '一切合切の夢',
      '飾らない笑顔',
      '這い上がる',
      '一直線に走る',
      '運命的愛の歌',
      '奇跡的瞬間が',
    ]) {
      const res = analyzeLineLanguage(phrase);
      expect(res.summary.kind, phrase).toBe('ja');
      expect(res.maskedRanges, phrase).toEqual([]);
      expect(res.hasEligibleJapanese, phrase).toBe(true);
    }

    // 3. 日语常用汉字 飾/養/顧/龍/澤 在 ja 来源下绝不误判为繁体中文
    for (const jpWord of ['装飾', '栄養', '回顧', '龍神', '沢と澤']) {
      const res = analyzeLineLanguage(jpWord, { branchLanguage: 'ja' });
      expect(res.summary.kind, jpWord).toBe('ja');
      expect(res.hasEligibleJapanese, jpWord).toBe(true);
    }

    // 4. 明确中文场景（无语境）继续可靠判为中文并遮盖
    for (const cn of ['我爱你', '我們的愛', '心中的光', '這是一個夢']) {
      const res = analyzeLineLanguage(cn);
      expect(res.summary.kind, cn).toBe('zh');
      expect(res.hasEligibleJapanese, cn).toBe(false);
      expect(res.maskedRanges.length, cn).toBeGreaterThan(0);
    }
  });
});
