// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { MakoClient } from '../../src/client';
import { ShareDraftPicker } from '../../src/editor/collaboration/ShareDraftPicker';

const create = () => createRoot(document.body.appendChild(document.createElement('div')));
let root: ReturnType<typeof create>;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  root = create();
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  vi.unstubAllGlobals();
});

const submit = () => [...document.querySelectorAll('button')].find(el => el.textContent === '共享所选草稿')!;
it('只提交用户选择的窗口草稿及当时修订，重名也能区分', async () => {
  const drafts = ['a', 'b'].map(id => ({
    name: '同名效果', packageId: 'package.' + id, draftId: id, draftRevision: 'revision-' + id, exportId: 'demo',
  }));
  const client = { drafts: { list: async () => ({ drafts }) } } as unknown as MakoClient;
  const onSelect = vi.fn();
  await act(async () => root.render(<ShareDraftPicker client={client} onSelect={onSelect} onCancel={vi.fn()} busy={false} />));
  expect(submit().disabled).toBe(true);
  const row = document.querySelectorAll<HTMLElement>('.recovery-item')[1]!;
  await act(async () => { row.click(); });
  expect(onSelect).not.toHaveBeenCalled();
  await act(async () => { submit().click(); });
  expect(onSelect).toHaveBeenCalledExactlyOnceWith('b', 'revision-b');
});

it('没有可共享的草稿时不显示历史草稿，也不能提交', async () => {
  const client = { drafts: { list: async () => ({ drafts: [] }) } } as unknown as MakoClient;
  await act(async () => root.render(<ShareDraftPicker client={client} onSelect={vi.fn()} onCancel={vi.fn()} busy={false} />));
  expect(document.body.textContent).toContain('当前窗口没有草稿');
  expect(submit().disabled).toBe(true);
});
