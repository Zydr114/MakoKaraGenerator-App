// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { InlineLineEditor } from '../../src/editor/lyrics/InlineLineEditor';

const cleanups: (() => void)[] = [];
afterEach(() => { cleanups.splice(0).forEach(fn => fn()); vi.unstubAllGlobals(); });

function mount() {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const close = vi.fn();
  const save = vi.fn(async (_text: string) => true);
  const render = (text: string, id = '1') => act(() => {
    root.render(<InlineLineEditor key={id} current={text} onCommit={save} onClose={close} />);
  });
  render('云走了');
  const input = () => host.querySelector('input')!;
  const fill = (text: string) => act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(), text);
    input().dispatchEvent(new Event('input', { bubbles: true }));
  });
  const key = (key: string, init?: KeyboardEventInit) => input().dispatchEvent(new KeyboardEvent('keydown', {
    key, ...init, cancelable: true, bubbles: true,
  }));
  cleanups.push(() => { act(() => root.unmount()); host.remove(); });
  return { save, close, render, host, input, key, fill };
}

it('拒绝后焦点与草稿保留，输入法、长按和重复提交均不写，回车可重试', async () => {
  const { input, fill, key, host, save, close } = mount();
  save.mockResolvedValueOnce(false);
  fill('星河');
  act(() => { key('Enter', { isComposing: true }); key('Escape', { isComposing: true }); key('Enter', { repeat: true }); });
  expect(save).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
  await act(async () => { key('Enter'); key('Enter'); });
  expect(save).toHaveBeenCalledExactlyOnceWith('星河');
  expect(close).not.toHaveBeenCalled();
  expect(input().value).toBe('星河');
  expect(document.activeElement).toBe(input());
  expect(host.textContent).toContain('草稿已保留');
  await act(async () => { key('Enter'); });
  expect(save).toHaveBeenCalledTimes(2);
  expect(close).toHaveBeenCalledOnce();
});

it('上一行写入迟到时不关闭新输入框，也不抢走焦点', async () => {
  const { input, fill, key, save, close, render } = mount();
  let resolve!: (value: boolean) => void;
  save.mockReturnValueOnce(new Promise<boolean>(done => { resolve = done; }));
  fill('第一句');
  act(() => { key('Enter'); });
  expect(input().readOnly).toBe(true);
  act(() => { key('Escape'); });
  render('晨光', '2');
  fill('第二句');
  await act(async () => { resolve(true); });
  expect(input().value).toBe('第二句');
  expect(document.activeElement).toBe(input());
  expect(close).not.toHaveBeenCalled();
});

it('同一行从别处更新后，必须先核对新正文，单按回车不能覆盖', async () => {
  const { input, fill, key, save, close, render, host } = mount();
  fill('草稿');
  render('新版');
  act(() => { key('Enter'); });
  expect(save).not.toHaveBeenCalled();
  expect(input().value).toBe('草稿');
  expect(host.textContent).toContain('本行已改为「新版」');
  act(() => host.querySelector('button')!.click());
  expect(save).not.toHaveBeenCalled();
  await act(async () => { key('Enter'); });
  expect(save).toHaveBeenCalledExactlyOnceWith('草稿');
  expect(close).toHaveBeenCalledOnce();
});
