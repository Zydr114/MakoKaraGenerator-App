import { afterEach, describe, expect, it, vi } from 'vitest';
import { BufferPlayback } from '../../src/editor/audio/buffer-playback';
import type { StretchNode } from '../../src/editor/audio/stretch-node';

function fixture() {
  vi.useFakeTimers();
  const param = () => ({ value: 0, cancelScheduledValues: vi.fn(), setTargetAtTime: vi.fn(), setValueAtTime: vi.fn() });
  const gain = () => ({ gain: param(), connect: vi.fn(), disconnect: vi.fn() });
  const source = { playbackRate: param(), start: vi.fn(), stop: vi.fn(), connect: vi.fn(), disconnect: vi.fn(), onended: () => {} };
  const dry = gain();
  const wet = gain();
  const context = { currentTime: 1, baseLatency: 0.01, outputLatency: 0.02, createBufferSource: () => source, createGain: vi.fn().mockReturnValueOnce(dry).mockReturnValueOnce(wet) };
  const stretch = { connect: vi.fn(), disconnect: vi.fn(), schedule: vi.fn(), port: { close: vi.fn() } };
  const ended = vi.fn();
  const engine = new BufferPlayback(context as unknown as AudioContext, { duration: 10 } as AudioBuffer,
    stretch as unknown as StretchNode, 0.12, ended);
  return { context, stretch, engine, source, ended, dry, wet };
}
afterEach(() => vi.useRealTimers());

describe('buffered audio output clock', () => {
  it('uses compensated output segments across bypass, stretch and rapid rate changes', () => {
    const { engine, stretch, context, source, dry, wet } = fixture();
    engine.seek(2);
    engine.play();
    expect(engine.audibleRate).toBe(0);
    expect(stretch.schedule).not.toHaveBeenCalled();
    expect(source.start).toHaveBeenCalledWith(1.008, 2);
    context.currentTime = 2;
    const before = engine.currentTime();
    expect(before).toBeCloseTo(2.962, 6);
    engine.configure(0.5, true);
    engine.configure(0.25, true);
    expect(engine.currentTime()).toBe(before);
    expect(engine.audibleRate).toBe(1);
    expect(dry.gain.setTargetAtTime).toHaveBeenLastCalledWith(0, 2.12, expect.any(Number));
    expect(wet.gain.setTargetAtTime).toHaveBeenLastCalledWith(1, 2.12, expect.any(Number));
    expect(stretch.schedule).toHaveBeenLastCalledWith({ active: true, output: 2.12, input: 3.112, rate: 0.25, semitones: 0 });
    context.currentTime = 2.15;
    expect(engine.currentTime()).toBeCloseTo(3.112, 6);
    context.currentTime = 3.15;
    expect(engine.audibleRate).toBe(0.25);
    expect(engine.currentTime()).toBeCloseTo(3.362, 6);
    engine.configure(0.25, false);
    vi.advanceTimersByTime(30);
    expect(stretch.disconnect).toHaveBeenCalledOnce();
    expect(source.playbackRate.setValueAtTime).toHaveBeenLastCalledWith(0.25, 3.158);
    engine.pause();
    context.currentTime++;
    expect(engine.currentTime()).toBeCloseTo(3.362, 6);
    engine.dispose();
    expect(stretch.port.close).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('waits for the last samples to reach the device and supports replay', () => {
    const { engine, context, source, ended } = fixture();
    engine.seek(9);
    engine.configure(2, false);
    engine.play();
    context.currentTime = 1.508;
    source.onended();
    expect(ended).not.toHaveBeenCalled();
    context.currentTime += 0.04;
    vi.advanceTimersByTime(40);
    expect(ended).toHaveBeenCalledOnce();
    expect(engine.currentTime()).toBe(10);
    expect(engine.playing).toBe(false);
    engine.play();
    expect(engine.currentTime()).toBe(0);
    engine.dispose();
  });
});
