// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { FullTextQuickEdit } from '../../src/editor/lyrics/FullTextQuickEdit';
import { singingDefaults } from '../../src/editor/phonetics/mora-splitter';
import { TextField } from '../../src/editor/ui/fields';
import { TapFeedback } from '../../src/editor/audio/tap-feedback';
import { LyricsToolbar } from '../../src/editor/lyrics/LyricsToolbar';
import { TimingCalibration } from '../../src/editor/lyrics/TimingCalibration';
import { TimingKeySettings } from '../../src/editor/lyrics/TimingKeySettings';
import { resolveTimingKeyAction, timingKeyLabels } from '../../src/editor/lyrics/timing-keymap';
import { DEFAULT_TIMING_PREFERENCES, loadTimingPreferences, updateTimingPreferences } from '../../src/editor/phonetics/timing-preferences';
import type { EditorSession, EditorState } from '../../src/editor/session/editor-session';
import { AppSettings } from '../../src/editor/shell/AppSettings';
import { usePicturePreference } from '../../src/editor/shell/usePicturePreference';
import { installTheme } from '../../src/editor/theme/theme-store';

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
  const state = { lines: [], summary: { isReadOnly: false } } as unknown as EditorState;
  await act(async () => {
    root.render(
      <LyricsToolbar session={session} state={state} mode={mode} onModeChange={noop} onModePointerPress={noop} selectedLine={undefined}
        dictStatus={{ installed: false, backend: 'none' }} furiganaBusy={false} languages={{}} onLanguage={noop}
        onApplyPhonetics={noop} prefs={prefs} feedback={new TapFeedback()} onUpdatePrefs={update}
        unannotatedSpots={[{ lineId: '1', lineIndex: 0, surface: '星', reason: 'oov' }]}
        onJumpNextUnannotated={noop} onDismissUnannotated={noop} onOpenDictManager={noop}
        onResplitLine={noop} onResplitBranch={noop} onFillMissingTimes={noop}
        onClearLineTokenTimesOnly={noop} onClearLineTiming={noop} onClearBranchTiming={noop}
        appearance={null} orchestration={null} onOpenPage={noop} performerScopes={[]}
        performerEntry={null} closePerformerEntry={noop} />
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
  await act(async () => { root.render(<AppSettings open initialTab="shortcuts" pictureEnabled onPictureChange={vi.fn()} onClose={vi.fn()} onAbout={vi.fn()} />); });
  const rows = [...document.querySelectorAll('.shortcuts tr')].map(row => row.textContent);
  expect(rows).toContain('P播放／暂停歌词');
  expect(rows).toContain('空格播放／暂停画面、编排、外观');
  expect(rows).toContain('V撤回一拍歌词打轴');
  expect(rows).toContain('D/F按一下打一拍歌词打轴 · 已关闭长按收尾');
  expect(rows).toContain('Backspace/Delete清除选中时间歌词编辑');
  expect(rows).toContain('F4编辑注音歌词打轴、编辑');
  expect(rows).toContain('ShiftA清除本行全部时间歌词打轴');
});

function Settings({ shortcuts = false }: { shortcuts?: boolean }) {
  const picture = usePicturePreference();
  return <AppSettings open initialTab={shortcuts ? 'shortcuts' : 'appearance'} pictureEnabled={picture.enabled}
    onPictureChange={picture.change} onClose={vi.fn()} onAbout={vi.fn()} />;
}

it('画面页默认关闭，切换后重开应用沿用本机选择，关闭后收起快捷键说明', async () => {
  installTheme();
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value) });
  const toggle = () => document.querySelector<HTMLInputElement>('.app-settings input[role=switch]')!;
  await act(async () => root.render(<Settings />));
  expect(toggle().checked).toBe(false);
  expect(toggle().closest('label')?.textContent).toContain('启用实验性画面页面');
  await act(async () => toggle().click());
  await act(async () => root.render(<Settings key="reopen" />));
  expect(toggle().checked).toBe(true);
  await act(async () => toggle().click());
  await act(async () => root.render(<Settings key="off" shortcuts />));
  expect(document.querySelector('.shortcuts')?.textContent).not.toContain('画面');
});

it('存储不可用时仍可在本次会话启用画面页', async () => {
  installTheme();
  const fail = () => { throw new Error('存储不可用'); };
  vi.stubGlobal('localStorage', { getItem: fail, setItem: fail });
  await act(async () => root.render(<Settings />));
  const toggle = document.querySelector<HTMLInputElement>('.app-settings input[role=switch]')!;
  expect(toggle.checked).toBe(false);
  await act(async () => toggle.click());
  expect(toggle.checked).toBe(true);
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

async function openKeys(name: string) {
  const label = [...document.querySelectorAll('.timing-key-fields .lbl')].find(item => item.textContent === name);
  expect(label, name).toBeDefined();
  const trigger = label!.closest('.tf')!.querySelector('button')!;
  await act(async () => { trigger.click(); });
}

function keyOption(name: string) {
  const item = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(option =>
    option.textContent === name || option.textContent?.startsWith(name + '已用于'));
  expect(item, name).toBeDefined();
  return item!;
}

async function chooseKey(name: string, key: string) {
  await openKeys(name);
  await act(async () => { keyOption(key).click(); });
}

it('可在打轴设置交换两个打拍键，冲突时阻止应用，确认时保留其他自定义按键', async () => {
  const save = vi.fn();
  await toolbar('timing', save);
  await click('打轴设置');
  await click('自定义打轴快捷键…');
  await chooseKey('打拍键 1', 'F');
  expect(document.querySelector('[role="alert"]')?.textContent).toContain('F 已用于');
  await click('应用');
  expect(save).not.toHaveBeenCalled();
  await chooseKey('打拍键 2', 'D');
  expect(document.querySelector('[role="alert"]')).toBeNull();
  await chooseKey('播放／暂停', '空格');
  await chooseKey('备用撤回键', 'Backspace');
  await click('应用');
  expect(save).toHaveBeenCalledExactlyOnceWith({ keymapOverrides: {
    strikeBeat: ['f', 'd'], closeBeat: ['s'], openRubyPopover: ['F4'], clearLineTiming: ['shift+KeyA'],
    undoBeat: ['v', 'backspace'],
  } });
});

it('保留键不能占用，关闭不写设置，恢复默认只重置面板内动作', async () => {
  const save = vi.fn();
  await toolbar('timing', save);
  await click('打轴设置');
  await click('自定义打轴快捷键…');
  await openKeys('播放／暂停');
  expect(keyOption('Q').getAttribute('aria-disabled')).toBe('true');
  expect(keyOption('Q').textContent).toContain('已用于减速');
  expect(keyOption('J').getAttribute('aria-disabled')).toBe('true');
  expect(keyOption('X').getAttribute('aria-disabled')).toBe('true');
  expect(document.querySelector('[role=listbox]')?.textContent).not.toContain('Backspace');
  await act(async () => { keyOption('H').click(); });
  await click('取消');
  expect(save).not.toHaveBeenCalled();
  await click('打轴设置');
  await click('自定义打轴快捷键…');
  await click('恢复默认');
  expect(save).not.toHaveBeenCalled();
  await click('应用');
  expect(save).toHaveBeenCalledExactlyOnceWith({ keymapOverrides: { openRubyPopover: ['F4'], clearLineTiming: ['shift+KeyA'] } });
});

it('按实际调速键保留占用，保存后沿用现有本机偏好和额外绑定，默认备用撤回键仍可用', async () => {
  const overrides = { speedDown: ['KeyA'], strikeBeat: ['KeyD', 'f', 'h'] };
  let stored = JSON.stringify({ keymapOverrides: overrides, tagOffsetMs: 70 });
  const setItem = vi.fn((_key: string, value: string) => { stored = value; });
  vi.stubGlobal('localStorage', { getItem: () => stored, setItem });
  await act(async () => {
    root.render(<TimingKeySettings overrides={overrides} onClose={vi.fn()}
      onApply={keymapOverrides => { updateTimingPreferences({ keymapOverrides }); }} />);
  });
  await openKeys('收尾／编辑停顿');
  expect(keyOption('A').getAttribute('aria-disabled')).toBe('true');
  expect(keyOption('H').getAttribute('aria-disabled')).toBe('true');
  await act(async () => { keyOption('Q').click(); });
  await chooseKey('撤回一拍', 'V');
  await chooseKey('打拍键 2', 'B');
  expect(setItem).not.toHaveBeenCalled();
  await click('应用');
  expect(setItem).toHaveBeenCalledOnce();
  const loaded = loadTimingPreferences();
  expect(loaded.tagOffsetMs).toBe(70);
  expect(loaded.keymapOverrides).toEqual({
    speedDown: ['KeyA'], strikeBeat: ['KeyD', 'b', 'h'], closeBeat: ['q'], undoBeat: ['v', 'g'],
  });
  expect(timingKeyLabels('undoBeat', loaded.keymapOverrides)).toEqual(['V', 'G']);
  expect(resolveTimingKeyAction(new KeyboardEvent('keydown', { key: 'q' }), 'timing', loaded.keymapOverrides)?.kind)
    .toBe('closeBeat');
});


function candidateKey(key: string, init: KeyboardEventInit, legacy = false) {
  const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  if (legacy) Object.defineProperty(e, 'keyCode', { value: 229 });
  return e;
}

it('输入法选字确认与取消不应应用或重置时间框，普通回车和 Esc 仍可用', async () => {
  const onEnter = vi.fn();
  const onEscape = vi.fn();
  await act(async () => {
    root.render(<TextField label="行起点" value="0:02.350" onChange={vi.fn()} onEnter={onEnter} onEscape={onEscape} />);
  });
  const input = container.querySelector('input')!;
  for (const key of ['Enter', 'Escape']) {
    expect(input.dispatchEvent(candidateKey(key, { isComposing: true }))).toBe(true);
    expect(input.dispatchEvent(candidateKey(key, {}, true))).toBe(true);
  }
  expect(onEnter).not.toHaveBeenCalled();
  expect(onEscape).not.toHaveBeenCalled();
  expect(input.dispatchEvent(candidateKey('Enter', {}))).toBe(false);
  expect(input.dispatchEvent(candidateKey('Escape', {}))).toBe(false);
  expect(onEnter).toHaveBeenCalledOnce();
  expect(onEscape).toHaveBeenCalledOnce();
});

it('全文快编只在输入法结束后响应 Ctrl+Enter，候选确认不写入工程', async () => {
  const command = vi.fn(async () => undefined);
  const session = { supportsCommand: () => true, command } as unknown as EditorSession;
  await act(async () => {
    root.render(<FullTextQuickEdit session={session} branchId="main" lines={[]} singing={singingDefaults}
      onDone={vi.fn()} onCancel={vi.fn()} />);
  });
  const input = container.querySelector('textarea')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, '光');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => {
    input.dispatchEvent(candidateKey('Enter', { ctrlKey: true, isComposing: true }));
    input.dispatchEvent(candidateKey('Enter', { metaKey: true }, true));
  });
  expect(command).not.toHaveBeenCalled();
  await act(async () => { input.dispatchEvent(candidateKey('Enter', { ctrlKey: true })); });
  expect(command).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ type: 'lyrics.applyTextDiff' }));
});

it('全文快编以春日向格式修改注音，格式错误或提交失败时保留草稿', async () => {
  const command = vi.fn().mockResolvedValueOnce(undefined).mockResolvedValueOnce({ changed: true });
  const session = { supportsCommand: () => true, command } as unknown as EditorSession;
  const done = vi.fn();
  await act(async () => {
    root.render(<FullTextQuickEdit session={session} branchId="main" lines={[{
      branchId: 'main', id: 'l1', text: '朝', tokens: [{ id: 't', lineId: 'l1', text: '朝' }],
      ruby: [{ id: 'r', baseTokenId: 't', text: 'あさ', alignment: 'center', gapPx: 2, relativeScale: 0.5,
        segments: [{ id: 's', text: 'あさ', time: {}, timingStatus: 'missing' }] }],
    }]} singing={singingDefaults} onDone={done} onCancel={vi.fn()} />);
  });
  const input = container.querySelector('textarea')!;
  const edit = async (value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const apply = async () => act(async () => { input.dispatchEvent(candidateKey('Enter', { ctrlKey: true })); });
  await act(async () => { container.querySelector<HTMLInputElement>('input[role=switch]')!.click(); });
  expect(input.value).toBe('{朝|あさ}');
  await edit('{朝|');
  expect(container.querySelector('[role=alert]')?.textContent).toContain('第 1 行');
  await apply();
  expect(command).not.toHaveBeenCalled();
  await edit('{朝|ちょう}');
  expect(container.querySelector('.qe-diff-old')?.textContent).toContain('{朝|あさ}');
  expect(container.querySelector('.qe-diff-new')?.textContent).toContain('{朝|ちょう}');
  await apply();
  expect(command).toHaveBeenCalledExactlyOnceWith({
    type: 'lyrics.applyTextDiff', branchId: 'main',
    lines: [{ text: '朝', sourceLineId: 'l1', rubySpans: [{ start: 0, length: 1, segments: ['ちょ', 'う'] }] }],
  });
  expect(done).not.toHaveBeenCalled();
  expect(input.value).toBe('{朝|ちょう}');
  await apply();
  expect(done).toHaveBeenCalledOnce();
});
