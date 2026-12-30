// 基于 Kuromoji Viterbi 格架的通用日语词形消歧与候选读音提取：
// - 复用单次分词构建的 Viterbi Lattice，零词典格式变更，兼容全部已安装与离线导入的 NAIST-jdic 词典；
// - 解决「光が[コウガ]」「光は[コウハ]」「朝が[チョウガ]」「山が[サンガ]」「歯が[シガ]」等
//   因行尾/标点/接尾辞连接代价偏差导致「名词 + 助词」被词典整词吞并的歧义；
// - 支持可选相邻下一行日语片段作为弱跨行上下文证据（适应歌词常在助词处断行的特点）；
// - 保留高价值的备选读音与备选切分信息，供预览核对与第二部分 CTC 音频评分复用。

import type { IpadicFeatures, TokenizerBuilder } from '@patdx/kuromoji';
import { katakanaToHiragana } from './mora-splitter';

export type KuromojiTokenizer = Awaited<ReturnType<TokenizerBuilder['build']>>;

const KUROMOJI_PUNCTUATION_RE = /、|。/u;

function splitByPunctuation(input: string): string[] {
  const sentences: string[] = [];
  let tail = input;
  while (tail.length > 0) {
    const index = tail.search(KUROMOJI_PUNCTUATION_RE);
    if (index < 0) {
      sentences.push(tail);
      break;
    }
    sentences.push(tail.slice(0, index + 1));
    tail = tail.slice(index + 1);
  }
  return sentences;
}

export type ReadingCandidateSource =
  | 'kuromoji'
  | 'lattice-alt'
  | 'reanalysis'
  | 'cross-line'
  | 'context-rule'
  | 'whole-word-alt';

export interface ReadingCandidateInfo {
  /** 候选读音（片假名或平假名；经上层统一转为平假名并按当前演唱规则分拍）。 */
  reading: string;
  /** 候选来源。 */
  source: ReadingCandidateSource;
  /** 备选说明（供界面核对展示）。 */
  note?: string;
  /** 若该候选对应不同分词边界（例如整词「光が」vs「光+が」或「二人」vs「二+人」），记录对应表层词形。 */
  surface?: string;
}

export interface FuriganaWorkerMorpheme {
  surface_form: string;
  reading?: string;
  pos?: string;
  pos_detail_1?: string;
  basic_form?: string;
  start?: number;
  end?: number;
  candidates?: string[];
  candidateInfos?: ReadingCandidateInfo[];
  needsConfirmation?: boolean;
  confirmationReason?: string;
}

/** 从相邻下一行歌词提取最多 8 个前导日语字符作为弱跨行语境（不引入非日语或标点噪声）。 */
export function extractNextJapaneseContext(nextLineText: string | undefined): string | undefined {
  if (!nextLineText) return undefined;
  const trimmed = nextLineText.trim().replace(/^[\s「『（(【\[―—…・、。,.!！?？]+/u, '');
  if (!trimmed) return undefined;
  const match = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー々]{1,8}/u.exec(trimmed);
  if (!match) return undefined;
  const head = match[0]!;
  // 至少包含假名或两个以上汉字才作为弱语境，避免孤立单字或纯符号干扰
  if (!/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(head) && head.length < 2) return undefined;
  return head;
}

const NOUN_PARTICLE_RE = /^(\p{Script=Han}+)([がはをにのとでもへやか])$/u;
const HAS_KANJI_RE = /\p{Script=Han}/u;

const PARTICLE_KATAKANA: ReadonlyMap<string, readonly string[]> = new Map([
  ['が', ['ガ']],
  ['は', ['ハ', 'ワ']],
  ['を', ['ヲ']],
  ['に', ['ニ']],
  ['の', ['ノ']],
  ['と', ['ト']],
  ['で', ['デ']],
  ['も', ['モ']],
  ['へ', ['ヘ', 'エ']],
  ['や', ['ヤ']],
  ['か', ['カ']],
]);

// 「名词+助词」去右边界代价后显著优于整词名词的阈值（实测 NAIST-jdic：光が=-1168, 光は=-613, 朝が=-746, 山が=-684,
// 歯が=-942；而全部合法な形容词/固定词 静か=+1576, 愚か=+2117, 床や=+585, 序で=+326, 犬死に=+211 均为正值）
const STRONG_SPLIT_DELTA_THRESHOLD = -200;
// 保留候选备选路径的温和代价窗口（不强拆，仅保留备选信息）
const ALT_SPLIT_DELTA_THRESHOLD = 1200;
// 同边界格架备选读音的最大代价差与数量上限
const LATTICE_ALT_MAX_COST_DELTA = 1800;
const LATTICE_ALT_CONFIRM_DELTA = 350;
const MAX_READING_CANDIDATES = 3;

/** 判断 alt 是否仅在首音节发生了连浊（如 サクラ vs ザクラ、ヒカリ vs ビカリ），词首/非汉字后不将其作为独立备选。 */
function isInitialRendakuOnlyVariant(primary: string, alt: string): boolean {
  if (primary.length < 2 || primary.length !== alt.length) return false;
  if (primary.slice(1) !== alt.slice(1)) return false;
  const pNfd = primary[0]!.normalize('NFD');
  const aNfd = alt[0]!.normalize('NFD');
  return pNfd[0] === aNfd[0] && pNfd !== aNfd;
}

interface ParsedNodeFeature {
  surface: string;
  pos?: string;
  pos_detail_1?: string;
  basic_form?: string;
  reading?: string;
}

function parseKnownFeatures(tokenizer: KuromojiTokenizer, nodeId: number): ParsedNodeFeature | undefined {
  const raw = tokenizer.token_info_dictionary.getFeatures(String(nodeId));
  if (!raw) return undefined;
  const cols = raw.split(',');
  const surface = cols[0] ?? '';
  const pos = cols[1] && cols[1] !== '*' ? cols[1] : undefined;
  const pos_detail_1 = cols[2] && cols[2] !== '*' ? cols[2] : undefined;
  const basic_form = cols[7] && cols[7] !== '*' ? cols[7] : undefined;
  const reading = cols[8] && cols[8] !== '*' ? cols[8] : undefined;
  return {
    surface,
    ...(pos ? { pos } : {}),
    ...(pos_detail_1 ? { pos_detail_1 } : {}),
    ...(basic_form ? { basic_form } : {}),
    ...(reading ? { reading } : {}),
  };
}

function formatLatticeNode(
  tokenizer: KuromojiTokenizer,
  node: { name: number; type: string; start_pos: number; length: number; surface_form: string },
  basePos: number,
): IpadicFeatures {
  if (node.type === 'KNOWN') {
    const raw = tokenizer.token_info_dictionary.getFeatures(String(node.name));
    const features = raw ? raw.split(',') : [];
    return tokenizer.formatter.formatEntry(node.name, basePos + node.start_pos, node.type, features);
  }
  const raw = tokenizer.unknown_dictionary.getFeatures(String(node.name));
  const features = raw ? raw.split(',') : [];
  return tokenizer.formatter.formatUnknownEntry(
    node.name,
    basePos + node.start_pos,
    node.type,
    features,
    node.surface_form,
  );
}

function isValidStemSplit(
  wholeReading: string,
  stemReading: string,
  matchedParticleKata: string,
): boolean {
  // 拒绝「乾死に[ヒジニ] -> 乾死[ヒジニ]+に」这类送假名/动词名词重复读音
  if (!stemReading || stemReading === wholeReading) return false;
  // 拒绝「届出で[トドケイデ] -> 届出[トドケデ]+で」这类词干读音本身已以同假名结尾且总长未增加的误拆
  if (stemReading.endsWith(matchedParticleKata) && wholeReading.length <= stemReading.length + 1) return false;
  return true;
}

function extractSameSpanLatticeCandidates(
  tokenizer: KuromojiTokenizer,
  nodesAtEnd: ReadonlyArray<{
    name: number;
    type: string;
    length: number;
    shortest_cost: number;
  }>,
  chosenNode: { length: number; shortest_cost: number },
  chosenReading: string,
  chosenPos: string | undefined,
  allowRendakuVariant: boolean,
): { infos: ReadingCandidateInfo[]; closeAlternative: boolean } {
  const byReading = new Map<string, { delta: number; pos?: string }>();
  for (const n of nodesAtEnd) {
    if (n.type !== 'KNOWN' || n.length !== chosenNode.length) continue;
    const feat = parseKnownFeatures(tokenizer, n.name);
    if (!feat?.reading || feat.reading === chosenReading) continue;
    if (!allowRendakuVariant && isInitialRendakuOnlyVariant(chosenReading, feat.reading)) continue;
    // 只收集词性相容（同词性或名词类）的候选读音，避免无关虚词噪声
    if (chosenPos && feat.pos && feat.pos !== chosenPos && feat.pos !== '名詞') continue;
    const delta = n.shortest_cost - chosenNode.shortest_cost;
    if (delta > LATTICE_ALT_MAX_COST_DELTA) continue;
    const prev = byReading.get(feat.reading);
    if (!prev || delta < prev.delta) {
      byReading.set(feat.reading, { delta, ...(feat.pos ? { pos: feat.pos } : {}) });
    }
  }
  const sorted = [...byReading.entries()]
    .sort((a, b) => a[1].delta - b[1].delta)
    .slice(0, MAX_READING_CANDIDATES - 1);

  const infos: ReadingCandidateInfo[] = sorted.map(([reading]) => ({
    reading,
    source: 'lattice-alt',
    note: '词典备选读音',
  }));
  const closeAlternative = sorted.length > 0 && sorted[0]![1].delta <= LATTICE_ALT_CONFIRM_DELTA;
  return { infos, closeAlternative };
}

function mergeCandidateList(
  primaryReading: string | undefined,
  primarySource: ReadingCandidateSource,
  primaryNote: string | undefined,
  extra: readonly ReadingCandidateInfo[],
): { candidates?: string[]; candidateInfos?: ReadingCandidateInfo[] } {
  if (!primaryReading) return {};
  const infos: ReadingCandidateInfo[] = [
    { reading: primaryReading, source: primarySource, ...(primaryNote ? { note: primaryNote } : {}) },
  ];
  const seen = new Set<string>([primaryReading]);
  for (const item of extra) {
    if (!item.reading || seen.has(item.reading)) continue;
    seen.add(item.reading);
    infos.push(item);
    if (infos.length >= MAX_READING_CANDIDATES) break;
  }
  if (infos.length <= 1) return {};
  return {
    candidates: infos.map((c) => c.reading),
    candidateInfos: infos,
  };
}

/**
 * 使用真实 Kuromoji Tokenizer 对单段日语文本执行分词、格架级「名词+助词」歧义重分析与有限候选提取。
 * 严格保证输出 morphemes 的 surface_form 拼接与原文 text 完全相等，且 UTF-16 起止坐标可逆。
 */
export function tokenizeWithLatticeReanalysis(
  tokenizer: KuromojiTokenizer,
  text: string,
  nextLineContext?: string,
): FuriganaWorkerMorpheme[] {
  if (!text) return [];

  const sentences = splitByPunctuation(text);
  const cc = tokenizer.viterbi_searcher.connection_costs;
  const output: FuriganaWorkerMorpheme[] = [];
  let globalOffset = 0;

  for (let sIdx = 0; sIdx < sentences.length; sIdx++) {
    const sentence = sentences[sIdx]!;
    if (!sentence) continue;
    const isLastSentence = sIdx === sentences.length - 1;
    const lattice = tokenizer.getLattice(sentence);
    const bestPath = tokenizer.viterbi_searcher.search(lattice);

    let localCursor = 0;
    const items = bestPath.map((node) => {
      const formatted = formatLatticeNode(tokenizer, node, globalOffset);
      const surface = formatted.surface_form;
      const localStart = localCursor;
      const localEnd = localCursor + surface.length;
      localCursor = localEnd;
      return {
        node,
        formatted,
        surface_form: surface,
        reading: formatted.reading && formatted.reading !== '*' ? formatted.reading : undefined,
        pos: formatted.pos && formatted.pos !== '*' ? formatted.pos : undefined,
        pos_detail_1: formatted.pos_detail_1 && formatted.pos_detail_1 !== '*' ? formatted.pos_detail_1 : undefined,
        basic_form: formatted.basic_form && formatted.basic_form !== '*' ? formatted.basic_form : undefined,
        localStart,
        localEnd,
        start: globalOffset + localStart,
        end: globalOffset + localEnd,
      };
    });

    for (let i = 0; i < items.length; i++) {
      const cur = items[i]!;
      const next = items[i + 1];
      const isSentenceEnd = i === items.length - 1;
      const isLineEnd = isLastSentence && isSentenceEnd;
      const isRightBoundary =
        isSentenceEnd ||
        next?.pos === '記号' ||
        (next?.surface_form === '君' && next.reading === 'クン');

      // 旧活用词干可能吞掉下个词元的送假名，造成「隠[かくれ]れる」重复一拍。
      // 仅在格架中存在同起点、同读音且代价更低的带送假名动词时，缩短基座读音，不移动词元边界。
      if (cur.pos === '動詞' && cur.reading && cur.reading.length > 1 && /^\p{Unified_Ideograph}$/u.test(cur.surface_form) &&
          next && katakanaToHiragana(cur.reading.at(-1)!) === next.surface_form[0]) {
        const extended = cur.surface_form + next.surface_form[0];
        const supported = lattice.nodes_end_at[cur.localEnd + 1]?.some((node) => {
          if (node.type !== 'KNOWN' || node.start_pos !== cur.node.start_pos || node.shortest_cost >= cur.node.shortest_cost) return false;
          const feature = parseKnownFeatures(tokenizer, node.name);
          return feature?.pos === '動詞' && feature.surface === extended && feature.reading === cur.reading;
        });
        if (supported) {
          const stem = cur.reading.slice(0, -1);
          output.push({
            surface_form: cur.surface_form, pos: cur.pos, reading: stem, start: cur.start, end: cur.end,
            ...mergeCandidateList(stem, 'reanalysis', '送假名与下一词元重叠', [
              { reading: cur.reading, source: 'kuromoji', note: '原词干读音' },
            ]),
          });
          continue;
        }
      }

      const nounParticleMatch =
        cur.pos === '名詞' && cur.reading && cur.node.type === 'KNOWN'
          ? NOUN_PARTICLE_RE.exec(cur.surface_form)
          : null;

      if (nounParticleMatch && cur.reading && isRightBoundary) {
        const stem = nounParticleMatch[1]!;
        const particle = nounParticleMatch[2]!;
        const particleKatas = PARTICLE_KATAKANA.get(particle) ?? [];
        const matchedPKata = particleKatas.find((pk) => cur.reading!.endsWith(pk));

        if (matchedPKata) {
          const stemEndLocal = cur.localEnd - particle.length;
          const stemNodes = (lattice.nodes_end_at[stemEndLocal] ?? []).filter(
            (n) => n.type === 'KNOWN' && n.length === stem.length,
          );
          const particleNodes = (lattice.nodes_end_at[cur.localEnd] ?? []).filter(
            (n) => n.type === 'KNOWN' && n.length === particle.length,
          );

          let bestSplit:
            | {
                stemFeat: ParsedNodeFeature;
                particleFeat: ParsedNodeFeature;
                cost: number;
                stemNode: (typeof stemNodes)[number];
              }
            | undefined;

          for (const sNode of stemNodes) {
            const sFeat = parseKnownFeatures(tokenizer, sNode.name);
            if (!sFeat || sFeat.pos !== '名詞' || !sFeat.reading) continue;
            if (!isValidStemSplit(cur.reading, sFeat.reading, matchedPKata)) continue;
            for (const pNode of particleNodes) {
              const pFeat = parseKnownFeatures(tokenizer, pNode.name);
              if (!pFeat || pFeat.pos !== '助詞') continue;
              const splitCost = sNode.shortest_cost + cc.get(sNode.right_id, pNode.left_id) + pNode.cost;
              if (!bestSplit || splitCost < bestSplit.cost) {
                bestSplit = { stemFeat: sFeat, particleFeat: pFeat, cost: splitCost, stemNode: sNode };
              }
            }
          }

          const altWholeStemReading = cur.reading.slice(0, -matchedPKata.length);
          const delta = bestSplit ? bestSplit.cost - cur.node.shortest_cost : Number.POSITIVE_INFINITY;

          // 路径 1：去右边界（EOS/标点/君[クン]）代价后，词干名词 + 助词在格架上显著优于整词名词
          if (bestSplit && delta < STRONG_SPLIT_DELTA_THRESHOLD) {
            const extraAlts: ReadingCandidateInfo[] = [];
            if (altWholeStemReading && altWholeStemReading !== bestSplit.stemFeat.reading) {
              extraAlts.push({
                reading: altWholeStemReading,
                source: 'whole-word-alt',
                surface: cur.surface_form,
                note: `原词典整词「${cur.surface_form}」`,
              });
            }
            const cand = mergeCandidateList(bestSplit.stemFeat.reading, 'reanalysis', '名词+助词重分析', extraAlts);
            output.push({
              surface_form: stem,
              ...(bestSplit.stemFeat.reading ? { reading: bestSplit.stemFeat.reading } : {}),
              pos: '名詞',
              ...(bestSplit.stemFeat.pos_detail_1 ? { pos_detail_1: bestSplit.stemFeat.pos_detail_1 } : {}),
              ...(bestSplit.stemFeat.basic_form ? { basic_form: bestSplit.stemFeat.basic_form } : {}),
              start: cur.start,
              end: cur.end - particle.length,
              ...cand,
            });
            output.push({
              surface_form: particle,
              reading: bestSplit.particleFeat.reading ?? matchedPKata,
              pos: '助詞',
              ...(bestSplit.particleFeat.pos_detail_1 ? { pos_detail_1: bestSplit.particleFeat.pos_detail_1 } : {}),
              ...(bestSplit.particleFeat.basic_form ? { basic_form: bestSplit.particleFeat.basic_form } : {}),
              start: cur.end - particle.length,
              end: cur.end,
            });
            continue;
          }

          // 路径 2：行尾且存在下一行日语弱语境（如「空や」+「海を越えて」），局部验证跨行分词是否自然拆为 名词+助词
          if (isLineEnd && nextLineContext) {
            const probeTokens = tokenizer.tokenize(`${cur.surface_form}${nextLineContext}`);
            const first = probeTokens[0];
            const second = probeTokens[1];
            if (
              first &&
              second &&
              first.surface_form === stem &&
              first.pos === '名詞' &&
              first.reading &&
              first.reading !== '*' &&
              second.surface_form === particle &&
              second.pos === '助詞' &&
              isValidStemSplit(cur.reading, first.reading, matchedPKata)
            ) {
              const extraAlts: ReadingCandidateInfo[] = [];
              if (altWholeStemReading && altWholeStemReading !== first.reading) {
                extraAlts.push({
                  reading: altWholeStemReading,
                  source: 'whole-word-alt',
                  surface: cur.surface_form,
                  note: `原词典整词「${cur.surface_form}」`,
                });
              }
              const cand = mergeCandidateList(first.reading, 'cross-line', '结合下行语境重分析', extraAlts);
              output.push({
                surface_form: stem,
                reading: first.reading,
                pos: '名詞',
                ...(first.pos_detail_1 && first.pos_detail_1 !== '*' ? { pos_detail_1: first.pos_detail_1 } : {}),
                ...(first.basic_form && first.basic_form !== '*' ? { basic_form: first.basic_form } : {}),
                start: cur.start,
                end: cur.end - particle.length,
                ...cand,
              });
              output.push({
                surface_form: particle,
                reading: second.reading && second.reading !== '*' ? second.reading : matchedPKata,
                pos: '助詞',
                ...(second.pos_detail_1 && second.pos_detail_1 !== '*' ? { pos_detail_1: second.pos_detail_1 } : {}),
                ...(second.basic_form && second.basic_form !== '*' ? { basic_form: second.basic_form } : {}),
                start: cur.end - particle.length,
                end: cur.end,
              });
              continue;
            }
          }

          // 路径 3：温和歧义区间（保留原词典整词不强拆，但保留「词干+助词」备选读音与切分提示）
          if (
            bestSplit &&
            delta < ALT_SPLIT_DELTA_THRESHOLD &&
            bestSplit.stemFeat.reading &&
            altWholeStemReading &&
            bestSplit.stemFeat.reading !== altWholeStemReading
          ) {
            const altFullReading = `${bestSplit.stemFeat.reading}${bestSplit.particleFeat.reading ?? matchedPKata}`;
            const cand = mergeCandidateList(cur.reading, 'kuromoji', '词典首选', [
              {
                reading: altFullReading,
                source: 'reanalysis',
                surface: `${stem}+${particle}`,
                note: `或拆分为「${stem}+${particle}」`,
              },
            ]);
            output.push({
              surface_form: cur.surface_form,
              reading: cur.reading,
              ...(cur.pos ? { pos: cur.pos } : {}),
              ...(cur.pos_detail_1 ? { pos_detail_1: cur.pos_detail_1 } : {}),
              ...(cur.basic_form ? { basic_form: cur.basic_form } : {}),
              start: cur.start,
              end: cur.end,
              ...cand,
              needsConfirmation: true,
              confirmationReason: `疑似名词+助词歧义（${cur.surface_form} / ${stem}+${particle}）`,
            });
            continue;
          }
        }
      }

      // 常规词元：仅对含汉字的 KNOWN 词元提取同边界有限词典备选读音
      let candFields: {
        candidates?: string[];
        candidateInfos?: ReadingCandidateInfo[];
        needsConfirmation?: boolean;
        confirmationReason?: string;
      } = {};
      if (cur.node.type === 'KNOWN' && cur.reading && HAS_KANJI_RE.test(cur.surface_form)) {
        const prevItem = items[i - 1];
        const allowRendakuVariant = !!prevItem && HAS_KANJI_RE.test(prevItem.surface_form);
        const nodesAtEnd = lattice.nodes_end_at[cur.localEnd] ?? [];
        const { infos, closeAlternative } = extractSameSpanLatticeCandidates(
          tokenizer,
          nodesAtEnd,
          cur.node,
          cur.reading,
          cur.pos,
          allowRendakuVariant,
        );
        if (infos.length > 0) {
          const merged = mergeCandidateList(cur.reading, 'kuromoji', '词典首选', infos);
          candFields = {
            ...merged,
            ...(closeAlternative
              ? {
                  needsConfirmation: true,
                  confirmationReason: '词典存在相近代价的备选读音',
                }
              : {}),
          };
        }
      }

      output.push({
        surface_form: cur.surface_form,
        ...(cur.reading ? { reading: cur.reading } : {}),
        ...(cur.pos ? { pos: cur.pos } : {}),
        ...(cur.pos_detail_1 ? { pos_detail_1: cur.pos_detail_1 } : {}),
        ...(cur.basic_form ? { basic_form: cur.basic_form } : {}),
        start: cur.start,
        end: cur.end,
        ...candFields,
      });
    }

    globalOffset += sentence.length;
  }

  return output;
}
