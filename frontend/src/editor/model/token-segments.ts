// 字素工具，以及元数据创建器使用的分隔符输入校验。行内歌词切分直接使用字素位置。
const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/** Unicode 文本元素（用户看到的“一个字”）。 */
export function graphemes(text: string): string[] {
  return Array.from(segmenter.segment(text), (s) => s.segment);
}

/** 切分符号。 */
export const SEPARATOR = '|';

export type ParsedSegments = { ok: true; segments: string[] } | { ok: false; error: string };

/** 解析带“|”的输入：空片段忽略；去掉“|”后必须与正文完全一致，切分位置必须在文本元素边界上。 */
export function parseSegments(input: string, original: string): ParsedSegments {
  if (original.includes(SEPARATOR)) return { ok: false, error: `正文里含有“${SEPARATOR}”，不能用它标出切分位置` };
  const segments = input.split(SEPARATOR).filter((s) => s !== '');
  if (segments.join('') !== original) return { ok: false, error: `去掉“${SEPARATOR}”后必须与正文完全一致` };
  const boundaries = new Set<number>();
  let offset = 0;
  for (const g of graphemes(original)) boundaries.add((offset += g.length));
  offset = 0;
  for (const segment of segments.slice(0, -1)) {
    offset += segment.length;
    if (!boundaries.has(offset)) return { ok: false, error: '切分位置不能落在一个字的中间' };
  }
  return { ok: true, segments };
}
