// @vitest-environment happy-dom
import { act, createRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ObservableValue } from '../../src/client/observable';
import { revision } from '../../src/protocol';
import { useLineSplit } from '../../src/editor/lyrics/useLineSplit';
import { LyricsStageCanvas } from '../../src/editor/lyrics/LyricsStageCanvas';
import { extendLineMarks, indexLyrics, restoredLineMarks, tokenKey, type EditTokenSelection } from '../../src/editor/lyrics/edit-selection';
import type { Selection } from '../../src/editor/model/lyrics';
import { buildPerformerMarkers } from '../../src/editor/model/performers';
import type { EditorSession, EditorState } from '../../src/editor/session/editor-session';

const lines = ['风吹', '天晴', '', '花开'].map((text, i) => ({
  id: String(i), branchId: 'main', text, ruby: [],
  tokens: [...text].map((text, j) => ({ id: String(j), text, lineId: String(i) })),
}));
const index = indexLyrics(lines);
const dispose: (() => void)[] = [];
afterEach(() => {
  dispose.splice(0).forEach(fn => fn());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function mount(mode: 'edit' | 'timing', lyrics = lines) {
  const index = indexLyrics(lyrics);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  dispose.push(() => { act(() => root.unmount()); host.remove(); });
  const state = { summary: { projectRevision: revision('1'), projectSessionId: 'p' }, lines: lyrics, branchId: 'main', linesByBranch: { main: lyrics }, selection: { lineId: '0' } } as unknown as EditorState;
  const applyEdits = vi.fn(async () => ({ applied: 1 }));
  const session = { state, latestRevision: revision('1'), state$: new ObservableValue(state), applyEdits, supportsCommand: () => true } as unknown as EditorSession;
  const openStageMenuRef = createRef<() => boolean>();
  const openPerformers = vi.fn();
  const openRuby = vi.fn();
  const mark = vi.fn();
  const runLine = vi.fn();
  const clearLine = vi.fn();
  const selectTokens = vi.fn<(selection: EditTokenSelection | null) => void>();
  const noop = () => {};
  function Canvas() {
    const [marked, setMarked] = useState<ReadonlySet<string>>(new Set());
    const [selection, select] = useState<Selection>({ lineId: '0' });
    const [editTokens, setTokens] = useState<EditTokenSelection | null>(null);
    const split = useLineSplit(session);
    return <LyricsStageCanvas split={split} state={{ ...state, selection }} session={session} marked={marked} mark={ids => { mark(ids); setMarked(ids); }}
      index={index} editTokens={editTokens} setEditTokens={value => { selectTokens(value); setTokens(value); }}
      performerMarkers={buildPerformerMarkers(undefined, lyrics, [])}
      mode={mode} audio={null} scrollMode="free" stageFontSize={42} openBeat={null} onSelect={sel => split.requestSwitch(() => select(sel))}
      openStageMenuRef={openStageMenuRef} inlineEditingLineId={null} onInlineEditLine={noop} onOpenRubyPopover={openRuby}
      lineActions={{ run: runLine, openLink: noop }} onClearLineTiming={clearLine} openPerformers={openPerformers} stageRootRef={createRef()} />;
  }
  await act(async () => root.render(<Canvas />));
  selectTokens.mockClear();
  const hit = vi.spyOn(document, 'elementFromPoint');
  const drag = async (selector: string, end = 1) => {
    const cells = host.querySelectorAll(selector);
    hit.mockReturnValue(cells[end]!);
    const pointer = (type: string, x: number) => new PointerEvent(type, { bubbles: true, pointerId: 1, clientX: x, pointerType: 'mouse' });
    await act(async () => {
      cells[cells.length - 1]!.dispatchEvent(pointer('pointerdown', 80));
      window.dispatchEvent(pointer('pointermove', 10));
      window.dispatchEvent(pointer('pointerup', 10));
    });
  };
  const rightClick = async (i: number, selector = '.stage-tok') => {
    const event = new MouseEvent('contextmenu', { button: 2, bubbles: true, cancelable: true });
    await act(async () => { host.querySelectorAll(selector)[i]!.dispatchEvent(event); });
    return event.defaultPrevented;
  };
  return { host, mark, selectTokens, drag, rightClick, runLine, clearLine, applyEdits, openStageMenuRef, openRuby, openPerformers };
}

const menu = () => document.querySelector('[role="menu"]');
const choose = async (id: string) => {
  await act(async () => { menu()!.querySelector<HTMLElement>(`[data-key="${id}"]`)!.click(); });
};

describe('歌词编辑列表', () => {
  it('切点只出现在当前行。点击和双击不会选词或开注音，草稿拦截切换', async () => {
    const { host, openRuby, selectTokens, runLine } = await mount('edit');
    expect(host.querySelectorAll('.cut-entry')).toHaveLength(3);
    const gap = host.querySelector<HTMLButtonElement>('.cut-gap')!;
    expect(gap.getAttribute('aria-pressed')).toBe('true');
    await act(async () => {
      gap.click();
      gap.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    });
    expect(gap.getAttribute('aria-pressed')).toBe('false');
    expect(host.querySelector('.cut-count')?.textContent).toContain('1 段');
    expect(openRuby).not.toHaveBeenCalled();
    expect(selectTokens).not.toHaveBeenCalled();
    await act(async () => host.querySelectorAll<HTMLElement>('.stage-tok')[2]!.click());
    expect(host.querySelector('.cut-actions')?.textContent).toContain('放弃并切换');
    await act(async () => host.querySelector<HTMLButtonElement>('.cut-resume')!.click());
    await act(async () => gap.click());
    expect(host.querySelector('.cut-actions')).toBeNull();
    await act(async () => host.querySelector<HTMLButtonElement>('.cut-entry')!.click());
    expect(runLine).toHaveBeenCalledWith('resplit', lines[1]);
  });
  it('双击其他行时即使第二次落在刚展开的切点上，也为原词打开注音', async () => {
    const { host, openRuby } = await mount('edit');
    const token = host.querySelectorAll<HTMLElement>('.stage-tok')[3]!;
    const click = (detail: number) => new MouseEvent('click', { detail, bubbles: true });
    await act(async () => { token.querySelector('.st-base')!.dispatchEvent(click(1)); });
    const gap = host.querySelector<HTMLButtonElement>('[data-stage-line="1"] .cut-gap')!;
    await act(async () => {
      gap.dispatchEvent(click(2));
      gap.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, detail: 2 }));
    });
    expect(openRuby).toHaveBeenCalledExactlyOnceWith('1', '1', token);
    expect(host.querySelector('.cut-actions')).toBeNull();
    expect(gap.getAttribute('aria-pressed')).toBe('true');
  });
  it('原文和空白连续保留，方向键逐字移动，空格切换，局部撤回和 Esc 不改正文', async () => {
    const text = 'e\u0301  |好';
    const { host } = await mount('edit', [{ ...lines[0]!, text, tokens: [{ id: '0', lineId: '0', text }] }]);
    const buttons = host.querySelectorAll<HTMLButtonElement>('.cut-gap');
    expect(buttons).toHaveLength(4);
    const press = async (i: number, key: string, ctrlKey = false) => act(async () => {
      buttons[i]!.dispatchEvent(new KeyboardEvent('keydown', { key, ctrlKey, cancelable: true, bubbles: true }));
    });
    await press(0, 'ArrowRight');
    expect(document.activeElement).toBe(buttons[1]);
    await press(1, ' ');
    expect(buttons[1]!.getAttribute('aria-pressed')).toBe('true');
    await press(1, 'z', true);
    expect(host.querySelector('.cut-actions')).toBeNull();
    await press(1, ' ');
    await press(1, 'Escape');
    expect(host.querySelector('.cut-actions')).toBeNull();
    expect(host.querySelector('.st-base')?.textContent).toBe(text);
  });
  it('Shift 反选包含中间空行，Ctrl+Shift 保留附加项，跨页恢复只保留原 ID，失效时不激活部分批量范围', () => {
    expect([...extendLineMarks(lines, 3, 1)]).toEqual(['1', '2', '3']);
    expect([...extendLineMarks(lines, 0, 1, new Set(['3']))]).toEqual(['3', '0', '1']);
    expect(restoredLineMarks(lines, ['3', '0'])).toEqual(new Set(['0', '3']));
    expect(restoredLineMarks(lines, ['0', '3', 'gone'])).toBeUndefined();
    expect(restoredLineMarks(lines, ['1'])).toBeUndefined();
  });
  it('右键选区外的词元只编辑目标行，注音锚点按行区分同名词元', async () => {
    const { host, drag, rightClick, openRuby } = await mount('edit');
    await drag('.stage-tok', 4);
    expect(await rightClick(2)).toBe(true);
    expect(host.querySelectorAll('.in-multi')).toHaveLength(0);
    expect(menu()?.textContent).toContain('第 2 行 · 已选 1 个词元');
    await choose('ruby');
    expect(openRuby).toHaveBeenCalledWith('1', '0', host.querySelectorAll('.stage-tok')[2]);
    expect(menu()).toBeNull();
  });
  it('拖选后不弹出，右键选区保留范围，Esc 关闭后可用键盘重开并合并', async () => {
    const { host, drag, rightClick, openStageMenuRef, applyEdits } = await mount('edit');
    await drag('.stage-tok', 4);
    expect(menu()).toBeNull();
    expect(host.querySelector('button[aria-haspopup="menu"]')?.textContent).toContain('右键 / J');
    await rightClick(5);
    expect(menu()?.textContent).toContain('已选 2 个词元');
    await act(async () => { menu()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(menu()).toBeNull();
    expect(host.querySelectorAll('.in-multi')).toHaveLength(2);
    await act(async () => { openStageMenuRef.current!(); });
    await choose('merge');
    expect(applyEdits).toHaveBeenCalledWith([{ type: 'lyrics.mergeToken', target: { branchId: 'main', lineId: '3', tokenId: '0' } }]);
  });
  it('Ctrl 加选不连续词元时隐藏合并，保留逐个切换停顿的操作', async () => {
    const line = { ...lines[0]!, text: '风吹过', tokens: [...lines[0]!.tokens, { id: '2', lineId: '0', text: '过' }] };
    const { host, rightClick, applyEdits } = await mount('edit', [line]);
    const cells = host.querySelectorAll<HTMLElement>('.stage-tok');
    await act(async () => { cells[0]!.click(); });
    await act(async () => {
      cells[2]!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, ctrlKey: true, pointerId: 1 }));
      window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1 }));
    });
    await rightClick(0);
    expect(menu()?.textContent).toContain('已选 2 个词元');
    expect(menu()?.textContent).not.toContain('合并词元');
    await choose('pause');
    expect(applyEdits).toHaveBeenCalledWith(['0', '2'].map(tokenId => ({
      type: 'lyrics.togglePhraseEndHint', target: { branchId: 'main', lineId: '0', tokenId },
    })));
  });
  it('跨行右键只允许整组选区分色和取消多选', async () => {
    const { drag, rightClick, openPerformers } = await mount('edit');
    await drag('.stage-tok');
    await rightClick(3);
    expect(menu()?.textContent).toContain('跨行 · 已选 5 个词元');
    expect(menu()?.querySelectorAll('[role="menuitem"]')).toHaveLength(2);
    await choose('performers');
    expect(openPerformers.mock.calls[0]![0].scope.targets).toHaveLength(5);
  });
  it('反向跨行拖词元，跳过空行，同名词元按行区分', async () => {
    const { drag, host, mark, selectTokens } = await mount('edit');
    expect(host.querySelector('.stage-line.is-selected')).toBeNull();
    await drag('.stage-tok');
    expect(host.querySelector('.cut-gap')).toBeNull();
    const selected = selectTokens.mock.lastCall![0]!;
    expect(index.scope(selected.ids, 'main').targets).toEqual([
      ['0', '1'], ['1', '0'], ['1', '1'], ['3', '0'], ['3', '1'],
    ].map(([lineId, tokenId]) => ({ kind: 'token', branchId: 'main', lineId, tokenId })));
    expect(mark).not.toHaveBeenCalled();
  });
  it('拖行号整行选择，包括空行', async () => {
    const { drag, mark, selectTokens } = await mount('edit');
    await drag('.slg-num');
    expect(mark).toHaveBeenCalledWith(new Set(['1', '2', '3']));
    expect(selectTokens).toHaveBeenCalledWith(null);
  });
  it('打轴模式保持当前行和单击行为', async () => {
    const { drag, host, mark, selectTokens, rightClick } = await mount('timing');
    expect(host.querySelector('.cut-gap, .cut-entry')).toBeNull();
    expect(await rightClick(0, '.slg-performer')).toBe(false);
    expect(menu()).toBeNull();
    expect(host.querySelector('.stage-line.is-selected')).toBeTruthy();
    await drag('.stage-tok');
    await drag('.slg-num');
    expect(mark).not.toHaveBeenCalled();
    expect(selectTokens).not.toHaveBeenCalled();
  });
  it('打轴页右键其他行的正文可编辑该字注音，保留原打轴光标', async () => {
    const { host, rightClick, openRuby } = await mount('timing');
    expect(await rightClick(3, '.st-base')).toBe(true);
    expect(menu()?.textContent).toContain('第 2 行 · 「晴」');
    expect(host.querySelector('.is-ruby-target')).toBe(host.querySelectorAll('.stage-tok')[3]);
    expect(menu()?.querySelectorAll('[role="menuitem"]')).toHaveLength(1);
    await choose('ruby');
    expect(openRuby).toHaveBeenCalledWith('1', '1', host.querySelectorAll('.stage-tok')[3]);
    expect(host.querySelector('.is-ruby-target')).toBeNull();
    expect(host.querySelector('.stage-line.is-selected')?.getAttribute('data-stage-line')).toBe('0');
  });
  it.each(['timing', 'edit'] as const)('%s 只选中行时键盘打开行菜单，行首跳过标点', async mode => {
    const first = { ...lines[0]!, text: '，吹', tokens: [{ ...lines[0]!.tokens[0]!, text: '，' }, lines[0]!.tokens[1]!] };
    const { host, openStageMenuRef, openRuby } = await mount(mode, [first]);
    await act(async () => { expect(openStageMenuRef.current!()).toBe(true); });
    expect(menu()?.getAttribute('aria-label')).toBe('行操作');
    await choose('ruby');
    expect(openRuby).toHaveBeenCalledWith('0', '1', host.querySelectorAll('.stage-tok')[1]);
  });
  it('右键空行可以操作本行，禁止注音', async () => {
    const { rightClick, runLine } = await mount('edit');
    expect(await rightClick(2, '.slg-num')).toBe(true);
    expect(menu()?.querySelector('[data-key="ruby"]')?.getAttribute('aria-disabled')).toBe('true');
    await choose('duplicate');
    expect(runLine).toHaveBeenCalledWith('duplicate', lines[2]);
  });
  it('打轴页右键行内空白，清除时间只作用于目标行', async () => {
    const timed = { ...lines[1]!, startUs: 120000 };
    const { rightClick, clearLine } = await mount('timing', [lines[0]!, timed]);
    expect(await rightClick(1, '.stage-line-main')).toBe(true);
    await choose('clearLine');
    expect(clearLine).toHaveBeenCalledWith(timed);
  });
  it('右键多选行的行号保留范围，隐藏单行操作', async () => {
    const { drag, rightClick, openPerformers } = await mount('edit');
    await drag('.slg-num');
    await rightClick(2, '.slg-num');
    expect(menu()?.textContent).toContain('已选 3 行');
    expect(menu()?.querySelector('[data-key="ruby"]')).toBeNull();
    await choose('performers');
    expect(openPerformers.mock.calls[0]![0].scope.targets).toHaveLength(3);
  });
  it('Shift 缩短范围时保留额外加选项', () => {
    const base = new Set([tokenKey('3', '1')]);
    const start = tokenKey('0', '0');
    expect(index.tokenRange(start, tokenKey('1', '1'), base).size).toBe(5);
    expect(index.tokenRange(start, start, base)).toEqual(new Set([...base, start]));
  });
});
