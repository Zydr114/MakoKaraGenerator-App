// 专用 Web Worker：在后台线程执行 CMUdict 字节解码、逐行解析与完整性校验，避免阻塞浏览器主线程。

import { validateCmuBytes, type CmuDict } from './english-cmu-parser';

export interface EnglishCmuWorkerRequest {
  id: number;
  bytes: Uint8Array;
}

export interface EnglishCmuWorkerResponse {
  id: number;
  ok: boolean;
  dict?: CmuDict;
  error?: string;
}

self.addEventListener('message', (event: MessageEvent<EnglishCmuWorkerRequest>) => {
  const { id, bytes } = event.data;
  try {
    const dict = validateCmuBytes(bytes);
    const response: EnglishCmuWorkerResponse = { id, ok: true, dict };
    self.postMessage(response);
  } catch (error) {
    const response: EnglishCmuWorkerResponse = {
      id,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
    self.postMessage(response);
  }
});
