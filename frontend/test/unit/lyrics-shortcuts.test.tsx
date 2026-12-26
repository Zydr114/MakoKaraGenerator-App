// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TapFeedback } from '../../src/editor/audio/tap-feedback';
import { LyricsToolbar } from '../../src/editor/lyrics/LyricsToolbar';
import { TimingCalibration } from '../../src/editor/lyrics/TimingCalibration';
import { DEFAULT_TIMING_PREFERENCES } from '../../src/editor/phonetics/timing-preferences';
import type { EditorSession, EditorState } from '../../src/editor/session/editor-session';
import { AppSettings } from '../../src/editor/shell/AppSettings';

vi.mock('../../src/editor/lyrics/PhoneticsPopover', () => ({ PhoneticsPopover: () => null }));
vi.mock('../../src/editor/lyrics/PerformersPopover', () => ({ PerformersPopover: () => null }));

const prefs = {
  ...DEFAULT_TIMING_PREFERENCES,
  keymapOverrides: {
    togglePlay: ['p'], openRubyPopover: ['F4'], strikeBeat: ['KeyD', 'f'], closeBeat: ['s'],
    clearLineTiming: ['shift+KeyA'], undoBeat: ['v'],
  },
};
let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  container.remove();
  vi.unstubAllGlobals();
});

async function click(label: string) {
  const button = [...document.querySelectorAll('button')].find(item =>
    (item.getAttribute('aria-label') ?? item.textContent?.trim()) === label);
  expect(button, label).toBeDefined();
  await act(async () => { button!.click(); });
}

async function toolbar(mode: 'timing' | 'edit', update = vi.fn()) {
  const noop = () => {};
  const session = { supportsCommand: () => true } as unknown as EditorSession;
  const state = { lines: [] } as unknown as EditorState;
  await act(async () => {
    root.render(
      <LyricsToolbar session={session} state={state} mode={mode} onModeChange={noop} selectedLine={undefined}
        dictStatus={{ installed: false, backend: 'none' }} furiganaBusy={false} languages={{}} onLanguage={noop}
        onPrepare={noop} onSplit={noop} prefs={prefs} feedback={new TapFeedback()} onUpdatePrefs={update}
        onAutoFurigana={noop} unannotatedSpots={[{ lineId: '1', lineIndex: 0, surface: '星', reason: 'oov' }]}
        onJumpNextUnannotated={noop} onDismissUnannotated={noop} onOpenDictManager={noop}
        onResplitLine={noop} onResplitBranch={noop} onFillMissingTimes={noop}
        onClearLineTokenTimesOnly={noop} onClearLineTiming={noop} onClearBranchTiming={noop}
        appearance={null} orchestration={null} onOpenPage={noop} performerScopes={[]}
        performerEntry={null} closePerformerEntry={noop} onUndo={noop} />
    );
  });
}

it('打轴设置和未注音提示与实际按键一致', async () => {
  await toolbar('timing');
  expect(document.querySelector('.lt-unannotated-go')?.getAttribute('title')).toContain('按 F4');
  await click('打轴设置');
  expect(document.body.textContent).toContain('长按 D/F');
  expect(document.body.textContent).toContain('注音框（F4）');
});

it.each(['timing', 'edit'] as const)('仅在打轴态显示整行清除快捷键（%s）', async mode => {
  await toolbar(mode);
  await click('时间工具');
  expect(document.body.textContent).toContain('清除本行全部时间');
  expect(document.body.textContent?.includes('Shift+A')).toBe(mode === 'timing');
});

it('应用设置区分打轴撤回与编辑清除，其他页面仍使用固定播放键', async () => {
  vi.stubGlobal('localStorage', { getItem: () => JSON.stringify({ ...prefs, holdToClose: false }) });
  await act(async () => { root.render(<AppSettings open initialTab="shortcuts" onClose={vi.fn()} onAbout={vi.fn()} />); });
  const rows = [...document.querySelectorAll('.shortcuts tr')].map(row => row.textContent);
  expect(rows).toContain('P播放／暂停歌词');
  expect(rows).toContain('空格播放／暂停编排、外观');
  expect(rows).toContain('V撤回一拍歌词打轴');
  expect(rows).toContain('D/F按一下打一拍歌词打轴 · 已关闭长按收尾');
  expect(rows).toContain('Backspace/Delete清除选中时间歌词编辑');
  expect(rows).toContain('F4编辑注音歌词打轴、编辑');
  expect(rows).toContain('ShiftA清除本行全部时间歌词打轴');
});

it('校准界面仅接收当前两个打拍键，忽略长按重复与输入法组合态，退出后释放监听', async () => {
  vi.stubGlobal('AudioContext', class {
    currentTime = 0;
    resume = async () => {};
    close = async () => {};
    createOscillator = () => ({ frequency: {}, connect: (node: unknown) => node, start: vi.fn(), stop: vi.fn() });
    createGain = () => ({ gain: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() }, connect: vi.fn() });
  });
  await act(async () => { root.render(<TimingCalibration prefs={prefs} close={vi.fn()} save={vi.fn()} />); });
  expect(document.body.textContent).toContain('跟着节拍按 D 或 F');
  await click('开始校准');
  function press(key: string, init: KeyboardEventInit = {}) {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
    act(() => { window.dispatchEvent(event); });
    return event.defaultPrevented;
  }
  expect(press('j')).toBe(false);
  expect(press('f', { isComposing: true })).toBe(false);
  expect(press('f', { repeat: true })).toBe(false);
  expect(press('d', { code: 'KeyD' })).toBe(true);
  expect(document.querySelector('.tc-kbd.is-hit')?.textContent).toBe('D');
  expect(press('f')).toBe(true);
  expect(document.querySelector('.tc-kbd.is-hit')?.textContent).toBe('F');
  await click('取消校准');
  expect(press('f')).toBe(false);
});
