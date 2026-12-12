import { expect, it, vi } from 'vitest';
import { TapFeedback } from '../../src/editor/audio/tap-feedback';

it('静音不分配音频资源；连打复用样本、独立发声，可恢复上下文', () => {
  const start = vi.fn();
  const audio = {
    state:'suspended', sampleRate:48000, resume:vi.fn(async () => {}), close:vi.fn(async () => {}),
    createBuffer:vi.fn(() => ({ getChannelData: () => new Float32Array(100) })),
    createGain: () => ({ gain:{ value:0 }, connect:vi.fn() }),
    createBufferSource: () => ({ start, connect:vi.fn() }),
  };
  const sounds = new TapFeedback(() => audio as unknown as AudioContext);
  sounds.play('wood', 0);
  expect(audio.createBuffer).not.toHaveBeenCalled();
  sounds.play('wood', 60);
  sounds.play('wood', 60);
  sounds.play('bell', 30);
  expect(audio.createBuffer).toHaveBeenCalledTimes(3);
  expect(start).toHaveBeenCalledTimes(3);
  expect(audio.resume).toHaveBeenCalled();
  sounds.dispose();
  expect(audio.close).toHaveBeenCalled();
  expect(() => new TapFeedback().play('bell', 100)).not.toThrow();
});
