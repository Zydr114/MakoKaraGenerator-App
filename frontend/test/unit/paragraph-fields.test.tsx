// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ParagraphFields, type PropertyActions } from '../../src/editor/orchestration/PropertySections';
import type { OrchestrationProgram } from '../../src/protocol';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const program: OrchestrationProgram = {
  id: 'program/p', branchId: 'p', rootContainerId: 'root', defaultContainerId: 'regular',
  paragraphs: { gapThresholdUs: '3000001', leadUs: '1234567' },
};
let root: Root;
let host: HTMLDivElement;
let actions: PropertyActions;

beforeEach(() => {
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  actions = { block: undefined, busy: false, supportsParagraphs: true, run: vi.fn().mockResolvedValue('applied') };
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

async function render(source = program) {
  await act(async () => root.render(<ParagraphFields program={source} actions={actions} />));
  return host.querySelector<HTMLButtonElement>('.switch-btn')!;
}

async function edit(field: HTMLInputElement, text: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, text);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => { field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
}

describe('来源自动分段', () => {
  it('关闭显式传 null，重新开启提交默认阈值和提前量', async () => {
    const toggle = await render();
    await act(async () => toggle.click());
    expect(actions.run).toHaveBeenCalledWith({ type: 'orchestration.setParagraphs', branchId: 'p', paragraphs: null }, expect.any(String));
    await render({ ...program, paragraphs: null });
    expect(host.querySelector('.g2')).toBeNull();
    await act(async () => toggle.click());
    expect(actions.run).toHaveBeenCalledWith({
      type: 'orchestration.setParagraphs', branchId: 'p', paragraphs: { gapThresholdUs: '8000000', leadUs: '0' },
    }, expect.any(String));
  });

  it('只接受正阈值和非负提前量，提交时保留另一项的微秒精度', async () => {
    await render();
    const fields = host.querySelectorAll<HTMLInputElement>('.g2 input');
    expect([...fields].map(field => field.value)).toEqual(['3.000001', '1.234567']);
    await edit(fields[0]!, '0');
    await edit(fields[1]!, '-1');
    await edit(fields[0]!, '9223372036854.775808');
    expect(actions.run).not.toHaveBeenCalled();
    await edit(fields[0]!, '4.000001');
    expect(actions.run).toHaveBeenCalledWith({
      type: 'orchestration.setParagraphs', branchId: 'p', paragraphs: { gapThresholdUs: '4000001', leadUs: '1234567' },
    }, expect.any(String));
    await edit(fields[1]!, '0');
    expect(actions.run).toHaveBeenCalledWith({
      type: 'orchestration.setParagraphs', branchId: 'p', paragraphs: { gapThresholdUs: '3000001', leadUs: '0' },
    }, expect.any(String));
  });

  it('旧后端、只读、写入中均不可编辑', async () => {
    for (const block of [{ supportsParagraphs: false }, { block: '只读' }, { busy: true }]) {
      actions = { block: undefined, busy: false, supportsParagraphs: true, run: actions.run, ...block };
      const toggle = await render();
      expect(toggle.hasAttribute('data-disabled')).toBe(true);
      expect([...host.querySelectorAll<HTMLInputElement>('.g2 input')].every(field => field.disabled)).toBe(true);
      await act(async () => toggle.click());
      expect(actions.run).not.toHaveBeenCalled();
    }
  });
});
