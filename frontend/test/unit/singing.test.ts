import { expect, it } from 'vitest';
import { AnalysisRun, singingSegments, validSegments, languageFor, readingText } from '../../src/editor/phonetics/singing';
import { detectSingingPreset, SINGING_PRESETS, splitJapaneseMora } from '../../src/editor/phonetics/mora-splitter';
import type { EditorSession } from '../../src/editor/session/editor-session';
import { DEFAULT_TIMING_PREFERENCES as prefs } from '../../src/editor/phonetics/timing-preferences';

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

it.each(['目的 の場所','他人、誰か','我慢 できない','我々 の未来','了解！','運命的！','的了我他会没着云泪愿'])('日文汉字不误遮盖 %s', text => {
  expect(readingText(text, [])).toBe(text);
});

it('各类合并可单独关闭，语言覆盖按层级解析', () => {
  expect(singingSegments('きゃんきって', { ...prefs, singing: { ...prefs.singing, yoon: false, nasal: true, stop: true } })).toEqual(['き','ゃん','きっ','て']);
  expect(singingSegments('きょう', { ...prefs, groupKana: false })).toEqual(['き','ょ','う']);
  expect(validSegments('が', ['か','゙'])).toBe(false);
  expect(languageFor('世界', ['auto', 'zh','ja'])).toBe('zh');
  expect(languageFor('世界', [])).toBe('ja');
});

it('混合歌词仅向日语分析器提交日语片段，保留 UTF-16 范围', () => {
  expect(readingText('我爱你，きょう世界', [])).toBe('   ，きょう世界');
  expect(readingText('我爱你，きょう世界', ['ja'])).toBe('我爱你，きょう世界');
  expect(readingText('我爱你，きょう世界', ['zh'])).toBe('   ，きょう  ');
  expect(readingText('𠮷爱你，きょう世界', [])).toBe('    ，きょう世界');
  expect(languageFor('世界', [], 'ZH-CN')).toBe('zh');
  expect(languageFor('你かな', [], 'zh')).toBe('ja');
});
