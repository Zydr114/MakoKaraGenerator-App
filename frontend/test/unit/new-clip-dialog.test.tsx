// @vitest-environment happy-dom
import { emptySong } from '../support/empty-song';
import { act, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { revision } from '../../src/protocol';
import { buildOrchestration, lineRange } from '../../src/editor/model/orchestration';
import { NewClipDialog } from '../../src/editor/orchestration/NewClipDialog';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const lines = Array.from({ length: 6 }, (_, i) => ({
  id: 'l' + (i + 1), text: String(i + 1), branchId: 'primary', startUs: i * 1000, endUs: i * 1000 + 500, tokens: [], ruby: [],
}));
const model = buildOrchestration({
  ...emptySong(),
  projectSessionId: 'p1', projectRevision: revision('3'), protocolVersion: '1',
  nodes: [{
    id: 'root',
    placement: { x: 0.5, y: 0.5, anchor: 'Center', rotationDegrees: 0, scale: 1 },
    referenceRect: { widthRatio: 1, heightRatio: 1 },
    layout: { kind: 'Auto', safeArea: { left: 0, top: 0, right: 1, bottom: 1 }, maxWidthRatio: 0.9, slotIds: [] },
  }],
  programs: [{ id: 'program/primary', branchId: 'primary', rootContainerId: 'root', defaultContainerId: 'root', paragraphs: null }],
});

let root: Root;
let host: HTMLDivElement;

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

async function mount(ids: string[], overrides: Partial<ComponentProps<typeof NewClipDialog>> = {}) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const onCreate = vi.fn().mockResolvedValue(undefined);
  const props: ComponentProps<typeof NewClipDialog> = {
    open: true, model, revision: model.revision, program: model.programs[0], lines, range: lineRange(lines, ids),
    busy: false, branchName: '主歌词', onCreate, onClose: vi.fn(),
  };
  const render = async (updates: Partial<typeof props> = {}) => {
    Object.assign(props, updates);
    await act(async () => root.render(<NewClipDialog {...props} />));
  };
  await render(overrides);
  const fields = () => Array.from(document.querySelectorAll<HTMLInputElement>('.clip-range input'), (el) => el.value);
  const submit = () => document.querySelector<HTMLButtonElement>('.new-clip .dfoot button:last-child')!;
  return { fields, submit, render, onCreate };
}

describe('新建片段范围', () => {
  it('第 2、5 句不连续，明确扩展后才允许把中间两句放入片段', async () => {
    const { fields, submit, onCreate } = await mount(['l2', 'l5']);
    expect(fields()).toEqual(['', '']);
    expect(submit().disabled).toBe(true);
    expect(onCreate).not.toHaveBeenCalled();
    const extend = document.querySelector<HTMLButtonElement>('.new-clip .layout-alert button')!;
    expect(extend.textContent).toContain('扩展到第 2–5 句，含中间 2 句');
    await act(async () => extend.click());
    expect(fields()).toEqual(['2', '5']);
    expect(submit().disabled).toBe(false);
    await act(async () => submit().click());
    expect(onCreate).toHaveBeenCalledWith({ lineIds: ['l2', 'l3', 'l4', 'l5'], containerId: 'root', name: '' }, { first: 2, last: 5 });
  });

  it('画面页默认保留当前容器，创建分段不会自动切换到另一个布局', async () => {
    const current = buildOrchestration({
      ...emptySong(), projectSessionId: 'p1', projectRevision: revision('3'), protocolVersion: '1',
      nodes: [model.byId.get('root')!, { ...model.byId.get('root')!, id: 'other', parentId: 'root' }],
      programs: [...model.programs],
    });
    const { submit, onCreate } = await mount(['l1','l2'], { picture: true, model: current });
    expect(document.querySelector('.new-clip')?.textContent).toContain('保留当前默认布局');
    await act(async () => submit().click());
    expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({ containerId: 'root' }), { first: 1, last: 2 });
  });

  it('纯计时修订会复用编排模型，旧的范围也要失效', async () => {
    const { submit, render } = await mount(['l2', 'l3']);
    await render({ revision: revision('4') });
    expect(submit().disabled).toBe(true);
  });

  it('连续选区保留预填与直接创建，打开后选区消失必须重选', async () => {
    const { fields, submit, render, onCreate } = await mount(['l2', 'l3']);
    expect(fields()).toEqual(['2', '3']);
    expect(submit().disabled).toBe(false);
    await render({ range: undefined });
    expect(submit().disabled).toBe(true);
    expect(document.querySelector('.new-clip-block')?.textContent).toContain('重新打开');
    expect(onCreate).not.toHaveBeenCalled();
  });
});
