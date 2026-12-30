import { graphemes } from '../model/token-segments';
import { createDefaultDictStorage } from './dict-store';
import { parseCmu, validateCmuBytes, type CmuDict } from './english-cmu-parser';
import type { EnglishCmuWorkerRequest, EnglishCmuWorkerResponse } from './english-cmu.worker';

export { parseCmu, type CmuDict };
export const CMUDICT_DEFAULT_URL = 'https://raw.githubusercontent.com/cmusphinx/cmudict/master/cmudict.dict';

const name = 'cmudict.dict';
let storage: ReturnType<typeof createDefaultDictStorage> | undefined;
const store = () => (storage ??= createDefaultDictStorage('cmudict'));
let cached: CmuDict | undefined;
let inflight: Promise<CmuDict | undefined> | undefined;
let generation = 0;
let nextWorkerRequestId = 1;

export type EnglishSplitStatus =
  | 'split'
  | 'monosyllable'
  | 'unknown'
  | 'variant-conflict'
  | 'align-failed'
  | 'budget-exceeded'
  | 'protected';

export interface EnglishSplitResult {
  word: string;
  status: EnglishSplitStatus;
  /** 实际采用的切分结果（严格拼接等于原文 word）。 */
  parts: string[];
  /** 所有有效的候选切法（按首选优先排序，已去重）。 */
  candidates: string[][];
  reason: string;
  /** 当已有非平凡手动切点且与新建议冲突时记录冲突建议。 */
  proposedParts?: string[];
  conflict?: boolean;
}

async function parseAndValidateCmu(bytes: Uint8Array, options?: { transfer?: boolean }): Promise<CmuDict> {
  if (typeof Worker === 'undefined') {
    return validateCmuBytes(bytes);
  }

  let worker: Worker;
  try {
    worker = new Worker(new URL('./english-cmu.worker.ts', import.meta.url), { type: 'module' });
  } catch {
    return validateCmuBytes(bytes);
  }

  const requestId = nextWorkerRequestId++;
  try {
    return await new Promise<CmuDict>((resolve, reject) => {
      worker.addEventListener('message', (event: MessageEvent<EnglishCmuWorkerResponse>) => {
        const res = event.data;
        if (!res || res.id !== requestId) return;
        if (res.ok && res.dict) {
          resolve(res.dict);
        } else {
          reject(new Error(res.error ?? '英文词典解析 Worker 执行失败。'));
        }
      });
      worker.addEventListener('error', (event) => {
        reject(new Error(event.message || '英文词典解析 Worker 发生未知错误。'));
      });
      worker.addEventListener('messageerror', () => {
        reject(new Error('英文词典解析 Worker 消息反序列化失败。'));
      });

      const payload: EnglishCmuWorkerRequest = { id: requestId, bytes };
      const canTransfer =
        options?.transfer === true &&
        bytes.byteOffset === 0 &&
        bytes.byteLength === bytes.buffer.byteLength &&
        bytes.buffer instanceof ArrayBuffer;
      if (canTransfer) {
        worker.postMessage(payload, [bytes.buffer]);
      } else {
        worker.postMessage(payload);
      }
    });
  } finally {
    worker.terminate();
  }
}

export async function hasEnglish(): Promise<boolean> {
  if (cached) return true;
  return (await store()).hasFile(name);
}

export async function getEnglish(): Promise<CmuDict | undefined> {
  if (cached) return cached;
  if (!inflight) {
    const gen = generation;
    const task = (async () => {
      const bytes = await (await store()).readFile(name);
      if (!bytes) return undefined;
      const dict = await parseAndValidateCmu(bytes, { transfer: true });
      if (generation !== gen) {
        return cached;
      }
      cached = dict;
      return dict;
    })();
    inflight = task;
    const cleanup = () => {
      if (inflight === task) {
        inflight = undefined;
      }
    };
    void task.then(cleanup, cleanup);
  }
  return inflight;
}

async function fetchCmuWithProxy(targetUrl: string, fetchImpl?: typeof fetch, signal?: AbortSignal): Promise<Response> {
  const fetchFn = fetchImpl ?? globalThis.fetch.bind(globalThis);
  const useLocalProxy =
    !fetchImpl &&
    typeof globalThis.location === 'object' &&
    globalThis.location !== null &&
    /^https?:$/i.test(globalThis.location.protocol);

  if (useLocalProxy) {
    try {
      const targetOrigin = new URL(targetUrl).origin;
      if (targetOrigin !== globalThis.location.origin) {
        const proxied = await fetchFn(
          `${globalThis.location.origin}/__mako/dict-proxy?url=${encodeURIComponent(targetUrl)}`,
          { ...(signal ? { signal } : {}) },
        );
        if (proxied.headers.get('x-mako-dict-proxy') === '1' || proxied.status !== 404) {
          return proxied;
        }
      }
    } catch (err) {
      if (signal?.aborted) throw err;
      // Fall back to direct fetch when same-origin proxy is unavailable.
    }
  }
  return fetchFn(targetUrl, { ...(signal ? { signal } : {}) });
}

export async function installEnglish(
  file?: File,
  options?: { url?: string; fetchImpl?: typeof fetch; signal?: AbortSignal },
): Promise<CmuDict> {
  let bytes: Uint8Array;
  if (file) {
    bytes = new Uint8Array(await file.arrayBuffer());
  } else {
    const url = options?.url?.trim() || CMUDICT_DEFAULT_URL;
    const response = await fetchCmuWithProxy(url, options?.fetchImpl, options?.signal);
    if (!response.ok) {
      throw new Error(`CMUdict 下载失败（HTTP ${response.status}），可检查网络或改为本地导入 cmudict.dict。`);
    }
    bytes = new Uint8Array(await response.arrayBuffer());
  }
  const next = await parseAndValidateCmu(bytes, { transfer: false });
  const installGen = ++generation;
  inflight = undefined;
  await (await store()).writeFile(name, bytes);
  if (generation === installGen) {
    cached = next;
  }
  return next;
}

export async function clearEnglish(): Promise<void> {
  generation++;
  cached = undefined;
  inflight = undefined;
  await (await store()).clear();
  generation++;
  cached = undefined;
  inflight = undefined;
}

// ---------------------------------------------------------------------------
// 音素到拼写的加权多字母映射表（下标越小代价越低，优先常规拼写）
// ---------------------------------------------------------------------------
const SPELLING_RAW: Record<string, string> = {
  // Vowels
  AA: 'a o al ah au ea aw ow e aa ar',
  AE: 'a ai au al ea ae e',
  AH: 'a e i o u ou oo eo io ia ai ea ei oe au y oi ui iu ua ue ough eou iou',
  AO: 'o a au aw ou oa al oo ough augh eo ao',
  AW: 'ow ou ough au ao aw',
  AY: 'i y ie igh uy ye ei ai ay eigh ui is ig oy',
  EH: 'e ea a ai ie ei u eo ue ay ae eh',
  ER: 'er ir ur or ar ear our yr re err irr urr eur r olo',
  EY: 'a ay ai ea ei ey eigh au e ee et er ae aigh',
  IH: 'i y e ie ui u a o ee ei ey ai ia ea ii',
  IY: 'e ee ea y ie i ei ey eo ae oe ay is iy ui',
  OW: 'o ow oa oe ou ough ew eau au oo oh eo',
  OY: 'oy oi uoy oey',
  UH: 'u oo oul ou o eu',
  UW: 'oo ou u ew ue ui o oe eau ough wo eu ieu uu',
  // Consonants
  B: 'b bb pb bh bu',
  CH: 'ch tch t c ti cz cc',
  D: 'd dd ed dh ld de',
  DH: 'th the',
  F: 'f ff ph gh fe lf ft',
  G: 'g gg gh gu gue',
  HH: 'h wh j',
  JH: 'j g dg dge ge d dj gg di gi',
  K: 'k c ck ch cc q qu que lk kh cqu cq kk sc ke',
  L: 'l ll le sl tl hl',
  M: 'm mm mb mn lm gm me',
  N: 'n nn kn gn pn mn ne nd nh',
  NG: 'ng n ngue',
  P: 'p pp pe ph gh',
  R: 'r rr wr rh re',
  S: 's ss c sc ce se ps st sw z sch ts',
  SH: 'sh ti si ci ssi ch s ss ce sch sc c xi che',
  T: 't tt ed pt bt th ght ct te tw dt',
  TH: 'th tth the',
  V: 'v vv f ph ve lv',
  W: 'w wh u o ww',
  Y: 'y i j e ll',
  Z: 'z zz s ss se ze x cz ds ts',
  ZH: 's si g ge z zi j ti zh',
};

const SPELLING: Record<string, readonly { text: string; cost: number }[]> = {};
for (const [phone, list] of Object.entries(SPELLING_RAW)) {
  SPELLING[phone] = list.split(' ').map((text, idx) => ({
    text,
    cost: idx < 4 ? 0 : idx < 8 ? 1 : 2,
  }));
}

// 多音素复合拼写捷径（x=KS/GZ, qu=KW, u/ew/eau=Y+UW, -tion=SH+AH+N, -le=AH+L 等）
interface MultiPhoneRule {
  phones: readonly string[];
  spellings: readonly string[];
  cost: number;
}

const MULTI_PHONE_RULES: readonly MultiPhoneRule[] = [
  { phones: ['K', 'S'], spellings: ['x', 'xc', 'ks', 'cks', 'cs', 'cc'], cost: 0 },
  { phones: ['G', 'Z'], spellings: ['x', 'gs', 'gz'], cost: 0 },
  { phones: ['K', 'W'], spellings: ['qu', 'kw', 'cu'], cost: 0 },
  { phones: ['Y', 'UW'], spellings: ['u', 'ue', 'ew', 'eu', 'eau', 'iew', 'yu', 'you', 'ui', 'hu'], cost: 0 },
  { phones: ['Y', 'UH'], spellings: ['u', 'eu', 'eu', 'yu'], cost: 0 },
  { phones: ['Y', 'AH'], spellings: ['u', 'io', 'ia', 'iu', 'yo', 'ya', 'ye'], cost: 1 },
  { phones: ['W', 'AH'], spellings: ['o', 'wo', 'wa', 'ou', 'u'], cost: 1 },
  { phones: ['W', 'ER'], spellings: ['wo', 'wer', 'wor', 'war'], cost: 1 },
  { phones: ['AH', 'L'], spellings: ['le', 'el', 'al', 'il', 'ol', 'ul', 'l'], cost: 0 },
  { phones: ['IH', 'L'], spellings: ['le', 'el', 'al', 'il', 'l'], cost: 1 },
  { phones: ['AH', 'N'], spellings: ['en', 'on', 'an', 'in', 'un', 'ain', 'ion', 'n'], cost: 0 },
  { phones: ['AH', 'M'], spellings: ['om', 'em', 'am', 'im', 'um', 'sm', 'm'], cost: 0 },
  { phones: ['SH', 'AH', 'N'], spellings: ['tion', 'sion', 'cian', 'ssion', 'cean', 'shion'], cost: 0 },
  { phones: ['ZH', 'AH', 'N'], spellings: ['sion', 'sian', 'zion'], cost: 0 },
  { phones: ['CH', 'ER'], spellings: ['ture', 'cher', 'ter'], cost: 0 },
  { phones: ['ZH', 'ER'], spellings: ['sure', 'zure'], cost: 0 },
  { phones: ['T', 'S'], spellings: ['ts', 'tz', 'zz'], cost: 1 },
  { phones: ['K', 'SH'], spellings: ['x', 'cti', 'xi'], cost: 1 },
  { phones: ['AH', 'N', 'T'], spellings: ["n't", 'nt'], cost: 0 },
  { phones: ['AH', 'N'], spellings: ["n't"], cost: 0 },
];

const MULTI_BY_FIRST = new Map<string, MultiPhoneRule[]>();
for (const rule of MULTI_PHONE_RULES) {
  const first = rule.phones[0]!;
  let arr = MULTI_BY_FIRST.get(first);
  if (!arr) {
    arr = [];
    MULTI_BY_FIRST.set(first, arr);
  }
  arr.push(rule);
}

const VALID_MEDIAL_ONSET_PAIR = /^(?:[BDFGKPST][LR]|[BFKMPTV]Y|T[HR]|SH[LR]|TH[RW])$/;
const VOWEL_LETTERS = new Set(['a', 'e', 'i', 'o', 'u', 'y']);
const DOUBLE_CONSONANT_LETTERS = new Set(['b', 'c', 'd', 'f', 'g', 'k', 'l', 'm', 'n', 'p', 'r', 's', 't', 'z']);

interface NormalizedLookup {
  key: string;
  graphemes: string[];
  /** charToGrapheme[i] 表示 key[i] 对应的原字素索引；末尾哨兵 charToGrapheme[key.length] = graphemes.length。 */
  charToGrapheme: number[];
}

function normalizeForLookup(word: string): NormalizedLookup | undefined {
  const gs = graphemes(word);
  if (!gs.length) return undefined;
  let key = '';
  const charToGrapheme: number[] = [];
  for (let gi = 0; gi < gs.length; gi++) {
    const raw = gs[gi]!;
    // Preserve diacritics in original graphemes, strip combining marks only in lookup copy
    const stripped = raw
      .normalize('NFKD')
      .replace(/\p{M}+/gu, '')
      .normalize('NFKC')
      .toLowerCase()
      .replaceAll('’', "'")
      .replaceAll('＇', "'");
    if (!stripped) return undefined;
    for (const ch of stripped) {
      if (!/[a-z'\-.]/.test(ch)) return undefined;
      key += ch;
      charToGrapheme.push(gi);
    }
  }
  charToGrapheme.push(gs.length);
  return { key, graphemes: gs, charToGrapheme };
}

function computeSyllableOnsets(phones: readonly string[]): { vowels: number[]; boundaries: Set<number> } {
  const vowels: number[] = [];
  for (let i = 0; i < phones.length; i++) {
    if (/[012]$/.test(phones[i]!)) vowels.push(i);
  }
  const boundaries = new Set<number>();
  for (let i = 1; i < vowels.length; i++) {
    const prevVowel = vowels[i - 1]!;
    const curVowel = vowels[i]!;
    const from = prevVowel + 1;
    let onset = curVowel;
    const baseAt = (idx: number) => phones[idx]!.replace(/[012]$/, '');
    if (onset > from && baseAt(onset - 1) !== 'NG') {
      onset--;
    }
    if (onset > from && VALID_MEDIAL_ONSET_PAIR.test(baseAt(onset - 1) + baseAt(onset))) {
      onset--;
    }
    boundaries.add(onset);
  }
  return { vowels, boundaries };
}

interface AlignmentStep {
  phoneStart: number;
  phoneEnd: number;
  posStart: number;
  posEnd: number;
}

interface AlignOutcome {
  ok: boolean;
  budgetExceeded?: boolean;
  cuts?: number[];
  cost?: number;
}

/**
 * 记忆化 DP 对齐单个 CMUdict 发音到归一化拼写，返回最优（最低代价）音节切点。
 */
function alignPronunciationDP(key: string, pron: string): AlignOutcome {
  const rawPhones = pron.split(' ');
  if (rawPhones.length > 48 || key.length > 48) return { ok: false, budgetExceeded: true };
  const { vowels, boundaries } = computeSyllableOnsets(rawPhones);
  if (vowels.length < 2) return { ok: true, cuts: [], cost: 0 };

  const basePhones = rawPhones.map((p) => p.replace(/[012]$/, ''));
  const P = basePhones.length;
  const L = key.length;
  const stride = L + 1;

  // dpCost[i * stride + pos] = minimum cost to match basePhones[i..P] against key[pos..L]
  const INF = 1e9;
  const memoCost = new Float64Array((P + 1) * stride);
  memoCost.fill(-1);
  const memoChoice = new Array<AlignmentStep | null>((P + 1) * stride).fill(null);

  let visits = 0;
  const MAX_VISITS = 4096;

  function solve(i: number, pos: number): number {
    const idx = i * stride + pos;
    const cachedVal = memoCost[idx]!;
    if (cachedVal >= 0) return cachedVal;
    if (++visits > MAX_VISITS) return INF;

    if (i === P) {
      const rest = key.slice(pos);
      if (rest === '' || rest === 'e' || rest === 'h' || rest === 'gh' || rest === 'ue' || rest === "'") {
        const endCost = rest === '' ? 0 : rest === 'e' || rest === "'" ? 0.2 : 1.2;
        memoCost[idx] = endCost;
        return endCost;
      }
      memoCost[idx] = INF;
      return INF;
    }

    let best = INF;
    let bestStep: AlignmentStep | null = null;

    // Advance past apostrophe freely
    let curPos = pos;
    while (curPos < L && key[curPos] === "'") curPos++;

    const tryCandidate = (pEnd: number, nextPos: number, stepCost: number) => {
      if (nextPos > L) return;
      const tail = solve(pEnd, nextPos);
      if (tail >= INF) return;
      const total = stepCost + tail;
      if (total < best) {
        best = total;
        bestStep = { phoneStart: i, phoneEnd: pEnd, posStart: curPos, posEnd: nextPos };
      }
    };

    // 1. Multi-phone compound rules
    const multiRules = MULTI_BY_FIRST.get(basePhones[i]!);
    if (multiRules) {
      for (const rule of multiRules) {
        const len = rule.phones.length;
        if (i + len > P) continue;
        let matchPhones = true;
        for (let k = 1; k < len; k++) {
          if (basePhones[i + k] !== rule.phones[k]) {
            matchPhones = false;
            break;
          }
        }
        if (!matchPhones) continue;
        for (const sp of rule.spellings) {
          if (key.startsWith(sp, curPos)) {
            tryCandidate(i + len, curPos + sp.length, rule.cost);
          }
        }
      }
    }

    // 2. Single-phone spelling entries
    const entries = SPELLING[basePhones[i]!];
    if (entries) {
      for (const entry of entries) {
        if (key.startsWith(entry.text, curPos)) {
          tryCandidate(i + 1, curPos + entry.text.length, entry.cost);
        }
      }
    }

    // 3. Optional silent internal 'e', 'h', or syncopated vowel 'i'/'o' (e.g. lonely, careful, family(2), chocolate)
    if (curPos < L && curPos > 0) {
      const ch = key[curPos]!;
      if (ch === 'e' || ch === 'h') {
        const tail = solve(i, curPos + 1);
        if (tail < INF && tail + 1.5 < best) {
          best = tail + 1.5;
          bestStep = { phoneStart: i, phoneEnd: i, posStart: curPos, posEnd: curPos + 1 };
        }
      } else if ((ch === 'i' || ch === 'o') && !VOWEL_LETTERS.has(key[curPos - 1]!) && curPos + 1 < L && !VOWEL_LETTERS.has(key[curPos + 1]!)) {
        const tail = solve(i, curPos + 1);
        if (tail < INF && tail + 2.2 < best) {
          best = tail + 2.2;
          bestStep = { phoneStart: i, phoneEnd: i, posStart: curPos, posEnd: curPos + 1 };
        }
      }
    }

    // 4. Optional zero-length Y before UW (e.g. music: M Y UW -> m + u)
    if (basePhones[i] === 'Y' && basePhones[i + 1] === 'UW') {
      tryCandidate(i + 1, curPos, 0.2);
    }

    memoCost[idx] = best;
    memoChoice[idx] = bestStep;
    return best;
  }

  const totalCost = solve(0, 0);
  if (visits > MAX_VISITS) return { ok: false, budgetExceeded: true };
  if (totalCost >= INF) return { ok: false };

  // Reconstruct step sequence
  const steps: AlignmentStep[] = [];
  let ci = 0;
  let cpos = 0;
  let guard = 0;
  while ((ci < P || cpos < L) && ++guard <= 128) {
    const step = memoChoice[ci * stride + cpos];
    if (!step) break;
    steps.push(step);
    ci = step.phoneEnd;
    cpos = step.posEnd;
  }

  // Extract character cut offsets at each syllable boundary, applying readable singing adjustments:
  // - Double consonant at boundary (ll, tt, pp, mm, nn, rr, ...): split BETWEEN the two letters (hel/lo, lit/tle)
  // - Multi-phone boundary (e.g. K+S mapped to 'x', AH+L mapped to 'le'): place cut cleanly
  const cuts: number[] = [];
  const sortedBoundaries = [...boundaries].sort((a, b) => a - b);

  for (const bPhone of sortedBoundaries) {
    let cutPos: number | undefined;
    for (const step of steps) {
      if (step.phoneStart === step.phoneEnd) continue;
      if (step.phoneStart === bPhone) {
        cutPos = step.posStart;
        // 'ck' never starts an English syllable: close preceding syllable (rock/'n'/roll, pock/et, tick/et)
        if (
          step.phoneEnd === step.phoneStart + 1 &&
          step.posEnd - step.posStart === 2 &&
          key.slice(step.posStart, step.posEnd) === 'ck'
        ) {
          cutPos = step.posEnd;
        } else if (
          // Double consonant split rule: hel|lo, lit|tle, hap|py, sum|mer, to|mor|row
          step.phoneEnd === step.phoneStart + 1 &&
          step.posEnd - step.posStart === 2 &&
          key[step.posStart] === key[step.posStart + 1] &&
          DOUBLE_CONSONANT_LETTERS.has(key[step.posStart]!) &&
          step.posStart > 0 &&
          VOWEL_LETTERS.has(key[step.posStart - 1]!)
        ) {
          cutPos = step.posStart + 1;
        }
        break;
      }
      if (step.phoneStart < bPhone && bPhone < step.phoneEnd) {
        // Boundary falls inside a multi-phone spelling (e.g. K|S in 'x' or W|AH in 'o'):
        // split at the start of the cluster if > 0, or midpoint if length >= 2
        if (step.posEnd - step.posStart >= 2) {
          cutPos = step.posStart + 1;
        } else {
          cutPos = step.posStart;
        }
        break;
      }
    }
    if (cutPos === undefined) return { ok: false };
    // Keep apostrophe attached to contraction chunk (e.g. rock / 'n' / roll, could / n't)
    if (cutPos > 0 && key[cutPos - 1] === "'" && key[cutPos - 2] === 'n') {
      // Keep trailing apostrophe of 'n' with 'n' (rock / 'n' / roll)
    } else if (cutPos > 0 && key[cutPos - 1] === "'") {
      cutPos--;
    }
    if (cutPos > 0 && cutPos < L && (cuts.length === 0 || cutPos > cuts[cuts.length - 1]!)) {
      cuts.push(cutPos);
    }
  }

  // Singing suffix readability refinement for '-ing':
  // e.g. dreaming -> dream / ing, feeling -> feel / ing, waiting -> wait / ing, walking -> walk / ing
  if (
    cuts.length >= 1 &&
    key.endsWith('ing') &&
    P >= 3 &&
    basePhones[P - 2] === 'IH' &&
    basePhones[P - 1] === 'NG'
  ) {
    const ingPos = L - 3;
    const lastCut = cuts[cuts.length - 1]!;
    if (lastCut === ingPos - 1 && ingPos >= 3) {
      const prevChar = key[ingPos - 1]!;
      const beforePrev = key[ingPos - 2]!;
      const beforeBefore = key[ingPos - 3]!;
      const stemEndsDoubleCons = prevChar === beforePrev && DOUBLE_CONSONANT_LETTERS.has(prevChar);
      const stemEndsConsCluster = !VOWEL_LETTERS.has(prevChar) && !VOWEL_LETTERS.has(beforePrev);
      const stemEndsDigraphPlusCons =
        !VOWEL_LETTERS.has(prevChar) && VOWEL_LETTERS.has(beforePrev) && VOWEL_LETTERS.has(beforeBefore);
      if (stemEndsConsCluster || stemEndsDigraphPlusCons) {
        // Don't override CVC doubled-consonant splits like run/ning (beforePrev === prevChar after single vowel)
        if (!stemEndsDoubleCons) {
          cuts[cuts.length - 1] = ingPos;
        }
      }
    }
  }

  // Contraction "-n't" boundary refinement (could/n't, would/n't, should/n't, did/n't, is/n't, was/n't, have/n't)
  if (cuts.length >= 1 && key.endsWith("n't") && L >= 5) {
    const ntPos = L - 3;
    const lastCut = cuts[cuts.length - 1]!;
    if (lastCut < ntPos && ntPos - lastCut <= 2) {
      cuts[cuts.length - 1] = ntPos;
    }
  }

  // Must produce at least 2 parts for a multi-syllable word
  if (cuts.length < 1) return { ok: false };
  return { ok: true, cuts, cost: totalCost };
}

function cutsToGraphemeParts(norm: NormalizedLookup, charCuts: readonly number[]): string[] | undefined {
  const gEdges: number[] = [0];
  for (const pos of charCuts) {
    const gi = norm.charToGrapheme[pos];
    if (gi === undefined || gi <= gEdges[gEdges.length - 1]! || gi >= norm.graphemes.length) return undefined;
    gEdges.push(gi);
  }
  gEdges.push(norm.graphemes.length);
  return gEdges.slice(1).map((end, i) => norm.graphemes.slice(gEdges[i], end).join(''));
}

function sameParts(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((item, i) => item === b[i]);
}

/**
 * 分析单个英文词的音节切分方案，返回完整状态、候选切法与保留原因。
 * - 若传入已有非平凡切点 `existingParts`，无法可靠拆分或建议不同时优先保留已有切点并标记冲突。
 */
export function analyzeEnglishWord(
  word: string,
  dict: CmuDict,
  options?: { existingParts?: readonly string[]; overwriteExisting?: boolean },
): EnglishSplitResult {
  const existingParts =
    options?.existingParts &&
    options.existingParts.length > 1 &&
    options.existingParts.some((p) => graphemes(p).length > 1) &&
    options.existingParts.join('') === word
      ? [...options.existingParts]
      : undefined;
  const fallbackParts = existingParts ?? [word];

  const norm = normalizeForLookup(word);
  if (!norm || norm.key.includes('.')) {
    return {
      word,
      status: existingParts ? 'protected' : 'unknown',
      parts: fallbackParts,
      candidates: [fallbackParts],
      reason: existingParts ? '保留已有切点' : '非标准英文词形',
    };
  }

  const prons = dict.get(norm.key);
  if (!prons || prons.length === 0) {
    return {
      word,
      status: existingParts ? 'protected' : 'unknown',
      parts: fallbackParts,
      candidates: [fallbackParts],
      reason: existingParts ? '词典未收录，保留已有切点' : 'CMUdict 未收录',
    };
  }

  const syllableCounts = new Set<number>();
  const validCandidates: Array<{ parts: string[]; cost: number; syllables: number }> = [];
  let sawBudgetExceeded = false;

  for (const pron of prons) {
    const phones = pron.split(' ');
    const vowelCount = phones.filter((p) => /[012]$/.test(p)).length;
    syllableCounts.add(vowelCount);
    if (vowelCount < 2) {
      if (!validCandidates.some((c) => sameParts(c.parts, [word]))) {
        validCandidates.push({ parts: [word], cost: 0, syllables: 1 });
      }
      continue;
    }
    const aligned = alignPronunciationDP(norm.key, pron);
    if (aligned.budgetExceeded) {
      sawBudgetExceeded = true;
      continue;
    }
    if (!aligned.ok || !aligned.cuts) continue;
    const parts = cutsToGraphemeParts(norm, aligned.cuts);
    if (!parts || parts.length < 2 || parts.join('') !== word) continue;
    if (!validCandidates.some((c) => sameParts(c.parts, parts))) {
      validCandidates.push({ parts, cost: aligned.cost ?? 0, syllables: vowelCount });
    }
  }

  // All pronunciations are monosyllabic
  if (syllableCounts.size === 1 && syllableCounts.has(1)) {
    return {
      word,
      status: existingParts ? 'protected' : 'monosyllable',
      parts: fallbackParts,
      candidates: [[word]],
      reason: existingParts ? '单音节词，保留已有切点' : '单音节词',
    };
  }

  // Distinct syllable counts across variants (e.g. every: 2 vs 3, family: 2 vs 3, fire: 1 vs 2)
  const alignedSyllableCounts = new Set(validCandidates.map((c) => c.syllables));
  if (syllableCounts.size > 1 && (alignedSyllableCounts.size > 1 || (syllableCounts.has(1) && validCandidates.length > 0))) {
    const candidateList = validCandidates.map((c) => c.parts);
    // If existing manual split matches one of the valid variants, honor it cleanly
    if (existingParts && candidateList.some((c) => sameParts(c, existingParts))) {
      return {
        word,
        status: 'protected',
        parts: existingParts,
        candidates: candidateList,
        reason: '已有切点匹配多音节变体之一，已保留',
      };
    }
    return {
      word,
      status: 'variant-conflict',
      parts: fallbackParts,
      candidates: candidateList.length ? candidateList : [fallbackParts],
      reason: `存在不同音节数的发音变体（${[...syllableCounts].sort((a, b) => a - b).join('/')} 音节）`,
    };
  }

  if (validCandidates.length === 0) {
    return {
      word,
      status: sawBudgetExceeded ? 'budget-exceeded' : 'align-failed',
      parts: fallbackParts,
      candidates: [fallbackParts],
      reason: sawBudgetExceeded ? '对齐超出计算预算，保持原样' : '拼写与音素无法稳定对齐，保持原样',
    };
  }

  // Sort by lowest DP cost (preserving primary pronunciation preference on ties)
  validCandidates.sort((a, b) => a.cost - b.cost);
  const best = validCandidates[0]!.parts;
  const candidateList = validCandidates.map((c) => c.parts);

  // Protect existing non-trivial manual splits if they differ from recommendation
  if (existingParts && !sameParts(existingParts, best) && !options?.overwriteExisting) {
    return {
      word,
      status: 'protected',
      parts: existingParts,
      candidates: candidateList,
      proposedParts: best,
      conflict: true,
      reason: `保留已有切点（${existingParts.join(' / ')}），建议为 ${best.join(' / ')}`,
    };
  }

  return {
    word,
    status: 'split',
    parts: best,
    candidates: candidateList,
    reason: `已按 CMUdict 切分为 ${best.length} 音节`,
  };
}

export function splitPronunciation(
  word: string,
  dict: CmuDict,
  options?: { existingParts?: readonly string[]; overwriteExisting?: boolean },
): string[] {
  return analyzeEnglishWord(word, dict, options).parts;
}
