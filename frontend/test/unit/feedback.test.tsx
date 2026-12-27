// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ObservableValue } from '../../src/client';
import type { EditorSession } from '../../src/editor/session/editor-session';
import { undoAction } from '../../src/editor/session/undo-action';
import { toast, ToastHost } from '../../src/editor/ui/feedback';
import { revision } from '../../src/protocol';

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('焦点停在旧提示上不会使新提示常驻，换页时清掉旧动作', () => {
  act(() => root.render(<ToastHost page="lyrics" />));
  act(() => toast('已估算 1 处'));
  act(() => host.querySelector('button')!.focus());
  act(() => vi.advanceTimersByTime(5000));
  expect(host.textContent).toContain('已估算');
  act(() => toast('已复制第 2 行'));
  expect(host.textContent).toContain('已复制');
  act(() => vi.advanceTimersByTime(5000));
  expect(host.textContent).not.toContain('已复制');
  act(() => toast('已删除第 2 行'));
  act(() => root.render(<ToastHost page="appearance" />));
  expect(host.textContent).not.toContain('已删除');
});

it('修订推进即移除撤销按钮，旧工程延迟到达的撤销也不出现', () => {
  const changes = new ObservableValue(revision('3'));
  const session = { state$: changes, get latestRevision() { return changes.get(); } } as unknown as EditorSession;
  act(() => root.render(<ToastHost page="lyrics" session={session} />));
  act(() => toast('已清除时间', undoAction(session, revision('3'), '恢复时间')));
  expect(host.textContent).toContain('恢复时间');
  act(() => changes.set(revision('4')));
  expect(host.textContent).not.toContain('恢复时间');
  act(() => root.render(<ToastHost page="home" session={null} />));
  act(() => toast('旧工程', undoAction(session, revision('4'))));
  expect(host.textContent).not.toContain('旧工程');
});
