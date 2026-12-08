import { afterEach, expect, it, vi } from 'vitest';
import { prepareStretch } from '../../src/editor/audio/stretch-node';

// Run the installed upstream main-thread adapter. Only replace the browser's
// worklet constructor and message transport; exercise the real ready/RPC API.
vi.mock('signalsmith-stretch?url', async () => {
  const { createRequire } = await import('node:module');
  const { pathToFileURL } = await import('node:url');
  const file = createRequire(import.meta.url).resolve('signalsmith-stretch').replace(/\.js$/, '.mjs');
  return { default: pathToFileURL(file).href };
});

afterEach(() => vi.unstubAllGlobals());

it('registers the ES module and transfers private PCM copies using the upstream ready handshake', async () => {
  let registered = false;
  const input = [Float32Array.of(1, 2), Float32Array.of(3, 4)];
  const transferred: Float32Array[] = [];
  const addModule = vi.fn(async () => { registered = true; });
  const context = { audioWorklet: { addModule } } as unknown as AudioContext;
  const buffer = { numberOfChannels: 2, getChannelData: (i: number) => input[i] } as AudioBuffer;
  class Worklet {
    port = {
      onmessage: (_event: { data: unknown[] }) => {},
      postMessage: (args: [number, string, Float32Array[]?], transfer?: ArrayBuffer[]) => {
        const [id, method, channels] = args;
        if (channels) transferred.push(...structuredClone(channels, { transfer: transfer! }));
        this.port.onmessage({ data: [id, method === 'latency' ? 0.12 : 2 / 44100] });
      },
    };
    constructor(ctx: AudioContext, name: string, options: AudioWorkletNodeOptions) {
      if (!registered) throw new Error('not yet registered');
      expect(ctx).toBe(context);
      expect(name).toBe('signalsmith-stretch');
      expect(options).toEqual({ numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], processorOptions: { skipInactiveProcessing: true } });
      queueMicrotask(() => this.port.onmessage({ data: ['ready', { addBuffers: 1, latency: 1 }] }));
    }
  }
  vi.stubGlobal('AudioWorkletNode', Worklet);
  const { latency } = await prepareStretch(context, buffer, new AbortController().signal);
  expect(latency).toBe(0.12);
  expect(addModule).toHaveBeenCalledWith(expect.stringMatching(/SignalsmithStretch\.mjs$/));
  expect(transferred).toEqual(input);
  expect(input[0]?.length).toBe(2);
});
