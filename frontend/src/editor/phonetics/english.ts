import { graphemes } from '../model/token-segments';
import { createDefaultDictStorage } from './dict-store';

type Cmu = Map<string, string>;
const name = 'cmudict.dict';
let storage: ReturnType<typeof createDefaultDictStorage> | undefined;
const store = () => storage ??= createDefaultDictStorage('cmudict');
let cached: Cmu | undefined;

export function parseCmu(text: string): Cmu {
  const dict = new Map<string,string>();
  for (const line of text.split(/\r?\n/u)) {
    const match = /^([a-z']+)\s+([A-Z0-2 ]+)(?:#.*)?$/i.exec(line);
    if (match && /[012]/.test(match[2]!)) dict.set(match[1]!.toLowerCase(), match[2]!.trim());
  }
  return dict;
}

export async function getEnglish() {
  if (!cached) {
    const bytes = await (await store()).readFile(name);
    if (bytes) cached = validated(bytes);
  }
  return cached;
}

function validated(bytes: Uint8Array) {
  const dict = parseCmu(new TextDecoder().decode(bytes));
  if (dict.size < 10000 || !dict.has('music') || !dict.has('beautiful')) throw new Error('请选择完整的 CMUdict 发音词典。');
  return dict;
}

export async function installEnglish(file?: File) {
  const source = file ?? await fetch('https://raw.githubusercontent.com/cmusphinx/cmudict/master/cmudict.dict');
  if ('ok' in source && !source.ok) throw new Error(`CMUdict 下载失败 (${source.status})`);
  const bytes = new Uint8Array(await source.arrayBuffer());
  const next = validated(bytes);
  await (await store()).writeFile(name, bytes);
  cached = next;
}

export async function clearEnglish() {
  await (await store()).clear();
  cached = undefined;
}

// 以发音为准。只有整词音素都能对齐、且所有对齐路径的音节切点一致时才拆开。
const spelling: Record<string,string> = {
  AA:'a o', AE:'a', AH:'a e i o u ou', AO:'o a au aw', AW:'ow ou', AY:'i y ie', EH:'e ea', ER:'er ir ur or ar',
  EY:'a ay ai', IH:'i y e', IY:'e ee ea y ie i', OW:'o ow oa', OY:'oy oi', UH:'u oo', UW:'oo ou u ew eau ue',
  B:'b bb', CH:'ch tch', D:'d dd', DH:'th', F:'f ff ph', G:'g gg', HH:'h', JH:'j g dg', K:'k c ck', L:'l ll',
  M:'m mm', N:'n nn', NG:'ng', P:'p pp', R:'r rr', S:'s ss c', SH:'sh ti', T:'t tt', TH:'th', V:'v', W:'w wh', Y:'y', Z:'z s', ZH:'s',
};

export function splitPronunciation(word: string, dict: Cmu): string[] {
  const key = word.normalize('NFKC').toLowerCase().replaceAll('’', "'");
  const phones = dict.get(key)?.split(/ +/);
  const gs = graphemes(word);
  if (!phones || phones.length > 64 || key.length !== gs.length) return [word];
  const vowels = phones.flatMap((p,i) => /[012]$/.test(p) ? [i] : []);
  if (vowels.length < 2) return [word];
  const boundaries = new Set<number>();
  for (let i = 1; i < vowels.length; i++) {
    const from = vowels[i-1]! + 1;
    let onset = vowels[i]!;
    if (onset > from && phones[onset-1] !== 'NG') onset--;
    if (onset > from && /^(?:[BDFGKPST][LR]|S[PKT]|[BFKMPTV]Y)$/.test(phones[onset-1]! + phones[onset]!)) onset--;
    boundaries.add(onset);
  }
  let answer: number[] | undefined;
  let budget = 512;
  function match(i: number, pos: number, cuts: number[]) {
    if (--budget < 0) return;
    if (i === phones!.length) {
      if (key.length !== pos && key.slice(pos) !== 'e') return;
      if (answer && answer.some((n,j) => n !== cuts[j])) budget = -1;
      answer = cuts;
      return;
    }
    const phone = phones![i]!.replace(/[012]$/, '');
    const next = boundaries.has(i) ? [...cuts, pos] : cuts;
    if (phone === 'Y' && phones![i+1]?.startsWith('UW')) match(i+1, pos, next);
    if (key[pos] === "'") pos++;
    for (const s of spelling[phone]?.split(' ') ?? []) if (key.startsWith(s,pos)) match(i+1, pos+s.length, next);
  }
  match(0,0,[]);
  if (!answer || budget < 0) return [word];
  const edges = [0, ...answer, gs.length];
  return edges.slice(1).map((end,i) => gs.slice(edges[i],end).join(''));
}
