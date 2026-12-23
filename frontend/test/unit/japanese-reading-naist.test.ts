import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { TokenizerBuilder, type IpadicFeatures } from '@patdx/kuromoji';
import { describe, expect, it } from 'vitest';
import { annotateDetailed } from '../../src/editor/phonetics/annotate';
import { JapaneseFuriganaService } from '../../src/editor/phonetics/japanese-furigana';
import { singingDefaults } from '../../src/editor/phonetics/mora-splitter';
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
    request: async ({ texts }: { type: string; texts?: string[] }) => ({
      id: 1,
      ok: true,
      readings,
      tokensList: (texts ?? []).map((text) =>
        tokenizer.tokenize(text).map((item: IpadicFeatures) => ({
          surface_form: item.surface_form,
          ...(item.reading ? { reading: item.reading } : {}),
          ...(item.pos ? { pos: item.pos } : {}),
          ...(item.pos_detail_1 && item.pos_detail_1 !== '*' ? { pos_detail_1: item.pos_detail_1 } : {}),
          ...(item.basic_form && item.basic_form !== '*' ? { basic_form: item.basic_form } : {}),
        })),
      ),
    }),
  });
  return service;
}

describe.skipIf(!HAS_LOCAL_NAIST)('本地真实 NAIST-jdic 0.6.3b 日语读音端到端回归（缺少词典时跳过）', () => {
  it('真实分词 + 停顿映射 + 上下文纠正 + 单字对齐 + 写入命令与遗漏报告全链路验收', async () => {
    const service = await createRealNaistService();
    const cases: Array<[string, Array<[string, string | undefined]>]> = [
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
});
