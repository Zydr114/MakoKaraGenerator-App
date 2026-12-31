// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ObservableValue } from '../../src/client';
import { TargetBrowser } from '../../src/editor/appearance/AppearancePanels';
import type { AudioController } from '../../src/editor/audio/audio-controller';
import { clipTarget, lineTarget, targetKey, tokenTarget, type AppearanceTarget } from '../../src/editor/model/appearance-targets';
import { buildOrchestration } from '../../src/editor/model/orchestration';
import type { EditorState } from '../../src/editor/session/editor-session';
import { useObservable } from '../../src/editor/ui/hooks';
import { revision } from '../../src/protocol';
import { emptySong } from '../support/empty-song';
import { fakeSession, line } from '../support/appearance';

const lines = ['开始', '海边', '独白', '海风', '尾声', '再见'].map((text, i) => ({
  ...line(String(i + 1), [text]), startUs: i * 1000, endUs: (i + 1) * 1000,
}));
const target = (n: number) => lineTarget(lines[n - 1]!);
const clips = [
  { id: 'outro', containerId: 'group2', lineIds: ['6'] },
  { id: 'chorus', containerId: 'group1', lineIds: ['2', '3', '4'], name: '副歌' },
];
const model = buildOrchestration({
  ...emptySong(), projectSessionId: 's1', projectRevision: revision('0'), protocolVersion: '1',
  nodes: [], programs: [{ id: 'main', branchId: 'main', rootContainerId: 'group1', defaultContainerId: 'group1', paragraphs: null, clips }],
});
const host = document.createElement('div');
const cleanups: (() => void)[] = [];
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  document.body.appendChild(host);
});
afterEach(() => {
  cleanups.splice(0).forEach(dispose => dispose());
  host.remove();
  vi.unstubAllGlobals();
});

function mount(picture = true) {
  const root = createRoot(host);
  const { session, store, commands } = fakeSession({ lines });
  const state = session.state as unknown as EditorState;
  const timelineReset$ = new ObservableValue(0);
  const audio = {
    state$: new ObservableValue({ playing: false }), timelineReset$,
    playheadUs: () => timelineReset$.get(), seek: vi.fn(),
  } as unknown as AudioController;
  const select = (targets: AppearanceTarget[], anchor?: string) => store.projectTargets(targets, anchor);
  function Browser() {
    const view = useObservable(store.state$);
    return <TargetBrowser audio={picture ? audio : null} lyricsOnly={picture} inactive={false}
      state={state} view={view} orchestration={{ status: 'ready', branchId: 'main', model }} onTargets={select} />;
  }
  cleanups.push(() => { act(() => root.unmount()); store.dispose(); });
  act(() => root.render(<Browser />));
  return {
    targets: () => store.state.targets,
    select: (target: AppearanceTarget) => act(() => select([target])),
    move: (time: number) => act(() => timelineReset$.set(time)),
    audio, commands,
  };
}

const row = (id: string) => host.querySelector<HTMLElement>(`[data-target-key="${id}"]`)!;
const lyric = (n: number) => row(targetKey(target(n)));
const chorus = () => row('clip:chorus');
const visible = () => [...host.querySelectorAll('.line-row .n')].map(n => Number(n.textContent));
const toggle = () => act(() => chorus().querySelector('button')!.click());
const click = (el: HTMLElement, opts: MouseEventInit = {}) => act(() => {
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, ...opts }));
});
const press = (el: HTMLElement, key: string, shiftKey = false) => act(() => {
  el.dispatchEvent(new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true }));
});
const search = (query: string) => act(() => {
  const input = host.querySelector<HTMLInputElement>('.tsearch input')!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, query);
  input.dispatchEvent(new Event('input', { bubbles: true }));
});

it('行序、段名编号、范围和时间轴容器色号独立于片段的存储顺序', () => {
  const page = mount();
  expect(visible()).toEqual([1, 2, 3, 4, 5, 6]);
  expect(lyric(1).getAttribute('aria-level')).toBe('2');
  expect(lyric(3).getAttribute('aria-level')).toBe('3');
  expect(chorus().parentElement?.dataset.band).toBe('1');
  expect(row('clip:outro').parentElement?.dataset.band).toBe('0');
  expect(row('clip:outro').textContent).toContain('片段 2');
  expect(chorus().textContent).toContain('第 2～4 句');
  expect(chorus().querySelector('button')!.getAttribute('aria-label')).toContain('副歌');
  click(chorus());
  expect(page.targets()).toEqual([clipTarget('main', 'chorus')]);
  click(lyric(3));
  expect(page.targets()).toEqual([target(3)]);
  expect(page.audio.seek).not.toHaveBeenCalled();
  expect(page.commands).toHaveLength(0);
});

it('折叠不改变选择，播放经过只标记段头，明确选择句或字才展开', () => {
  const page = mount();
  click(lyric(3));
  lyric(3).focus();
  toggle();
  expect(document.activeElement).toBe(chorus());
  expect(visible()).toEqual([1, 5, 6]);
  expect(chorus().textContent).toContain('已选第 3 句');
  expect(page.targets()).toEqual([target(3)]);
  page.move(3200);
  expect(chorus().getAttribute('aria-current')).toBe('time');
  expect(chorus().getAttribute('aria-selected')).toBe('false');
  expect(lyric(4)).toBeNull();
  page.select(target(3));
  expect(lyric(3).getAttribute('aria-selected')).toBe('true');
  expect(lyric(4).getAttribute('aria-current')).toBe('time');
  toggle();
  page.select(tokenTarget(lines[1]!, '2-t0'));
  expect(lyric(2).getAttribute('aria-expanded')).toBe('true');
  expect(host.querySelector('.tok.sel')?.textContent).toBe('海边');
});

it('搜索临时展段，区分命中数与完整范围，清空后恢复。Shift 和加选均排除不可见行', () => {
  const page = mount();
  toggle();
  search('海');
  expect(visible()).toEqual([2, 4]);
  expect(chorus().textContent).toContain('命中 2/3 句');
  expect(chorus().textContent).toContain('第 2～4 句');
  click(lyric(2));
  click(lyric(4), { shiftKey: true });
  expect(page.targets()).toEqual([target(2), target(4)]);
  search('');
  expect(visible()).toEqual([1, 5, 6]);
  click(lyric(1), { ctrlKey: true });
  expect(page.targets()).toEqual([target(1)]);
  click(lyric(5), { shiftKey: true });
  expect(page.targets()).toEqual([target(1), target(5)]);
  search('尾声');
  page.select(clipTarget('main', 'chorus'));
  expect(chorus().getAttribute('aria-selected')).toBe('true');
});

it('段头可以用键盘选择与开合，Shift 方向键连选只经过可见歌词', () => {
  const page = mount();
  expect(chorus().tabIndex).toBe(0);
  expect(lyric(1).tabIndex).toBe(0);
  press(chorus(), 'Enter');
  expect(page.targets()).toEqual([clipTarget('main', 'chorus')]);
  press(chorus(), 'ArrowLeft');
  press(lyric(1), 'Enter');
  press(lyric(1), 'ArrowDown', true);
  expect(document.activeElement).toBe(lyric(5));
  expect(page.targets()).toEqual([target(1), target(5)]);
  press(chorus(), 'ArrowRight');
  expect(lyric(3)).toBeTruthy();
  expect(page.targets()).toEqual([target(1), target(5)]);
});

it('独立外观页保留原有平铺歌词和编排对象浏览区', () => {
  mount(false);
  expect(host.querySelector('.target-objects')).toBeTruthy();
  expect(host.querySelector('.picture-clip-group')).toBeNull();
  expect(lyric(3).tabIndex).toBe(-1);
  expect(lyric(3).getAttribute('aria-level')).toBe('2');
});
