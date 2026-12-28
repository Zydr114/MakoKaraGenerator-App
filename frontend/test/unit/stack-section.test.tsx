// @vitest-environment happy-dom
import { emptySong } from '../support/empty-song';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildOrchestration, containersOf, insertionParent, isPlainGroup, moveTargets, reorderPlan, roleText } from '../../src/editor/model/orchestration';
import { GeometrySection, type PropertyActions } from '../../src/editor/orchestration/PropertySections';
import { AlignmentGrid } from '../../src/editor/orchestration/AlignmentGrid';
import { StackSection, stackDropOrder } from '../../src/editor/orchestration/StackSection';
import { nodeBlocks, type StructureActions } from '../../src/editor/orchestration/StructurePane';
import { createBlock } from '../../src/editor/text-blocks/draft';
import { revision, type OrchestrationNode, type StackLayoutSpec } from '../../src/protocol';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const node = (id: string, parentId?: string): OrchestrationNode => ({
  id, name: id, parentId: parentId ?? null, placement: { x: 0.5, y: 0.5, anchor: 'Center', scale: 1, rotationDegrees: 0 },
  referenceRect: { widthRatio: 0.4, heightRatio: 0.25 },
});
const stack: StackLayoutSpec = { direction: 'Vertical', mainAlign: 'End', crossAlign: 'Center', gapPx: 15, paddingPx: 6 };
const parent = node('parent', 'root');
const child = node('child', 'parent');
const nodes = [node('root'), parent, child, node('sibling', 'parent'), node('free')];
parent.layout = { kind: 'Stack', stack, safeArea: { left: 0, top: 0, right: 1, bottom: 1 }, maxWidthRatio: 1, slotIds: [] };
const model = buildOrchestration({
  ...emptySong(),
  protocolVersion: '1', projectSessionId: 'p', projectRevision: revision('1'), nodes,
  programs: [{ id: 'prog', branchId: 'primary', rootContainerId: 'root', defaultContainerId: 'regular', paragraphs: null }],
});
let host: HTMLDivElement;
let root: Root;
let actions: PropertyActions;
let structure: StructureActions;
const button = (label: string) => host.querySelector<HTMLButtonElement>('button[aria-label="' + label + '"]')!;
beforeEach(() => {
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  actions = { block: undefined, busy: false, supportsParagraphs: true, supportsStack: true, run: vi.fn().mockResolvedValue('applied') };
  structure = {
    block: undefined, busy: false, blocks: id => nodeBlocks(model, id, nodes, () => undefined),
    onNew: vi.fn(), onCopy: vi.fn(), onReorder: vi.fn(), onMove: vi.fn(), onRemove: vi.fn(), onRename: vi.fn(), onAddSlot: vi.fn(),
  };
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe('九宫格对齐', () => {
  it('键盘移动只改变焦点，选择后才按屏幕方向同时提交两轴', async () => {
    const onChange = vi.fn();
    await act(async () => root.render(<AlignmentGrid label="对齐" horizontal="Start" vertical="Center"
      disabled={false} onChange={onChange} />));
    const first = host.querySelector<HTMLButtonElement>('button[aria-pressed=true]')!;
    expect(first.getAttribute('aria-label')).toBe('左侧居中');
    await act(async () => first.focus());
    for (const key of ['ArrowUp', 'ArrowRight', 'ArrowRight', 'ArrowRight']) {
      await act(async () => document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key })));
    }
    expect(document.activeElement?.getAttribute('aria-label')).toBe('右上角');
    expect(onChange).not.toHaveBeenCalled();
    await act(async () => (document.activeElement as HTMLButtonElement).click());
    expect(onChange).toHaveBeenCalledWith('End', 'Start');
  });

  it('自由位置没有高亮，禁用时所有格子不可用', async () => {
    await act(async () => root.render(<AlignmentGrid label="画面位置" horizontal="Center" vertical="Center"
      active={false} disabled onChange={vi.fn()} />));
    expect(host.querySelector('[aria-pressed=true]')).toBeNull();
    expect(host.querySelectorAll('button:disabled')).toHaveLength(9);
  });
});

describe('堆叠容器', () => {
  it('可作为父级和排序目标，但不参与歌词容器或轮换槽位选择', () => {
    expect(roleText(model, parent)).toBe('堆叠');
    expect(containersOf(model, model.programs[0]!)).toEqual([]);
    expect(isPlainGroup(model, parent)).toBe(false);
    expect(moveTargets(model, 'free', nodes).groups).toContain(parent);
    expect(insertionParent(model, parent.id, undefined)).toBe(parent.id);
    expect(reorderPlan(model, child.id, 1)).toEqual({ command: {
      type: 'orchestration.reorderChildren', parentId: parent.id, orderedIds: ['sibling', 'child'],
    } });
  });

  it('更改方向保留间距和屏幕对齐方向，关闭堆叠明确传 null', async () => {
    await act(async () => root.render(<StackSection node={parent} actions={actions} />));
    const buttons = host.querySelectorAll<HTMLButtonElement>('.seg-btn');
    await act(async () => buttons[1]!.click());
    expect(actions.run).toHaveBeenCalledWith({
      type: 'orchestration.setStack', containerId: parent.id, stack: { ...stack, direction: 'Horizontal', mainAlign: 'Center', crossAlign: 'End' },
    }, expect.any(String));
    await act(async () => host.querySelector<HTMLButtonElement>('.switch-btn')!.click());
    expect(actions.run).toHaveBeenLastCalledWith({
      type: 'orchestration.setStack', containerId: parent.id, stack: null,
    }, expect.any(String));
  });

  it('横排下单击九宫格，同时写入横向主轴和纵向交叉轴', async () => {
    const horizontal = { ...parent, layout: { ...parent.layout!, stack: { ...stack, direction: 'Horizontal' as const } } };
    await act(async () => root.render(<StackSection node={horizontal} actions={actions} />));
    expect(button('右侧居中').getAttribute('aria-pressed')).toBe('true');
    await act(async () => button('左下角').click());
    expect(actions.run).toHaveBeenCalledWith({
      type: 'orchestration.setStack', containerId: parent.id, stack: { ...stack, direction: 'Horizontal', mainAlign: 'Start', crossAlign: 'End' },
    }, expect.any(String));
  });

  it('子项按参考框列出，可单独选中或上移，首尾禁用越界操作', async () => {
    const onSelect = vi.fn(), onAddText = vi.fn();
    await act(async () => root.render(<StackSection node={parent} actions={actions} model={model} structure={structure}
      onSelect={onSelect} onAddText={onAddText} onReorderChildren={vi.fn()} />));
    expect([...host.querySelectorAll('.stack-name')].map(el => el.textContent)).toEqual(['child', 'sibling']);
    expect(host.querySelector('.stack-size')?.textContent).toBe('40% × 25%');
    expect(host.querySelectorAll('.drag')).toHaveLength(2);
    expect(button('上移child').disabled).toBe(true);
    expect(button('下移sibling').disabled).toBe(true);
    await act(async () => button('上移sibling').click());
    expect(structure.onReorder).toHaveBeenCalledWith('sibling', -1);
    expect(onSelect).not.toHaveBeenCalled();
    await act(async () => host.querySelector<HTMLElement>('.stack-name')!.click());
    expect(onSelect).toHaveBeenCalledWith('child');
    await act(async () => host.querySelector<HTMLButtonElement>('.stack-add button')!.click());
    expect(onAddText).toHaveBeenCalledTimes(1);
  });

  it('移入已有对象时排除根、自己和已经在组内的子项', async () => {
    const onMoveHere = vi.fn();
    await act(async () => root.render(<StackSection node={parent} actions={actions} model={model} structure={structure}
      onMoveHere={onMoveHere} />));
    await act(async () => host.querySelector<HTMLButtonElement>('.stack-add button:last-child')!.click());
    const items = document.querySelectorAll<HTMLElement>('[role=menuitem]');
    expect(items).toHaveLength(1);
    expect(items[0]!.textContent).toContain('free');
    await act(async () => items[0]!.click());
    expect(onMoveHere).toHaveBeenCalledWith('free');
  });

  it('只读时可查看子项，禁用修改和拖动', async () => {
    const onSelect = vi.fn();
    await act(async () => root.render(<StackSection node={parent} actions={{ ...actions, block: '只读' }} model={model}
      structure={structure} onSelect={onSelect} onReorderChildren={vi.fn()} onMoveHere={vi.fn()} onAddText={vi.fn()} />));
    expect(host.querySelectorAll('.stack-add button:disabled')).toHaveLength(2);
    expect(button('上移sibling').disabled).toBe(true);
    expect(host.querySelector('.drag')).toBeNull();
    await act(async () => host.querySelector<HTMLElement>('.stack-name')!.click());
    expect(onSelect).toHaveBeenCalledWith('child');
  });

  it('等待上次提交时不能再次提交排序或切换子项，完成后恢复', async () => {
    const onSelect = vi.fn(), onReorderChildren = vi.fn();
    const render = (busy: boolean) => act(async () => root.render(<StackSection node={parent} actions={{ ...actions, busy }}
      model={model} structure={structure} onSelect={onSelect} onReorderChildren={onReorderChildren} />));
    await render(false);
    await render(true);
    expect(button('上移sibling').disabled).toBe(true);
    await act(async () => host.querySelector<HTMLElement>('.stack-name')!.click());
    expect(onSelect).not.toHaveBeenCalled();
    await render(false);
    expect(button('上移sibling').disabled).toBe(false);
  });

  it('拖动通过完整的同级顺序一次移到目标位置，原位或失效目标不写入', () => {
    const items = [node('a'), node('b'), node('c')];
    expect(stackDropOrder(items, ['a'], 'c', 'after')).toEqual(['b', 'c', 'a']);
    expect(stackDropOrder(items, ['c'], 'a', 'before')).toEqual(['c', 'a', 'b']);
    expect(stackDropOrder(items, ['a'], 'a', 'after')).toBeUndefined();
    expect(stackDropOrder(items, ['b'], 'a', 'after')).toBeUndefined();
    expect(stackDropOrder(items, ['a', 'unknown'], 'c', 'after')).toBeUndefined();
    expect(stackDropOrder(items, ['c'], 'unknown', 'before')).toBeUndefined();
  });

  it('嵌套容器按未变换的本地尺寸检查旋转后的隐藏子项，单项不计算额外间距', async () => {
    const block = createBlock('corner', 1080).textBlock;
    const item = { ...child, textBlock: { ...block, enabled: false } };
    const render = (rotationDegrees: number) => {
      const rotated = { ...item, placement: { ...item.placement, rotationDegrees, scale: 1.25 } };
      const one = { ...model, children: new Map(model.children).set(parent.id, [rotated]) };
      return act(async () => root.render(<StackSection node={parent} actions={actions} model={one}
        canvasSize={{ width: 1920, height: 1080 }} />));
    };
    await render(0);
    expect(host.textContent).toContain('隐藏');
    expect(host.textContent).toContain('仍占位');
    expect(host.textContent).toContain('添加第二项后间距生效');
    expect(host.querySelector('[role=alert]')).toBeNull();
    await render(90);
    expect(host.querySelector('[role=alert]')?.textContent).toContain('超出组框');
  });

  it('堆叠子节点只编辑旋转、缩放、锚点和尺寸，脱离堆叠恢复坐标', async () => {
    await act(async () => root.render(<GeometrySection model={model} node={child} actions={actions} />));
    expect(host.querySelectorAll('.node-placement .num')).toHaveLength(2);
    expect(host.querySelectorAll('.node-reference .num')).toHaveLength(2);
    await act(async () => root.render(<GeometrySection model={model} node={parent} actions={actions} />));
    expect(host.querySelectorAll('.node-placement .num')).toHaveLength(4);
  });
});
