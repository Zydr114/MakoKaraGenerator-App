// 日语自动注音引擎：
// - 本地用户读音词典最高优先级覆盖（最长匹配）；
// - 送假名剥离（見よう -> 見[み] + よう、思い出 -> 思[おも] + い + 出[で]、取り戻す -> 取[と] + り + 戻[も・ど] + す）；
// - 熟字训与复合汉字词识别（二人 -> 二人[ふ・た・り]、大人 -> 大人[お・と・な]）；
// - 默认按标准日语 Mora 分拍，支持「合并汉字内长音/拨音」开关；
// - 通过 Web Worker 懒加载 @patdx/kuromoji，主线程零阻塞。

import type { ProjectEditCommand } from '../../protocol';
import { alignReading, fallbackSingleKanjiReading, type Readings, type StaticKanjiReadingLookup } from './reading';
import { graphemes } from '../model/token-segments';
import { lineHasChildTiming } from '../lyrics/timing-keymap';
import type { EditorLine } from '../model/lyrics';
import { rubyOf } from '../model/ruby-segments';
import { containsKanji } from '../model/token-semantics';
import { katakanaToHiragana, splitJapaneseMora, type MoraSplitOptions } from './mora-splitter';
import { normalizeUserEntries, type UserDictionaryEntry } from './user-dictionary';
import { japaneseLookupText } from './japanese-variants';
import type {
  DictCapabilities,
  FuriganaWorkerMorpheme,
  FuriganaWorkerRequest,
  FuriganaWorkerResponse,
  ReadingCandidateInfo,
  ReadingCandidateSource,
} from './japanese-furigana.worker';
export type { DictCapabilities } from './japanese-furigana.worker';
export { extractNextJapaneseContext, type ReadingCandidateInfo, type ReadingCandidateSource } from './kuromoji-reanalysis';

export interface FuriganaReadingCandidate {
  segments: string[];
  source: ReadingCandidateSource;
  note?: string;
  surface?: string;
}

export interface FuriganaSpan {
  surface: string;
  /** 无注音时省略（如假名、送假名、英数、空白标点）。 */
  rubySegments?: string[];
  isKanji: boolean;
  source: 'user-dict' | 'kuromoji' | 'kanji-fallback' | 'none';
  /** 由语言识别有意跳过（如中文/强制非日语区间），不计为日语漏注。 */
  intentionallySkipped?: boolean;
  /** 语言归属待确认（如无语境的中日共用汉字），单独统计而不计为日语漏注。 */
  ambiguousLanguage?: boolean;
  skipReason?: string;
  /** 由整词单字对齐确认存在前字汉字依据的迭字符（如 時々、日々、人々 中的 々）。 */
  iterationHasBasis?: boolean;
  /** 词典/语境保留的备选读音拍列表（供待确认展示与第二部分音频评分共用）。 */
  readingCandidates?: string[][];
  /** 结构化候选读音明细（含来源、说明及备选分词表层形式，供 UI 核对与 CTC 评分复用）。 */
  readingCandidateDetails?: FuriganaReadingCandidate[];
  /** 是否存在值得用户关注核对的读音歧义。 */
  needsConfirmation?: boolean;
  confirmationReason?: string;
}

export interface TextRange {
  start: number;
  end: number;
}

export interface PauseClauseSegment {
  start: number;
  end: number;
  text: string;
  isPause: boolean;
}

// 日语短语停顿分隔符：全角空格、连续空白、以及破折号/水平线（排除英文连字符 '-' 与片假名长音符 'ー' U+30FC）
const JAPANESE_PAUSE_RE = /(\u3000+|[ \t]{2,}|[―—─━–]+|\u2014+|\u2015+)/gu;

/**
 * 仅在日语分析副本中将明确的短语间隔切分为独立停顿边界，保留可逆 UTF-16 坐标映射，
 * 并严格排除语言遮盖生成的空格区间、英文连字符 `-` 与长音符 `ー`。
 */
export function splitJapanesePauseClauses(
  text: string,
  maskedRanges: readonly TextRange[] = [],
): PauseClauseSegment[] {
  if (!text) return [];
  const overlapsMasked = (start: number, end: number) =>
    maskedRanges.some((r) => r.start < end && r.end > start);

  const segments: PauseClauseSegment[] = [];
  let cursor = 0;
  for (const match of text.matchAll(JAPANESE_PAUSE_RE)) {
    const start = match.index ?? 0;
    const matched = match[0]!;
    const end = start + matched.length;
    if (overlapsMasked(start, end)) continue;
    if (start > cursor) {
      segments.push({ start: cursor, end: start, text: text.slice(cursor, start), isPause: false });
    }
    segments.push({ start, end, text: matched, isPause: true });
    cursor = end;
  }
  if (cursor < text.length) {
    segments.push({ start: cursor, end: text.length, text: text.slice(cursor), isPause: false });
  }
  return segments;
}

const TEMPORAL_WORDS_BEFORE_KIMI = new Set([
  '今', 'いつか', 'いつ', '昨日', '今日', '明日', '毎日', 'いつも', 'ずっと',
  'また', 'もう', 'まだ', 'ただ', 'なぜ', 'もし', 'もしも', 'きっと', 'そっと',
  'やっと', 'ふと', 'いま', 'やがて', 'ついに', 'いまも', 'いまは', 'いまなら',
  '日', '夜', '朝', '昼', '夕方', '今夜', '今朝', '昨夜', '翌日', '瞬間',
  '季節', '春', '夏', '秋', '冬', '時', '時間', '未来', '過去', '永遠', '世界',
]);

const TEMPORAL_SUFFIX_RE = /(?:日|夜|朝|時|年|月|頃|瞬間|季節)$/u;

const PERSON_NAME_BEFORE_KUN = new Set([
  '田中', '太郎', '佐藤', '鈴木', '山田', '高橋', '伊藤', '渡辺', '中村', '小林',
  '加藤', '吉田', '山本', '松本', '井上', '木村', '林', '斎藤', '清水', '山口',
  '花子', '健太', '一郎', '二郎', '三郎', '四郎', '五郎', '翔太', '大輔', '拓也',
  '直樹', '陽介', '和也', '達也', '健', '誠', '翔', '蓮', '悠', '陸', '颯',
]);

const NON_PERSON_POS_BEFORE_KIMI = new Set([
  '助詞', '動詞', '形容詞', '副詞', '接続詞', '感動詞', '連体詞', '記号', '助動詞', 'フィラー',
]);

const NUMERAL_PREFIX_BEFORE_NIN = /^(?:[一二三四五六七八九十百千万億兆〇零0-9０-９第約数何毎全]+)$/u;
const FIXED_SINO_SUFFIX_AFTER_HITORI = /^(?:前|称|乗|役|掛|組|羽織|連|三脚|分|当|当たり)/u;

// NAIST 常把数字和量词作为独立名词。只处理已知的量词读法，避免影响「一分（ぶん）」等异读。
// 每项依次为原音、促音后的读法和「三」后的读法。
const COUNTER_READINGS: Readonly<Record<string, readonly [string, string, string]>> = {
  発: ['ハツ', 'パツ', 'パツ'], 歩: ['ホ', 'ポ', 'ポ'], 分: ['フン', 'プン', 'プン'],
  本: ['ホン', 'ポン', 'ボン'], 匹: ['ヒキ', 'ピキ', 'ビキ'], 杯: ['ハイ', 'パイ', 'バイ'],
  回: ['カイ', 'カイ', 'カイ'], 個: ['コ', 'コ', 'コ'], 曲: ['キョク', 'キョク', 'キョク'],
  分間: ['フンカン', 'プンカン', 'プンカン'],
};

function preferReading(word: FuriganaWorkerMorpheme, reading: string, note: string): void {
  if (!word.reading || word.reading === reading) return;
  const alternatives: ReadingCandidateInfo[] = word.candidateInfos ??
    (word.candidates ?? [word.reading]).map((value) => ({ reading: value, source: 'kuromoji' }));
  word.reading = reading;
  word.candidateInfos = [
    { reading, source: 'context-rule', note },
    ...alternatives.filter((candidate) => candidate.reading !== reading),
  ];
  word.candidates = word.candidateInfos.map((candidate) => candidate.reading);
}

function resolveCounter(words: readonly FuriganaWorkerMorpheme[], index: number): void {
  const number = words[index]!;
  const counter = words[index + 1]!;
  const sounds = COUNTER_READINGS[counter.surface_form];
  if (!sounds || !number.reading || counter.reading !== sounds[0] || number.pos !== '名詞' || counter.pos !== '名詞') return;
  if (number.pos_detail_1 === '人名' || counter.pos_detail_1 === '人名' ||
      number.pos_detail_1 === '固有名詞' || counter.pos_detail_1 === '固有名詞') return;
  if (counter.surface_form === '分' && /^[一二三四五六七八九十]$/u.test(number.surface_form)) {
    const suffix = (words[index + 2]?.surface_form ?? '') + (words[index + 3]?.surface_form ?? '');
    if (words[index - 1]?.surface_form === '割' || /^(?:音符|休符|咲き|[一二三四五六七八九]厘)/u.test(suffix)) {
      preferReading(counter, 'ブ', '音符与比例单位');
      return;
    }
    if (/^の[一二三四五六七八九十]/u.test(suffix)) {
      preferReading(counter, 'ブン', '分数表达');
      return;
    }
  }
  if (number.surface_form === '三' && number.reading === 'サン') {
    preferReading(counter, sounds[2], '数量词音变');
  } else if ((number.surface_form === '一' && number.reading === 'イチ') ||
      (number.surface_form === '六' && number.reading === 'ロク') ||
      (number.surface_form === '八' && number.reading === 'ハチ')) {
    preferReading(number, number.reading.slice(0, -1) + 'ッ', '数量词促音');
    preferReading(counter, sounds[1], '数量词半浊音');
  }
}

/**
 * 在送假名剥离与单字对齐之前，基于词形与相邻语境解决整词读音并保留候选列表：
 * - 常见人数表达「一人」「二人」合并为 `ヒトリ`/`フタリ`（排除复合数字与固定词如 `十二人`、`二人三脚`、`一人前`）；
 * - 时间表达/非人名语境后的独立「君」由 `クン` 纠正为 `キミ` 并保留备选（保留 `田中君`、`太郎君`、`諸君`、`君子`、`君達`）；
 * - 孤立迭字符 `々` 清除无依据读音，绝不猜读。
 */
export function resolveMorphemeReadings(morphemes: readonly FuriganaWorkerMorpheme[]): FuriganaWorkerMorpheme[] {
  const merged: FuriganaWorkerMorpheme[] = [];

  // Pass 1: 组合相邻词元，交给整词读音对齐。
  for (let i = 0; i < morphemes.length; i++) {
    const cur = morphemes[i]!;
    const next = morphemes[i + 1];
    // 词典未收录的形容词叠音（甘々、若々）。仅接受明确的单汉字词干，可能连浊的首音不猜读。
    if (next?.surface_form === '々' && cur.pos === '形容詞' && cur.basic_form === cur.surface_form + 'い' &&
        /^\p{Unified_Ideograph}$/u.test(cur.surface_form) && cur.reading && !cur.needsConfirmation &&
        /^[アイウエオナニヌネノマミムメモヤユヨラリルレロワ]/u.test(cur.reading)) {
      merged.push({
        surface_form: cur.surface_form + '々', reading: cur.reading.repeat(2), pos: cur.pos,
        ...(cur.start !== undefined ? { start: cur.start } : {}),
        ...(next.end !== undefined ? { end: next.end } : {}),
      });
      i++;
      continue;
    }
    if ((cur.surface_form === '一' || cur.surface_form === '二') && next?.surface_form === '人') {
      const prev = merged[merged.length - 1];
      const afterSurface = morphemes.slice(i + 2, i + 4).map((m) => m.surface_form).join('');
      const hasNumeralPrefix = !!prev && NUMERAL_PREFIX_BEFORE_NIN.test(prev.surface_form);
      const hasFixedSinoSuffix = FIXED_SINO_SUFFIX_AFTER_HITORI.test(afterSurface);
      if (!hasNumeralPrefix && !hasFixedSinoSuffix) {
        const isOne = cur.surface_form === '一';
        const reading = isOne ? 'ヒトリ' : 'フタリ';
        const alt = isOne ? 'イチニン' : 'ニニン';
        merged.push({
          surface_form: `${cur.surface_form}${next.surface_form}`,
          reading,
          pos: '名詞',
          ...(cur.start !== undefined ? { start: cur.start } : {}),
          ...(next.end !== undefined ? { end: next.end } : {}),
          candidates: [reading, alt],
          candidateInfos: [
            { reading, source: 'context-rule', note: '常见人数表达' },
            { reading: alt, source: 'whole-word-alt', surface: `${cur.surface_form}+${next.surface_form}`, note: '汉字音读备选' },
          ],
        });
        i++;
        continue;
      }
    }
    merged.push({ ...cur });
  }

  // Pass 2: 根据词性及相邻语境调整候选顺序。
  for (let i = 0; i < merged.length; i++) {
    const cur = merged[i]!;
    const prev = merged[i - 1];
    const next = merged[i + 1];
    if (cur.surface_form === '々') {
      // 孤立 々 不猜读
      delete cur.reading;
      delete cur.candidates;
      delete cur.candidateInfos;
      delete cur.needsConfirmation;
      delete cur.confirmationReason;
      continue;
    }

    if (next) resolveCounter(merged, i);
    if (cur.surface_form === '後' && cur.reading === 'ゴ' && cur.candidates?.includes('アト') &&
        (!prev || prev.pos === '記号') && next?.pos === '助詞') {
      preferReading(cur, 'アト', '句首独立名词后接助词');
    }
    if (cur.surface_form === '道' && cur.reading === 'ドウ' && cur.candidates?.includes('ミチ') &&
        prev?.pos === '名詞' && /\p{Script=Han}[ぁ-ゖ]+$/u.test(prev.surface_form)) {
      preferReading(cur, 'ミチ', '带送假名的名词与道构成复合词');
    }
    if (cur.surface_form === '相対' && cur.candidates?.includes('ソウタイ') && /^(?:性|的|論|化)$/u.test(next?.surface_form ?? '')) {
      preferReading(cur, 'ソウタイ', '后接抽象名词或形容动词后缀');
    }
    if (cur.surface_form === '君' && cur.reading === 'クン') {
      if (!prev) {
        cur.reading = 'キミ';
        cur.candidates = ['キミ', 'クン'];
        cur.candidateInfos = [
          { reading: 'キミ', source: 'context-rule', note: '句首代词' },
          { reading: 'クン', source: 'kuromoji', note: '称呼后缀备选' },
        ];
        cur.needsConfirmation = false;
        continue;
      }
      if (prev.pos_detail_1 === '人名' || PERSON_NAME_BEFORE_KUN.has(prev.surface_form)) {
        cur.candidates = ['クン'];
        cur.candidateInfos = [{ reading: 'クン', source: 'kuromoji', note: '人名后缀' }];
        cur.needsConfirmation = false;
        continue;
      }
      const isTemporal =
        TEMPORAL_WORDS_BEFORE_KIMI.has(prev.surface_form) ||
        TEMPORAL_SUFFIX_RE.test(prev.surface_form);
      const isNonPersonPos = !!prev.pos && NON_PERSON_POS_BEFORE_KIMI.has(prev.pos);
      if (isTemporal || isNonPersonPos) {
        cur.reading = 'キミ';
        cur.candidates = ['キミ', 'クン'];
        cur.candidateInfos = [
          { reading: 'キミ', source: 'context-rule', note: isTemporal ? '时间表达后代词' : '非人名语境代词' },
          { reading: 'クン', source: 'kuromoji', note: '称呼后缀备选' },
        ];
        cur.needsConfirmation = false;
      } else if (next?.pos === '助詞') {
        // 模糊名词 + 君 + 助词：保留词典读音但暴露双候选，便于后续核对或音频评分
        cur.candidates = ['クン', 'キミ'];
        cur.candidateInfos = [
          { reading: 'クン', source: 'kuromoji', note: '词典首选（称呼后缀）' },
          { reading: 'キミ', source: 'context-rule', note: '代词备选' },
        ];
        cur.needsConfirmation = true;
        cur.confirmationReason = '「君」存在称呼后缀（くん）与代词（きみ）歧义';
      }
    }
  }

  return merged;
}

/** 判断注音分片是否属于合法可挂载/需检查的汉字基座（含已对齐且有前字依据的迭字符 々）。 */
export function spanHasRubyBase(span: FuriganaSpan): boolean {
  return (
    span.source === 'user-dict' ||
    containsKanji(span.surface) ||
    (span.surface === '々' && span.iterationHasBasis === true)
  );
}

export interface LineFuriganaAnalysis {
  spans: FuriganaSpan[];
  morphemeSurfaces: string[];
  morphemes?: Array<{ surface_form: string; pos?: string }>;
}

export interface RawPartitionedTokenizationPart {
  text: string;
  userEntry?: UserDictionaryEntry;
  morphemes?: readonly FuriganaWorkerMorpheme[];
}

/** 独立于分拍规则的原始分词缓存；切换预设或合拍细则时可直接同步重算注音拍。 */
export interface RawLineFuriganaTokenization {
  parts: RawPartitionedTokenizationPart[];
  /** 仅在分词查词副本与正文不同时保留原文，用于将分词和读音边界映射回原字。 */
  originalText?: string;
  readings: Readings;
  lookupStatic?: StaticKanjiReadingLookup;
  capabilities?: DictCapabilities;
}

export function resolveLineFuriganaFromRaw(
  raw: RawLineFuriganaTokenization,
  options: MoraSplitOptions = {},
): LineFuriganaAnalysis {
  const spans: FuriganaSpan[] = [];
  const morphemeSurfaces: string[] = [];
  const resolvedMorphemes: Array<{ surface_form: string; pos?: string }> = [];
  for (const part of raw.parts) {
    if (part.userEntry) {
      morphemeSurfaces.push(part.text);
      resolvedMorphemes.push({ surface_form: part.text });
      spans.push({
        surface: part.text,
        rubySegments: [...part.userEntry.segments],
        isKanji: containsKanji(part.text) || Array.from(part.text).some(isKanjiOrIteration),
        source: 'user-dict',
      });
    } else if (part.text) {
      const rawMorphemes = part.morphemes ?? [];
      if (rawMorphemes.map((m) => m.surface_form).join('') !== part.text) {
        morphemeSurfaces.push(part.text);
        resolvedMorphemes.push({ surface_form: part.text });
        spans.push({ surface: part.text, isKanji: containsKanji(part.text), source: 'none' });
        continue;
      }
      const morphemes = resolveMorphemeReadings(rawMorphemes);
      for (const m of morphemes) {
        morphemeSurfaces.push(m.surface_form);
        resolvedMorphemes.push({ surface_form: m.surface_form, ...(m.pos ? { pos: m.pos } : {}) });
        const buildCandidateDetails = (targetSurface: string): {
          readingCandidates?: string[][];
          readingCandidateDetails?: FuriganaReadingCandidate[];
        } => {
          const rawInfos: readonly ReadingCandidateInfo[] | undefined =
            m.candidateInfos && m.candidateInfos.length > 1
              ? m.candidateInfos
              : m.candidates && m.candidates.length > 1
                ? m.candidates.map((reading, idx) => ({
                    reading,
                    source: idx === 0 ? 'kuromoji' : 'lattice-alt',
                  }))
                : undefined;
          if (!rawInfos) return {};
          const details: FuriganaReadingCandidate[] = [];
          const seenKey = new Set<string>();
          for (const info of rawInfos) {
            // 若原词含送假名（如「光が」），从候选读音中剥离送假名以对齐当前汉字基座
            const stripped = stripOkurigana(m.surface_form, info.reading, options);
            const matchedSpan = stripped.find((s) => s.surface === targetSurface && s.rubySegments?.length);
            const segments =
              matchedSpan?.rubySegments ??
              (m.surface_form === targetSurface
                ? splitJapaneseMora(katakanaToHiragana(info.reading), { ...options, isKanjiBase: true })
                : undefined);
            if (!segments?.length) continue;
            const key = segments.join('\u001f');
            if (seenKey.has(key)) continue;
            seenKey.add(key);
            details.push({
              segments,
              source: info.source,
              ...(info.note ? { note: info.note } : {}),
              ...(info.surface ? { surface: info.surface } : {}),
            });
          }
          if (details.length <= 1) return {};
          return {
            readingCandidates: details.map((d) => d.segments),
            readingCandidateDetails: details,
          };
        };

        for (const span of stripOkurigana(m.surface_form, m.reading, options)) {
          if (span.source === 'none' && span.isKanji && !span.rubySegments && graphemes(span.surface).length === 1) {
            const fb = fallbackSingleKanjiReading(span.surface, raw.readings, raw.lookupStatic);
            if (fb) {
              spans.push({ ...span, source: 'kanji-fallback', rubySegments: splitJapaneseMora(fb, { ...options, isKanjiBase: true }) });
              continue;
            }
          }
          const aligned = alignReading(span, raw.readings, options, raw.lookupStatic);
          if (aligned.length === 1 && aligned[0]!.rubySegments?.length) {
            const cands = buildCandidateDetails(aligned[0]!.surface);
            spans.push({
              ...aligned[0]!,
              ...cands,
              ...(m.needsConfirmation && cands.readingCandidates ? { needsConfirmation: true } : {}),
              ...(m.needsConfirmation && cands.readingCandidates && m.confirmationReason
                ? { confirmationReason: m.confirmationReason }
                : {}),
            });
          } else {
            spans.push(...aligned);
          }
        }
      }
    }
  }
  if (raw.originalText !== undefined) {
    // 必须在整词消歧和单字对齐之后还原，确保两步都能利用新字体的词典索引。
    let cursor = 0;
    for (const span of spans) {
      span.surface = raw.originalText.slice(cursor, cursor + span.surface.length);
      cursor += span.surface.length;
    }
    cursor = 0;
    for (const [i, m] of resolvedMorphemes.entries()) {
      m.surface_form = raw.originalText.slice(cursor, cursor + m.surface_form.length);
      morphemeSurfaces[i] = m.surface_form;
      cursor += m.surface_form.length;
    }
  }
  return { spans, morphemeSurfaces, morphemes: resolvedMorphemes };
}

export interface FuriganaOptions extends MoraSplitOptions {
  /** 用户读音词典（最高优先级覆盖）。 */
  userDictionary?: readonly UserDictionaryEntry[];
}

function isKanaChar(ch: string): boolean {
  const cp = ch.codePointAt(0)!;
  return (cp >= 0x3040 && cp <= 0x309f) || (cp >= 0x30a0 && cp <= 0x30ff) || cp === 0x30fc;
}

function isKanjiOrIteration(ch: string): boolean {
  const cp = ch.codePointAt(0)!;
  return (
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    cp === 0x3005 || // 々
    cp === 0x3006 // 〆
  );
}

interface SurfaceRun {
  text: string;
  isKana: boolean;
  hiragana: string;
}

function splitIntoKanaAndNonKanaRuns(surface: string): SurfaceRun[] {
  const chars = Array.from(surface);
  const runs: SurfaceRun[] = [];
  for (const ch of chars) {
    const kana = isKanaChar(ch);
    const hira = kana ? katakanaToHiragana(ch) : '';
    const prev = runs[runs.length - 1];
    if (prev && prev.isKana === kana) {
      prev.text += ch;
      if (kana) prev.hiragana += hira;
    } else {
      runs.push({ text: ch, isKana: kana, hiragana: hira });
    }
  }
  return runs;
}

/**
 * 送假名剥离与汉字读音对齐：
 * - 纯假名或无汉字词直接原样返回（不加注音）；
 * - 首尾与中间夹杂的假名（如 `お姉さん`、`見よう`、`思い出`、`取り戻す`）自动剥离并仅给汉字段标注读音；
 * - 复合汉字／熟字训（如 `二人` -> `ふ・た・り`）保留为完整词块并按 Mora 分拍。
 */
export function stripOkurigana(
  surface: string,
  rawReading: string | undefined,
  options: MoraSplitOptions = {},
): FuriganaSpan[] {
  if (!surface) return [];
  if (!containsKanji(surface) || !rawReading || rawReading === '*') {
    return [{ surface, isKanji: containsKanji(surface), source: 'none' }];
  }

  const reading = katakanaToHiragana(rawReading.trim());
  if (!reading || reading === katakanaToHiragana(surface)) {
    return [{ surface, isKanji: containsKanji(surface), source: 'none' }];
  }

  const runs = splitIntoKanaAndNonKanaRuns(surface);
  // Pure kanji / kanji+々 block (e.g. 二人, 今日, 郷, 人々)
  if (runs.length === 1) {
    const segments = splitJapaneseMora(reading, { ...options, isKanjiBase: true });
    return [
      {
        surface,
        ...(segments.length > 0 ? { rubySegments: segments } : {}),
        isKanji: true,
        source: 'kuromoji',
      },
    ];
  }

  // Match kana anchors greedily while ensuring each kanji run receives >= 1 reading character.
  let readCursor = 0;
  let readEnd = reading.length;
  const result: FuriganaSpan[] = [];

  // Strip leading kana run if reading starts with it (e.g. お姉さん -> お + 姉さん)
  let startRun = 0;
  if (runs[0]!.isKana && reading.startsWith(runs[0]!.hiragana)) {
    result.push({ surface: runs[0]!.text, isKanji: false, source: 'none' });
    readCursor += runs[0]!.hiragana.length;
    startRun = 1;
  }

  // Strip trailing kana run if reading ends with it (e.g. 見よう -> 見 + よう)
  let endRun = runs.length - 1;
  let trailingSpan: FuriganaSpan | undefined;
  if (endRun > startRun && runs[endRun]!.isKana && reading.slice(readCursor).endsWith(runs[endRun]!.hiragana)) {
    trailingSpan = { surface: runs[endRun]!.text, isKanji: false, source: 'none' };
    readEnd -= runs[endRun]!.hiragana.length;
    endRun--;
  }

  // Now align middle runs [startRun..endRun] against reading[readCursor..readEnd].
  const middleRuns = runs.slice(startRun, endRun + 1);
  const middleReading = reading.slice(readCursor, readEnd);

  if (middleRuns.length === 1) {
    const run = middleRuns[0]!;
    if (containsKanji(run.text) && middleReading.length > 0) {
      const segments = splitJapaneseMora(middleReading, { ...options, isKanjiBase: true });
      result.push({
        surface: run.text,
        ...(segments.length > 0 ? { rubySegments: segments } : {}),
        isKanji: true,
        source: 'kuromoji',
      });
    } else {
      result.push({ surface: run.text, isKanji: containsKanji(run.text), source: 'none' });
    }
  } else {
    // Handle interleaved kanji + kana + kanji (e.g. 思い出, 取り戻す, 売り切れ).
    let pos = 0;
    let aligned = true;
    const middleSpans: FuriganaSpan[] = [];

    for (let i = 0; i < middleRuns.length; i++) {
      const run = middleRuns[i]!;
      if (run.isKana) {
        if (!middleReading.startsWith(run.hiragana, pos)) {
          aligned = false;
          break;
        }
        middleSpans.push({ surface: run.text, isKanji: false, source: 'none' });
        pos += run.hiragana.length;
      } else {
        // Find next kana run anchor (if any) to bound this kanji run's reading.
        const nextRun = middleRuns[i + 1];
        if (!nextRun) {
          const slice = middleReading.slice(pos);
          if (!slice) {
            aligned = false;
            break;
          }
          const segments = splitJapaneseMora(slice, { ...options, isKanjiBase: true });
          middleSpans.push({
            surface: run.text,
            ...(segments.length > 0 ? { rubySegments: segments } : {}),
            isKanji: containsKanji(run.text),
            source: 'kuromoji',
          });
          pos = middleReading.length;
        } else {
          // Search for next kana run starting at least 1 char ahead so kanji gets >= 1 kana.
          const anchorIdx = middleReading.indexOf(nextRun.hiragana, pos + 1);
          if (anchorIdx < 0) {
            aligned = false;
            break;
          }
          const slice = middleReading.slice(pos, anchorIdx);
          const segments = splitJapaneseMora(slice, { ...options, isKanjiBase: true });
          middleSpans.push({
            surface: run.text,
            ...(segments.length > 0 ? { rubySegments: segments } : {}),
            isKanji: containsKanji(run.text),
            source: 'kuromoji',
          });
          pos = anchorIdx;
        }
      }
    }

    if (aligned && pos === middleReading.length) {
      result.push(...middleSpans);
    } else {
      // Fallback: attach full remaining reading to the whole middle surface so no characters are ever dropped.
      const wholeSurface = middleRuns.map((r) => r.text).join('');
      const segments = splitJapaneseMora(middleReading, { ...options, isKanjiBase: true });
      result.push({
        surface: wholeSurface,
        ...(segments.length > 0 ? { rubySegments: segments } : {}),
        isKanji: containsKanji(wholeSurface),
        source: 'kuromoji',
      });
    }
  }

  if (trailingSpan) result.push(trailingSpan);
  return result;
}

interface PartitionedSegment {
  text: string;
  userEntry?: UserDictionaryEntry;
}

/** 用本地用户词典执行最长优先匹配，将整行拆分为“用户词典命中片段”与“待分词片段”。 */
export function partitionByUserDictionary(
  text: string,
  userEntries: readonly UserDictionaryEntry[],
): PartitionedSegment[] {
  const sorted = normalizeUserEntries(userEntries);
  if (sorted.length === 0 || !text) {
    return text ? [{ text }] : [];
  }

  const segments: PartitionedSegment[] = [];
  let cursor = 0;
  let plainStart = 0;

  while (cursor < text.length) {
    let matched: UserDictionaryEntry | undefined;
    for (const entry of sorted) {
      if (text.startsWith(entry.surface, cursor)) {
        matched = entry;
        break;
      }
    }
    if (matched) {
      if (cursor > plainStart) {
        segments.push({ text: text.slice(plainStart, cursor) });
      }
      segments.push({ text: matched.surface, userEntry: matched });
      cursor += matched.surface.length;
      plainStart = cursor;
    } else {
      cursor++;
    }
  }

  if (plainStart < text.length) {
    segments.push({ text: text.slice(plainStart) });
  }
  return segments;
}

/**
 * 纯函数版本：给定分词结果与用户词典，生成一行的完整注音分片列表。
 * 保证所有 span.surface 依次拼接严格等于原始 lineText！
 */
export function generateLineFurigana(
  lineText: string,
  tokenize: (text: string) => readonly FuriganaWorkerMorpheme[],
  options: FuriganaOptions = {},
): FuriganaSpan[] {
  if (!lineText) return [];
  const parts = partitionByUserDictionary(lineText, options.userDictionary ?? []).map((part) => {
    if (part.userEntry) return part;
    const text = japaneseLookupText(part.text);
    return { text, morphemes: tokenize(text) };
  });
  return resolveLineFuriganaFromRaw({ parts, readings: {}, originalText: lineText }, options).spans;
}

/**
 * 将一行生成的 FuriganaSpan 展开为行重切用的 Token 段列表 + 对应的多拍注音映射：
 * - 带注音的汉字/复合词元保持完整（如 `二人` 保持单个 Token 并挂载 `['ふ','た','り']`）；
 * - 不带注音的片段保留原字素/英文词/独立空白与标点边界，不破坏已有非汉字切分。
 */
export interface LineFuriganaPlan {
  /** 建议切分后的 Token 文本段（严格拼接等于原行正文）。 */
  tokenTexts: string[];
  /** 每个需要挂载注音的 token 下标及其多拍注音分段。 */
  rubyByTokenIndex: Map<number, string[]>;
}

const MIXED_CHUNK_RE = /(\s+|[A-Za-z0-9]+(?:['’][A-Za-z0-9]+)*|[\p{P}\p{S}]|.)/gu;

export function buildLineFuriganaPlan(spans: readonly FuriganaSpan[]): LineFuriganaPlan {
  const tokenTexts: string[] = [];
  const rubyByTokenIndex = new Map<number, string[]>();

  for (const span of spans) {
    if (span.rubySegments && span.rubySegments.length > 0) {
      const idx = tokenTexts.length;
      tokenTexts.push(span.surface);
      rubyByTokenIndex.set(idx, [...span.rubySegments]);
    } else {
      // Split non-ruby text into clean Mixed-style tokens (spaces, Latin words, single punct/kana).
      const matches = span.surface.match(MIXED_CHUNK_RE);
      if (matches) {
        for (const chunk of matches) tokenTexts.push(chunk);
      } else if (span.surface) {
        tokenTexts.push(span.surface);
      }
    }
  }

  return { tokenTexts, rubyByTokenIndex };
}

export function matchesFuriganaTokens(line: EditorLine, plan: LineFuriganaPlan): boolean {
  return line.tokens.length === plan.tokenTexts.length
    && line.tokens.every((token, index) => token.text === plan.tokenTexts[index]);
}

/** 用刷新后的文本单元 ID 生成注音命令。正文或切分失配时丢弃这行的方案。 */
export function buildFuriganaRubyEdits(
  plans: readonly { line: EditorLine; plan: LineFuriganaPlan }[],
  freshLines: readonly EditorLine[],
  rejectedResplits: ReadonlySet<string>,
): Extract<ProjectEditCommand, { type: 'lyrics.setRubySegments' }>[] {
  const freshById = new Map(freshLines.map((line) => [line.id, line]));
  const edits: Extract<ProjectEditCommand, { type: 'lyrics.setRubySegments' }>[] = [];
  for (const { line, plan } of plans) {
    const fresh = freshById.get(line.id);
    if (!fresh || lineHasChildTiming(fresh) || fresh.branchId !== line.branchId || rejectedResplits.has(line.id) || fresh.text !== line.text || !matchesFuriganaTokens(fresh, plan)) continue;
    for (const [index, segments] of plan.rubyByTokenIndex) {
      const token = fresh.tokens[index];
      if (!token || segments.length === 0) continue;
      const existing = rubyOf(fresh, token.id);
      if (existing?.segments.length === segments.length && existing.segments.every((segment, i) => segment.text === segments[i])) continue;
      edits.push({
        type: 'lyrics.setRubySegments',
        target: { branchId: fresh.branchId, lineId: fresh.id, tokenId: token.id },
        segments,
      });
    }
  }
  return edits;
}

let staticKanjiReadingsPromise: Promise<typeof import('./kanji-readings')> | undefined;

function loadStaticKanjiReadings(): Promise<typeof import('./kanji-readings')> {
  staticKanjiReadingsPromise ??= import('./kanji-readings').catch((error) => {
    staticKanjiReadingsPromise = undefined;
    throw error;
  });
  return staticKanjiReadingsPromise;
}

/**
 * 浏览器/桌面端异步日语注音服务：懒启动专用 Web Worker，按行批量生成注音方案。
 */
export class JapaneseFuriganaService {
  private worker: Worker | undefined;
  private nextId = 1;
  private readonly pending = new Map<number, { resolve: (res: FuriganaWorkerResponse) => void; reject: (err: Error) => void }>();
  private lastCapabilities: DictCapabilities | undefined;

  getCapabilities(): DictCapabilities | undefined {
    return this.lastCapabilities;
  }

  private ensureWorker(): Worker {
    if (!this.worker) {
      this.worker = new Worker(new URL('./japanese-furigana.worker.ts', import.meta.url), { type: 'module' });
      this.worker.addEventListener('message', (event: MessageEvent<FuriganaWorkerResponse>) => {
        const res = event.data;
        const entry = this.pending.get(res.id);
        if (!entry) return;
        this.pending.delete(res.id);
        if (res.ok) entry.resolve(res);
        else entry.reject(new Error(res.error ?? '日语分词 Worker 执行失败。'));
      });
      this.worker.addEventListener('error', (event) => {
        const err = new Error(event.message || '日语分词 Worker 发生未知错误。');
        for (const entry of this.pending.values()) entry.reject(err);
        this.pending.clear();
        this.dispose();
      });
    }
    return this.worker;
  }

  private request(payload: Omit<FuriganaWorkerRequest, 'id'>): Promise<FuriganaWorkerResponse> {
    const worker = this.ensureWorker();
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      worker.postMessage({ ...payload, id } satisfies FuriganaWorkerRequest);
    });
  }

  async warmup(): Promise<void> {
    await this.request({ type: 'init' });
  }

  async reset(): Promise<void> {
    this.lastCapabilities = undefined;
    if (!this.worker) return;
    await this.request({ type: 'reset' });
  }

  async analyzeLines(lines: readonly string[], options: FuriganaOptions = {}): Promise<FuriganaSpan[][]> {
    const detailed = await this.analyzeLinesDetailed(lines, options);
    return detailed.map(d => d.spans);
  }

  async tokenizeLinesRaw(
    lines: readonly string[],
    userDictionary: readonly UserDictionaryEntry[] = [],
    maskedRangesPerLine?: ReadonlyArray<readonly TextRange[]>,
    nextContextsPerLine?: ReadonlyArray<string | undefined>,
  ): Promise<RawLineFuriganaTokenization[]> {
    const partitionedPerLine = lines.map((line, lineIdx) => {
      const userParts = partitionByUserDictionary(line, userDictionary);
      const lineMasked = maskedRangesPerLine?.[lineIdx] ?? [];
      const expanded: Array<{ text: string; userEntry?: UserDictionaryEntry; isPause?: boolean; nextContext?: string }> = [];
      let cursor = 0;
      for (const part of userParts) {
        const partStart = cursor;
        cursor += part.text.length;
        if (part.userEntry || !part.text) {
          expanded.push(part);
          continue;
        }
        // Shift maskedRanges into this part's local coordinates; isolate masked placeholders directly
        // so Kuromoji never merges masked spaces with real spaces or lets Chinese ranges bleed into adjacent Japanese tokens.
        const localMasked = lineMasked
          .filter((r) => r.start < cursor && r.end > partStart)
          .map((r) => ({ start: Math.max(0, r.start - partStart), end: Math.min(part.text.length, r.end - partStart) }))
          .sort((a, b) => a.start - b.start);
        let localPos = 0;
        for (const mRange of localMasked) {
          if (mRange.start > localPos) {
            const unmaskedText = part.text.slice(localPos, mRange.start);
            for (const clause of splitJapanesePauseClauses(unmaskedText)) {
              expanded.push({ text: clause.text, isPause: clause.isPause });
            }
          }
          const segStart = Math.max(localPos, mRange.start);
          if (mRange.end > segStart) {
            expanded.push({ text: part.text.slice(segStart, mRange.end), isPause: true });
            localPos = mRange.end;
          }
        }
        if (localPos < part.text.length) {
          const tailText = part.text.slice(localPos);
          for (const clause of splitJapanesePauseClauses(tailText)) {
            expanded.push({ text: clause.text, isPause: clause.isPause });
          }
        }
      }
      // 仅向行尾最后一个有效日语分词片段附加下一行弱语境
      const lineNextCtx = nextContextsPerLine?.[lineIdx];
      if (lineNextCtx && expanded.length > 0) {
        const tail = expanded[expanded.length - 1]!;
        if (!tail.userEntry && !tail.isPause && tail.text) {
          tail.nextContext = lineNextCtx;
        }
      }
      return expanded;
    });

    const textsToTokenize: string[] = [];
    const nextContexts: Array<string | undefined> = [];
    for (const parts of partitionedPerLine) {
      for (const part of parts) {
        if (!part.userEntry && !part.isPause && part.text) {
          // 用户词典和语言遮盖均已按原文匹配，只有送往分词器的普通片段可做等长替换。
          textsToTokenize.push(japaneseLookupText(part.text));
          nextContexts.push(part.nextContext);
        }
      }
    }

    let morphemeList: FuriganaWorkerMorpheme[][] = [];
    let readings: Readings = {};
    let lookupStatic: StaticKanjiReadingLookup | undefined;
    let capabilities: DictCapabilities | undefined = this.lastCapabilities;
    if (textsToTokenize.length > 0) {
      const hasAnyNextCtx = nextContexts.some(Boolean);
      const [res, kanjiReadings] = await Promise.all([
        this.request({
          type: 'tokenize',
          texts: textsToTokenize,
          ...(hasAnyNextCtx ? { nextContexts } : {}),
        }),
        loadStaticKanjiReadings(),
      ]);
      morphemeList = res.tokensList ?? [];
      readings = res.readings ?? {};
      if (res.capabilities) {
        capabilities = res.capabilities;
        this.lastCapabilities = res.capabilities;
      }
      lookupStatic = kanjiReadings.lookupStaticKanjiReadings;
    }

    let cursor = 0;
    return partitionedPerLine.map((parts, lineIndex) => {
      let changed = false;
      const rawParts = parts.map((part) => {
        if (part.userEntry || !part.text) return part;
        if (part.isPause) {
          return { text: part.text, morphemes: [{ surface_form: part.text, pos: '記号' }] };
        }
        const text = textsToTokenize[cursor]!;
        if (text !== part.text) changed = true;
        return { text, morphemes: morphemeList[cursor++] ?? [] };
      });
      return {
        parts: rawParts,
        ...(changed ? { originalText: lines[lineIndex]! } : {}),
        readings,
        ...(lookupStatic ? { lookupStatic } : {}),
        ...(capabilities ? { capabilities } : {}),
      };
    });
  }

  async analyzeLinesDetailed(
    lines: readonly string[],
    options: FuriganaOptions & {
      maskedRangesPerLine?: ReadonlyArray<readonly TextRange[]>;
      nextContextsPerLine?: ReadonlyArray<string | undefined>;
    } = {},
  ): Promise<LineFuriganaAnalysis[]> {
    const rawList = await this.tokenizeLinesRaw(
      lines,
      options.userDictionary ?? [],
      options.maskedRangesPerLine,
      options.nextContextsPerLine,
    );
    return rawList.map((raw) => resolveLineFuriganaFromRaw(raw, options));
  }

  dispose(): void {
    if (this.worker) {
      this.worker.terminate();
      this.worker = undefined;
    }
    this.pending.clear();
  }
}

export const defaultJapaneseFuriganaService = new JapaneseFuriganaService();
