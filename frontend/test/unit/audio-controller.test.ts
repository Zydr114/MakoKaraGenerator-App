import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MakoClient } from '../../src/client';
import { AudioController } from '../../src/editor/audio/audio-controller';
import { prepareStretch } from '../../src/editor/audio/stretch-node';

vi.mock('../../src/editor/audio/stretch-node', () => ({ prepareStretch: vi.fn() }));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { resolve, promise };
}

class MockAudio extends EventTarget {
  static last: MockAudio;
  currentTime = 0;
  duration = 10;
  paused = true;
  preservesPitch = true;
  webkitPreservesPitch = true;
  mozPreservesPitch = true;
  playbackRate = 1;
  constructor() { super(); MockAudio.last = this; }
  set src(_url: string) { queueMicrotask(() => this.dispatchEvent(new Event('loadedmetadata'))); }
  async play() { this.paused = false; this.dispatchEvent(new Event('play')); }
  pause() { this.paused = true; this.dispatchEvent(new Event('pause')); }
  removeAttribute() {}
  load() {}
}
const buffer = {
  length: 441000, duration: 10, numberOfChannels: 1, sampleRate: 44100,
  getChannelData: () => Float32Array.of(0.25, -0.5),
};
const decode = vi.fn(async () => buffer);
const source = { assetId: 'audio', projectSessionId: 'project', backendWaveform: false };
const fetchContent = vi.fn(async () => ({ status: 200, blob: new Blob(['sample']) }));
const client = { assets: { fetchContent } } as unknown as MakoClient;
let audio: AudioController;
let frame: FrameRequestCallback | undefined;

class MockContext {
  currentTime = 1;
  sampleRate = 44100;
  audioWorklet = {};
  decodeAudioData = decode;
  resume = vi.fn(async () => {});
  close = vi.fn(async () => {});
  createGain() {
    return { gain: { cancelScheduledValues() {}, setTargetAtTime() {}, setValueAtTime() {} }, connect() {}, disconnect() {} };
  }
  createBufferSource() {
    return { playbackRate: { setValueAtTime() {} }, connect() {}, disconnect() {}, start() {}, stop() {} };
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  frame = undefined;
  const stored = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
  });
  vi.stubGlobal('Audio', MockAudio);
  vi.stubGlobal('OfflineAudioContext', class { decodeAudioData = decode; });
  vi.stubGlobal('AudioWorkletNode', undefined);
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { frame = cb; return 1; });
  vi.stubGlobal('cancelAnimationFrame', () => { frame = undefined; });
  audio = new AudioController();
});
afterEach(() => { audio.dispose(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('audio transport', () => {
  it('uses the media element and links all pitch flags without resetting time', async () => {
    await audio.load(client, source);
    await audio.play();
    audio.seek(3_000_000);
    expect(audio.setRate(0.1)).toBe(0.25);
    expect(audio.stepRate(0.05)).toBe(0.3);
    expect(audio.stepRate(10)).toBe(2);
    expect(audio.setPreservePitch(false)).toBe(false);
    expect(MockAudio.last).toMatchObject({ currentTime: 3, playbackRate: 2, preservesPitch: false,
      webkitPreservesPitch: false, mozPreservesPitch: false });
    expect(audio.state).toMatchObject({ status: 'ready', playing: true, rate: 2, preservePitch: false });
    expect(audio.timelineReset$.get()).toBe(1);
    audio.pause();
    expect(audio.rewind(500, true)).toBe(2_500_000);
    expect(audio.playing).toBe(true);
    audio.toggle();
    expect(audio.playing).toBe(false);
    audio.seek(20_000_000);
    expect(audio.playheadUs()).toBe(10_000_000);
  });

  it('returns to the preview frame only after natural completion on the same target', async () => {
    await audio.load(client, source);
    const controller = new AbortController();
    const anchor = { timeUs: 2_550_123, signal: controller.signal };
    audio.playRange(2_000_000, 4_000_000, anchor);
    await Promise.resolve();
    MockAudio.last.currentTime = 4.01;
    frame!(0);
    expect(audio.playing).toBe(false);
    expect(audio.playheadUs()).toBe(anchor.timeUs);
    expect(audio.state.rangeEndUs).toBeUndefined();
    audio.playRange(2_000_000, 4_000_000, anchor);
    await Promise.resolve();
    MockAudio.last.currentTime = 2.75;
    audio.pause();
    expect(audio.playheadUs()).toBe(2_750_000);
    audio.playRange(2_000_000, 4_000_000, anchor);
    await Promise.resolve();
    audio.seek(5_000_000);
    expect(audio.playheadUs()).toBe(5_000_000);
    expect(audio.state.rangeEndUs).toBeUndefined();
    audio.playRange(2_000_000, 4_000_000, anchor);
    controller.abort();
    MockAudio.last.currentTime = 4.01;
    frame!(0);
    expect(audio.playheadUs()).toBe(4_000_000);
    expect(audio.playing).toBe(false);
  });

  it('loops at the boundary including EOF, and a one-shot range takes precedence', async () => {
    await audio.load(client, source);
    audio.setLoop({ startUs: 1_000_000, endUs: 3_000_000 });
    await audio.play();
    MockAudio.last.currentTime = 3.01;
    frame!(0);
    expect(audio.timelineReset$.get()).toBe(2);
    expect(audio.playheadUs()).toBe(1_000_000);
    MockAudio.last.pause();
    MockAudio.last.dispatchEvent(new Event('ended'));
    await Promise.resolve();
    expect(audio.playing).toBe(true);
    audio.playRange(2_000_000, 4_000_000);
    expect(audio.state.rangeEndUs).toBe(4_000_000);
    MockAudio.last.currentTime = 3.1;
    frame!(0);
    expect(audio.playheadUs()).toBe(3_100_000);
    MockAudio.last.currentTime = 4.01;
    frame!(0);
    expect(audio.playheadUs()).toBe(4_000_000);
    expect(audio.state.rangeEndUs).toBeUndefined();
    expect(audio.state.loop?.endUs).toBe(3_000_000);
    expect(audio.state.playing).toBe(false);
    audio.setLoop(undefined);
    await audio.play();
    MockAudio.last.currentTime = 10;
    MockAudio.last.pause();
    MockAudio.last.dispatchEvent(new Event('ended'));
    expect(audio.state.playing).toBe(false);
    expect(audio.playheadUs()).toBe(10_000_000);
  });

  it('remembers pitch across new project controllers', () => {
    expect(audio.state.preservePitch).toBe(true);
    audio.setPreservePitch(false);
    const next = new AudioController();
    expect(next.state.preservePitch).toBe(false);
    expect(MockAudio.last.preservesPitch).toBe(false);
    next.setPreservePitch(true);
    next.dispose();
    const reopened = new AudioController();
    expect(reopened.state.preservePitch).toBe(true);
    reopened.dispose();
  });

  function webAudio() {
    const context = new MockContext();
    vi.stubGlobal('AudioContext', vi.fn(function () { return context; }));
    vi.stubGlobal('AudioWorkletNode', class {});
    const node = { onprocessorerror: null as (() => void) | null, connect: vi.fn(), disconnect: vi.fn(), schedule: vi.fn(), port: { close: vi.fn() } };
    vi.mocked(prepareStretch).mockResolvedValue({ node: node as never, latency: 0.12 });
    return { context, node };
  }

  it('shares one decode with peaks and switches renderer on the output clock', async () => {
    const { context, node } = webAudio();
    await audio.load(client, source);
    expect(fetchContent).toHaveBeenCalledOnce();
    expect(decode).toHaveBeenCalledOnce();
    expect(audio.state.peaks?.kind).toBe('browser');
    await audio.play();
    expect(MockAudio.last.paused).toBe(true);
    context.currentTime = 2;
    const time = audio.playheadUs();
    audio.setRate(0.5);
    expect(node.schedule).toHaveBeenCalledOnce();
    audio.setPreservePitch(false);
    expect(audio.playheadUs()).toBe(time);
    expect(audio.timelineReset$.get()).toBe(0);
    audio.dispose();
    expect(context.close).toHaveBeenCalledOnce();
    expect(node.port.close).toHaveBeenCalledOnce();
  });

  it('cancels pending resume and arms the range only after a successful play', async () => {
    const { context } = webAudio();
    const gate = deferred<void>();
    context.resume.mockReturnValueOnce(gate.promise);
    await audio.load(client, source);
    audio.playRange(1_000_000, 2_000_000);
    expect(frame).toBeUndefined();
    audio.pause();
    expect(audio.state.rangeEndUs).toBeUndefined();
    gate.resolve();
    await gate.promise;
    expect(audio.playing).toBe(false);
    audio.playRange(2_000_000, 3_000_000);
    await Promise.resolve();
    context.currentTime += 1.5;
    frame!(0);
    expect(audio.state.playing).toBe(false);
    expect(audio.playheadUs()).toBe(3_000_000);
  });

  it('continues at the audible position if the running processor fails', async () => {
    const { context, node } = webAudio();
    await audio.load(client, source);
    audio.setRate(0.5);
    await audio.play();
    context.currentTime++;
    const before = audio.playheadUs();
    node.onprocessorerror!();
    await Promise.resolve();
    expect(audio.playheadUs()).toBe(before);
    expect(audio.timelineReset$.get()).toBe(0);
    expect(MockAudio.last).toMatchObject({ paused: false, playbackRate: 0.5 });
    expect(context.close).toHaveBeenCalledOnce();
    audio.dispose();
    expect(audio.state.peaks).toBeUndefined();
    expect(audio.state.playing).toBe(false);
  });

  it('reports a blocked resume and allows retry without replaying an abandoned range', async () => {
    const { context } = webAudio();
    context.resume.mockRejectedValueOnce(new Error('autoplay denied'));
    await audio.load(client, source);
    audio.playRange(0, 200_000);
    await Promise.resolve();
    expect(audio.state.error).toContain('autoplay denied');
    await audio.play();
    expect(audio.state.playing).toBe(true);
    expect(audio.state.error).toBeUndefined();
    expect(frame).toBeUndefined();
  });

  it.each(['decode', 'worklet', 'budget'])('falls back on %s failure with current preferences', async failure => {
    const { context } = webAudio();
    if (failure === 'decode') decode.mockRejectedValueOnce(new Error('decoder'));
    if (failure === 'worklet') vi.mocked(prepareStretch).mockRejectedValueOnce(new Error('worklet'));
    if (failure === 'budget') MockAudio.last.duration = 60 * 60;
    audio.setPreservePitch(false);
    await audio.load(client, source);
    await audio.play();
    expect(audio.state.status).toBe('ready');
    expect(MockAudio.last).toMatchObject({ paused: false, preservesPitch: false });
    expect(context.close).toHaveBeenCalledOnce();
    expect(decode).toHaveBeenCalledTimes(failure === 'budget' ? 0 : 1);
    if (failure !== 'worklet') expect(audio.state.peaksError).toBeTruthy();
  });

  it('revokes a replaced asset and ignores completion from a disposed load', async () => {
    const revoke = vi.spyOn(URL, 'revokeObjectURL');
    await audio.load(client, source);
    const gate = deferred<{ status: number; blob: Blob }>();
    fetchContent.mockReturnValueOnce(gate.promise);
    const pending = audio.load(client, source);
    expect(revoke).toHaveBeenCalledOnce();
    audio.dispose();
    gate.resolve({ status: 200, blob: new Blob() });
    await pending;
    expect(audio.state.status).toBe('loading');
    expect(revoke).toHaveBeenCalledOnce();
  });
});
