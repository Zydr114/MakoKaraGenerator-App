import { graphemes } from '../model/token-segments';
import type { FuriganaSpan } from './japanese-furigana';
import { katakanaToHiragana, splitJapaneseMora, type MoraSplitOptions } from './mora-splitter';

export type Readings = Record<string, string[]>;
export type StaticKanjiReadingLookup = (kanji: string) => readonly string[];

const EMPTY_READINGS: readonly string[] = [];
const NO_STATIC_READINGS: StaticKanjiReadingLookup = () => EMPTY_READINGS;

export const SIMPLIFIED_CN_ONLY_RE = /[们这说爱吗你她么为对发时还让给过听梦风辉个从谁请谢欢飞话语词记忆终结开关问间门见现观觉认识变动无长东车电红蓝绿伤离难绝气样经总连远边进运选错钟镜闪阳阴际隐响页顺颗题颜马鸟鸣]/u;

export function isSimplifiedChineseOnlyChar(ch: string): boolean {
  return ch.length === 1 && SIMPLIFIED_CN_ONLY_RE.test(ch);
}

export function containsSimplifiedChineseOnly(text: string): boolean {
  return SIMPLIFIED_CN_ONLY_RE.test(text);
}

export function fallbackSingleKanjiReading(
  kanji: string,
  index: Readings,
  lookupStatic: StaticKanjiReadingLookup = NO_STATIC_READINGS,
): string | undefined {
  // 孤立的迭字符 々 缺少前字依据，绝不猜读
  if (kanji === '々' || graphemes(kanji).length !== 1 || !/^\p{Script=Han}$/u.test(kanji)) return;
  const indexed = [...new Set(index[kanji] ?? [])];
  if (indexed.length === 1) return indexed[0];
  const readings = lookupStatic(kanji);
  return readings.length === 1 ? readings[0] : undefined;
}

/** 从已经解压的 Kuromoji 词条表中只索引单汉字的读音。 */
export function indexReadings(data: string): Readings {
  const result: Readings = {};
  for (const match of data.matchAll(/(?:^|\0)(\p{Script=Han}),(?:[^,\0]*,){7}([ァ-ヺー]+)/gu)) {
    const values = result[match[1]!] ??= [];
    const reading = katakanaToHiragana(match[2]!);
    if (!values.includes(reading)) values.push(reading);
  }
  return result;
}

/** 搜索完整读音路径。歧义部分保留词块，绝不按长度均分。 */
export function alignReading(
  span: FuriganaSpan,
  index: Readings,
  options: MoraSplitOptions,
  lookupStatic: StaticKanjiReadingLookup = NO_STATIC_READINGS,
): FuriganaSpan[] {
  const chars = graphemes(span.surface);
  if (span.source !== 'kuromoji' || !span.rubySegments || chars.length < 2 || chars.length > 32 || !/^\p{Script=Han}+$/u.test(span.surface)) return [span];
  // 词首为 々 时缺乏前字依据，不执行单字拆分
  if (chars[0] === '々') return [span];
  const sound = span.rubySegments.join('');
  const candidates = chars.map((char, i) => {
    const key = char === '々' && i > 0 ? chars[i - 1]! : char;
    // 々 必须复用前字汉字；若前字本身不是有效汉字（如 々々），不猜读
    const baseValues = char === '々' && key === '々' ? new Set<string>() : new Set([...lookupStatic(key), ...(index[key] ?? [])]);
    const set = new Set(baseValues);
    // 数字与量词可被词典拆开（「一」+「分間」）。整词已明确读作半浊音时也允许首字参与对齐。
    if (i > 0 || /^[ぱぴぷぺぽ]/u.test(sound)) for (const v of baseValues) {
      if (i > 0 && /^[かきくけこさしすせそたちつてとはひふへほ]/u.test(v)) set.add((v[0] + '\u3099').normalize('NFC') + v.slice(1));
      if (/^[はひふへほ]/u.test(v)) set.add((v[0] + '\u309a').normalize('NFC') + v.slice(1));
    }
    const sokuonSet = new Set<string>();
    if (i < chars.length - 1) {
      for (const v of set) if (v.length >= 2 && /[くつきち]$/u.test(v)) sokuonSet.add(v.slice(0, -1) + 'っ');
      if (key === '十' && set.has('じゅう')) sokuonSet.add('じっ').add('じゅっ');
    }
    return { set, sokuonSet };
  });
  const paths: string[][] = [];
  let budget = 1024;
  function visit(i: number, rest: string, path: string[]) {
    if (--budget < 0) return;
    if (i === chars.length) {
      if (!rest) paths.push(path);
      return;
    }
    const { set, sokuonSet } = candidates[i]!;
    for (const s of set) if (rest.startsWith(s)) visit(i + 1, rest.slice(s.length), [...path, s]);
    for (const s of sokuonSet) {
      if (rest.startsWith(s) && /^[かきくけこさしすせそたちつてとぱぴぷぺぽ]/u.test(rest[s.length] ?? '')) {
        visit(i + 1, rest.slice(s.length), [...path, s]);
      }
    }
  }
  visit(0, sound, []);
  if (!paths.length || budget < 0) return [span];
  const part = (surface: string, reading: string) => ({
    ...span,
    surface,
    isKanji: true,
    ...(surface === '々' ? { iterationHasBasis: true } : {}),
    rubySegments: splitJapaneseMora(reading, { ...options, isKanjiBase: true }),
  });
  const first = paths[0]!;
  const fixed = (i: number) => paths.every(p => p[i] === first[i]);
  let a = 0, b = chars.length;
  while (a < b && fixed(a)) a++;
  while (b > a && fixed(b-1)) b--;
  const single = (c: string,i: number) => part(c, first[i]!);
  return [...chars.slice(0,a).map(single), ...(b > a ? [part(chars.slice(a,b).join(''), first.slice(a,b).join(''))] : []),
    ...chars.slice(b).map((c,i) => single(c,b+i))];
}
