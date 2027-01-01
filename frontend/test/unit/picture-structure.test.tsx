// @vitest-environment happy-dom
import { act, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { revision, type OrchestrationNode } from '../../src/protocol';
import { buildOrchestration, structureSections } from '../../src/editor/model/orchestration';
import { nodeBlocks, StructurePane } from '../../src/editor/orchestration/StructurePane';
import { ToastHost } from '../../src/editor/ui/feedback';
import { emptySong } from '../support/empty-song';

type Props = ComponentProps<typeof StructurePane>;
const node = (id: string, name: string, parentId?: string): OrchestrationNode => ({
  id, name, ...(parentId && { parentId }), referenceRect: { widthRatio: 1, heightRatio: 1 },
  placement: { x: .5, y: .5, anchor: 'Center', rotationDegrees: 0, scale: 1 },
});
const nodes = [node('root', '画面'), node('a', '主唱', 'root'), node('b', '和声', 'root'), node('c', '字幕', 'b')];
const model = buildOrchestration({
  ...emptySong(), projectSessionId: 's1', projectRevision: revision('1'), protocolVersion: '1', nodes,
  programs: [{ id: 'p', branchId: 'main', rootContainerId: 'root', defaultContainerId: 'a', paragraphs: null }],
});
const get = (selector: string) => document.querySelector<HTMLElement>(selector)!;
const row = (id: string) => get(`[data-node-id="${id}"]`).closest<HTMLElement>('.tree-row')!;
const item = (id: string) => get(`[role=menuitem][data-key="${id}"]`);
const click = (el: HTMLElement) => act(async () => el.click());
const more = () => click(get('[aria-label="更多结构操作"]'));
const press = (el: HTMLElement, key: string) => act(async () => {
  el.dispatchEvent(new KeyboardEvent('keydown', { key, shiftKey: key === 'F10', bubbles: true, cancelable: true }));
});
const rightClick = (el: HTMLElement) => act(async () => {
  el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 64, clientY: 40, button: 2 }));
});
let host: HTMLElement;
let root: Root;
let props: Props;
async function render(overrides: Partial<Props> = {}) {
  props = { ...props, ...overrides };
  await act(async () => root.render(<><StructurePane {...props} /><ToastHost /></>));
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  const branches = [{ id: 'main', name: '主歌词', role: 'primary' as const, timingMode: 'independent' as const, lineCount: 0 }];
  props = {
    picture: true, revision: model.revision, actionNodeId: 'a',
    view: { status: 'ready', model, branchId: 'main', selectedId: 'a' }, onSelect: vi.fn(), onRetry: vi.fn(),
    actions: {
      block: undefined, busy: false, blocks: id => nodeBlocks(model, id, nodes, () => '主歌词'),
      onNew: vi.fn(), onCopy: vi.fn(), onReorder: vi.fn(), onMove: vi.fn(), onRemove: vi.fn(), onRename: vi.fn(), onAddSlot: vi.fn(),
    },
    sections: structureSections(model, branches), branches, applications: undefined, songInfoAction: null, assignment: null,
  };
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe('画面结构就地操作', () => {
  it('右键与菜单命令锁定触发行，临时高亮不会迁移选择', async () => {
    await render();
    expect(get('[aria-label="复制"]')).toBeNull();
    await rightClick(get('[data-node-id="b"] .node-name'));
    expect(get('.menu-head').textContent).toBe('和声');
    expect(row('b').querySelector('[data-menu-target]')).toBeTruthy();
    expect(row('a').getAttribute('aria-selected')).toBe('true');
    expect(item('down').getAttribute('aria-disabled')).toBe('true');
    expect(item('down').querySelector('.menu-desc')?.textContent).toBeTruthy();
    expect(item('remove').textContent).toContain('删除「和声」…');
    await click(item('up'));
    expect(props.actions.onReorder).toHaveBeenCalledExactlyOnceWith('b', -1);
    expect(props.onSelect).not.toHaveBeenCalled();
    expect(get('[data-menu-target]')).toBeNull();
  });

  it.each(['F10', 'ContextMenu'])('键盘 %s 聚焦行弹出，Esc 恢复焦点并保留原选区', async key => {
    await render();
    await act(async () => row('b').focus());
    await press(row('b'), key);
    expect(get('[role=menu]').getAttribute('aria-label')).toContain('和声');
    await press(item('copy'), 'Escape');
    expect(get('[role=menu]')).toBeNull();
    await vi.waitFor(() => expect(document.activeElement === row('b')).toBe(true));
    const del = new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true });
    await act(async () => { row('b').dispatchEvent(del); });
    expect(del.defaultPrevented).toBe(true);
    expect(props.onSelect).not.toHaveBeenCalled();
  });

  it('更多只操作明确选中的节点，空白和关联容器只提供新建', async () => {
    await render();
    await more();
    expect(item('remove').textContent).toContain('默认容器');
    expect(item('remove').getAttribute('aria-disabled')).toBe('true');
    await click(item('copy'));
    expect(props.actions.onCopy).toHaveBeenCalledExactlyOnceWith('a');
    await rightClick(get('.structure-scroll'));
    expect(document.querySelectorAll('[role=menuitem]')).toHaveLength(1);
    await click(item('new'));
    expect(props.actions.onNew).toHaveBeenCalledOnce();
    await render({ actionNodeId: undefined, view: { ...props.view, selectedClipId: 'clip' } });
    await more();
    expect(item('new')).toBeTruthy();
    expect(item('remove')).toBeNull();
  });

  it('原生文字编辑菜单不被结构菜单覆盖', async () => {
    await render();
    const input = row('a').appendChild(document.createElement('input'));
    await rightClick(input);
    expect(get('[role=menu]')).toBeNull();
    input.remove();
  });

  it('只读时写操作不可用且说明原因', async () => {
    await render({ actions: { ...props.actions, block: '工程只读' } });
    await rightClick(row('b'));
    expect(item('copy').textContent).toContain('工程只读');
    expect(item('copy').getAttribute('aria-disabled')).toBe('true');
    await click(item('copy'));
    expect(props.actions.onCopy).not.toHaveBeenCalled();
  });

  it('删除确认显示整个子树的节点数，并在确认后只删除触发目标', async () => {
    await render();
    await rightClick(row('b'));
    await click(item('remove'));
    expect(props.actions.onRemove).not.toHaveBeenCalled();
    expect(get('[role=alertdialog]').textContent).toContain('共 2 个节点');
    await click(get('[role=alertdialog] .danger'));
    expect(props.actions.onRemove).toHaveBeenCalledExactlyOnceWith('b');
  });

  it('版本、来源或选择改变时关闭菜单或确认框，提示重新选择', async () => {
    await render();
    await rightClick(row('b'));
    await render({ actionNodeId: 'b', view: { ...props.view, selectedId: 'b' } });
    expect(get('[role=menu]')).toBeNull();
    expect(get('.toast').textContent).toContain('重新选择');
    await more();
    await render({ view: { ...props.view, branchId: 'different' } });
    expect(get('[role=menu]')).toBeNull();
    await more();
    await click(item('remove'));
    await render({ revision: revision('2') });
    expect(get('[role=alertdialog]')).toBeNull();
    expect(props.actions.onRemove).not.toHaveBeenCalled();
  });

  it('独立编排页保留工具栏、复制按钮和原菜单', async () => {
    await render({ picture: false });
    await rightClick(row('b'));
    expect(get('[role=menu]')).toBeNull();
    await click(get('[aria-label="复制"]'));
    expect(props.actions.onCopy).toHaveBeenCalledExactlyOnceWith('a');
    await click(get('[aria-label="结构操作"]'));
    expect(item('up')).toBeTruthy();
    expect(item('remove')).toBeTruthy();
  });
});
