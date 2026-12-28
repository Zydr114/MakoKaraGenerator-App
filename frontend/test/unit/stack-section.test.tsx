// @vitest-environment happy-dom
import { emptySong } from '../support/empty-song';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildOrchestration, containersOf, insertionParent, isPlainGroup, moveTargets, reorderPlan, roleText } from '../../src/editor/model/orchestration';
import { GeometrySection, type PropertyActions } from '../../src/editor/orchestration/PropertySections';
import { StackSection } from '../../src/editor/orchestration/StackSection';
import { revision, type OrchestrationNode, type StackLayoutSpec } from '../../src/protocol';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const node = (id: string, parentId?: string): OrchestrationNode => ({
  id, parentId: parentId ?? null, placement: { x: 0.5, y: 0.5, anchor: 'Center', scale: 1, rotationDegrees: 0 },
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
beforeEach(() => {
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  actions = { block: undefined, busy: false, supportsParagraphs: true, supportsStack: true, run: vi.fn().mockResolvedValue('applied') };
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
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

  it('更改方向保留间距和对齐，关闭堆叠明确传 null', async () => {
    await act(async () => root.render(<StackSection node={parent} actions={actions} />));
    const buttons = host.querySelectorAll<HTMLButtonElement>('.seg-btn');
    await act(async () => buttons[1]!.click());
    expect(actions.run).toHaveBeenCalledWith({
      type: 'orchestration.setStack', containerId: parent.id, stack: { ...stack, direction: 'Horizontal' },
    }, expect.any(String));
    await act(async () => host.querySelector<HTMLButtonElement>('.switch-btn')!.click());
    expect(actions.run).toHaveBeenLastCalledWith({
      type: 'orchestration.setStack', containerId: parent.id, stack: null,
    }, expect.any(String));
  });

  it('堆叠子节点只编辑旋转、缩放、锚点和尺寸，脱离堆叠恢复坐标', async () => {
    await act(async () => root.render(<GeometrySection model={model} node={child} actions={actions} />));
    expect(host.querySelectorAll('.node-placement .num')).toHaveLength(2);
    expect(host.querySelectorAll('.node-reference .num')).toHaveLength(2);
    await act(async () => root.render(<GeometrySection model={model} node={parent} actions={actions} />));
    expect(host.querySelectorAll('.node-placement .num')).toHaveLength(4);
  });
});
