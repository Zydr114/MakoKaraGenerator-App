// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ObservableValue } from '../../src/client';
import type { AudioController, AudioState } from '../../src/editor/audio/audio-controller';
import { PreviewIndicators } from '../../src/editor/preview/PreviewIndicators';
import { PLAYBACK_INTERVAL_MS } from '../../src/editor/preview/preview-controller';

let container: HTMLDivElement;
let root: Root;
const signal = (kind: string) => container.querySelector<HTMLElement>(`[data-signal="${kind}"]`)!;
const render = async (changes: Partial<Parameters<typeof PreviewIndicators>[0]>) => {
  await act(async () => root.render(<PreviewIndicators available backend="cpu" status="ready" current audio={null} {...changes} />));
};
const track = () => ({
  state$: new ObservableValue<AudioState>({ status: 'ready', durationUs: 10_000_000, playing: true, rate: 0.5, preservePitch: true }),
  timelineReset$: new ObservableValue(0),
  audibleRate: 0.5,
  playheadUs: vi.fn(() => 3_000_000),
}) as unknown as AudioController;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  container = document.createElement('div');
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('首帧前不假定设备，区分未开放、静态更新、旧修订和失败状态', async () => {
  await render({ available: false });
  expect(signal('preview').dataset.tone).toBe('off');
  expect(signal('audio').dataset.tone).toBe('off');
  await render({ current: false, backend: undefined, status: 'idle' });
  expect(signal('device').textContent).toBe('渲染');
  expect(signal('preview').dataset.tone).toBe('pending');
  await render({ status: 'rendering' });
  expect(signal('device').textContent).toBe('CPU');
  expect(signal('preview').textContent).toBe('静态预览');
  expect(signal('preview').dataset.tone).toBe('ok');
  await render({ current: false });
  expect(signal('preview').dataset.tone).toBe('pending');
  await render({ status: 'error' });
  expect(signal('preview').dataset.tone).toBe('error');
});

it('静帧只报告真实音频状态，播放失败时不能仅依据 ready 点亮音频灯', async () => {
  const audio = track();
  await render({ audio });
  expect(signal('audio').textContent).toBe('音频播放');
  expect(audio.playheadUs).not.toHaveBeenCalled();
  await act(async () => audio.state$.update(s => ({ ...s, playing: false, error: '播放失败' })));
  expect(signal('audio').dataset.tone).toBe('error');
  await act(async () => audio.state$.update(s => ({ ...s, status: 'loading', error: undefined })));
  expect(signal('audio').dataset.tone).toBe('pending');
});

it('连续播放按实际速率估算时钟偏移，寻址丢弃旧值，暂停和卸载均停止采样', async () => {
  vi.useFakeTimers();
  const audio = track();
  const readStreamTimeUs = vi.fn<() => number | undefined>(() => 2_950_000);
  const tick = () => act(async () => { vi.advanceTimersByTime(PLAYBACK_INTERVAL_MS); });
  await render({ backend: 'gpu', audio, readStreamTimeUs });
  expect(signal('device').textContent).toBe('GPU');
  expect(signal('preview').textContent).toBe('连续预览');
  expect(signal('audio').title).toContain('-50 ms');
  readStreamTimeUs.mockReturnValue(2_700_000);
  await tick();
  expect(signal('audio').textContent).toBe('时钟偏移');
  readStreamTimeUs.mockReturnValue(undefined);
  await act(async () => audio.timelineReset$.set(1));
  expect(signal('audio').title).toContain('等待');
  await tick();
  expect(signal('audio').title).toContain('等待');
  readStreamTimeUs.mockReturnValue(3_000_000);
  await tick();
  expect(signal('audio').dataset.tone).toBe('ok');
  await act(async () => audio.state$.update(s => ({ ...s, playing: false })));
  expect(signal('audio').dataset.tone).toBe('off');
  readStreamTimeUs.mockClear();
  await tick();
  expect(readStreamTimeUs).not.toHaveBeenCalled();
  await act(async () => audio.state$.update(s => ({ ...s, playing: true })));
  await act(async () => root.render(null));
  readStreamTimeUs.mockClear();
  await tick();
  expect(readStreamTimeUs).not.toHaveBeenCalled();
});
