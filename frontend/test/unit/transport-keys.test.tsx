// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ObservableValue } from '../../src/client';
import type { AudioController, AudioState } from '../../src/editor/audio/audio-controller';
import { Transport } from '../../src/editor/audio/Transport';
import type { EditorLine } from '../../src/editor/model/lyrics';
import { SkinContext } from '../../src/editor/theme/SkinProvider';
import type { SkinLayout } from '../../src/editor/theme/layout';

let root: Root;
let container: HTMLDivElement;
const key = (label: string) => container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
const press = async (label: string) => act(async () => key(label).click());
const line = (startUs: number, endUs: number): EditorLine => ({
  branchId: 'main', id: String(startUs), text: '测试', tokens: [], ruby: [], startUs, endUs,
});
const lines = [
  line(5_000_000, 6_000_000), line(1_000_000, 2_000_000), line(3_000_000, 4_000_000),
  { ...line(1_000_000, 1_500_000), id: '同起点' },
  { ...line(2_500_000, 2_800_000), status: 'invalid' as const },
  line(4_200_000, 4_100_000), line(10_000_000, 11_000_000),
];

function player(state: Partial<AudioState> = {}) {
  const timelineReset$ = new ObservableValue(0);
  const state$ = new ObservableValue<AudioState>({
    status: 'ready', durationUs: 9_000_000, rate: 1, preservePitch: true, playing: false, ...state,
  });
  let us = 0;
  const audio = {
    state$, timelineReset$, playheadUs: () => us,
    seek: vi.fn((time: number) => { us = time; timelineReset$.set(timelineReset$.get() + 1); }),
    pause: vi.fn(), toggle: vi.fn(), setPreservePitch: vi.fn(), stepRate: vi.fn(),
  };
  const render = async (layout: SkinLayout = { transport: 'expanded' }, source: readonly EditorLine[] = lines) =>
    act(async () => root.render(
      <SkinContext value={{ id: 'md3', layout }}>
        <Transport audio={audio as unknown as AudioController} lines={source} loopLine={!!state.loop} loopAvailable onLoopLine={() => {}} />
      </SkinContext>,
    ));
  return { audio, render };
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it('按布局启用四键，按时间跳过无效、同起点和超出音频的句子，停止回到开头', async () => {
  const { audio, render } = player();
  await render({});
  expect(key('停止')).toBeNull();
  await render();
  expect([...container.querySelectorAll('.transport-key')].map(k => k.getAttribute('aria-label')))
    .toEqual(['上一句', '停止', '播放', '下一句']);
  expect(key('上一句').disabled).toBe(true);
  await press('下一句');
  await press('下一句');
  await press('下一句');
  expect(audio.seek.mock.calls).toEqual([[1_000_000], [3_000_000], [5_000_000]]);
  expect(key('下一句').disabled).toBe(true);
  await act(async () => audio.seek(5_200_000));
  await press('上一句');
  expect(audio.playheadUs()).toBe(3_000_000);
  await act(async () => audio.seek(2_700_000));
  await press('上一句');
  expect(audio.playheadUs()).toBe(1_000_000);
  expect(audio.pause).not.toHaveBeenCalled();
  await press('播放');
  expect(audio.toggle).toHaveBeenCalledOnce();
  await press('停止');
  expect(audio.pause).toHaveBeenCalledOnce();
  expect(audio.playheadUs()).toBe(0);
  expect(container.querySelector('.transport-time-cur')?.textContent).toBe('0:00.000');
});

it('遵循循环边界和来源切换，音频未就绪时停用四键', async () => {
  const { audio, render } = player({ loop: { startUs: 3_000_000, endUs: 6_000_000 } });
  await render();
  await press('停止');
  expect(audio.playheadUs()).toBe(3_000_000);
  expect(key('上一句').disabled).toBe(true);
  await press('下一句');
  expect(audio.playheadUs()).toBe(5_000_000);
  expect(key('下一句').disabled).toBe(true);
  await render({ transport: 'expanded' }, []);
  expect(key('上一句').disabled).toBe(true);
  expect(key('下一句').disabled).toBe(true);
  await act(async () => audio.state$.update(s => ({ ...s, status: 'loading' })));
  await render();
  expect(container.querySelectorAll('.transport-key:disabled')).toHaveLength(4);
});

it('窄栏播放设置仍可微调速度和切换保调，沿用同一个播放控制器', async () => {
  const { audio, render } = player();
  await render();
  await press('播放设置');
  const panel = document.querySelector('.transport-settings-panel')!;
  expect(panel.textContent).toContain('循环本行');
  await act(async () => panel.querySelector<HTMLButtonElement>('[aria-label="减速"]')!.click());
  expect(audio.stepRate).toHaveBeenCalledExactlyOnceWith(-0.1);
  await act(async () => panel.querySelector<HTMLButtonElement>('.transport-pitch-button')!.click());
  expect(audio.setPreservePitch).toHaveBeenCalledExactlyOnceWith(false);
});
