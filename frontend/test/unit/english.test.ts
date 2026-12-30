import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getLineTokenMeta } from '../../src/editor/lyrics/stage-wipe-engine';
import type { EditorLine } from '../../src/editor/model/lyrics';
import {
  MemoryDictStorage,
  createDefaultDictStorage,
  type DictStorageBackend,
} from '../../src/editor/phonetics/dict-store';
import { analyzeEnglishWord, parseCmu, splitPronunciation } from '../../src/editor/phonetics/english';
import { validateCmuBytes } from '../../src/editor/phonetics/english-cmu-parser';
import type { EnglishCmuWorkerRequest, EnglishCmuWorkerResponse } from '../../src/editor/phonetics/english-cmu.worker';
import { planLinePhonetics } from '../../src/editor/phonetics/planner';
import { singingSegments } from '../../src/editor/phonetics/singing';
import { DEFAULT_TIMING_PREFERENCES } from '../../src/editor/phonetics/timing-preferences';

const FIXTURE_CMU = `
;;; CMUdict sample fixture with variants, comments and whitespace
beautiful B Y UW1 T AH0 F AH0 L
music   M Y UW1 Z IH0 K # inline comment
don't D OW1 N T
couldn't K UH1 D AH0 N T
couldn't(2) K UH1 D AH0 N
rock'n'roll R AA1 K AH0 N R OW1 L
yeah Y AE1
again AH0 G EH1 N
again(2) AH0 G EY1 N
tonight T AH0 N AY1 T
tonight(2) T UW0 N AY1 T
little L IH1 T AH0 L
everybody EH1 V R IY0 B AA2 D IY0
people P IY1 P AH0 L
heartbeat HH AA1 R T B IY2 T
hello HH AH0 L OW1
hello(2) HH EH0 L OW1
dreaming D R IY1 M IH0 NG
yesterday Y EH1 S T ER0 D EY2
every EH1 V ER0 IY0
every(2) EH1 V R IY0
family F AE1 M AH0 L IY0
family(2) F AE1 M L IY0
fire F AY1 ER0
fire(2) F AY1 R
lonely L OW1 N L IY0
cafe K AE0 F EY1
wrong AE0 IH0
`;

describe('英文音节切分（english.ts）', () => {
  const dict = parseCmu(FIXTURE_CMU);

  it('解析主发音与编号变体、兼容注释与空白，保留原文全角/组合重音/撇号与标点', () => {
    expect(dict.get('again')).toEqual(['AH0 G EH1 N', 'AH0 G EY1 N']);
    expect(dict.get('every')).toEqual(['EH1 V ER0 IY0', 'EH1 V R IY0']);
    expect(dict.get('music')).toEqual(['M Y UW1 Z IH0 K']);

    const split = (w: string) => splitPronunciation(w, dict);
    expect(split('ＭＵＳＩＣ')).toEqual(['ＭＵ', 'ＳＩＣ']);
    expect(split('Don’t')).toEqual(['Don’t']);
    expect(split('couldn’t')).toEqual(['could', 'n’t']);
    expect(split('rock’n’roll')).toEqual(['rock', '’n’', 'roll']);
    expect(split('cafe\u0301')).toEqual(['ca', 'fe\u0301']);
    expect(split('U.S.A.')).toEqual(['U.S.A.']);
    expect(split('unknown')).toEqual(['unknown']);
    expect(split('wrong')).toEqual(['wrong']);

    const original = 'きょう世界Beautiful（Yeah）';
    const parts = singingSegments(original, DEFAULT_TIMING_PREFERENCES, [], split);
    expect(parts).toEqual(['きょ', 'う', '世', '界', 'Beau', 'ti', 'ful', '（', 'Yeah', '）']);
    expect(parts.join('')).toBe(original);
  });

  it('核心演唱可读性词集：正确切分 again/tonight/little/everybody/people/heartbeat/hello/dreaming/yesterday/lonely', () => {
    expect(splitPronunciation('again', dict)).toEqual(['a', 'gain']);
    expect(splitPronunciation('tonight', dict)).toEqual(['to', 'night']);
    expect(splitPronunciation('little', dict)).toEqual(['lit', 'tle']);
    expect(splitPronunciation('everybody', dict)).toEqual(['eve', 'ry', 'bo', 'dy']);
    expect(splitPronunciation('people', dict)).toEqual(['peo', 'ple']);
    expect(splitPronunciation('heartbeat', dict)).toEqual(['heart', 'beat']);
    expect(splitPronunciation('beautiful', dict)).toEqual(['beau', 'ti', 'ful']);
    expect(splitPronunciation('music', dict)).toEqual(['mu', 'sic']);
    expect(splitPronunciation('hello', dict)).toEqual(['hel', 'lo']);
    expect(splitPronunciation('dreaming', dict)).toEqual(['dream', 'ing']);
    expect(splitPronunciation('yesterday', dict)).toEqual(['yes', 'ter', 'day']);
    expect(splitPronunciation('lonely', dict)).toEqual(['lone', 'ly']);
  });

  it('区分单音节、未收录、对齐失败与多音节变体冲突（every/family/fire 保留不同音节数候选）', () => {
    expect(analyzeEnglishWord('yeah', dict).status).toBe('monosyllable');
    expect(analyzeEnglishWord('unknownword', dict).status).toBe('unknown');
    expect(analyzeEnglishWord('wrong', dict).status).toBe('align-failed');

    for (const word of ['every', 'family', 'fire']) {
      const res = analyzeEnglishWord(word, dict);
      expect(res.status).toBe('variant-conflict');
      expect(res.parts).toEqual([word]);
      const counts = new Set(res.candidates.map((c) => c.length));
      expect(counts.size).toBeGreaterThanOrEqual(2);
    }
  });

  it('保护已有人工切点：关闭开关、词典缺词或建议冲突时不把 to / night 合回或静默覆盖；仅注音不改动英文', () => {
    // 1. 开关关闭时，singingSegments 保留已有词内切点 to / night
    expect(singingSegments('tonight', DEFAULT_TIMING_PREFERENCES, ['to', 'night'])).toEqual(['to', 'night']);

    // 2. 词典未收录时，即使开启英文切分也保留已有词内切点
    const split = (w: string, existing?: readonly string[]) =>
      splitPronunciation(w, dict, existing ? { existingParts: existing } : undefined);
    expect(singingSegments('starlight', { ...DEFAULT_TIMING_PREFERENCES, englishSyllables: true }, ['star', 'light'], split)).toEqual([
      'star',
      'light',
    ]);

    // 3. 已有非平凡人工切点与建议不同时，按冲突保护不批量覆盖
    const conflict = analyzeEnglishWord('tonight', dict, { existingParts: ['ton', 'ight'] });
    expect(conflict.status).toBe('protected');
    expect(conflict.conflict).toBe(true);
    expect(conflict.parts).toEqual(['ton', 'ight']);
    expect(conflict.proposedParts).toEqual(['to', 'night']);

    // 4. planner 中「仅注音」不改变英文切点，「切分并注音」开启英文开关产出 Beau/ti/ful + 空格 + Mu/sic 并统计英文词数
    const enLine: EditorLine = {
      id: 'en1',
      branchId: 'main',
      text: 'Beautiful Music',
      tokens: [
        { id: 't0', lineId: 'en1', text: 'Beautiful' },
        { id: 't1', lineId: 'en1', text: ' ' },
        { id: 't2', lineId: 'en1', text: 'Music' },
      ],
      ruby: [],
    };
    const furiganaOnly = planLinePhonetics({
      line: enLine,
      lineIndex: 0,
      action: 'furigana',
      prefs: { ...DEFAULT_TIMING_PREFERENCES, englishSyllables: true },
      overrides: [],
      userDictionary: [],
      dictAvailability: { japanese: true, english: true },
      englishDict: dict,
    });
    expect(furiganaOnly.tokens.map((t) => t.text)).toEqual(['Beautiful', ' ', 'Music']);

    const prepared = planLinePhonetics({
      line: enLine,
      lineIndex: 0,
      action: 'prepare',
      prefs: { ...DEFAULT_TIMING_PREFERENCES, englishSyllables: true },
      overrides: [],
      userDictionary: [],
      dictAvailability: { japanese: true, english: true },
      englishDict: dict,
    });
    expect(prepared.tokens.map((t) => t.text)).toEqual(['Beau', 'ti', 'ful', ' ', 'Mu', 'sic']);
    expect(prepared.stats.english).toEqual({ splitWords: 2, preservedWords: 0, pendingWords: 0 });
  });

  it('打轴态相邻拉丁音节词元连写不插空格，跨空格词元仍保持词间空隙', () => {
    const tokens = ['Beau', 'ti', 'ful', ' ', 'could', 'n’t', ' ', 'rock', '’n’', 'roll'];
    const line: EditorLine = {
      id: 's1',
      branchId: 'main',
      text: tokens.join(''),
      tokens: tokens.map((text, i) => ({ id: `s-${i}`, lineId: 's1', text })),
      ruby: [],
    };
    const meta = getLineTokenMeta(line);
    // Beau -> ti -> ful 连写
    expect(meta[0]?.hasNextLatin).toBe(true);
    expect(meta[1]?.hasNextLatin).toBe(true);
    expect(meta[2]?.hasNextLatin).toBe(false); // 后面是空格
    // could -> n’t 连写
    expect(meta[4]?.hasNextLatin).toBe(true);
    expect(meta[5]?.isLatin).toBe(true);
    // rock -> ’n’ -> roll 连写
    expect(meta[7]?.hasNextLatin).toBe(true);
    expect(meta[8]?.isLatin).toBe(true);
    expect(meta[8]?.hasNextLatin).toBe(true);
  });

  it('本地真实 CMUdict 覆盖率与人工核对集回归校验（无本地文件时自动跳过）', () => {
    const localCmuPath = resolve(import.meta.dirname, '../../../.local/cmudict-benchmark/cmudict.dict');
    if (!existsSync(localCmuPath)) return;

    const fullDict = parseCmu(readFileSync(localCmuPath, 'utf8'));
    let multiSylKeys = 0;
    let splitMulti = 0;
    let budgetExceeded = 0;
    for (const [key, prons] of fullDict) {
      if (!/^[a-z]+$/.test(key)) continue;
      const pv = prons[0]!.split(' ').filter((p) => /[012]$/.test(p)).length;
      if (pv < 2) continue;
      multiSylKeys++;
      const res = analyzeEnglishWord(key, fullDict);
      if (res.status === 'split') splitMulti++;
      else if (res.status === 'budget-exceeded') budgetExceeded++;
    }
    // 相对 65.9% 基线显著提升，且无超预算失控
    expect(splitMulti / multiSylKeys).toBeGreaterThan(0.92);
    expect(budgetExceeded).toBe(0);

    // 人工核对集
    const curatedExpected: Array<[string, string[]]> = [
      ['again', ['a', 'gain']],
      ['tonight', ['to', 'night']],
      ['little', ['lit', 'tle']],
      ['people', ['peo', 'ple']],
      ['heartbeat', ['heart', 'beat']],
      ['beautiful', ['beau', 'ti', 'ful']],
      ['music', ['mu', 'sic']],
      ['hello', ['hel', 'lo']],
      ['dreaming', ['dream', 'ing']],
      ['yesterday', ['yes', 'ter', 'day']],
      ['lonely', ['lone', 'ly']],
      ["couldn't", ['could', "n't"]],
      ["rock'n'roll", ['rock', "'n'", 'roll']],
    ];
    for (const [word, expected] of curatedExpected) {
      expect(splitPronunciation(word, fullDict), word).toEqual(expected);
    }
  });

  it('新导入 LRC 的逐字符默认切分（如 Y/e/a/h、b/e/a/u/t/i/f/u/l）不误判为人工切点，仍可正常合并与切分', () => {
    const dict = parseCmu(['beautiful B Y UW1 T AH0 F AH0 L', 'yeah Y AE1'].join('\n'));
    const perCharBeautiful = analyzeEnglishWord('beautiful', dict, {
      existingParts: ['b', 'e', 'a', 'u', 't', 'i', 'f', 'u', 'l'],
    });
    expect(perCharBeautiful.status).toBe('split');
    expect(perCharBeautiful.parts).toEqual(['beau', 'ti', 'ful']);
    expect(perCharBeautiful.conflict).toBeUndefined();

    const perCharYeah = analyzeEnglishWord('Yeah', dict, {
      existingParts: ['Y', 'e', 'a', 'h'],
    });
    expect(perCharYeah.status).toBe('monosyllable');
    expect(perCharYeah.parts).toEqual(['Yeah']);
  });
});

function buildValidCmuText(extraEntries = 10020): string {
  const lines = [FIXTURE_CMU.trim()];
  for (let i = 0; i < extraEntries; i++) {
    // Generate unique alphabetic keys like w0.. -> use letters only so parseCmu matches /^([a-z'][a-z'\-.]*)/
    let n = i;
    let suffix = '';
    for (let d = 0; d < 4; d++) {
      suffix = String.fromCharCode(97 + (n % 26)) + suffix;
      n = Math.floor(n / 26);
    }
    lines.push(`word${suffix} W ER1 D`);
  }
  return lines.join('\n');
}

const VALID_CMU_BYTES = new TextEncoder().encode(buildValidCmuText());

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

class FakeCmuWorker {
  static instances: FakeCmuWorker[] = [];
  static mode: 'parse' | 'error' | 'deferred' = 'parse';
  static deferredGates: Array<ReturnType<typeof deferred<void>>> = [];
  static postMessageCalls: Array<{ payload: EnglishCmuWorkerRequest; transfer: Transferable[] | undefined }> = [];

  terminated = false;
  private listeners = new Map<string, Array<(event: unknown) => void>>();

  constructor(_url: URL, _options?: WorkerOptions) {
    FakeCmuWorker.instances.push(this);
  }

  addEventListener(type: string, listener: (event: unknown) => void): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(listener);
    this.listeners.set(type, arr);
  }

  private dispatch(type: string, event: unknown): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event);
    }
  }

  postMessage(payload: EnglishCmuWorkerRequest, transfer?: Transferable[]): void {
    FakeCmuWorker.postMessageCalls.push({ payload, transfer });
    if (FakeCmuWorker.mode === 'error') {
      queueMicrotask(() => {
        if (!this.terminated) {
          this.dispatch('error', { message: 'mock worker crashed' });
        }
      });
      return;
    }

    const respond = () => {
      if (this.terminated) return;
      try {
        const dict = validateCmuBytes(payload.bytes);
        const res: EnglishCmuWorkerResponse = { id: payload.id, ok: true, dict };
        this.dispatch('message', { data: res });
      } catch (err) {
        const res: EnglishCmuWorkerResponse = {
          id: payload.id,
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        };
        this.dispatch('message', { data: res });
      }
    };

    if (FakeCmuWorker.mode === 'deferred') {
      const gate = deferred<void>();
      FakeCmuWorker.deferredGates.push(gate);
      void gate.promise.then(respond);
    } else {
      queueMicrotask(respond);
    }
  }

  terminate(): void {
    this.terminated = true;
  }

  static reset(): void {
    FakeCmuWorker.instances = [];
    FakeCmuWorker.mode = 'parse';
    FakeCmuWorker.deferredGates = [];
    FakeCmuWorker.postMessageCalls = [];
  }
}

async function loadFreshEnglishModule(storageBackend: DictStorageBackend) {
  vi.resetModules();
  vi.doMock('../../src/editor/phonetics/dict-store', async () => {
    const actual = await vi.importActual<typeof import('../../src/editor/phonetics/dict-store')>(
      '../../src/editor/phonetics/dict-store',
    );
    return {
      ...actual,
      createDefaultDictStorage: vi.fn(async () => storageBackend),
    };
  });
  return import('../../src/editor/phonetics/english');
}

describe('英文词典异步 Worker、并发去重与轻量存在性检查', () => {
  afterEach(() => {
    FakeCmuWorker.reset();
    vi.unstubAllGlobals();
    vi.doUnmock('../../src/editor/phonetics/dict-store');
    vi.restoreAllMocks();
  });

  it('DictStorageBackend.hasFile：Memory/OPFS/IndexedDB 均不触发全量字节读取', async () => {
    // 1. MemoryDictStorage
    const mem = new MemoryDictStorage();
    const memReadSpy = vi.spyOn(mem, 'readFile');
    expect(await mem.hasFile('cmudict.dict')).toBe(false);
    await mem.writeFile('cmudict.dict', new Uint8Array([1, 2, 3]));
    expect(await mem.hasFile('cmudict.dict')).toBe(true);
    expect(memReadSpy).not.toHaveBeenCalled();
    await mem.clear();
    expect(await mem.hasFile('cmudict.dict')).toBe(false);

    // 2. OpfsDictStorage via createDefaultDictStorage
    const arrayBufferSpy = vi.fn(async () => new ArrayBuffer(10));
    const files = new Map<string, { size: number; arrayBuffer: () => Promise<ArrayBuffer> }>([
      ['cmudict.dict', { size: 3_190_000, arrayBuffer: arrayBufferSpy }],
      ['empty.dict', { size: 0, arrayBuffer: arrayBufferSpy }],
    ]);
    const mockDir = {
      getDirectoryHandle: vi.fn(async () => mockDir),
      getFileHandle: vi.fn(async (name: string) => {
        const entry = files.get(name);
        if (!entry) throw new Error('NotFoundError');
        return { getFile: async () => entry };
      }),
    };
    vi.stubGlobal('navigator', {
      storage: { getDirectory: vi.fn(async () => mockDir) },
    });
    const opfsStore = await createDefaultDictStorage('cmudict');
    expect(opfsStore.kind).toBe('opfs');
    expect(await opfsStore.hasFile('cmudict.dict')).toBe(true);
    expect(await opfsStore.hasFile('empty.dict')).toBe(false);
    expect(await opfsStore.hasFile('missing.dict')).toBe(false);
    expect(arrayBufferSpy).not.toHaveBeenCalled();

    // 3. IndexedDbDictStorage via createDefaultDictStorage (when OPFS is absent)
    vi.stubGlobal('navigator', {});
    const idbGetSpy = vi.fn();
    const idbCountSpy = vi.fn((key: string) => {
      const req: { result: number; onsuccess?: () => void; onerror?: () => void } = {
        result: key === 'cmudict.dict' ? 1 : 0,
      };
      queueMicrotask(() => req.onsuccess?.());
      return req;
    });
    const mockDb = {
      objectStoreNames: { contains: () => true },
      transaction: vi.fn(() => ({
        objectStore: () => ({
          count: idbCountSpy,
          get: idbGetSpy,
        }),
      })),
      close: vi.fn(),
    };
    vi.stubGlobal('indexedDB', {
      open: vi.fn(() => {
        const req: { result: typeof mockDb; onsuccess?: () => void; onerror?: () => void } = {
          result: mockDb,
        };
        queueMicrotask(() => req.onsuccess?.());
        return req;
      }),
    });
    const idbStore = await createDefaultDictStorage('cmudict');
    expect(idbStore.kind).toBe('indexeddb');
    expect(await idbStore.hasFile('cmudict.dict')).toBe(true);
    expect(await idbStore.hasFile('missing.dict')).toBe(false);
    expect(idbCountSpy).toHaveBeenCalledTimes(2);
    expect(idbGetSpy).not.toHaveBeenCalled();
  });

  it('hasEnglish 在未命中与命中缓存时均不触发 readFile', async () => {
    const backend = new MemoryDictStorage();
    await backend.writeFile('cmudict.dict', VALID_CMU_BYTES);
    const readSpy = vi.spyOn(backend, 'readFile');
    const hasSpy = vi.spyOn(backend, 'hasFile');

    const mod = await loadFreshEnglishModule(backend);
    expect(await mod.hasEnglish()).toBe(true);
    expect(hasSpy).toHaveBeenCalledTimes(1);
    expect(readSpy).not.toHaveBeenCalled();

    // Populate cache, then hasEnglish should short-circuit without hitting storage again
    const loaded = await mod.getEnglish();
    expect(loaded?.has('music')).toBe(true);
    expect(readSpy).toHaveBeenCalledTimes(1);

    expect(await mod.hasEnglish()).toBe(true);
    expect(hasSpy).toHaveBeenCalledTimes(1);
    expect(readSpy).toHaveBeenCalledTimes(1);
  });

  it('getEnglish 并发调用仅读取存储并解析一次，复用同一份 CmuDict', async () => {
    vi.stubGlobal('Worker', FakeCmuWorker);
    FakeCmuWorker.mode = 'deferred';

    const backend = new MemoryDictStorage();
    await backend.writeFile('cmudict.dict', VALID_CMU_BYTES);
    const readSpy = vi.spyOn(backend, 'readFile');

    const mod = await loadFreshEnglishModule(backend);
    const p1 = mod.getEnglish();
    const p2 = mod.getEnglish();
    const p3 = mod.getEnglish();

    // Wait for readFile -> Worker.postMessage
    await vi.waitFor(() => {
      expect(FakeCmuWorker.deferredGates.length).toBe(1);
    });
    expect(readSpy).toHaveBeenCalledTimes(1);
    expect(FakeCmuWorker.postMessageCalls.length).toBe(1);

    FakeCmuWorker.deferredGates[0]!.resolve();
    const [d1, d2, d3] = await Promise.all([p1, p2, p3]);
    expect(d1).toBeDefined();
    expect(d1).toBe(d2);
    expect(d2).toBe(d3);
    expect(readSpy).toHaveBeenCalledTimes(1);
    expect(FakeCmuWorker.instances[0]!.terminated).toBe(true);
  });

  it('clearEnglish 与在途 getEnglish 并发时不污染缓存', async () => {
    vi.stubGlobal('Worker', FakeCmuWorker);
    FakeCmuWorker.mode = 'deferred';

    const backend = new MemoryDictStorage();
    await backend.writeFile('cmudict.dict', VALID_CMU_BYTES);

    const mod = await loadFreshEnglishModule(backend);
    const pendingLoad = mod.getEnglish();

    await vi.waitFor(() => {
      expect(FakeCmuWorker.deferredGates.length).toBe(1);
    });

    await mod.clearEnglish();
    FakeCmuWorker.deferredGates[0]!.resolve();

    const staleResult = await pendingLoad;
    expect(staleResult).toBeUndefined();
    expect(await mod.hasEnglish()).toBe(false);
    expect(await mod.getEnglish()).toBeUndefined();
  });

  it('installEnglish 离主线程校验时不转移底层 ArrayBuffer，且能隔离在途旧加载', async () => {
    vi.stubGlobal('Worker', FakeCmuWorker);
    FakeCmuWorker.mode = 'deferred';

    const backend = new MemoryDictStorage();
    await backend.writeFile('cmudict.dict', VALID_CMU_BYTES);
    const writeSpy = vi.spyOn(backend, 'writeFile');

    const mod = await loadFreshEnglishModule(backend);
    const oldLoad = mod.getEnglish();

    await vi.waitFor(() => {
      expect(FakeCmuWorker.deferredGates.length).toBe(1);
    });

    const installBytes = new TextEncoder().encode(buildValidCmuText(10025));
    const fakeFile = {
      arrayBuffer: async () => installBytes.buffer.slice(0),
    } as unknown as File;
    const installPromise = mod.installEnglish(fakeFile);

    await vi.waitFor(() => {
      expect(FakeCmuWorker.deferredGates.length).toBe(2);
    });

    // installEnglish must NOT pass a transfer list so bytes stay intact for writeFile
    expect(FakeCmuWorker.postMessageCalls[1]!.transfer).toBeUndefined();

    // Resolve install first, then resolve stale oldLoad
    FakeCmuWorker.deferredGates[1]!.resolve();
    const installed = await installPromise;
    expect(writeSpy).toHaveBeenCalledTimes(1);
    expect(writeSpy.mock.calls[0]![1].byteLength).toBe(installBytes.byteLength);

    FakeCmuWorker.deferredGates[0]!.resolve();
    await oldLoad;

    const current = await mod.getEnglish();
    expect(current).toBe(installed);
    expect(current?.size).toBe(installed.size);
  });

  it('Worker 路径与同步回退路径产出完全一致的 CmuDict 与 analyzeEnglishWord 结果，且 Worker 报错后可清理 inflight 重试', async () => {
    const backend = new MemoryDictStorage();
    await backend.writeFile('cmudict.dict', VALID_CMU_BYTES);

    // 1. Synchronous fallback path (Worker = undefined)
    vi.stubGlobal('Worker', undefined);
    const syncMod = await loadFreshEnglishModule(backend);
    const syncDict = await syncMod.getEnglish();
    expect(syncDict).toBeDefined();

    // 2. Worker path: first trigger a Worker error to verify inflight cleanup & retry
    vi.stubGlobal('Worker', FakeCmuWorker);
    FakeCmuWorker.mode = 'error';
    const workerMod = await loadFreshEnglishModule(backend);
    await expect(workerMod.getEnglish()).rejects.toThrow('mock worker crashed');
    expect(FakeCmuWorker.instances[0]!.terminated).toBe(true);

    // Retry succeeds after error
    FakeCmuWorker.mode = 'parse';
    const workerDict = await workerMod.getEnglish();
    expect(workerDict).toBeDefined();
    expect(FakeCmuWorker.instances[1]!.terminated).toBe(true);

    // Compare CmuDict and analyzeEnglishWord outputs
    expect(workerDict!.size).toBe(syncDict!.size);
    const sampleWords = ['beautiful', 'music', 'again', 'tonight', "couldn't", 'every', 'yeah', 'lonely', 'heartbeat'];
    for (const word of sampleWords) {
      expect(workerDict!.get(word)).toEqual(syncDict!.get(word));
      expect(workerMod.analyzeEnglishWord(word, workerDict!)).toEqual(syncMod.analyzeEnglishWord(word, syncDict!));
    }
  });
});
