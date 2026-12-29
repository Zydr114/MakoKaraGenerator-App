// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AboutDialog } from '../../src/editor/shell/AboutDialog';
import { SkinContext } from '../../src/editor/theme/SkinProvider';
import { skinLayout, type SkinId } from '../../src/editor/theme/skin';

vi.mock('../../src/editor/connection', async () => {
  const { ObservableValue } = await import('../../src/client/observable');
  return {
    client: { state$: new ObservableValue({ state: 'ready', productVersion: '1.2.3' }) },
    renderDevice: { state$: new ObservableValue({ preference: 'default' }), choice: () => ({}) },
  };
});

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function render(id: SkinId, open = true) {
  act(() => root.render(
    <SkinContext value={{ id, layout: skinLayout(id) }}>
      <AboutDialog open={open} onClose={vi.fn()} />
    </SkinContext>,
  ));
}
const find = (selector: string) => document.querySelector<HTMLElement>(selector);
const click = (selector: string) => act(() => find(selector)!.click());
const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));
const logo = '.pop-live-logo';
const primary = '.live-show .btn.filled';

function play(selector: string, gap = 100) {
  for (let i = 0; i < 4; i++) {
    if (i) wait(gap);
    click(selector);
  }
  wait(250);
}

it('仅 POP 启用，超时、关闭和切换风格均清空打点与演出', () => {
  render('md3');
  expect(find(logo)).toBeNull();
  expect(find('.wordmark')).toBeTruthy();
  render('pop');
  click(logo);
  wait(3000);
  expect(find(logo)?.textContent).toBe('');
  play(logo);
  expect(find('.live-track')).toBeTruthy();
  render('fluent');
  expect(find('.pop-live')).toBeNull();
  render('pop');
  click(logo);
  render('pop', false);
  render('pop');
  wait(4000);
  expect(find(logo)?.textContent).toBe('');
  expect(find('.live-rating')).toBeNull();
});

it('用相同的打点回放文字与时间轴，谢幕恢复关于窗口', () => {
  render('pop');
  play(logo, 500);
  const delays = (sel: string) => [...document.querySelectorAll<HTMLElement>(sel)].map(el => el.style.animationDelay);
  expect(delays('.live-kana b')).toEqual(['420ms', '920ms', '1420ms', '1920ms']);
  expect(delays('.live-track i')).toEqual(delays('.live-kana b'));
  expect(find(primary)).toBeNull();
  wait(2600);
  expect(find('.live-rating')?.textContent).toBe('HUMAN METRONOME');
  click('.live-show .btn.tonal');
  expect(find('.ver')?.textContent).toBe('版本 1.2.3');
  expect(find(logo)?.textContent).toBe('');
});

it('安可重新打轴，在第 3 和 10 次出现隐藏便条与新名单', () => {
  render('pop');
  play(logo, 1200);
  wait(4800);
  expect(find('.live-bill')?.textContent).toContain('歌手已经换了三次气，第二个字还没到。');
  for (let round = 1; round <= 10; round++) {
    click(primary);
    play(primary);
    wait(1500);
    expect(find('.live-rating')?.textContent).toBe('OVERDRIVE!');
    expect(!!find('.live-bill aside')).toBe(round === 3 || round === 10);
    expect(find('.live-credits')?.textContent?.includes('Still')).toBe(round === 10);
  }
});
