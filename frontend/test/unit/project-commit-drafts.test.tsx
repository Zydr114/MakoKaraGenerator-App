// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProjectCommitDraftProvider } from '../../src/editor/ui/commit-drafts';
import { CommitField } from '../../src/editor/ui/fields';

let container: HTMLDivElement;
let root: Root;
const input = () => container.querySelector('input')!;
const view = (value: string, onCommit: (text: string) => Promise<boolean>) => act(async () => {
  root.render(<ProjectCommitDraftProvider owner={root} target="settings" history={undefined}>
    <CommitField label="名称" value={value} onCommit={onCommit} />
  </ProjectCommitDraftProvider>);
});
const type = (text: string) => act(async () => {
  input().focus();
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(), text);
  input().dispatchEvent(new Event('input', { bubbles: true }));
});
const press = (key: string) => act(async () => {
  input().focus();
  input().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
});

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe('工程字段与协作者并发修改', () => {
  it('冲突后修改草稿仍须确认，Esc 恢复最新值，后续变更不复活草稿', async () => {
    const send = vi.fn(async () => true);
    await view('初稿', send);
    await type('主歌');
    await view('副歌', send);
    expect(input().value).toBe('主歌');
    expect(container.textContent).toContain('此项已被修改');
    await type('主歌 2');
    await act(async () => input().blur());
    expect(send).not.toHaveBeenCalled();
    await press('Escape');
    expect(input().value).toBe('副歌');
    await view('间奏', send);
    expect(input().value).toBe('间奏');
  });

  it('同值的新草稿已在提交时，旧拒绝回执不能解除防重', async () => {
    let rejectFirst!: (value: boolean) => void;
    const first = new Promise<boolean>(done => { rejectFirst = done; });
    const send = vi.fn().mockReturnValueOnce(first).mockReturnValue(new Promise(() => undefined));
    await view('初稿', send);
    await type('我的歌词');
    await press('Enter');
    await type('我的歌词 2');
    await type('我的歌词');
    await press('Enter');
    await act(async () => rejectFirst(false));
    await press('Enter');
    expect(send).toHaveBeenCalledTimes(2);
    expect(container.textContent).not.toContain('按 Enter 重试');
  });

  it('拒绝时保留草稿，同值可以再次提交，旧回执不能清理后续修改', async () => {
    let resolve!: (value: boolean) => void;
    const pending = new Promise<boolean>(done => { resolve = done; });
    const send = vi.fn().mockResolvedValueOnce(false).mockReturnValueOnce(pending);
    await view('初稿', send);
    await type('我的歌词');
    await press('Enter');
    await act(async () => input().blur());
    expect(send).toHaveBeenCalledTimes(1);
    expect(input().value).toBe('我的歌词');
    expect(container.textContent).toContain('按 Enter 重试');
    await press('Enter');
    await press('Enter');
    expect(send).toHaveBeenCalledTimes(2);
    await type('下一版');
    await act(async () => resolve(true));
    expect(input().value).toBe('下一版');
  });
});
