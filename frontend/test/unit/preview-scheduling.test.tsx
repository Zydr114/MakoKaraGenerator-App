// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ObservableValue } from '../../src/client';
import type { AudioController, AudioState } from '../../src/editor/audio/audio-controller';
import { renderDevice } from '../../src/editor/connection';
import { PreviewPanel } from '../../src/editor/preview/PreviewPanel';
import { PLAYBACK_INTERVAL_MS } from '../../src/editor/preview/preview-controller';
import type { EditorSession, EditorState } from '../../src/editor/session/editor-session';
import { revision } from '../../src/protocol';

const still = vi.fn();
const continuous = vi.fn();
vi.mock('../../src/editor/preview/gpu-preview-controller', () => ({
  GpuPreviewController: class {
    state$ = new ObservableValue({ status: 'idle' });
    setEnabled() {}
    setSize() {}
    show = continuous;
    dispose() {}
  },
}));
vi.mock('../../src/editor/preview/preview-controller', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../src/editor/preview/preview-controller')>(),
  PreviewController: class {
    state$ = new ObservableValue({ status: 'idle' });
    setRenderBackend() {}
    show = still;
    dispose() {}
  },
}));

let root: Root;
function fixture() {
  const state$ = new ObservableValue({ summary: { projectRevision: revision('1') } } as EditorState);
  const session = {
    state$, projectSessionId: 'project', supports: () => true,
    get latestRevision() { return state$.get().summary.projectRevision; },
  } as unknown as EditorSession;
  const audioState = new ObservableValue<AudioState>({ status: 'loading', durationUs: 0, playing: false, rate: 1, preservePitch: true });
  const playheadUs = vi.fn(() => 0);
  const audio = {
    state$: audioState, timelineReset$: new ObservableValue(0), playheadUs,
    get state() { return audioState.get(); },
    get playing() { return audioState.get().playing; },
    get audibleRate() { return audioState.get().playing ? 1 : 0; },
  } as unknown as AudioController;
  const render = (replace = false) => act(async () => root.render(<PreviewPanel session={session} audio={audio}
    replacement={replace ? { title: '布局', placeholder: '准备', imageUrl: undefined, hint: '布局参考' } : undefined} />));
  const seek = (timeUs: number) => act(async () => {
    playheadUs.mockReturnValue(timeUs);
    audio.timelineReset$.update(x => x + 1);
  });
  const edit = (rev: string) => act(async () => state$.update(s => ({ ...s, summary: { ...s.summary, projectRevision: revision(rev) } })));
  const ready = (durationUs = 8_000_000) => act(async () => audioState.update(s => ({ ...s, status: 'ready', durationUs })));
  return { render, seek, edit, ready, playheadUs, audioState, state$, session, audio };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  root = createRoot(document.createElement('div'));
  still.mockClear();
  continuous.mockClear();
});
afterEach(async () => {
  await act(async () => root.unmount());
  renderDevice.state$.set({ preference: 'default', checking: false });
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it.each(['browser', 'desktop'])('%s 在无音频工程按合成帧起点取帧，退出批注恢复默认时刻', async mode => {
  if (mode === 'desktop') {
    vi.stubGlobal('makoDesktopPreview', {});
    renderDevice.setPreference('gpu');
  }
  const { session } = fixture();
  for (const timeUs of [33366, 66733, undefined]) {
    await act(async () => root.render(<PreviewPanel session={session} audio={null} pausedFrameUs={timeUs} />));
    if (mode === 'desktop') expect(continuous).toHaveBeenLastCalledWith('1',
      expect.objectContaining({ mode: 'paused', mediaTimeUs: timeUs ?? 0 }));
    else expect(still).toHaveBeenLastCalledWith(timeUs ?? 0, '1');
  }
});

it('播放时的音频主时钟始终优先于暂停帧', async () => {
  const f = fixture();
  await f.ready();
  await act(async () => root.render(<PreviewPanel session={f.session} audio={f.audio} pausedFrameUs={33366} />));
  f.playheadUs.mockReturnValue(123456);
  await act(async () => f.audioState.update(s => ({ ...s, playing: true })));
  expect(still).toHaveBeenLastCalledWith(123456, '1');
});

it('静态成片立即请求首帧、定位和新修订，替换面板期间不请求且恢复时只读最新位置', async () => {
  const f = fixture();
  await f.render();
  expect(still.mock.calls).toEqual([[0, '1']]);
  await f.ready();
  await f.seek(123_456);
  await f.edit('2');
  await act(async () => f.state$.update(s => ({ ...s, pendingCommands: 1 })));
  expect(still.mock.calls).toEqual([[0, '1'], [123_456, '1'], [123_456, '2']]);
  await f.render(true);
  await f.seek(7_999_999);
  await f.edit('3');
  await act(async () => { vi.advanceTimersByTime(1000); });
  expect(still).toHaveBeenCalledTimes(3);
  await f.render();
  expect(still.mock.calls.at(-1)).toEqual([7_999_000, '3']);
  await act(async () => root.render(null));
  await f.seek(0);
  await f.edit('4');
  expect(still).toHaveBeenCalledTimes(4);
});

it('同位置显式定位仍通知静帧控制器，由它确认是否需要重试换源', async () => {
  const f = fixture();
  await f.ready();
  await f.render();
  await f.seek(0);
  expect(still.mock.calls).toEqual([[0, '1'], [0, '1']]);
});

it('播放按 2 Hz 取静帧，显式跳转和暂停立即更新', async () => {
  const f = fixture();
  await f.ready();
  await f.render();
  await act(async () => f.audioState.update(s => ({ ...s, playing: true })));
  f.playheadUs.mockReturnValue(300_000);
  await act(async () => { vi.advanceTimersByTime(PLAYBACK_INTERVAL_MS - 1); });
  expect(still).toHaveBeenCalledTimes(1);
  await act(async () => { vi.advanceTimersByTime(1); });
  await f.seek(1_000_000);
  f.playheadUs.mockReturnValue(1_001_000);
  await act(async () => f.audioState.update(s => ({ ...s, playing: false })));
  expect(still.mock.calls).toEqual([[0, '1'], [300_000, '1', 'playback'], [1_000_000, '1'], [1_001_000, '1']]);
});

it('两小时后暂停恰好落在上次播放采样，仍按显式定位优先处理', async () => {
  const f = fixture();
  await f.ready(10_000_000_000);
  await f.render();
  await act(async () => f.audioState.update(s => ({ ...s, playing: true })));
  f.playheadUs.mockReturnValue(7_200_000_001);
  await act(async () => { vi.advanceTimersByTime(PLAYBACK_INTERVAL_MS); });
  await act(async () => f.audioState.update(s => ({ ...s, playing: false })));
  expect(still.mock.calls.slice(-2)).toEqual([[7_200_000_001, '1', 'playback'], [7_200_000_001, '1']]);
});

it('等待桌面默认设备时不抢建静帧，设备确认后先开流，不等待音频解码', async () => {
  vi.stubGlobal('makoDesktopPreview', {});
  const f = fixture();
  await f.render();
  await act(async () => { vi.advanceTimersByTime(500); });
  expect(still).not.toHaveBeenCalled();
  await act(async () => renderDevice.setPreference('gpu'));
  expect(continuous).toHaveBeenCalledExactlyOnceWith('1', expect.objectContaining({ mode: 'paused', mediaTimeUs: 0 }));
  await f.ready(10_000_000_000);
  expect(continuous).toHaveBeenCalledTimes(1);
  await f.seek(7_200_250_001);
  expect(continuous).toHaveBeenCalledTimes(2);
  expect(continuous).toHaveBeenLastCalledWith('1', expect.objectContaining({ mediaTimeUs: 7_200_250_001, timelineResetId: 'project:1' }));
});

it('设备检测中即使音频已准备好也不抢建 PNG，检测失败后恢复后端默认静帧', async () => {
  vi.stubGlobal('makoDesktopPreview', {});
  const f = fixture();
  await f.ready();
  await f.render();
  await act(async () => { vi.advanceTimersByTime(500); });
  expect(still).not.toHaveBeenCalled();
  await act(async () => renderDevice.state$.set({ preference: 'default', checking: false, checkError: '不可用' }));
  expect(still.mock.calls).toEqual([[0, '1']]);
});
