// @vitest-environment happy-dom
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { useLyricsKeymap } from '../../src/editor/workspace/Workspace';
import { DEFAULT_TIMING_PREFERENCES } from '../../src/editor/phonetics/timing-preferences';
import { tokenKey, type EditTokenSelection } from '../../src/editor/lyrics/edit-selection';
import type { Selection } from '../../src/editor/model/lyrics';
import type { EditorSession } from '../../src/editor/session/editor-session';
import { BeatRecorder } from '../../src/editor/lyrics/beat-recorder';
import { TapFeedback } from '../../src/editor/audio/tap-feedback';

const lines = Array.from({ length: 6 }, (_, i) => {
  const id = String(i + 1);
  return { id, branchId: 'main', text: '风吹', ruby: [], tokens: ['风', '吹'].map((text, j) => ({ lineId: id, id: String(j), text })) };
});
const cleanup: (() => void)[] = [];
afterEach(() => {
  cleanup.splice(0).forEach(fn => fn());
  vi.unstubAllGlobals();
});

function mount(ids: string[], selection: Selection, tokens: EditTokenSelection | null = null) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const state = { lines, selection };
  const command = vi.fn();
  const session = { state, select: (next: Selection) => { state.selection = next; }, command, supportsCommand: () => true } as unknown as EditorSession;
  const noop = () => {};
  const recorder = new BeatRecorder(session, noop);
  const feedback = new TapFeedback();
  const clearRange = vi.fn();
  const onOpenStageMenu = vi.fn(() => true);
  const openEditor = vi.fn();
  function Harness() {
    const [active, setActive] = useState(true);
    useLyricsKeymap({
      marked: new Set(active ? ids : []), editTokens: active ? tokens : null,
      clearRange: () => { clearRange(); setActive(false); },
      session, audio: null, mode: 'edit', feedback, recorder, performerScopes: [],
      prefs: { ...DEFAULT_TIMING_PREFERENCES, keymapOverrides: { closeBeat: ['p'], prevLine: ['u'] } },
      onOpenStageMenu, onInlineEditLine: openEditor, openRubyPopover: openEditor,
      clearOpenBeat: noop, onClearLineTiming: async () => {}, onUndo: noop, onRedo: noop, onSave: noop,
    });
    return null;
  }
  const root = createRoot(document.createElement('div'));
  act(() => root.render(<Harness />));
  cleanup.push(() => act(() => root.unmount()));
  return { command, state, clearRange, onOpenStageMenu, openEditor };
}

function press(key: string, options: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key, cancelable: true, bubbles: true, ...options });
  act(() => { window.dispatchEvent(event); });
  expect(event.defaultPrevented).toBe(true);
}

it('拖选第 3～5 行后第一次下移即退出多选，连续下移三次后只清除可见的第 6 行首词元', () => {
  const { state, command, clearRange } = mount(['3', '4', '5'], { lineId: '3' });
  for (const lineId of ['4', '5', '6']) {
    press('ArrowDown');
    expect(clearRange).toHaveBeenCalledTimes(1);
    expect(state.selection).toEqual({ lineId, tokenId: '0' });
  }
  press('Delete');
  expect(command).toHaveBeenCalledExactlyOnceWith({ type: 'lyrics.clearTokenTime', target: { branchId: 'main', lineId: '6', tokenId: '0' } });
});

it('Ctrl 取消到只剩第 5 行时保护旧光标，Esc 恢复第 5 行后才允许合行', () => {
  const { state, command, clearRange } = mount(['5'], { lineId: '2', tokenId: '1' });
  press('Enter', { shiftKey: true });
  press('Delete');
  expect(command).not.toHaveBeenCalled();
  expect(clearRange).not.toHaveBeenCalled();
  press('Escape');
  expect(state.selection).toEqual({ lineId: '5' });
  press('Enter', { shiftKey: true });
  expect(command).toHaveBeenCalledExactlyOnceWith({ type: 'lyrics.mergeLines', target: { branchId: 'main', lineId: '5' } });
});

it('改键导航到边界仍退出多选，光标留在可见行', () => {
  const { state, clearRange } = mount(['1'], { lineId: '4', tokenId: '0' });
  press('u');
  expect(clearRange).toHaveBeenCalledOnce();
  expect(state.selection).toEqual({ lineId: '1' });
});

it('跨行词元选区拦截单目标快捷键，保留菜单和左右导航', () => {
  const { state, command, clearRange, openEditor, onOpenStageMenu } = mount([], { lineId: '2', tokenId: '1' }, {
    lineId: '2', focusId: '1', baseIds: new Set(), ids: new Set([tokenKey('2', '1'), tokenKey('3', '0')]),
  });
  for (const key of ['Delete', 'Backspace', 'Enter', 'p', '[', ']', 'F2']) press(key);
  press('Enter', { shiftKey: true });
  press('Enter', { ctrlKey: true });
  press('ArrowLeft', { altKey: true });
  expect(command).not.toHaveBeenCalled();
  expect(openEditor).not.toHaveBeenCalled();
  press('j');
  expect(onOpenStageMenu).toHaveBeenCalledOnce();
  expect(clearRange).not.toHaveBeenCalled();
  press('ArrowRight');
  expect(clearRange).toHaveBeenCalledOnce();
  expect(state.selection).toEqual({ lineId: '3', tokenId: '0' });
});

it('空格保留切点切换，但不会点击草稿按钮，其他切分快捷键仍由局部处理', () => {
  const { state, command, openEditor } = mount([], { lineId: '2', tokenId: '0' });
  for (const attr of ['data-cut', 'data-split-controls']) {
    const button = document.body.appendChild(document.createElement('button'));
    button.setAttribute(attr, '1');
    for (const key of [' ', 'ArrowRight', 'Enter', 'F2', 'z']) {
      const event = new KeyboardEvent('keydown', { key, ctrlKey: key === 'Enter' || key === 'z', cancelable: true, bubbles: true });
      act(() => { button.dispatchEvent(event); });
      expect(event.defaultPrevented).toBe(key === ' ' && attr === 'data-split-controls');
    }
    button.remove();
  }
  expect(command).not.toHaveBeenCalled();
  expect(openEditor).not.toHaveBeenCalled();
  expect(state.selection).toEqual({ lineId: '2', tokenId: '0' });
});
