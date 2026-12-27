import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { ObservableValue } from '../../src/client';
import type { AudioController, AudioState } from '../../src/editor/audio/audio-controller';
import { Transport } from '../../src/editor/audio/Transport';

// The unit suite runs without a DOM. Render React Aria's real accessible
// controls using the current observable snapshot on each server render.
vi.mock('../../src/editor/ui/hooks', () => ({ useObservable: <T,>(source: ObservableValue<T>) => source.get() }));

it('renders the current play, speed and pitch selection', () => {
  const state$ = new ObservableValue<AudioState>({ status: 'ready', durationUs: 12_000_000, playing: false, preservePitch: true, rate: 1 });
  const audio = { state$ } as AudioController;
  const render = () => renderToStaticMarkup(<Transport audio={audio} loopLine={false} onLoopLine={() => {}} loopAvailable />);
  expect(render()).toMatch(/aria-pressed="true"[^>]*>保调</);
  state$.update(s => ({ ...s, playing: true, preservePitch: false, rate: 0.5 }));
  const html = render();
  expect(html).toMatch(/aria-pressed="false"[^>]*>保调</);
  expect(html).toContain('aria-label="暂停"');
  expect(html).toContain('0.5×');
  expect(html).toContain('transport-time-slot');
  expect(html).toContain('transport-time-sizer');
});

it('reserves non-clipping time slot width for 10-minute and 1-hour audio durations', () => {
  const renderDuration = (durationUs: number) => {
    const state$ = new ObservableValue<AudioState>({ status: 'ready', durationUs, playing: false, preservePitch: true, rate: 1 });
    const audio = { state$ } as AudioController;
    return renderToStaticMarkup(<Transport audio={audio} loopLine={false} onLoopLine={() => {}} loopAvailable />);
  };

  expect(renderDuration(600_000_000)).toMatch(/class="transport-time-sizer"[^>]*>88:88\.888</);
  expect(renderDuration(3_600_000_000)).toMatch(/class="transport-time-sizer"[^>]*>8:88:88\.888</);
});

it('歌词编辑和打轴用实际播放与调速、跳转键，快编和其他页面不套用打轴键位', () => {
  const state$ = new ObservableValue<AudioState>({ status: 'ready', durationUs: 5000000, playing: false, preservePitch: true, rate: 1 });
  const audio = { state$ } as AudioController;
  const common = { audio, loopLine: false, onLoopLine: () => {}, loopAvailable: true };
  const keymapOverrides = {
    togglePlay: ['KeyP'], speedDown: ['KeyD'], speedUp: ['f'], seekBack: ['c'], seekForward: ['v'],
  };
  const render = (mode: 'timing' | 'edit' | 'quickEdit') =>
    renderToStaticMarkup(<Transport {...common} keymapOverrides={keymapOverrides} lyricsMode={mode} />);
  for (const mode of ['timing', 'edit'] as const) {
    expect(render(mode)).toContain('P 播放／暂停 · D/F 调速 · C/V 快退／快进');
    expect(render(mode)).toContain('D 减速、F 加速');
  }
  expect(render('quickEdit')).not.toContain('D 减速');
  expect(render('quickEdit')).toContain('全文快编');
  const appearance = renderToStaticMarkup(<Transport {...common} help="空格 播放／暂停 · ↑↓ 选行" />);
  expect(appearance).toContain('空格 播放／暂停 · ↑↓ 选行');
  expect(appearance).not.toContain('Q 减速');
  expect(appearance).not.toContain('调速');
});
