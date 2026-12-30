import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { TokenizerBuilder } from '@patdx/kuromoji';
import { describe, expect, it } from 'vitest';
import { annotateDetailed } from '../../src/editor/phonetics/annotate';
import { extractNextJapaneseContext, JapaneseFuriganaService } from '../../src/editor/phonetics/japanese-furigana';
import { tokenizeWithLatticeReanalysis } from '../../src/editor/phonetics/kuromoji-reanalysis';
import { analyzeLineLanguage } from '../../src/editor/phonetics/language';
import { singingDefaults } from '../../src/editor/phonetics/mora-splitter';
import { restoreMaskedAnalysis } from '../../src/editor/phonetics/planner';
import { indexReadings, type Readings } from '../../src/editor/phonetics/reading';
import { AnalysisRun } from '../../src/editor/phonetics/singing';
import { parseExternalUserDictionary } from '../../src/editor/phonetics/user-dictionary';
import type { EditorLine } from '../../src/editor/model/lyrics';
import type { EditorSession } from '../../src/editor/session/editor-session';
import { revision, type ProjectEditCommand } from '../../src/protocol';

const NAIST_DICT_DIR = resolve(import.meta.dirname, '../../../.local/release/naist-jdic-0.6.3b/dict');
const HAS_LOCAL_NAIST = existsSync(join(NAIST_DICT_DIR, 'base.dat.gz'));

async function createRealNaistService() {
  let readings: Readings = {};
  const builder = new TokenizerBuilder({
    loader: {
      async loadArrayBuffer(filename: string): Promise<ArrayBufferLike> {
        const clean = filename.split('/').pop() ?? filename;
        const raw = gunzipSync(readFileSync(join(NAIST_DICT_DIR, clean)));
        const copy = new Uint8Array(raw.byteLength);
        copy.set(raw);
        if (clean === 'tid_pos.dat.gz') {
          readings = indexReadings(new TextDecoder().decode(copy));
        }
        return copy.buffer;
      },
    },
  });
  const tokenizer = await builder.build();
  const service = new JapaneseFuriganaService();
  Object.assign(service, {
    request: async ({ texts, nextContexts }: { type: string; texts?: string[]; nextContexts?: ReadonlyArray<string | undefined> }) => ({
      id: 1,
      ok: true,
      readings,
      tokensList: (texts ?? []).map((text, idx) =>
        tokenizeWithLatticeReanalysis(tokenizer, text, nextContexts?.[idx]),
      ),
    }),
  });
  return { service, tokenizer };
}

describe.skipIf(!HAS_LOCAL_NAIST)('本地真实 NAIST-jdic 0.6.3b 日语读音端到端回归（缺少词典时跳过）', () => {
  it('真实分词 + 停顿映射 + 上下文纠正 + 单字对齐 + 写入命令与遗漏报告全链路验收', async () => {
    const { service } = await createRealNaistService();
    const cases: Array<[string, Array<[string, string | undefined]>]> = [
      ['水銀燈', [['水', 'すい'], ['銀', 'ぎん'], ['燈', 'とう']]],
      ['水銀灯', [['水', 'すい'], ['銀', 'ぎん'], ['灯', 'とう']]],
      ['體と魂', [['體', 'からだ'], ['と', undefined], ['魂', 'たましい']]],
      ['一発', [['一', 'いっ'], ['発', 'ぱつ']]],
      ['三本', [['三', 'さん'], ['本', 'ぼん']]],
      ['六回', [['六', 'ろっ'], ['回', 'かい']]],
      ['八匹', [['八', 'はっ'], ['匹', 'ぴき']]],
      ['一本', [['一', 'いっ'], ['本', 'ぽん']]],
      ['一曲', [['一', 'いっ'], ['曲', 'きょく']]],
      ['六曲', [['六', 'ろっ'], ['曲', 'きょく']]],
      ['六分', [['六', 'ろっ'], ['分', 'ぷん']]],
      ['一分間', [['一', 'いっ'], ['分', 'ぷん'], ['間', 'かん']]],
      ['八分音符', [['八', 'はち'], ['分', 'ぶ'], ['音', 'おん'], ['符', 'ぷ']]],
      ['六分の一', [['六', 'ろく'], ['分', 'ぶん'], ['の', undefined], ['一', 'いち']]],
      ['六分儀', [['六', 'ろく'], ['分', 'ぶん'], ['儀', 'ぎ']]],
      ['日本', [['日', 'にっ'], ['本', 'ぽん']]],
      ['日本語', [['日', 'に'], ['本', 'ほん'], ['語', 'ご']]],
      ['第一発見者', [['第', 'だい'], ['一', 'いち'], ['発', 'はっ'], ['見', 'けん'], ['者', 'しゃ']]],
      ['甘々', [['甘', 'あま'], ['々', 'あま']]],
      ['若々', [['若', 'わか'], ['々', 'わか']]],
      ['寒々', [['寒', 'さむ'], ['々', 'ざむ']]],
      ['隠れんぼ', [['隠', 'かく'], ['れんぼ', undefined]]],
      ['　君の声', [['　', undefined], ['君', 'きみ'], ['の', undefined], ['声', 'こえ']]],
      ['―君の声', [['―', undefined], ['君', 'きみ'], ['の', undefined], ['声', 'こえ']]],
      ['—君の声', [['—', undefined], ['君', 'きみ'], ['の', undefined], ['声', 'こえ']]],
      ['今君が', [['今', 'いま'], ['君', 'きみ'], ['が', undefined]]],
      ['いつか君と', [['いつか', undefined], ['君', 'きみ'], ['と', undefined]]],
      ['あの日君は', [['あの', undefined], ['日', 'ひ'], ['君', 'きみ'], ['は', undefined]]],
      ['田中君', [['田', 'た'], ['中', 'なか'], ['君', 'くん']]],
      ['太郎君', [['太', 'た'], ['郎', 'ろう'], ['君', 'くん']]],
      ['諸君', [['諸', 'しょ'], ['君', 'くん']]],
      ['君子', [['君', 'くん'], ['子', 'し']]],
      ['君達', [['君', 'きみ'], ['達', 'たち']]],
      ['一人きり', [['一人', 'ひとり'], ['きり', undefined]]],
      ['二人で', [['二人', 'ふたり'], ['で', undefined]]],
      ['一人ぼっち', [['一人', 'ひとり'], ['ぼっち', undefined]]],
      ['三人', [['三', 'さん'], ['人', 'にん']]],
      ['十二人', [['十', 'じゅう'], ['二', 'に'], ['人', 'にん']]],
      ['二人三脚', [['二', 'に'], ['人', 'にん'], ['三', 'さん'], ['脚', 'きゃく']]],
      ['時々', [['時', 'とき'], ['々', 'どき']]],
      ['日々', [['日', 'ひ'], ['々', 'び']]],
      ['人々', [['人', 'ひと'], ['々', 'びと']]],
      ['々', [['々', undefined]]],
    ];

    const inputs = cases.map(([text]) => text);
    const results = await service.analyzeLinesDetailed(inputs, { singing: singingDefaults });

    for (const [idx, [input, expected]] of cases.entries()) {
      const spans = results[idx]!.spans;
      expect(spans.map((s) => s.surface).join(''), input).toBe(input);
      expect(
        spans.map((s) => [s.surface, s.rubySegments?.join('')]),
        input,
      ).toEqual(expected);
    }

    const overrides = await service.analyzeLinesDetailed(['嗤う', '迷い道', '後に', '相対性'], {
      userDictionary: parseExternalUserDictionary('嗤=わら\n道=みち\n後=あと\n相対=そうたい'),
    });
    expect(overrides.map(({ spans }) => {
      const custom = spans.find((span) => span.source === 'user-dict');
      return [custom?.surface, custom?.rubySegments?.join('')];
    })).toEqual([['嗤', 'わら'], ['道', 'みち'], ['後', 'あと'], ['相対', 'そうたい']]);

    // 用户词典优先级不破坏君達
    const userDict = parseExternalUserDictionary('本気\tま・じ');
    const [withUser] = await service.analyzeLinesDetailed(['本気で君達と'], {
      singing: singingDefaults,
      userDictionary: userDict,
    });
    expect(withUser!.spans.map((s) => [s.surface, s.rubySegments?.join('')])).toEqual([
      ['本気', 'まじ'],
      ['で', undefined],
      ['君', 'きみ'],
      ['達', 'たち'],
      ['と', undefined],
    ]);

    // 端到端写入验证：時々、日々、人々 全部挂载成功且 0 未注音
    const line: EditorLine = {
      id: 'iter',
      branchId: 'main',
      text: '時々、日々、人々',
      tokens: [...'時々、日々、人々'].map((text, i) => ({ id: `t${i}`, lineId: 'iter', text })),
      ruby: [],
    };
    const [iterAnalysis] = await service.analyzeLinesDetailed([line.text], { singing: singingDefaults });
    const lines = [line];
    const rev = revision('1');
    const session = {
      state: { lines, branchId: 'main', linesRevision: rev },
      latestRevision: rev,
      linesOf: () => lines,
      refresh() {},
      applyEdits(edits: ProjectEditCommand[]) {
        for (const edit of edits) {
          if (edit.type === 'lyrics.resplitLine') {
            lines[0] = {
              ...lines[0]!,
              tokens: edit.segments.map((text, i) => ({ id: `n${i}`, lineId: 'iter', text })),
            };
          } else if (edit.type === 'lyrics.setRubySegments') {
            lines[0]!.ruby.push({
              id: edit.target.tokenId,
              baseTokenId: edit.target.tokenId,
              text: edit.segments.join(''),
              relativeScale: 0.5,
              gapPx: 0,
              alignment: 'center',
              segments: edit.segments.map((text, i) => ({
                id: String(i),
                text,
                time: {},
                timingStatus: 'missing',
              })),
            });
          }
        }
        return { applied: edits.length };
      },
    };
    const report = await annotateDetailed(new AnalysisRun(session as unknown as EditorSession, 'branch'), [iterAnalysis!.spans]);
    expect(report.completed).toBe(1);
    expect(report.unannotatedSpots).toEqual([]);
    const rubies = lines[0]!.tokens.map((t) => [
      t.text,
      lines[0]!.ruby.find((r) => r.baseTokenId === t.id)?.segments.map((s) => s.text).join('') ?? '',
    ]);
    expect(rubies).toEqual([
      ['時', 'とき'],
      ['々', 'どき'],
      ['、', ''],
      ['日', 'ひ'],
      ['々', 'び'],
      ['、', ''],
      ['人', 'ひと'],
      ['々', 'びと'],
    ]);
  });

  it('名词+助词格架重分析：修复真实样例「いつか君が瞳に灯す愛の光が」与「光が/光は/朝が/山が/歯が」并保护全部反例', async () => {
    const { service, tokenizer } = await createRealNaistService();

    // 先验证原始 Kuromoji 确实存在光が[コウガ] 歧义（防止假阳性回归）
    const rawTokens = tokenizer.tokenize('いつか君が瞳に灯す愛の光が');
    expect(rawTokens.at(-1)?.surface_form).toBe('光が');
    expect(rawTokens.at(-1)?.reading).toBe('コウガ');

    // 正例：用户原始歌词与全部必测正例 + 其他真实词典核对正例
    const positiveCases: Array<[string, Array<[string, string | undefined]>]> = [
      [
        'いつか君が瞳に灯す愛の光が',
        [
          ['いつか', undefined],
          ['君', 'きみ'],
          ['が', undefined],
          ['瞳', 'ひとみ'],
          ['に', undefined],
          ['灯', 'とも'],
          ['す', undefined],
          ['愛', 'あい'],
          ['の', undefined],
          ['光', 'ひかり'],
          ['が', undefined],
        ],
      ],
      ['光が', [['光', 'ひかり'], ['が', undefined]]],
      ['光は', [['光', 'ひかり'], ['は', undefined]]],
      ['愛の光が', [['愛', 'あい'], ['の', undefined], ['光', 'ひかり'], ['が', undefined]]],
      ['愛の光は', [['愛', 'あい'], ['の', undefined], ['光', 'ひかり'], ['は', undefined]]],
      ['愛の光が！', [['愛', 'あい'], ['の', undefined], ['光', 'ひかり'], ['が', undefined], ['！', undefined]]],
      ['愛の光は…', [['愛', 'あい'], ['の', undefined], ['光', 'ひかり'], ['は', undefined], ['…', undefined]]],
      ['光は君のもとへ', [['光', 'ひかり'], ['は', undefined], ['君', 'きみ'], ['の', undefined], ['もと', undefined], ['へ', undefined]]],
      ['光が見える', [['光', 'ひかり'], ['が', undefined], ['見', 'み'], ['える', undefined]]],
      ['光が差す', [['光', 'ひかり'], ['が', undefined], ['差', 'さ'], ['す', undefined]]],
      ['光の中', [['光', 'ひかり'], ['の', undefined], ['中', 'なか']]],
      ['君の光', [['君', 'きみ'], ['の', undefined], ['光', 'ひかり']]],
      ['希望の光', [['希', 'き'], ['望', 'ぼう'], ['の', undefined], ['光', 'ひかり']]],
      ['光と影', [['光', 'ひかり'], ['と', undefined], ['影', 'かげ']]],
      // 额外真实词典核对集（同构「名词+助词」被词典整体吞并）
      ['朝が', [['朝', 'あさ'], ['が', undefined]]],
      ['朝が、来た', [['朝', 'あさ'], ['が', undefined], ['、', undefined], ['来', 'き'], ['た', undefined]]],
      ['山が', [['山', 'やま'], ['が', undefined]]],
      ['歯が', [['歯', 'は'], ['が', undefined]]],
    ];

    const posResults = await service.analyzeLinesDetailed(
      positiveCases.map(([text]) => text),
      { singing: singingDefaults },
    );
    for (const [idx, [input, expected]] of positiveCases.entries()) {
      const spans = posResults[idx]!.spans;
      expect(spans.map((s) => s.surface).join(''), input).toBe(input);
      expect(
        spans.map((s) => [s.surface, s.rubySegments?.join('')]),
        input,
      ).toEqual(expected);
    }

    // 确认重分析保留了备选读音（ひかり / こう），可供 UI 核对与第二部分 CTC 音频评分复用
    const hikariSpan = posResults[0]!.spans.find((s) => s.surface === '光');
    expect(hikariSpan?.readingCandidates?.map((c) => c.join(''))).toEqual(['ひかり', 'こう']);
    expect(hikariSpan?.readingCandidateDetails?.[0]?.source).toBe('reanalysis');
    expect(hikariSpan?.readingCandidateDetails?.[1]?.source).toBe('whole-word-alt');

    // 反例与保护样例：复合词、送假名、动词活用、人名、な形容词、固定词均不得被误拆
    const negativeCases: Array<[string, Array<[string, string | undefined]>]> = [
      ['月光', [['月', 'げっ'], ['光', 'こう']]],
      ['栄光', [['栄', 'えい'], ['光', 'こう']]],
      ['光線', [['光', 'こう'], ['線', 'せん']]],
      ['光速', [['光', 'こう'], ['速', 'そく']]],
      ['光景', [['光', 'こう'], ['景', 'けい']]],
      ['光る', [['光', 'ひか'], ['る', undefined]]],
      ['光り', [['光', 'ひか'], ['り', undefined]]],
      ['光輝く', [['光', 'ひかり'], ['輝', 'かがや'], ['く', undefined]]],
      ['田中君', [['田', 'た'], ['中', 'なか'], ['君', 'くん']]],
      ['太郎君', [['太', 'た'], ['郎', 'ろう'], ['君', 'くん']]],
      ['諸君', [['諸', 'しょ'], ['君', 'くん']]],
      ['君子', [['君', 'くん'], ['子', 'し']]],
      ['君達', [['君', 'きみ'], ['達', 'たち']]],
      ['一人ぼっち', [['一人', 'ひとり'], ['ぼっち', undefined]]],
      ['二人三脚', [['二', 'に'], ['人', 'にん'], ['三', 'さん'], ['脚', 'きゃく']]],
      // 保护な形容词与合法固定词（不能把 静か/愚か/密か/遥か/犬死に/床や 机械拆开）
      ['静か', [['静', 'しず'], ['か', undefined]]],
      ['愚か', [['愚', 'おろ'], ['か', undefined]]],
      ['確か', [['確', 'たし'], ['か', undefined]]],
      ['密か', [['密', 'ひそ'], ['か', undefined]]],
      ['遥か', [['遥', 'はる'], ['か', undefined]]],
      ['床や', [['床', 'とこ'], ['や', undefined]]],
      ['犬死に', [['犬', 'いぬ'], ['死', 'じ'], ['に', undefined]]],
      ['今や', [['今', 'いま'], ['や', undefined]]],
    ];

    const negResults = await service.analyzeLinesDetailed(
      negativeCases.map(([text]) => text),
      { singing: singingDefaults },
    );
    for (const [idx, [input, expected]] of negativeCases.entries()) {
      const spans = negResults[idx]!.spans;
      expect(spans.map((s) => s.surface).join(''), input).toBe(input);
      expect(
        spans.map((s) => [s.surface, s.rubySegments?.join('')]),
        input,
      ).toEqual(expected);
    }

    // 跨行弱上下文证据：歌词在助词处断行时，结合下一行可进一步消歧（空や | 海を越えて、星や | 月が輝く），同时不破坏 静か | な夜に
    const [soraCross, hoshiCross, shizukaCross] = await service.analyzeLinesDetailed(
      ['空や', '星や', '静か'],
      {
        singing: singingDefaults,
        nextContextsPerLine: [
          extractNextJapaneseContext('海を越えて'),
          extractNextJapaneseContext('月が輝く'),
          extractNextJapaneseContext('な夜に'),
        ],
      },
    );
    expect(soraCross!.spans.map((s) => [s.surface, s.rubySegments?.join('')])).toEqual([
      ['空', 'そら'],
      ['や', undefined],
    ]);
    expect(hoshiCross!.spans.map((s) => [s.surface, s.rubySegments?.join('')])).toEqual([
      ['星', 'ほし'],
      ['や', undefined],
    ]);
    expect(shizukaCross!.spans.map((s) => [s.surface, s.rubySegments?.join('')])).toEqual([
      ['静', 'しず'],
      ['か', undefined],
    ]);

    // 用户显式词典始终保持最高优先级（即便显式指定 光が -> こ・う・が 也能覆盖重分析）
    const explicitUserDict = parseExternalUserDictionary('光が\tこ・う・が');
    const [userOverride] = await service.analyzeLinesDetailed(['愛の光が'], {
      singing: singingDefaults,
      userDictionary: explicitUserDict,
    });
    expect(userOverride!.spans.map((s) => [s.surface, s.rubySegments?.join('')])).toEqual([
      ['愛', 'あい'],
      ['の', undefined],
      ['光が', 'こうが'],
    ]);
  });

  it('无标点中日混合与永遠/一切在真实 NAIST-jdic 下的端到端注音与遗漏检查一致', async () => {
    const { service } = await createRealNaistService();
    const mixedSamples = [
      '我爱你君の声',
      '君の声我爱你',
      '我爱你あの空',
      '君の声我爱你君の声',
      '永遠不滅の愛',
      '永遠君と',
    ];
    const langAnalyses = mixedSamples.map((text) => analyzeLineLanguage(text));
    const analyzed = await service.analyzeLinesDetailed(
      langAnalyses.map((a) => a.maskedText),
      {
        singing: singingDefaults,
        maskedRangesPerLine: langAnalyses.map((a) => a.maskedRanges),
      },
    );
    const restored = mixedSamples.map((text, i) =>
      restoreMaskedAnalysis(text, langAnalyses[i]!.maskedText, analyzed[i], langAnalyses[i]!.maskedRanges),
    );

    // 君の声我爱你：只注音 君[きみ]/声[こえ]，绝不生成 我[わが]
    expect(restored[1]!.spans.map((s) => [s.surface, s.rubySegments?.join(''), s.intentionallySkipped])).toEqual([
      ['君', 'きみ', undefined],
      ['の', undefined, undefined],
      ['声', 'こえ', undefined],
      ['我爱你', undefined, true],
    ]);
    // 我爱你あの空：我爱你 跳过，空[そら] 正常注音
    expect(restored[2]!.spans.map((s) => [s.surface, s.rubySegments?.join(''), s.intentionallySkipped])).toEqual([
      ['我爱你', undefined, true],
      ['あの', undefined, undefined],
      ['空', 'そら', undefined],
    ]);
    // 君の声我爱你君の声：前后两次 君[きみ]/声[こえ] 均正确，中间 我爱你 跳过
    expect(restored[3]!.spans.map((s) => [s.surface, s.rubySegments?.join(''), s.intentionallySkipped])).toEqual([
      ['君', 'きみ', undefined],
      ['の', undefined, undefined],
      ['声', 'こえ', undefined],
      ['我爱你', undefined, true],
      ['君', 'きみ', undefined],
      ['の', undefined, undefined],
      ['声', 'こえ', undefined],
    ]);
    // 永遠不滅の愛 / 永遠君と：永遠 正常得到 えいえん，不再被中文词表误伤
    expect(restored[4]!.spans.map((s) => [s.surface, s.rubySegments?.join('')])).toEqual([
      ['永', 'えい'],
      ['遠', 'えん'],
      ['不', 'ふ'],
      ['滅', 'めつ'],
      ['の', undefined],
      ['愛', 'あい'],
    ]);
    expect(restored[5]!.spans.map((s) => [s.surface, s.rubySegments?.join('')])).toEqual([
      ['永', 'えい'],
      ['遠', 'えん'],
      ['君', 'きみ'],
      ['と', undefined],
    ]);
  });
});
