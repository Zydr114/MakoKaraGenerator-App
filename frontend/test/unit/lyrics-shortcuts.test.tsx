// @vitest-environment happy-dom
import { undo } from '@codemirror/commands';
import { EditorView } from '@codemirror/view';
import { act, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ObservableValue, type MakoClient } from '../../src/client';
import { revision } from '../../src/protocol';
import { FullTextQuickEdit, type LyricsDraftGuard } from '../../src/editor/lyrics/FullTextQuickEdit';
import { singingDefaults } from '../../src/editor/phonetics/mora-splitter';
import { TextField } from '../../src/editor/ui/fields';
import type { AudioController } from '../../src/editor/audio/audio-controller';
import { TapFeedback } from '../../src/editor/audio/tap-feedback';
import { LyricsToolbar } from '../../src/editor/lyrics/LyricsToolbar';
import { TimingCalibration } from '../../src/editor/lyrics/TimingCalibration';
import { TimingKeySettings } from '../../src/editor/lyrics/TimingKeySettings';
import { resolveTimingKeyAction, timingKeyLabels } from '../../src/editor/lyrics/timing-keymap';
import { DEFAULT_TIMING_PREFERENCES, loadTimingPreferences, updateTimingPreferences } from '../../src/editor/phonetics/timing-preferences';
import type { EditorSession, EditorState } from '../../src/editor/session/editor-session';
import { saveEditorProject } from '../../src/editor/session/project-files';
import { AppSettings } from '../../src/editor/shell/AppSettings';
import { useLegacyInterface } from '../../src/editor/shell/useLegacyInterface';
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

const ignoreSelection = (event: Event) => event.stopImmediatePropagation();
beforeEach(() => {
  document.addEventListener('selectionchange', ignoreSelection, true);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  document.removeEventListener('selectionchange', ignoreSelection, true);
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

it('歌词模式从全文快编开始，按编辑和打轴顺序显示', async () => {
  await toolbar('timing');
  expect([...container.querySelectorAll('.lyrics-toolbar .seg-btn')].slice(0, 3).map(button => button.textContent))
    .toEqual(['全文快编', '编辑', '打轴']);
});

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
  await act(async () => { root.render(<AppSettings open initialTab="shortcuts" legacyEnabled onLegacyChange={vi.fn()} onClose={vi.fn()} onAbout={vi.fn()} />); });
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
  const legacy = useLegacyInterface();
  return <AppSettings open initialTab={shortcuts ? 'shortcuts' : 'appearance'} legacyEnabled={legacy.enabled}
    onLegacyChange={legacy.change} onClose={vi.fn()} onAbout={vi.fn()} />;
}

it.each(['true', 'false'])('旧实验开关为 %s 时旧版界面默认关闭，重开应用沿用新选择', async old => {
  installTheme();
  const storage = new Map([['mako.experimental.picture', old]]);
  vi.stubGlobal('localStorage', { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value) });
  const toggle = () => document.querySelector<HTMLInputElement>('.app-settings input[role=switch]')!;
  await act(async () => root.render(<Settings />));
  expect(toggle().checked).toBe(false);
  expect(toggle().closest('label')?.textContent).toContain('启用旧版界面');
  await act(async () => toggle().click());
  await act(async () => root.render(<Settings key="reopen" />));
  expect(toggle().checked).toBe(true);
  await act(async () => toggle().click());
  await act(async () => root.render(<Settings key="off" shortcuts />));
  const help = document.querySelector('.shortcuts')?.textContent;
  expect(help).toContain('画面');
  expect(help).not.toMatch(/编排|外观/);
  expect(storage.get('mako.experimental.picture')).toBe(old);
  expect(storage.get('mako.legacyInterface')).toBe('false');
});

it('存储不可用时仍可在本次会话启用旧版界面', async () => {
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

async function toggleQuickOption(label: string) {
  const field = [...container.querySelectorAll('.qe-bar .switch')].find(el => el.textContent?.includes(label));
  await act(async () => { field!.querySelector<HTMLInputElement>('input[role=switch]')!.click(); });
}

function viewOf(selector: string) {
  return EditorView.findFromDOM(container.querySelector<HTMLElement>(selector)!)!;
}
function replaceText(view: EditorView, insert: string) {
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert } });
}
async function quickEditor(lines: EditorState['lines'] = [], multiple = false, audio?: AudioController) {
  const rev = revision('1');
  const state$ = new ObservableValue({
    lines, linesByBranch: { main: lines, ...(multiple && { harmony: [] }) },
    branches: (multiple ? ['main', 'harmony'] : ['main']).map(id => ({ id, name: id, timingMode: 'independent' })),
    primaryBranchId: 'main', branchId: 'main', summary: { isReadOnly: false, projectRevision: rev }, linesRevision: rev,
  } as unknown as EditorState);
  const command = vi.fn().mockResolvedValue(undefined);
  const session = {
    state$, get state() { return state$.get(); }, get latestRevision() { return state$.get().summary.projectRevision; }, command,
    projectSessionId: 'p1', notify: vi.fn(), refresh: vi.fn(),
    supportsCommand: (type: string) => type === 'lyrics.applyTextDiff', waitForRefresh: async () => {},
    selectBranch: (branchId: string) => state$.update(s => ({ ...s, branchId, lines: s.linesByBranch[branchId]! })),
  } as unknown as EditorSession;
  const guard = { current: null } as { current: LyricsDraftGuard | null };
  const onSaveProject = vi.fn();
  const onTiming = vi.fn();
  await act(async () => root.render(<StrictMode><FullTextQuickEdit audio={audio} onTiming={onTiming} session={session} singing={singingDefaults}
    guard={guard} onSaveProject={onSaveProject} /></StrictMode>));
  const editor = () => viewOf('.qe-pane[data-active] .cm-content');
  const edit = async (value: string) => act(async () => replaceText(editor(), value));
  const apply = async () => act(async () => { editor().contentDOM.dispatchEvent(candidateKey('Enter', { ctrlKey: true })); });
  const tab = async (index: number) => act(async () => { container.querySelectorAll<HTMLElement>('.qe-pane[data-active] [role=tab]')[index]!.click(); });
  return { command, session, guard, editor, tab, edit, apply, onSaveProject, onTiming };
}

it.each(['等待回读', '草稿提交后', '选择保存路径', '无并发'])('全文快编保存工程只允许写入草稿回执的修订（%s）', async phase => {
  const { session, guard, edit, command } = await quickEditor();
  await edit('光');
  const advance = (value: string) => session.state$.update(s => ({
    ...s, summary: { ...s.summary, projectRevision: revision(value) }, linesRevision: revision(value),
  }));
  command.mockImplementationOnce(async () => {
    advance('2');
    return { changed: true, projectRevision: revision('2') };
  });
  if (phase === '等待回读') vi.spyOn(session, 'waitForRefresh').mockImplementation(async () => { advance('3'); });
  const pickSaveProject = vi.fn(async () => {
    if (phase === '选择保存路径') advance('3');
    return { handleId: 'target' };
  });
  vi.stubGlobal('makoDesktopFiles', { pickSaveProject });
  const save = vi.fn().mockResolvedValue({ jobId: 'job' });
  const client = {
    state$: new ObservableValue({ clientId: 'owner' }),
    projects: { save },
    jobs: { waitForTerminal: async () => ({ state: 'succeeded', result: session.state.summary }) },
  } as unknown as MakoClient;
  const submit = guard.current!.saveDraft!;
  let receipt: string | undefined;
  const saveDraft = async () => {
    const expected = await submit();
    receipt = expected;
    if (phase === '草稿提交后') advance('3');
    return expected;
  };
  await act(async () => {
    expect(await saveEditorProject(client, session, true, saveDraft)).toBe(phase === '无并发');
  });
  expect(receipt).toBe(phase === '等待回读' ? undefined : '2');
  expect(pickSaveProject).toHaveBeenCalledTimes(phase === '选择保存路径' || phase === '无并发' ? 1 : 0);
  if (phase === '无并发') expect(save).toHaveBeenCalledWith('p1', { targetHandleId: 'target' });
  else expect(save).not.toHaveBeenCalled();
  if (phase === '等待回读') expect(guard.current?.saveDraft).toBeDefined();
});

it('全文快编只在输入法结束后响应 Ctrl+Enter，候选确认不写入工程', async () => {
  const { command, editor, edit, apply } = await quickEditor();
  await edit('光');
  await act(async () => {
    editor().contentDOM.dispatchEvent(candidateKey('Enter', { ctrlKey: true, isComposing: true }));
    editor().contentDOM.dispatchEvent(candidateKey('Enter', { metaKey: true }, true));
  });
  expect(command).not.toHaveBeenCalled();
  await apply();
  expect(command).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ type: 'lyrics.applyTextDiff' }),
    expect.objectContaining({ preserveSelection: true }));
});

it('全文快编以春日向格式修改注音，格式错误或提交失败时保留草稿', async () => {
  const { command, guard, editor, edit, apply } = await quickEditor([{
    branchId: 'main', id: 'l1', text: '朝', tokens: [{ id: 't', lineId: 'l1', text: '朝' }],
    ruby: [{ id: 'r', baseTokenId: 't', text: 'あさ', alignment: 'center', gapPx: 2, relativeScale: 0.5,
      segments: [{ id: 's', text: 'あさ', time: {}, timingStatus: 'missing' }] }],
  }]);
  const input = editor();
  expect(input.state.doc.toString()).toBe('{朝|あさ}');
  await edit('{朝|');
  expect(container.querySelector('[role=alert]')?.textContent).toContain('第 1 行');
  await apply();
  expect(command).not.toHaveBeenCalled();
  await edit('{朝|ちょう}');
  await click('变更预览');
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 160)); });
  expect(container.querySelector('.qe-diff-old')?.textContent).toContain('{朝|あさ}');
  expect(container.querySelector('.qe-diff-new')?.textContent).toContain('{朝|ちょう}');
  await apply();
  expect(command).toHaveBeenCalledExactlyOnceWith({
    type: 'lyrics.applyTextDiff', branchId: 'main',
    lines: [{ text: '朝', sourceLineId: 'l1', rubySpans: [{ start: 0, length: 1, segments: ['ちょ', 'う'] }] }],
  }, expect.any(Object));
  expect(guard.current).not.toBeNull();
  expect(input.state.doc.toString()).toBe('{朝|ちょう}');
  command.mockResolvedValueOnce({ changed: true, projectRevision: revision('1') });
  await apply();
  expect(guard.current).toBeNull();
  expect(editor()).toBe(input);
});

it('跨标签切换及从侧栏切换保留独立草稿、选区和滚动位置，保存全部后跟随工程撤销', async () => {
  const { command, session, guard, editor, tab, edit, apply } = await quickEditor([], true);
  await edit('光\n朝');
  await act(async () => editor().dispatch({ selection: { anchor: 0, head: 1 } }));
  editor().scrollDOM.scrollTop = 28;
  await tab(1);
  expect(session.state.branchId).toBe('harmony');
  expect(editor().state.doc.toString()).toBe('');
  await edit('空');
  await act(async () => session.selectBranch('main'));
  expect(editor().state.doc.toString()).toBe('光\n朝');
  expect(editor().state.selection.main.to).toBe(1);
  expect(editor().scrollDOM.scrollTop).toBe(28);
  expect(container.querySelectorAll('.qe-unsaved')).toHaveLength(2);
  const before = session.state;
  const a = ['光', '朝'].map((text, i) => ({ id: String(i), text, branchId: 'main', tokens: [], ruby: [] }));
  command.mockImplementationOnce(async () => {
    session.state$.set({ ...before, lines: a, linesByBranch: { main: a, harmony: [{ ...a[0]!, text: '空', branchId: 'harmony' }] } });
    return { changed: true, projectRevision: revision('1') };
  });
  await apply();
  expect(command).toHaveBeenCalledExactlyOnceWith({
    type: 'project.applyEdits', edits: [
      { type: 'lyrics.applyTextDiff', branchId: 'main', lines: [{ text: '光', rubySpans: [] }, { text: '朝', rubySpans: [] }] },
      { type: 'lyrics.applyTextDiff', branchId: 'harmony', lines: [{ text: '空', rubySpans: [] }] },
    ],
  }, expect.objectContaining({ preserveSelection: true }));
  expect(guard.current).toBeNull();
  expect(editor().state.doc.toString()).toBe('光\n朝');
  expect(container.querySelectorAll('.qe-unsaved')).toHaveLength(0);
  await act(async () => session.state$.set(before));
  expect(editor().state.doc.toString()).toBe('');
  await tab(1);
  expect(editor().state.doc.toString()).toBe('');
});

it('其他标签注音有误时不提交任何来源，拦截离开或刷新并允许继续修改', async () => {
  const { command, session, guard, editor, tab, edit, apply } = await quickEditor([], true);
  await edit('{朝|');
  await tab(1);
  await edit('空');
  await apply();
  expect(session.state.branchId).toBe('main');
  expect(editor().state.doc.toString()).toBe('{朝|');
  expect(command).not.toHaveBeenCalled();
  expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(false);
  const leave = vi.fn();
  await act(async () => guard.current!.requestSwitch(leave));
  await click('继续编辑');
  expect(leave).not.toHaveBeenCalled();
  await tab(1);
  expect(editor().state.doc.toString()).toBe('空');
  await act(async () => guard.current!.requestSwitch(leave));
  await click('放弃并离开');
  expect(leave).toHaveBeenCalledOnce();
});

it('分屏仅保留各栏独立编辑与滚动，收起时保留焦点栏的文本', async () => {
  const { editor, session, edit, apply, command } = await quickEditor([], true);
  await edit('{朝|あさ}\n光\n風');
  const first = editor();
  await act(async () => first.dispatch({ selection: { anchor: 0, head: 7 } }));
  await toggleQuickOption('分屏');
  const left = viewOf('[aria-label="左栏歌词编辑器"]');
  const right = viewOf('[aria-label="右栏歌词编辑器"]');
  expect(left).toBe(first);
  expect(right.state.doc.toString()).toBe('');
  expect(container.querySelector('.qe-diff-side')).toBeNull();
  expect(container.textContent).not.toMatch(/复制至|移至|跨栏位置/);
  expect(left.state.selection.main.to).toBe(7);
  left.scrollDOM.scrollTop = 28;
  left.scrollDOM.dispatchEvent(new Event('scroll'));
  expect(left.scrollDOM.scrollTop).toBe(28);
  expect(right.scrollDOM.scrollTop).toBe(0);
  await act(async () => { right.focus(); });
  expect(session.state.branchId).toBe('harmony');
  expect(right.contentDOM.getAttribute('aria-label')).toBe('右栏歌词编辑器');
  await act(async () => {
    replaceText(right, '{朝|あさ}\n雲');
    right.dispatch({ selection: { anchor: 7, head: 8 } });
  });
  expect(left.state.doc.toString()).toBe('{朝|あさ}\n光\n風');
  expect(right.state.doc.toString()).toBe('{朝|あさ}\n雲');
  await toggleQuickOption('分屏');
  expect(editor()).toBe(right);
  await apply();
  expect(command.mock.calls[0]![0].edits[1].lines[0].rubySpans[0].segments).toEqual(['あ', 'さ']);
});

it('分屏后侧栏和页签只切换当前栏，另一来源删除后保留当前草稿', async () => {
  const { session, edit, tab } = await quickEditor([], true);
  await edit('朝');
  const initial = session.state;
  const three = {
    ...initial, linesByBranch: { ...initial.linesByBranch, third: [] },
    branches: [...initial.branches!, { ...initial.branches![1]!, name: 'third', id: 'third' }],
  };
  await act(async () => session.state$.set(three));
  await toggleQuickOption('分屏');
  const visible = () => [...container.querySelectorAll<HTMLElement>('.qe-pane:not([hidden])')].map(p => p.getAttribute('aria-label'));
  await tab(2);
  expect(visible().sort()).toEqual(['harmony', 'third']);
  await act(async () => session.selectBranch('harmony'));
  await tab(0);
  expect(visible().sort()).toEqual(['main', 'third']);
  expect(viewOf('[aria-label="右栏歌词编辑器"]').state.doc.toString()).toBe('朝');
  await act(async () => session.state$.set(initial));
  expect(visible()).toEqual(['main']);
  expect(viewOf('.qe-pane .cm-content').state.doc.toString()).toBe('朝');
});

it('从跟随分支进入打轴须选独立分支，预览不承担写入', async () => {
  const { session, command, onTiming } = await quickEditor([], true);
  const state = session.state;
  await act(async () => {
    session.state$.set({ ...state, branches: state.branches!.map(b => b.id === 'main' ? b : { ...b, timingMode: 'followPrimary' }) });
    session.selectBranch('harmony');
  });
  await click('开始打轴');
  expect(onTiming).not.toHaveBeenCalled();
  await click('main · 0 行 · 逐字扫色');
  expect(onTiming).toHaveBeenCalledWith('main');
  expect(command).not.toHaveBeenCalled();
});

it('保存并打轴在失败时停留，成功后交接选中句子的行号', async () => {
  const { edit, editor, command, onTiming } = await quickEditor();
  await edit('重复\n重复');
  await act(async () => editor().dispatch({ selection: { anchor: 3, head: 5 } }));
  await click('保存全部并开始打轴');
  expect(onTiming).not.toHaveBeenCalled();
  expect(editor().state.doc.toString()).toBe('重复\n重复');
  command.mockResolvedValueOnce({ changed: true, projectRevision: revision('1') });
  await click('保存全部并开始打轴');
  expect(onTiming).toHaveBeenCalledExactlyOnceWith('main', 2);
});

function testPlayhead(initial: number) {
  let time = initial;
  const reset = new ObservableValue(0);
  const state$ = new ObservableValue({ playing: false });
  return {
    audio: { playheadUs: () => time, timelineReset$: reset, state$, get playing() { return state$.get().playing; } } as unknown as AudioController,
    seek: (value: number) => { time = value; reset.update(n => n + 1); },
  };
}

const timedLyrics: EditorState['lines'] = [
  { branchId: 'main', id: '1', text: '空', startUs: 5000, endUs: 200000, tokens: [], ruby: [] },
  { branchId: 'main', id: '2', text: '風声', startUs: 300000, endUs: 900000, ruby: [], tokens: [
    { lineId: '2', id: 't1', text: '風', startUs: 300000, endUs: 612345 },
    { lineId: '2', id: 't2', text: '声', startUs: 612345, endUs: 900000 },
  ] },
];

it('切进快编只定位一次，播放行跟随暂停拖动，光标继续留在编辑位置', async () => {
  const { audio, seek } = testPlayhead(612345);
  const { editor, guard } = await quickEditor(timedLyrics, false, audio);
  const activeText = () => container.querySelector('.qe-playing-line')?.textContent;
  expect(editor().state.selection.main.head).toBe('空\n風'.length);
  expect(document.activeElement).toBe(editor().contentDOM);
  expect(activeText()).toBe('風声');
  await act(async () => { seek(80000); });
  expect(activeText()).toBe('空');
  expect(editor().state.selection.main.head).toBe('空\n風'.length);
  await act(async () => { seek(215000); });
  expect(activeText()).toBeUndefined();
  expect(guard.current).toBeNull();
});

it('展开春日向时间戳不改变草稿或撤销栈，编辑保存不包含显示标记', async () => {
  const { editor, guard, command, apply } = await quickEditor(timedLyrics);
  expect(container.querySelector('.qe-timestamp')).toBeNull();
  await toggleQuickOption('展开时间戳');
  const labels = () => [...container.querySelectorAll('.qe-timestamp')].map(el => el.textContent);
  expect(labels()).toEqual(['[00:00:01]', '[00:00:20]', '[00:00:30]', '[00:00:61]', '[00:00:90]']);
  expect(editor().state.doc.toString()).toBe('空\n風声');
  expect(guard.current).toBeNull();
  expect(command).not.toHaveBeenCalled();
  await act(async () => editor().dispatch({ changes: { from: 1, insert: 'へ' } }));
  await toggleQuickOption('只看正文');
  expect(labels()).toEqual([]);
  expect(editor().state.readOnly).toBe(true);
  await toggleQuickOption('展开时间戳');
  expect(editor().state.readOnly).toBe(false);
  expect(editor().state.doc.toString()).toBe('空へ\n風声');
  await apply();
  expect(command.mock.calls[0]![0].lines).toMatchObject([{ text: '空へ' }, { text: '風声' }]);
  expect(JSON.stringify(command.mock.calls[0]![0])).not.toContain('[00:');
});

it('行对齐延迟期间撤销输入也会立即恢复当前行时间戳', async () => {
  const { editor } = await quickEditor(timedLyrics);
  await toggleQuickOption('展开时间戳');
  const view = editor();
  await act(async () => {
    view.dispatch({ changes: { from: 1, insert: 'へ' } });
    expect(container.querySelectorAll('.qe-timestamp')).toHaveLength(3);
    undo(view);
  });
  expect(view.state.doc.toString()).toBe('空\n風声');
  expect(container.querySelectorAll('.qe-timestamp')).toHaveLength(5);
});

it('没有歌词时间时不显示展开选项，也不跳到不存在的行', async () => {
  const { audio } = testPlayhead(0);
  await quickEditor([{ branchId: 'main', id: '1', text: '空', tokens: [], ruby: [] }], false, audio);
  expect(container.textContent).not.toContain('展开时间戳');
  expect(container.querySelector('.qe-playing-line')).toBeNull();
});
