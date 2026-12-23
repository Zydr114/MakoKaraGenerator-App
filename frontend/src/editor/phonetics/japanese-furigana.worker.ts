// 专用 Web Worker：懒加载 @patdx/kuromoji（Apache-2.0），通过自定义 LoaderConfig
// 从 OPFS / IndexedDB 持久缓存读取用户按需下载或导入的 NAIST-jdic 0.6.3b（BSD-3-Clause）。
// 绝不引用 @patdx/kuromoji/dict（IPADIC），主线程 60fps 零卡顿。

import { TokenizerBuilder, type IpadicFeatures } from '@patdx/kuromoji';
import { gunzipBytes, JapaneseDictStore } from './dict-store';
import { indexReadings, type Readings } from './reading';

export interface FuriganaWorkerRequest {
  id: number;
  type: 'init' | 'tokenize' | 'reset';
  texts?: string[];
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
}

export interface DictCapabilities {
  schemaVersion: number;
  hasPosDetail: boolean;
}

export interface FuriganaWorkerResponse {
  id: number;
  ok: boolean;
  tokensList?: FuriganaWorkerMorpheme[][];
  readings?: Readings;
  capabilities?: DictCapabilities;
  error?: string;
}

type KuromojiTokenizer = {
  tokenize(text: string): IpadicFeatures[];
};

const store = new JapaneseDictStore();
let readings: Readings = {};
let capabilities: DictCapabilities = { schemaVersion: 1, hasPosDetail: false };
let tokenizerPromise: Promise<KuromojiTokenizer> | undefined;

async function getTokenizer(): Promise<KuromojiTokenizer> {
  if (!tokenizerPromise) {
    tokenizerPromise = (async () => {
      const status = await store.getStatus();
      if (!status.installed) {
        throw new Error('日语词典尚未下载或导入，请先在词典管理中下载 NAIST-jdic 0.6.3b。');
      }
      const builder = new TokenizerBuilder({
        loader: {
          async loadArrayBuffer(filename: string): Promise<ArrayBufferLike> {
            const cleanName = filename.split('/').pop() ?? filename;
            const raw = await store.readDictFile(cleanName);
            if (!raw) {
              throw new Error(`本地词典缓存缺少文件：${cleanName}`);
            }
            const buffer = await gunzipBytes(raw);
            if (cleanName === 'tid_pos.dat.gz') {
              const decoded = new TextDecoder().decode(buffer);
              readings = indexReadings(decoded);
              // 动态检测词典是否保留细分词性（pos_detail_1），兼容裁剪旧词典与离线完整词典
              capabilities = {
                schemaVersion: 1,
                hasPosDetail: /(?:^|\0)[^,\0]+,[^,\0]+,([^,\0*]+),/u.test(decoded),
              };
            }
            return buffer;
          },
        },
      });
      return builder.build();
    })().catch((err) => {
      tokenizerPromise = undefined;
      throw err;
    });
  }
  return tokenizerPromise;
}

self.addEventListener('message', (event: MessageEvent<FuriganaWorkerRequest>) => {
  const req = event.data;
  void (async () => {
    try {
      if (req.type === 'reset') {
        tokenizerPromise = undefined;
        const response: FuriganaWorkerResponse = { id: req.id, ok: true };
        self.postMessage(response);
        return;
      }

      const tokenizer = await getTokenizer();
      if (req.type === 'init') {
        const response: FuriganaWorkerResponse = { id: req.id, ok: true };
        self.postMessage(response);
        return;
      }

      if (req.type === 'tokenize') {
        const texts = req.texts ?? [];
        const tokensList: FuriganaWorkerMorpheme[][] = texts.map((text) => {
          let cursor = 0;
          return tokenizer.tokenize(text).map((item) => {
            const start = cursor;
            cursor += item.surface_form.length;
            return {
              surface_form: item.surface_form,
              ...(item.reading ? { reading: item.reading } : {}),
              ...(item.pos ? { pos: item.pos } : {}),
              ...(item.pos_detail_1 && item.pos_detail_1 !== '*' ? { pos_detail_1: item.pos_detail_1 } : {}),
              ...(item.basic_form && item.basic_form !== '*' ? { basic_form: item.basic_form } : {}),
              start,
              end: cursor,
            };
          });
        });
        const subset: Readings = {};
        for (const text of texts) for (const ch of text) if (readings[ch]) subset[ch] = readings[ch];
        const response: FuriganaWorkerResponse = { id: req.id, ok: true, tokensList, readings: subset, capabilities };
        self.postMessage(response);
      }
    } catch (error) {
      const response: FuriganaWorkerResponse = {
        id: req.id,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
      self.postMessage(response);
    }
  })();
});
