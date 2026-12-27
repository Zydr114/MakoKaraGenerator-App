// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { ObservableValue } from '../../src/client/observable';
import { AppearanceScope, LocateSelectedLines } from '../../src/editor/appearance/AppearanceScope';
import { lineTarget, PROJECT_TARGET, tokenTarget } from '../../src/editor/model/appearance-targets';
import type { EditorState } from '../../src/editor/session/editor-session';
import type { AudioController } from '../../src/editor/audio/audio-controller';
import { fakeSession, LINES } from '../support/appearance';

it('多选只按需定位到轨道顺序中首个有效时间，播放中或跨轨时不能跳转', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const lines = LINES.map((line, i) => i === 0 ? line : { ...line, startUs: i * 1000, endUs: i * 1000 + 600 });
  lines[1] = { ...lines[1]!, status: 'invalid' };
  const { session, store, commands } = fakeSession({ lines });
  const host = document.createElement('div');
  const root = createRoot(host);
  const state$ = new ObservableValue({ durationUs: 4000, status: 'ready', playing: false });
  const audio = { state$ } as unknown as AudioController;
  const onLocate = vi.fn();
  const render = (selection: typeof lines) => act(() => root.render(
    <LocateSelectedLines targets={selection.map(lineTarget)} state={session.state as unknown as EditorState} audio={audio} onLocate={onLocate} />));
  try {
    render([lines[3]!, lines[2]!]);
    const button = host.querySelector('button')!;
    expect(button.textContent).toBe('跳到选区首句 · 第 3 句');
    render([lines[3]!, lines[0]!, lines[2]!]);
    expect(button.textContent).toBe('跳到第 3 句 · 首句无法预览');
    expect(onLocate).not.toHaveBeenCalled();
    act(() => button.click());
    expect(onLocate).toHaveBeenCalledWith(2300);
    act(() => state$.update(s => ({ ...s, playing: true })));
    expect(button.disabled).toBe(true);
    act(() => state$.update(s => ({ ...s, playing: false })));
    render([lines[0]!, { ...lines[2]!, branchId: 'other' }]);
    expect(host.querySelector('button')).toBeNull();
    render([lines[0]!, lines[1]!]);
    expect(host.querySelector('button')).toBeNull();
    expect(commands).toHaveLength(0);
  } finally {
    act(() => root.unmount());
    store.dispose();
    vi.unstubAllGlobals();
  }
});

it('选中的字或整句消失时，只提供最近父级的入口，重新选取前不可写入', async () => {
  const { session, store, commands } = fakeSession();
  const line = LINES[0]!;
  store.setTargets([tokenTarget(line, line.tokens[0]!.id)]);
  const filtered = [{ ...line, tokens: line.tokens.slice(1) }, ...LINES.slice(1)];
  session.state$.update(s => ({ ...s, lines: filtered, linesByBranch: { main: filtered } }));
  expect(store.state.targets).toEqual([lineTarget(line)]);
  expect(store.state.reselect).toContain('原句');
  expect(store.canPatchStyles).toBe(false);
  expect(await store.restoreStyles(['sung.fill'])).toBe(false);
  expect(commands).toHaveLength(0);
  store.setTargets(store.state.targets);
  expect(store.state.reselect).toBeUndefined();
  session.state$.update(s => ({ ...s, lines: [], linesByBranch: { main: [] } }));
  expect(store.state.targets).toEqual([PROJECT_TARGET]);
  expect(store.state.reselect).toContain('重新选择');
  store.dispose();
});

it('范围按钮只选择当前句、具体字或整条来源。单独点定位才移动播放头', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const { session, store } = fakeSession();
  const line = { ...LINES[0]!, startUs: 1000, endUs: 2000 };
  const host = document.createElement('div');
  const root = createRoot(host);
  const state = { ...session.state, linesByBranch: { main: [line] } } as unknown as EditorState;
  const audio = { state: { durationUs: 5000 }, seek: vi.fn(), pause: vi.fn() } as unknown as AudioController;
  const onPick = vi.fn();
  try {
    act(() => root.render(<AppearanceScope head={{ title: line.text, crumbs: [] }} state={state} audio={audio}
      targets={[lineTarget(line)]} onPick={onPick} />));
    function click(name: string) {
      const button = host.querySelector<HTMLButtonElement>(`[aria-label^="${name}"]`)!;
      act(() => button.click());
    }
    click('只改「の」');
    click('调整第 1 句');
    click('调整整条主歌词');
    expect(onPick.mock.calls).toEqual([[tokenTarget(line, line.tokens[1]!.id)], [lineTarget(line)], [{ kind: 'branch', branchId: 'main' }]]);
    expect(audio.seek).not.toHaveBeenCalled();
    click('在预览中定位');
    expect(audio.seek).toHaveBeenCalledWith(1800);
  } finally {
    act(() => root.unmount());
    store.dispose();
    vi.unstubAllGlobals();
  }
});
