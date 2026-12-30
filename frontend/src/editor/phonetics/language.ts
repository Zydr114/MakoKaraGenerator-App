// 共享的片段级语言识别、遮盖与覆盖层级解析模块：
// - 以字素边界记录 UTF-16 起止偏移；
// - 区分日语、中文、英语、中性内容、待确认（中日共用汉字/疑似罗马音拼音）与暂不支持的语言；
// - 统一供面板标签、词典需求判断、智能切分、日语注音遮盖与遗漏检查使用。

import { graphemes } from '../model/token-segments';
import { partitionByUserDictionary } from './japanese-furigana';
import { modernJapaneseForms } from './japanese-variants';
import { SIMPLIFIED_CN_ONLY_RE } from './reading';
import type { UserDictionaryEntry } from './user-dictionary';

export type Language = 'auto' | 'ja' | 'zh' | 'en';

export type SegmentLanguage = 'ja' | 'zh' | 'en' | 'neutral' | 'ambiguous' | 'unsupported';
export type LineLanguageKind = 'ja' | 'zh' | 'en' | 'mixed' | 'ambiguous' | 'neutral' | 'unsupported';
export type OverrideSource = 'line' | 'branch' | 'project' | 'auto';

export interface LanguageOverrideLevels {
  line?: Language;
  branch?: Language;
  project?: Language;
}

export interface ResolvedOverride {
  effective: Language;
  source: OverrideSource;
  /** 面板展示用的继承说明，例如「当前行强制中文」「继承来源设置：强制日语」「自动」。 */
  label: string;
}

export interface LanguageSegment {
  start: number;
  end: number;
  text: string;
  language: SegmentLanguage;
  reason: string;
  allowJapaneseRuby: boolean;
  allowEnglishSplit: boolean;
  isUserDictionary?: boolean;
  /** 该片段位于受保护区间（如已有注音或已计时词元），不可触发重切或不必要的词典需求。 */
  protected?: boolean;
  skipReason?: string;
}

export interface MaskedRange {
  start: number;
  end: number;
  kind: 'skipped-language' | 'ambiguous-language';
  reason: string;
}

export interface LineLanguageSummary {
  kind: LineLanguageKind;
  languages: Array<'ja' | 'zh' | 'en'>;
  label: string;
  effectiveReason: string;
  override: ResolvedOverride;
}

export interface LineLanguageAnalysis {
  text: string;
  segments: LanguageSegment[];
  summary: LineLanguageSummary;
  maskedText: string;
  maskedRanges: MaskedRange[];
  hasEligibleJapanese: boolean;
  hasEligibleEnglish: boolean;
  hasAmbiguousHan: boolean;
}

export interface AnalyzeLineLanguageOptions {
  overrides?: LanguageOverrideLevels | readonly Language[];
  branchLanguage?: string;
  /** 同一来源快照中的相邻行正文（作为弱上下文证据，确保当前行与整个来源判定一致）。 */
  neighborTexts?: readonly string[];
  userDictionary?: readonly UserDictionaryEntry[];
  /** 已保护区间（如已计时或已有注音的词元），以原文 UTF-16 坐标表示。 */
  protectedRanges?: ReadonlyArray<{ start: number; end: number }>;
}

/**
 * 规范化 BCP-47 / POSIX 语言标签（兼容下划线、大小写、地区与脚本子标签，如 zh_CN / zh-Hant-TW / JA_JP / en_US）。
 */
export function normalizeLanguageTag(raw: string | undefined | null): 'ja' | 'zh' | 'en' | undefined {
  if (!raw) return undefined;
  const cleaned = raw.trim().replaceAll('_', '-').toLowerCase();
  if (!cleaned) return undefined;
  const primary = cleaned.split('-')[0];
  if (primary === 'ja' || primary === 'jpn') return 'ja';
  if (primary === 'zh' || primary === 'cmn' || primary === 'yue' || primary === 'wuu' || primary === 'zho') return 'zh';
  if (primary === 'en' || primary === 'eng') return 'en';
  return undefined;
}

const LANG_NAME: Record<'ja' | 'zh' | 'en', string> = {
  ja: '日语',
  zh: '中文',
  en: '英语',
};

export function resolveLanguageOverride(input?: LanguageOverrideLevels | readonly Language[]): ResolvedOverride {
  if (!input) {
    return { effective: 'auto', source: 'auto', label: '自动' };
  }
  if (Array.isArray(input)) {
    const [line = 'auto', branch = 'auto', project = 'auto'] = input;
    return resolveLanguageOverride({ line, branch, project });
  }
  const levels = input as LanguageOverrideLevels;
  if (levels.line && levels.line !== 'auto') {
    return { effective: levels.line, source: 'line', label: `当前行强制${LANG_NAME[levels.line]}` };
  }
  if (levels.branch && levels.branch !== 'auto') {
    return { effective: levels.branch, source: 'branch', label: `继承来源设置：强制${LANG_NAME[levels.branch]}` };
  }
  if (levels.project && levels.project !== 'auto') {
    return { effective: levels.project, source: 'project', label: `继承工程设置：强制${LANG_NAME[levels.project]}` };
  }
  return { effective: 'auto', source: 'auto', label: '自动' };
}

// 繁体中文特征字。部分也用于日语旧字体，有日语语境时先检查新字体。
const TRADITIONAL_CN_ONLY_RE =
  /[們嗎妳麼牠祂喺嘅咁嘢啲佢說國學體會來對發讓聽歡關觀覺變綠絕氣樣經總邊隱顏點萬與兩嚴樂廣應懷戀戰擴數斷條權歸歲殘淺溫滿燈畫當聲舉處號譯讀讚賣寶實寫將專屬帶從惡擔擇據攝收敘曉榮檢櫻步沒濟濱靈獨獻獸盡眞睜禮稱穩粹絲緣縣縱繪繼續纖臟腦腳臉舊藝藏藥蟲螢蠻裝覽觸謠證譽豐貓轉輕辭辨辯醫釋鐵隨險雜雙靜賴顯餘驅驗驛髮黑默黨齊齒龜]/u;

// 繁体「這」仅在后接汉字时作为强中文证据（排除日语动词「這う／這い上がる」）
const TRADITIONAL_ZHE_HAN_RE = /這(?=[\p{Script=Han}])/u;

// 日语专属特征字（含迭代符 々、〆 与日本新字体/国字）
const JAPANESE_ONLY_HAN_RE = /[々〆広駅図咲込働畑辻峠枠栃榊凪雫匂噺畠躾仭]/u;

// 明确日语反例词（避免被当成中文或误拆）
const JAPANESE_COUNTEREXAMPLE_RE = /(?:我々|我慢|大丈夫|素敵|大変|本当|一生懸命|了解|運命的|目的)/u;

// 仅保留强中文专属词组（严格排除 永遠/一切/不要/所有/不能/一起/一直/所以 等中日共用高频词）
const STRONG_CHINESE_PHRASE_RE =
  /(?:我爱你|我愛你|我们的|我們的|你们的|你們的|他们的|他們的|她的|他的|我的|你的|心中的|梦中的|夢中的|眼中的|心中的光|我们|我們|你们|你們|他们|他們|什么|什麼|怎么|怎麼|没有|沒有|不是|不会|不會|已经|已經|因为|因為|但是|可是|只是|这里|這裡|那里|那裡|哪里|哪裡|时候|時候|永远|世界里|世界裡|爱着|愛著|想着|想著|看着|看著|听着|聽著|喜欢|喜歡|告诉|告訴|回忆|回憶|这个|這個|这样|這樣|这些|這些|这种|這種|这么|這麼)/u;

// 中日共用弱证据词（仅在无日语语境且存在中文辅助证据时参考，绝不覆盖来源语言 ja 或同行假名）
const WEAK_CJK_SHARED_PHRASE_RE = /(?:永遠|一切|不要|所有|不能|一起|一直(?!線)|所以|如果)/u;

// 日语常见「〜的」形容动词词干，避免被中文属格「X的Y」正则误伤（如 運命的愛、奇跡的瞬間、絶対的存在）
const JAPANESE_TEKI_COMPOUND_RE =
  /(?:目的|的確|的中|的場|的外|運命的|奇跡的|絶対的|圧倒的|世界的|現実的|劇的|本質的|物理的|精神的|象徴的|神秘的|情熱的|感動的|衝動的|致命的|永続的|瞬間的|必然的|偶然的|幻想的|浪漫的|悲劇的|英雄的|伝説的|具体的|抽象的|一般的|基本的|最終的|徹底的|直接的|間接的|自然的|人工的|個人的|社会的|歴史的|文化的|音楽的|詩的|美的)/u;

// 中文属格「X的Y」（排除日语「目的」「的確」「的中」「的場」「的外」及常见日语「〜的」复合词）
const CHINESE_DE_PHRASE_RE =
  /(?<![目])[\p{Script=Han}]的(?!確|中|場|射|外)[\p{Script=Han}]/u;

function hasChineseDePhrase(text: string): boolean {
  if (!CHINESE_DE_PHRASE_RE.test(text)) return false;
  // 移除明确的日语「〜的」复合词后再检测是否仍存在中文属格「X的Y」
  const stripped = text.replace(new RegExp(JAPANESE_TEKI_COMPOUND_RE.source, 'gu'), ' ');
  return CHINESE_DE_PHRASE_RE.test(stripped);
}

// 常见罗马音/拼音音节词（仅在无英文特征时用于避免把纯罗马音/拼音当成必拆英文）
const LIKELY_ROMAJI_WORDS = new Set([
  'kimi', 'boku', 'watashi', 'anata', 'kokoro', 'sekai', 'mirai', 'hikari', 'yume', 'sora',
  'kaze', 'ame', 'hana', 'hoshi', 'tsuki', 'nami', 'umi', 'koe', 'uta', 'ai', 'koi',
  'arigatou', 'sayonara', 'gomen', 'daisuki', 'aishiteru', 'zutto', 'kitto', 'motto',
  'ima', 'itsuka', 'doko', 'dare', 'nani', 'naze', 'kara', 'made', 'dake', 'demo', 'kedo',
  'no', 'wa', 'ga', 'wo', 'ni', 'de', 'to', 'mo', 'ya', 'ne', 'yo', 'na', 'sa',
  'woaini', 'nihao', 'xiexie', 'zaijian', 'shenme', 'women', 'nimen', 'tamen', 'shijie',
]);

// 高频英语词与典型英语拼写特征
const COMMON_ENGLISH_WORDS = new Set([
  'the', 'and', 'for', 'are', 'but', 'not', 'you', 'all', 'can', 'her', 'was', 'one', 'our',
  'out', 'day', 'get', 'has', 'him', 'his', 'how', 'man', 'new', 'now', 'old', 'see', 'two',
  'way', 'who', 'boy', 'did', 'its', 'let', 'put', 'say', 'she', 'too', 'use', 'hello', 'world',
  'love', 'music', 'beautiful', 'tonight', 'night', 'light', 'heart', 'dream', 'star', 'sky',
  'time', 'life', 'forever', 'never', 'always', 'again', 'every', 'baby', 'yeah', 'oh', 'hey',
  'feel', 'feeling', 'away', 'stay', 'back', 'down', 'over', 'with', 'from', 'that', 'this',
  'have', 'will', 'your', 'just', 'like', 'know', 'take', 'come', 'make', 'more', 'only',
  'into', 'them', 'than', 'then', 'look', 'want', 'give', 'most', 'very', 'after', 'thing',
  'where', 'when', 'what', 'which', 'their', 'there', 'about', 'would', 'could', 'should',
  'little', 'people', 'everybody', 'heartbeat', 'yesterday', 'dreaming', 'fire', 'family',
]);

const ENGLISH_CLUSTER_RE = /(?:th|wh|qu|ck|gh|ph|wr|kn|ght|tion|sion|ful|ness|ing|ed$|ly$|v|l|c(?!h)|x|q|['’])/i;

const KANA_CHAR_RE = /[\p{Script=Hiragana}\p{Script=Katakana}ーｰ]/u;
const HAN_CHAR_RE = /[\p{Script=Han}々〆]/u;
const LATIN_CHAR_RE = /\p{Script=Latin}/u;
const APOSTROPHE_RE = /['’＇]/u;
const DIGIT_RE = /^\p{Nd}+$/u;
const WS_RE = /^\s+$/u;
const PUNCT_OR_SYMBOL_RE = /^[\p{P}\p{S}\s\p{Nd}]+$/u;
const UNSUPPORTED_SCRIPT_RE = /[\p{Script=Hangul}\p{Script=Cyrillic}\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Thai}\p{Script=Devanagari}\p{Script=Greek}]/u;

export function containsTraditionalChineseOnly(text: string, japaneseContext = false): boolean {
  return TRADITIONAL_ZHE_HAN_RE.test(text) ||
    (TRADITIONAL_CN_ONLY_RE.test(text) && (!japaneseContext || TRADITIONAL_CN_ONLY_RE.test(modernJapaneseForms(text))));
}

export function containsStrongChineseEvidence(text: string): boolean {
  return (
    SIMPLIFIED_CN_ONLY_RE.test(text) ||
    containsTraditionalChineseOnly(text, KANA_CHAR_RE.test(text)) ||
    STRONG_CHINESE_PHRASE_RE.test(text) ||
    hasChineseDePhrase(text)
  );
}

export function containsChineseEvidence(text: string): boolean {
  return containsStrongChineseEvidence(text);
}

interface RawChunk {
  start: number;
  end: number;
  text: string;
  kind: 'user-dict' | 'cjk' | 'latin' | 'neutral' | 'unsupported';
}

function isAcronymToken(text: string): boolean {
  const nfkc = text.normalize('NFKC');
  // Dotted acronym like U.S.A. or A.I.
  if (/^(?:[A-Za-z]\.){2,}[A-Za-z]?$/.test(nfkc)) return true;
  // Pure short all-caps acronym like TV, DJ, BPM, OK (<= 3 ASCII uppercase letters, not common words with >=4)
  if (/^[A-Z]{2,3}$/.test(nfkc) && !COMMON_ENGLISH_WORDS.has(nfkc.toLowerCase())) return true;
  return false;
}

function classifyLatinWord(
  rawText: string,
  lineHasMultipleEnglishCues: boolean,
  explicitOverride: Language,
  branchLang: 'ja' | 'zh' | 'en' | undefined,
): { language: SegmentLanguage; allowEnglishSplit: boolean; reason: string; skipReason?: string } {
  const nfkc = rawText.normalize('NFKC');
  const lettersOnly = nfkc.replace(/[^A-Za-z]/g, '');

  // Single Latin letter: never triggers CMUdict or English splitting on its own.
  if (lettersOnly.length <= 1) {
    return {
      language: 'neutral',
      allowEnglishSplit: false,
      reason: '单字母拉丁字符',
      skipReason: '单字母不按英文切分',
    };
  }

  // Acronyms (U.S.A., TV, DJ, BPM)
  if (isAcronymToken(rawText)) {
    return {
      language: 'neutral',
      allowEnglishSplit: false,
      reason: '缩写词',
      skipReason: '缩写词不按英文切分',
    };
  }

  // Contains digits mixed with letters (e.g. MP3, 2nd, B2B)
  if (/\d/.test(nfkc)) {
    return {
      language: 'neutral',
      allowEnglishSplit: false,
      reason: '含数字拉丁串',
      skipReason: '含数字串不按英文切分',
    };
  }

  const lower = nfkc.toLowerCase().replaceAll('’', "'").replaceAll('＇', "'");
  if (explicitOverride === 'en') {
    return { language: 'en', allowEnglishSplit: true, reason: '强制英语' };
  }

  const isCommonEnglish = COMMON_ENGLISH_WORDS.has(lower);
  const isLikelyRomaji = LIKELY_ROMAJI_WORDS.has(lower);
  const hasEnglishSpelling = ENGLISH_CLUSTER_RE.test(lower);

  if (isCommonEnglish || (hasEnglishSpelling && !isLikelyRomaji)) {
    return { language: 'en', allowEnglishSplit: true, reason: '英文词汇特征' };
  }
  if (isLikelyRomaji && !lineHasMultipleEnglishCues && branchLang !== 'en') {
    return {
      language: 'ambiguous',
      allowEnglishSplit: false,
      reason: '疑似罗马音或拼音',
      skipReason: '疑似罗马音或拼音，暂不按英文切分',
    };
  }
  if (branchLang === 'en' || lineHasMultipleEnglishCues) {
    return { language: 'en', allowEnglishSplit: true, reason: branchLang === 'en' ? '来源语言:en' : '英文语境' };
  }
  // General Latin word >= 2 letters (e.g. "Music", "Hello", "Supernova") -> treat as English candidate
  return { language: 'en', allowEnglishSplit: true, reason: '拉丁词' };
}

interface CjkSubRun {
  start: number;
  end: number;
  text: string;
  hint?: 'ja' | 'zh';
}

/**
 * 在纯汉字块中定位强中文证据覆盖的字素区间 [startG, endG) 列表。
 * 仅使用强中文特征（简体专属字、繁体专属字、强中文词组与中文属格），避免误拆中日共用词。
 */
function findStrongChineseRangesInHanBlock(
  hanGs: readonly string[],
  hanOffsets: readonly number[],
  blockText: string,
): Array<{ startG: number; endG: number }> {
  const ranges: Array<{ startG: number; endG: number }> = [];
  const offsetToG = new Map<number, number>();
  for (let i = 0; i < hanOffsets.length; i++) offsetToG.set(hanOffsets[i]!, i);

  // 1. 强中文短语匹配
  const phraseRe = new RegExp(STRONG_CHINESE_PHRASE_RE.source, 'gu');
  for (const m of blockText.matchAll(phraseRe)) {
    const startOff = m.index ?? 0;
    const endOff = startOff + m[0].length;
    const sG = offsetToG.get(startOff);
    const eG = offsetToG.get(endOff);
    if (sG !== undefined && eG !== undefined && eG > sG) {
      ranges.push({ startG: sG, endG: eG });
    }
  }

  // 2. 强中文属格「X的Y」（先排除日语「〜的」复合词）
  const maskedForDe = blockText.replace(new RegExp(JAPANESE_TEKI_COMPOUND_RE.source, 'gu'), (seg) => ' '.repeat(seg.length));
  const deRe = new RegExp(CHINESE_DE_PHRASE_RE.source, 'gu');
  for (const m of maskedForDe.matchAll(deRe)) {
    const startOff = m.index ?? 0;
    const endOff = startOff + m[0].length;
    const sG = offsetToG.get(startOff);
    const eG = offsetToG.get(endOff);
    if (sG !== undefined && eG !== undefined && eG > sG) {
      ranges.push({ startG: sG, endG: eG });
    }
  }

  // 3. 单字简/繁中文专属字（含「這+汉字」）
  for (let i = 0; i < hanGs.length; i++) {
    const g = hanGs[i]!;
    if (
      SIMPLIFIED_CN_ONLY_RE.test(g) ||
      containsTraditionalChineseOnly(g, true) ||
      (g === '這' && i + 1 < hanGs.length && HAN_CHAR_RE.test(hanGs[i + 1]!))
    ) {
      ranges.push({ startG: i, endG: i + 1 });
    }
  }

  if (ranges.length === 0) return [];

  // 合并重叠或被强中文夹住且不含日语专属字的连续区间
  ranges.sort((a, b) => a.startG - b.startG || a.endG - b.endG);
  const merged: Array<{ startG: number; endG: number }> = [ranges[0]!];
  for (let i = 1; i < ranges.length; i++) {
    const prev = merged[merged.length - 1]!;
    const cur = ranges[i]!;
    if (cur.startG <= prev.endG) {
      prev.endG = Math.max(prev.endG, cur.endG);
    } else {
      const gap = hanGs.slice(prev.endG, cur.startG).join('');
      // 两个强中文证据之间的短共用汉字间隙（如「我们的梦」或「我爱你和你的」）归入同一中文片段，但不跨越日语专属字
      if (gap.length <= 2 && !JAPANESE_ONLY_HAN_RE.test(gap)) {
        prev.endG = Math.max(prev.endG, cur.endG);
      } else {
        merged.push(cur);
      }
    }
  }
  return merged;
}

/**
 * 将一段连续的汉字+假名 CJK 串按字素边界做全串多区间切分：
 * - 支持中文出现在开头（我爱你君の声、我爱你あの空）、中间（君の声我爱你君の声）、末尾（君の声我爱你）及多次切换；
 * - 支持中文与日语假名直接相邻，同时保护紧邻假名的日语汉字与送假名（如 君の声、光る、飾らない、永遠不滅の愛）。
 */
function splitMixedCjkRun(runText: string, baseStart: number): CjkSubRun[] {
  const gs = graphemes(runText);
  const offsets: number[] = [0];
  for (const g of gs) offsets.push(offsets.at(-1)! + g.length);

  const hasKana = gs.some((g) => KANA_CHAR_RE.test(g));
  const hasHan = gs.some((g) => HAN_CHAR_RE.test(g));
  if (!hasKana || !hasHan) {
    return [{ start: baseStart, end: baseStart + runText.length, text: runText }];
  }

  // 分解为交替的 Han 块与 Kana 块
  const blocks: Array<{ kind: 'han' | 'kana'; startG: number; endG: number }> = [];
  for (let i = 0; i < gs.length;) {
    const kind = KANA_CHAR_RE.test(gs[i]!) ? 'kana' : 'han';
    let j = i + 1;
    while (j < gs.length && (KANA_CHAR_RE.test(gs[j]!) ? 'kana' : 'han') === kind) j++;
    blocks.push({ kind, startG: i, endG: j });
    i = j;
  }

  const rawPieces: CjkSubRun[] = [];
  for (let bi = 0; bi < blocks.length; bi++) {
    const block = blocks[bi]!;
    const blockStartOff = offsets[block.startG]!;
    const blockEndOff = offsets[block.endG]!;
    const blockText = runText.slice(blockStartOff, blockEndOff);

    if (block.kind === 'kana') {
      rawPieces.push({
        start: baseStart + blockStartOff,
        end: baseStart + blockEndOff,
        text: blockText,
        hint: 'ja',
      });
      continue;
    }

    const hanGs = gs.slice(block.startG, block.endG);
    const hanOffsets: number[] = [0];
    for (const g of hanGs) hanOffsets.push(hanOffsets.at(-1)! + g.length);

    const zhRanges = findStrongChineseRangesInHanBlock(hanGs, hanOffsets, blockText);
    if (zhRanges.length === 0) {
      rawPieces.push({
        start: baseStart + blockStartOff,
        end: baseStart + blockEndOff,
        text: blockText,
        hint: 'ja',
      });
      continue;
    }

    const hasPrevKana = bi > 0;
    const hasNextKana = bi < blocks.length - 1;

    // 边界贴合：
    // - 块首无前导假名且左侧无日语专属字时，允许左侧紧邻的共用汉字并入首个中文段（例如「心爱你あの空」）
    // - 块尾无后继假名且右侧无日语专属字时，允许右侧紧邻的共用汉字并入末个中文段（例如「君の声爱我」）
    // - 反之若紧邻假名，保留假名侧非中文专属的日语汉字不破坏送假名或名词短语（例如「君の声我爱你」「我爱你君の声」「光る我爱你光る」）
    const adjusted = zhRanges.map((r) => ({ ...r }));
    if (!hasPrevKana && adjusted[0]!.startG > 0) {
      const leftText = hanGs.slice(0, adjusted[0]!.startG).join('');
      if (!JAPANESE_ONLY_HAN_RE.test(leftText) && !JAPANESE_COUNTEREXAMPLE_RE.test(leftText)) {
        adjusted[0]!.startG = 0;
      }
    }
    const lastZh = adjusted[adjusted.length - 1]!;
    if (!hasNextKana && lastZh.endG < hanGs.length) {
      const rightText = hanGs.slice(lastZh.endG).join('');
      if (!JAPANESE_ONLY_HAN_RE.test(rightText) && !JAPANESE_COUNTEREXAMPLE_RE.test(rightText)) {
        lastZh.endG = hanGs.length;
      }
    }

    let gCursor = 0;
    for (const zr of adjusted) {
      if (zr.startG > gCursor) {
        const segStartOff = blockStartOff + hanOffsets[gCursor]!;
        const segEndOff = blockStartOff + hanOffsets[zr.startG]!;
        rawPieces.push({
          start: baseStart + segStartOff,
          end: baseStart + segEndOff,
          text: runText.slice(segStartOff, segEndOff),
          hint: 'ja',
        });
      }
      const zhStartOff = blockStartOff + hanOffsets[zr.startG]!;
      const zhEndOff = blockStartOff + hanOffsets[zr.endG]!;
      rawPieces.push({
        start: baseStart + zhStartOff,
        end: baseStart + zhEndOff,
        text: runText.slice(zhStartOff, zhEndOff),
        hint: 'zh',
      });
      gCursor = zr.endG;
    }
    if (gCursor < hanGs.length) {
      const segStartOff = blockStartOff + hanOffsets[gCursor]!;
      const segEndOff = blockEndOff;
      rawPieces.push({
        start: baseStart + segStartOff,
        end: baseStart + segEndOff,
        text: runText.slice(segStartOff, segEndOff),
        hint: 'ja',
      });
    }
  }

  // 合并相邻同语言子片段，保持区间紧凑与坐标连续
  const mergedPieces: CjkSubRun[] = [];
  for (const piece of rawPieces) {
    if (!piece.text) continue;
    const prev = mergedPieces[mergedPieces.length - 1];
    if (prev && prev.hint === piece.hint && prev.end === piece.start) {
      prev.end = piece.end;
      prev.text += piece.text;
    } else {
      mergedPieces.push({ ...piece });
    }
  }
  return mergedPieces.length > 0
    ? mergedPieces
    : [{ start: baseStart, end: baseStart + runText.length, text: runText, hint: 'ja' }];
}

function tokenizeIntoRawChunks(text: string, userDictionary: readonly UserDictionaryEntry[]): RawChunk[] {
  const partitioned = partitionByUserDictionary(text, userDictionary);
  const chunks: RawChunk[] = [];
  let offset = 0;

  for (const part of partitioned) {
    const partStart = offset;
    offset += part.text.length;
    if (part.userEntry) {
      chunks.push({ start: partStart, end: offset, text: part.text, kind: 'user-dict' });
      continue;
    }

    const gs = graphemes(part.text);
    const gOffsets: number[] = [partStart];
    for (const g of gs) gOffsets.push(gOffsets.at(-1)! + g.length);

    let i = 0;
    while (i < gs.length) {
      const ch = gs[i]!;
      const start = gOffsets[i]!;

      // Dotted acronym like U.S.A.
      if (LATIN_CHAR_RE.test(ch) && gs[i + 1] === '.' && LATIN_CHAR_RE.test(gs[i + 2] ?? '')) {
        let j = i;
        while (j + 1 < gs.length && LATIN_CHAR_RE.test(gs[j]!) && gs[j + 1] === '.') {
          j += 2;
        }
        if (j < gs.length && LATIN_CHAR_RE.test(gs[j]!)) j++;
        const end = gOffsets[j]!;
        chunks.push({ start, end, text: text.slice(start, end), kind: 'latin' });
        i = j;
        continue;
      }

      if (KANA_CHAR_RE.test(ch) || HAN_CHAR_RE.test(ch)) {
        let j = i + 1;
        while (j < gs.length && (KANA_CHAR_RE.test(gs[j]!) || HAN_CHAR_RE.test(gs[j]!))) j++;
        const end = gOffsets[j]!;
        chunks.push({ start, end, text: text.slice(start, end), kind: 'cjk' });
        i = j;
        continue;
      }

      if (LATIN_CHAR_RE.test(ch)) {
        let j = i + 1;
        while (
          j < gs.length &&
          (LATIN_CHAR_RE.test(gs[j]!) ||
            /\p{Nd}/u.test(gs[j]!) ||
            (APOSTROPHE_RE.test(gs[j]!) && LATIN_CHAR_RE.test(gs[j + 1] ?? '')))
        ) {
          j++;
        }
        const end = gOffsets[j]!;
        chunks.push({ start, end, text: text.slice(start, end), kind: 'latin' });
        i = j;
        continue;
      }

      if (UNSUPPORTED_SCRIPT_RE.test(ch)) {
        let j = i + 1;
        while (j < gs.length && UNSUPPORTED_SCRIPT_RE.test(gs[j]!)) j++;
        const end = gOffsets[j]!;
        chunks.push({ start, end, text: text.slice(start, end), kind: 'unsupported' });
        i = j;
        continue;
      }

      // Neutral: whitespace, digits, punctuation, symbols, emoji
      let j = i + 1;
      while (
        j < gs.length &&
        !KANA_CHAR_RE.test(gs[j]!) &&
        !HAN_CHAR_RE.test(gs[j]!) &&
        !LATIN_CHAR_RE.test(gs[j]!) &&
        !UNSUPPORTED_SCRIPT_RE.test(gs[j]!)
      ) {
        j++;
      }
      const end = gOffsets[j]!;
      chunks.push({ start, end, text: text.slice(start, end), kind: 'neutral' });
      i = j;
    }
  }

  return chunks;
}

function inferNeighborContext(neighborTexts: readonly string[] | undefined): 'ja' | 'zh' | undefined {
  if (!neighborTexts?.length) return undefined;
  let jaScore = 0;
  let zhScore = 0;
  for (const line of neighborTexts) {
    if (!line.trim()) continue;
    if (KANA_CHAR_RE.test(line)) jaScore += 2;
    else if (JAPANESE_ONLY_HAN_RE.test(line)) jaScore += 1;
    if (containsChineseEvidence(line)) zhScore += 2;
  }
  if (jaScore > 0 && zhScore === 0) return 'ja';
  if (zhScore > 0 && jaScore === 0) return 'zh';
  if (jaScore >= zhScore + 2) return 'ja';
  if (zhScore >= jaScore + 2) return 'zh';
  return undefined;
}

function formatMixedLabel(langs: readonly ('ja' | 'zh' | 'en')[]): string {
  const hasJa = langs.includes('ja');
  const hasZh = langs.includes('zh');
  const hasEn = langs.includes('en');
  if (hasZh && hasJa && hasEn) return '中日英混合';
  if (hasJa && hasEn) return '日英混合';
  if (hasZh && hasJa) return '中日混合';
  if (hasZh && hasEn) return '中英混合';
  return langs.map((l) => LANG_NAME[l]).join('/');
}

/**
 * 片段级语言分析：
 * 1. 按字素边界拆分用户词典、CJK、拉丁、中性与暂不支持语种；
 * 2. 结合三级覆盖、归一化来源语言、同行假名及同快照相邻行弱证据决定每个片段的处理权限；
 * 3. 输出带原文 UTF-16 坐标的语言片段、行级摘要与等长日语遮盖文本。
 */
export function analyzeLineLanguage(text: string, options: AnalyzeLineLanguageOptions = {}): LineLanguageAnalysis {
  const override = resolveLanguageOverride(options.overrides);
  const branchLang = normalizeLanguageTag(options.branchLanguage);
  const userDict = options.userDictionary ?? [];
  const protectedRanges = options.protectedRanges ?? [];
  const overlapsProtected = (start: number, end: number) =>
    protectedRanges.some((r) => r.start < end && r.end > start);
  const rawChunks = tokenizeIntoRawChunks(text, userDict);

  // Compute line-level signals from raw chunks
  const lineHasKana = rawChunks.some((c) => c.kind === 'cjk' && KANA_CHAR_RE.test(c.text));
  const lineHasMultipleEnglishCues =
    rawChunks.filter((c) => {
      if (c.kind !== 'latin') return false;
      const lower = c.text.normalize('NFKC').toLowerCase().replaceAll('’', "'");
      return COMMON_ENGLISH_WORDS.has(lower) || (lower.length >= 3 && ENGLISH_CLUSTER_RE.test(lower));
    }).length >= 2;
  const neighborHint = override.effective === 'auto' && !branchLang ? inferNeighborContext(options.neighborTexts) : undefined;
  // 纯汉字报时短语也能提供语境（尤其是拆分到新来源后的首行），不覆盖明确的中文语境。
  const lineHasJapaneseTime = !branchLang && neighborHint !== 'zh' && rawChunks.some((c) =>
    c.kind === 'cjk' && /^午[前後](?:[零一二三四五六七八九]|十[一二]?)時/u.test(c.text),
  );
  const japaneseContext = lineHasKana || lineHasJapaneseTime || branchLang === 'ja' || neighborHint === 'ja';

  const segments: LanguageSegment[] = [];

  for (const chunk of rawChunks) {
    if (chunk.kind === 'user-dict') {
      segments.push({
        start: chunk.start,
        end: chunk.end,
        text: chunk.text,
        language: 'ja',
        reason: '自定义读音词条',
        allowJapaneseRuby: true,
        allowEnglishSplit: false,
        isUserDictionary: true,
      });
      continue;
    }

    if (chunk.kind === 'neutral') {
      const reason = WS_RE.test(chunk.text)
        ? '空白'
        : DIGIT_RE.test(chunk.text)
          ? '数字'
          : PUNCT_OR_SYMBOL_RE.test(chunk.text)
            ? '标点或符号'
            : '中性字符';
      segments.push({
        start: chunk.start,
        end: chunk.end,
        text: chunk.text,
        language: 'neutral',
        reason,
        allowJapaneseRuby: false,
        allowEnglishSplit: false,
      });
      continue;
    }

    if (chunk.kind === 'unsupported') {
      segments.push({
        start: chunk.start,
        end: chunk.end,
        text: chunk.text,
        language: 'unsupported',
        reason: '暂不支持的文字脚本',
        allowJapaneseRuby: false,
        allowEnglishSplit: false,
        skipReason: '暂不支持的语言',
      });
      continue;
    }

    if (chunk.kind === 'latin') {
      const res = classifyLatinWord(chunk.text, lineHasMultipleEnglishCues, override.effective, branchLang);
      const isProtected = overlapsProtected(chunk.start, chunk.end);
      segments.push({
        start: chunk.start,
        end: chunk.end,
        text: chunk.text,
        language: res.language,
        reason: isProtected ? `${res.reason}（已保护）` : res.reason,
        allowJapaneseRuby: false,
        allowEnglishSplit: isProtected ? false : res.allowEnglishSplit,
        ...(isProtected ? { protected: true, skipReason: '受保护区间，跳过英文音节切分' } : res.skipReason ? { skipReason: res.skipReason } : {}),
      });
      continue;
    }

    // chunk.kind === 'cjk'
    const subRuns = override.effective === 'auto' ? splitMixedCjkRun(chunk.text, chunk.start) : [{ start: chunk.start, end: chunk.end, text: chunk.text }];

    for (const sub of subRuns) {
      const hasKana = KANA_CHAR_RE.test(sub.text);
      const hasHan = HAN_CHAR_RE.test(sub.text);

      // Explicit override (ja / zh / en)
      if (override.effective === 'ja') {
        segments.push({
          start: sub.start,
          end: sub.end,
          text: sub.text,
          language: 'ja',
          reason: override.label,
          allowJapaneseRuby: hasHan,
          allowEnglishSplit: false,
        });
        continue;
      }
      if (override.effective === 'zh' || override.effective === 'en') {
        segments.push({
          start: sub.start,
          end: sub.end,
          text: sub.text,
          language: hasKana ? 'ja' : override.effective,
          reason: override.label,
          allowJapaneseRuby: false,
          allowEnglishSplit: false,
          skipReason: override.effective === 'zh' ? '强制中文跳过日语注音' : '强制英语跳过日语注音',
        });
        continue;
      }

      // Auto mode for CJK sub-run
      if (sub.hint === 'zh') {
        segments.push({
          start: sub.start,
          end: sub.end,
          text: sub.text,
          language: 'zh',
          reason: SIMPLIFIED_CN_ONLY_RE.test(sub.text)
            ? '简体汉字特征'
            : containsTraditionalChineseOnly(sub.text)
              ? '繁体汉字特征'
              : '中文词组特征',
          allowJapaneseRuby: false,
          allowEnglishSplit: false,
          skipReason: '中文片段',
        });
        continue;
      }

      if (hasKana) {
        segments.push({
          start: sub.start,
          end: sub.end,
          text: sub.text,
          language: 'ja',
          reason: '含日语假名',
          allowJapaneseRuby: hasHan,
          allowEnglishSplit: false,
        });
        continue;
      }

      // Pure Han sub-run (no kana inside this sub-run)
      if (JAPANESE_ONLY_HAN_RE.test(sub.text)) {
        segments.push({
          start: sub.start,
          end: sub.end,
          text: sub.text,
          language: 'ja',
          reason: '含日语固有汉字或迭代符',
          allowJapaneseRuby: true,
          allowEnglishSplit: false,
        });
        continue;
      }

      if (SIMPLIFIED_CN_ONLY_RE.test(sub.text)) {
        segments.push({
          start: sub.start,
          end: sub.end,
          text: sub.text,
          language: 'zh',
          reason: '简体汉字特征',
          allowJapaneseRuby: false,
          allowEnglishSplit: false,
          skipReason: '中文片段',
        });
        continue;
      }

      if (containsTraditionalChineseOnly(sub.text, japaneseContext)) {
        segments.push({
          start: sub.start,
          end: sub.end,
          text: sub.text,
          language: 'zh',
          reason: '繁体汉字特征',
          allowJapaneseRuby: false,
          allowEnglishSplit: false,
          skipReason: '中文片段',
        });
        continue;
      }

      if (STRONG_CHINESE_PHRASE_RE.test(sub.text) || hasChineseDePhrase(sub.text)) {
        segments.push({
          start: sub.start,
          end: sub.end,
          text: sub.text,
          language: 'zh',
          reason: '中文常见词组',
          allowJapaneseRuby: false,
          allowEnglishSplit: false,
          skipReason: '中文片段',
        });
        continue;
      }

      // Same line already has Japanese kana (e.g. "目的 の場所", "永遠 君と", "我慢 できない")
      if (lineHasKana || lineHasJapaneseTime) {
        segments.push({
          start: sub.start,
          end: sub.end,
          text: sub.text,
          language: 'ja',
          reason: lineHasKana ? '同行假名语境' : '同行日语报时语境',
          allowJapaneseRuby: true,
          allowEnglishSplit: false,
        });
        continue;
      }

      if (branchLang === 'ja') {
        segments.push({
          start: sub.start,
          end: sub.end,
          text: sub.text,
          language: 'ja',
          reason: '来源语言:ja',
          allowJapaneseRuby: true,
          allowEnglishSplit: false,
        });
        continue;
      }

      if (branchLang === 'zh') {
        segments.push({
          start: sub.start,
          end: sub.end,
          text: sub.text,
          language: 'zh',
          reason: '来源语言:zh',
          allowJapaneseRuby: false,
          allowEnglishSplit: false,
          skipReason: '来源语言为中文',
        });
        continue;
      }

      if (neighborHint === 'ja') {
        segments.push({
          start: sub.start,
          end: sub.end,
          text: sub.text,
          language: 'ja',
          reason: '相邻行日语语境',
          allowJapaneseRuby: true,
          allowEnglishSplit: false,
        });
        continue;
      }

      if (neighborHint === 'zh') {
        segments.push({
          start: sub.start,
          end: sub.end,
          text: sub.text,
          language: 'zh',
          reason: '相邻行中文语境',
          allowJapaneseRuby: false,
          allowEnglishSplit: false,
          skipReason: '相邻行中文语境',
        });
        continue;
      }

      // 中日共用弱证据词（如 永遠/一切/不要/所有/不能/一起）：缺乏来源与邻行语境时进入待确认，不武断判为中文或日语
      if (WEAK_CJK_SHARED_PHRASE_RE.test(sub.text)) {
        segments.push({
          start: sub.start,
          end: sub.end,
          text: sub.text,
          language: 'ambiguous',
          reason: '中日共用词汇，缺少语境',
          allowJapaneseRuby: false,
          allowEnglishSplit: false,
          skipReason: '待确认语言',
        });
        continue;
      }

      // Japanese-specific counterexample compound like 「我慢」「大丈夫」「素敵」 without context
      if (JAPANESE_COUNTEREXAMPLE_RE.test(sub.text) && /^(?:我慢|大丈夫|素敵|大変|本当|一生懸命)$/u.test(sub.text)) {
        segments.push({
          start: sub.start,
          end: sub.end,
          text: sub.text,
          language: 'ja',
          reason: '日语常见词形',
          allowJapaneseRuby: true,
          allowEnglishSplit: false,
        });
        continue;
      }

      // Ambiguous CJK-shared Han without sufficient context: do NOT silently annotate as Japanese!
      segments.push({
        start: sub.start,
        end: sub.end,
        text: sub.text,
        language: 'ambiguous',
        reason: '中日共用汉字，缺少语境',
        allowJapaneseRuby: false,
        allowEnglishSplit: false,
        skipReason: '待确认语言',
      });
    }
  }

  // Build masked text (equal UTF-16 length) and track maskedRanges explicitly so restore / pause / missingSpots
  // can distinguish masked placeholders from real whitespace.
  const maskedRanges: MaskedRange[] = [];
  let maskedText = '';
  for (const seg of segments) {
    if (HAN_CHAR_RE.test(seg.text) && !seg.allowJapaneseRuby) {
      maskedText += seg.text.replace(/[\p{Script=Han}々〆]/gu, (ch) => ' '.repeat(ch.length));
      maskedRanges.push({
        start: seg.start,
        end: seg.end,
        kind: seg.language === 'ambiguous' ? 'ambiguous-language' : 'skipped-language',
        reason: seg.skipReason ?? seg.reason,
      });
    } else {
      maskedText += seg.text;
    }
  }

  // Derive line-level summary from segments
  const concreteLangs: Array<'ja' | 'zh' | 'en'> = [];
  let hasAmbiguous = false;
  let hasUnsupported = false;
  for (const seg of segments) {
    if (seg.language === 'ja' || seg.language === 'zh' || seg.language === 'en') {
      if (!concreteLangs.includes(seg.language)) concreteLangs.push(seg.language);
    } else if (seg.language === 'ambiguous') {
      hasAmbiguous = true;
    } else if (seg.language === 'unsupported') {
      hasUnsupported = true;
    }
  }

  let kind: LineLanguageKind;
  let label: string;
  if (override.effective !== 'auto' && concreteLangs.length <= 1) {
    kind = override.effective;
    label = LANG_NAME[override.effective];
  } else if (concreteLangs.length > 1) {
    kind = 'mixed';
    label = formatMixedLabel(concreteLangs);
  } else if (concreteLangs.length === 1) {
    kind = concreteLangs[0]!;
    label = LANG_NAME[kind];
  } else if (hasAmbiguous) {
    kind = 'ambiguous';
    label = '待确认';
  } else if (hasUnsupported) {
    kind = 'unsupported';
    label = '暂不支持';
  } else {
    kind = 'neutral';
    label = '中性内容';
  }

  const effectiveReason =
    override.source !== 'auto'
      ? override.label
      : `${label} · 自动`;

  const hasEligibleJapanese = segments.some((s) => s.allowJapaneseRuby);
  const hasEligibleEnglish = segments.some((s) => s.allowEnglishSplit);
  const hasAmbiguousHan = segments.some((s) => s.language === 'ambiguous' && HAN_CHAR_RE.test(s.text));

  return {
    text,
    segments,
    summary: {
      kind,
      languages: concreteLangs,
      label,
      effectiveReason,
      override,
    },
    maskedText,
    maskedRanges,
    hasEligibleJapanese,
    hasEligibleEnglish,
    hasAmbiguousHan,
  };
}

/** 从同一来源快照中提取相邻行正文作为弱上下文证据（保证当前行与整个来源一致）。 */
export function neighborTextsForLine(lines: readonly { text: string }[], lineIndex: number, radius = 3): string[] {
  const out: string[] = [];
  if (lineIndex < 0 || lineIndex >= lines.length) return out;
  for (let i = Math.max(0, lineIndex - radius); i <= Math.min(lines.length - 1, lineIndex + radius); i++) {
    if (i === lineIndex) continue;
    const text = lines[i]?.text.trim();
    if (text) out.push(text);
  }
  return out;
}
