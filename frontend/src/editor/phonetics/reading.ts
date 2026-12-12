import { graphemes } from '../model/token-segments';
import type { FuriganaSpan } from './japanese-furigana';
import { katakanaToHiragana, splitJapaneseMora, type MoraSplitOptions } from './mora-splitter';

export type Readings = Record<string, string[]>;

/** 从已经解压的 Kuromoji 词条表中只索引单汉字的读音。 */
export function indexReadings(data: string): Readings {
  const result: Readings = { 世: ['せ'] };
  for (const match of data.matchAll(/(?:^|\0)(\p{Script=Han}),(?:[^,\0]*,){7}([ァ-ヺー]+)/gu)) {
    const values = result[match[1]!] ??= [];
    const reading = katakanaToHiragana(match[2]!);
    if (!values.includes(reading)) values.push(reading);
  }
  return result;
}

/** 搜索完整读音路径。歧义部分保留词块，绝不按长度均分。 */
export function alignReading(span: FuriganaSpan, index: Readings, options: MoraSplitOptions): FuriganaSpan[] {
  const chars = graphemes(span.surface);
  if (span.source !== 'kuromoji' || !span.rubySegments || chars.length < 2 || chars.length > 32 || !/^\p{Script=Han}+$/u.test(span.surface)) return [span];
  const sound = span.rubySegments.join('');
  const candidates = chars.map((char, i) => {
    const values = index[char === '々' ? chars[i-1]! : char] ?? [];
    const set = new Set(values);
    if (i) for (const v of values) if (/^[かきくけこさしすせそたちつてとはひふへほ]/u.test(v)) set.add((v[0] + '\u3099').normalize() + v.slice(1));
    return [...set];
  });
  const paths: string[][] = [];
  let budget = 1024;
  function visit(i: number, rest: string, path: string[]) {
    if (--budget < 0) return;
    if (i === chars.length) {
      if (!rest) paths.push(path);
      return;
    }
    for (const s of candidates[i]!) if (rest.startsWith(s)) visit(i + 1, rest.slice(s.length), [...path, s]);
  }
  visit(0, sound, []);
  if (!paths.length || budget < 0) return [span];
  const part = (surface: string, reading: string) => ({ ...span, surface, rubySegments: splitJapaneseMora(reading, options) });
  const first = paths[0]!;
  const fixed = (i: number) => paths.every(p => p[i] === first[i]);
  let a = 0, b = chars.length;
  while (a < b && fixed(a)) a++;
  while (b > a && fixed(b-1)) b--;
  const single = (c: string,i: number) => part(c, first[i]!);
  return [...chars.slice(0,a).map(single), ...(b > a ? [part(chars.slice(a,b).join(''), first.slice(a,b).join(''))] : []),
    ...chars.slice(b).map((c,i) => single(c,b+i))];
}
