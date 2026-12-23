// 共享的片段级语言识别、遮盖与覆盖层级解析模块：
// - 以字素边界记录 UTF-16 起止偏移；
// - 区分日语、中文、英语、中性内容、待确认（中日共用汉字/疑似罗马音拼音）与暂不支持的语言；
// - 统一供面板标签、词典需求判断、智能切分、日语注音遮盖与遗漏检查使用。

import { graphemes } from '../model/token-segments';
import { partitionByUserDictionary } from './japanese-furigana';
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

// 严格剔除现代日语常用新字体的繁体/中文专属字，避免误伤日语汉字
const TRADITIONAL_CN_ONLY_RE =
  /[們這嗎妳麼牠祂喺嘅咁嘢啲佢說國學體會來對發讓聽歡關觀覺變綠絕氣樣經總邊隱顏點萬與兩嚴樂廣應懷戀戰擴數斷條權歸歲殘淺溫滿燈畫當聲舉處號譯讀讚賣寶實寫將專屬帶從惡擔擇據攝收敘曉榮檢櫻步沒澤濟濱瀧靈獨獻獸盡眞睜禮稱穩粹絲緣縣縱繪繼續纖臟腦腳臉舊艷藝藏藥蟲螢蠻裝覽觸謠證譽豐貓轉輕辭辨辯邁醫釋鐵隨險雜雙靜賴顧顯飾養餘驅驗驛髮黑默黨齊齒龍龜]/u;

// 日语专属特征字（含迭代符 々、〆 与日本新字体/国字）
const JAPANESE_ONLY_HAN_RE = /[々〆広駅図咲込働畑辻峠枠栃榊凪雫匂噺畠躾仭]/u;

// 明确日语反例词（避免被当成中文或误拆）
const JAPANESE_COUNTEREXAMPLE_RE = /(?:我々|我慢|大丈夫|素敵|大変|本当|一生懸命|了解|運命的|目的)/u;

// 明确中文高频词组（不含日语常用词如 目的/運命的/了解/我慢/我々）
const CHINESE_PHRASE_RE =
  /(?:我爱你|我愛你|我们的|我們的|你们的|你們的|他们的|他們的|她的|他的|我的|你的|心中的|梦中的|夢中的|眼中的|心中的光|我们|我們|你们|你們|他们|他們|什么|什麼|怎么|怎麼|没有|沒有|不是|不会|不會|不能|不要|已经|已經|因为|因為|所以|如果|但是|可是|只是|一直|一起|所有|一切|这里|這裡|那里|那裡|哪里|哪裡|时候|時候|永远|永遠|世界里|世界裡|爱着|愛著|想着|想著|看着|看著|听着|聽著)/u;

// 中文属格「X的Y」（排除日语「目的」「的確」「的中」「的場」与句尾「〜的」）
const CHINESE_DE_PHRASE_RE =
  /(?<![目])[\p{Script=Han}]的(?!確|中|場|射|確|外)[\p{Script=Han}]/u;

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

export function containsTraditionalChineseOnly(text: string): boolean {
  return TRADITIONAL_CN_ONLY_RE.test(text);
}

export function containsChineseEvidence(text: string): boolean {
  return (
    SIMPLIFIED_CN_ONLY_RE.test(text) ||
    TRADITIONAL_CN_ONLY_RE.test(text) ||
    CHINESE_PHRASE_RE.test(text) ||
    CHINESE_DE_PHRASE_RE.test(text)
  );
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

/**
 * 将一段连续的汉字+假名 CJK 串在必要时切分为中文片段和日语片段（例如无标点的「我爱你君の声」 -> 「我爱你」 + 「君の声」）。
 */
function splitMixedCjkRun(runText: string, baseStart: number): Array<{ start: number; end: number; text: string; hint?: 'ja' | 'zh' }> {
  const gs = graphemes(runText);
  const offsets: number[] = [0];
  for (const g of gs) offsets.push(offsets.at(-1)! + g.length);

  const hasKana = gs.some((g) => KANA_CHAR_RE.test(g));
  const hasHan = gs.some((g) => HAN_CHAR_RE.test(g));
  if (!hasKana || !hasHan) {
    return [{ start: baseStart, end: baseStart + runText.length, text: runText }];
  }

  // Check if there is a clear Chinese prefix before a Japanese (Han + Kana) sequence.
  const firstKanaIdx = gs.findIndex((g) => KANA_CHAR_RE.test(g));
  if (firstKanaIdx >= 2) {
    const hanPrefix = gs.slice(0, firstKanaIdx).join('');
    // Find rightmost Chinese-exclusive char or Chinese phrase ending inside hanPrefix
    let splitCharIdx = -1;

    // 1. Check Chinese phrase matches inside hanPrefix
    const phraseRe = new RegExp(CHINESE_PHRASE_RE.source, 'gu');
    for (const m of hanPrefix.matchAll(phraseRe)) {
      const endOffset = (m.index ?? 0) + m[0].length;
      const gIdx = offsets.indexOf(endOffset);
      if (gIdx > 0 && gIdx < firstKanaIdx) {
        splitCharIdx = Math.max(splitCharIdx, gIdx);
      }
    }

    // 2. Check SC-only or TC-only chars inside hanPrefix
    for (let i = 0; i < firstKanaIdx; i++) {
      if (SIMPLIFIED_CN_ONLY_RE.test(gs[i]!) || TRADITIONAL_CN_ONLY_RE.test(gs[i]!)) {
        splitCharIdx = Math.max(splitCharIdx, i + 1);
      }
    }

    if (splitCharIdx > 0 && splitCharIdx < firstKanaIdx) {
      const zhPart = runText.slice(0, offsets[splitCharIdx]!);
      const jaPart = runText.slice(offsets[splitCharIdx]!);
      // Verify the Japanese tail starts with non-CN-exclusive Han attached to kana
      if (!SIMPLIFIED_CN_ONLY_RE.test(jaPart) && !TRADITIONAL_CN_ONLY_RE.test(jaPart)) {
        return [
          { start: baseStart, end: baseStart + zhPart.length, text: zhPart, hint: 'zh' },
          { start: baseStart + zhPart.length, end: baseStart + runText.length, text: jaPart, hint: 'ja' },
        ];
      }
    }
  }

  return [{ start: baseStart, end: baseStart + runText.length, text: runText, hint: 'ja' }];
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
      segments.push({
        start: chunk.start,
        end: chunk.end,
        text: chunk.text,
        language: res.language,
        reason: res.reason,
        allowJapaneseRuby: false,
        allowEnglishSplit: res.allowEnglishSplit,
        ...(res.skipReason ? { skipReason: res.skipReason } : {}),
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
            : TRADITIONAL_CN_ONLY_RE.test(sub.text)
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

      if (TRADITIONAL_CN_ONLY_RE.test(sub.text)) {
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

      if (CHINESE_PHRASE_RE.test(sub.text) || CHINESE_DE_PHRASE_RE.test(sub.text)) {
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

      // Same line already has Japanese kana (e.g. "目的 の場所", "他人、誰か", "我慢 できない")
      if (lineHasKana) {
        segments.push({
          start: sub.start,
          end: sub.end,
          text: sub.text,
          language: 'ja',
          reason: '同行假名语境',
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
