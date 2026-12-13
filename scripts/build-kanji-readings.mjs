#!/usr/bin/env node
/**
 * 从官方 Unicode Unihan（Unicode-3.0 许可）生成前端精简日语汉字读音索引表：
 * `frontend/src/editor/phonetics/kanji-readings.ts`
 *
 * 收录范围：常用汉字（kJoyoKanji）+ 人名用汉字（kJinmeiyoKanji）+ JIS X 0208 第一水准（kJis0 16~47 区）+ 常见日文歌词用字，
 * 用于在 `alignReading` 中将复合汉字词拆分为单字注音（如 世界 -> 世[せ] | 界[か・い]），同时保持熟字训（今日/大人/二人）完整。
 *
 * 用法：
 *   node scripts/build-kanji-readings.mjs --unihan-zip /path/to/Unihan.zip
 */

import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';

const EXTRA_LYRIC_KANJI =
  '鬱薔薇檸檬苺珈琲曖昧躊躇彷徨刹那泡沫輪廻邂逅僥倖咆哮慟哭嗚咽黎明宵闇蒼穹碧落閃光残響眩暈煌囁呟佇俯頷綻滲霞淀怯溺零溢辿繋紡綴拭撫絡噛呑渇堕甦儚脆艶綺睫毛鎖骨掌尻尾鱗牙爪罠鍵傘鞄鏡靴鋏箸碗皿鍋釜嘘噂呆遣瀬歯痒';

const GODAN_I = {
  う: 'い',
  く: 'き',
  ぐ: 'ぎ',
  す: 'し',
  つ: 'ち',
  ぬ: 'に',
  ぶ: 'び',
  む: 'み',
  る: 'り',
};

const SHORT_VERBS = new Set(
  'えむ みる でる きる しる ねる いる くる する とる よぶ なく さく ふる ふく ちる たつ まつ もつ うつ かつ さす だす けす おす かす ぬく ひく きく つく かく あく おく いく ゆく あう かう いう くう すう ぬう とぶ よむ すむ のむ かむ こむ ふむ やむ うむ'.split(
    ' ',
  ),
);

const ICHIDAN_TAILS = ['える', 'いる', 'ける', 'げる', 'せる', 'ぜる', 'てる', 'でる', 'ねる', 'べる', 'める', 'れる'];

function readZipEntry(zipPath, entryName) {
  return execFileSync('unzip', ['-p', zipPath, entryName], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
}

function kataToHira(text) {
  let out = '';
  for (const ch of text) {
    const cp = ch.codePointAt(0);
    out += cp >= 0x30a1 && cp <= 0x30f6 ? String.fromCodePoint(cp - 0x60) : ch;
  }
  return out;
}

function isKatakanaReading(tok) {
  return tok.length > 0 && /^[\u30a1-\u30fc]+$/u.test(tok);
}

function isHiraganaReading(tok) {
  return tok.length > 0 && /^[\u3041-\u3096ー]+$/u.test(tok);
}

function main() {
  const { values } = parseArgs({
    options: {
      'unihan-zip': { type: 'string' },
      out: { type: 'string', default: resolve(import.meta.dirname, '../frontend/src/editor/phonetics/kanji-readings.ts') },
    },
  });

  if (!values['unihan-zip']) {
    console.error('用法: node scripts/build-kanji-readings.mjs --unihan-zip /path/to/Unihan.zip [--out ...]');
    process.exit(1);
  }

  const zipPath = resolve(values['unihan-zip']);
  const otherMappings = readZipEntry(zipPath, 'Unihan_OtherMappings.txt');
  const readingsText = readZipEntry(zipPath, 'Unihan_Readings.txt');

  const selected = new Set(Array.from(EXTRA_LYRIC_KANJI));
  for (const line of otherMappings.split(/\r?\n/)) {
    if (!line || line.startsWith('#')) continue;
    const [cpStr, field, value] = line.split('\t');
    if (!cpStr || !field || !value) continue;
    const ch = String.fromCodePoint(Number.parseInt(cpStr.slice(2), 16));
    if (field === 'kJoyoKanji' || field === 'kJinmeiyoKanji') {
      selected.add(ch);
    } else if (field === 'kJis0') {
      const ku = Number.parseInt(value.split('-')[0], 10);
      if (ku >= 16 && ku <= 47) selected.add(ch);
    }
  }

  const rawByChar = new Map();
  for (const line of readingsText.split(/\r?\n/)) {
    if (!line || line.startsWith('#')) continue;
    const [cpStr, field, value] = line.split('\t');
    if (field !== 'kJapanese' || !cpStr || !value) continue;
    const ch = String.fromCodePoint(Number.parseInt(cpStr.slice(2), 16));
    if (selected.has(ch)) rawByChar.set(ch, value);
  }

  const rows = [];
  for (const ch of [...rawByChar.keys()].sort((a, b) => a.codePointAt(0) - b.codePointAt(0))) {
    const val = rawByChar.get(ch);
    const out = [];
    const add = (r) => {
      if (r && r.length <= 4 && !out.includes(r)) out.push(r);
    };
    for (const tok of val.split(/\s+/)) {
      if (isKatakanaReading(tok)) {
        add(kataToHira(tok));
      } else if (isHiraganaReading(tok)) {
        if (tok.length <= 3) add(tok);
        if (tok.length >= 3 && tok.length <= 4 && tok.endsWith('い')) {
          add(tok.slice(0, -1));
        } else if (tok.length >= 2 && tok.length <= 4 && tok.at(-1) in GODAN_I) {
          const stem = tok.slice(0, -1);
          const iRow = GODAN_I[tok.at(-1)];
          if (stem.length >= 2) {
            add(stem);
            if (stem.length <= 2) add(stem + iRow);
          } else if (SHORT_VERBS.has(tok)) {
            add(stem);
            add(stem + iRow);
          }
        } else if (tok.length >= 3 && tok.length <= 4 && ICHIDAN_TAILS.some((t) => tok.endsWith(t))) {
          add(tok.slice(0, -1));
        }
      }
    }
    if (ch === '日') add('に');
    if (out.length > 0) rows.push(`${ch}${out.join(',')}`);
  }

  const dataString = rows.join('\n');
  const escaped = JSON.stringify(dataString);
  const ts = `// 自动生成：请勿手工修改。生成脚本见 scripts/build-kanji-readings.mjs。
// 数据来源：Unicode Character Database (Unihan_Readings.txt kJapanese)，许可：Unicode-3.0。
// 覆盖常用汉字、人名用汉字、JIS 第一水准与常见歌词汉字，用于单字注音对齐（如 世界 -> 世[せ]|界[か・い]）。

const RAW_KANJI_READINGS = ${escaped};

let cached: Readonly<Record<string, readonly string[]>> | undefined;

/** 懒解码静态单字音训读索引表（仅在首次注音对齐时解码一次）。 */
export function getStaticKanjiReadings(): Readonly<Record<string, readonly string[]>> {
  if (!cached) {
    const table: Record<string, readonly string[]> = Object.create(null);
    for (const line of RAW_KANJI_READINGS.split('\\n')) {
      if (!line) continue;
      const ch = line[0]!;
      table[ch] = line.slice(1).split(',');
    }
    cached = table;
  }
  return cached;
}

/** 查询单个汉字的静态候选读音列表（平假名）。 */
export function lookupStaticKanjiReadings(kanji: string): readonly string[] {
  return getStaticKanjiReadings()[kanji] ?? [];
}
`;

  writeFileSync(values.out, ts, 'utf8');
  console.log(`[build-kanji-readings] 已生成 ${rows.length} 个汉字条目（${Buffer.byteLength(ts)} 字节）-> ${values.out}`);
}

main();
