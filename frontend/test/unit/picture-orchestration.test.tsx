// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildContentTracks } from '../../src/editor/model/unified-tracks';
import { markBands, packContent } from '../../src/editor/timeline/track-layout';
import { indexApplications } from '../../src/editor/model/preset-applications';
import { LINE_PRESENTATION_READ, ORCHESTRATION_READ, OrchestrationStore } from '../../src/editor/orchestration/orchestration-store';
import { usePictureOrchestration, type PictureOrchestrationOptions } from '../../src/editor/orchestration/OrchestrationPanels';
import type { EditorSession } from '../../src/editor/session/editor-session';
import type { OrchestrationClip, OrchestrationNode } from '../../src/protocol';
import { fakeSession, LINES } from '../support/appearance';
import { emptySong } from '../support/empty-song';

const placement = { x: .5, y: .5, anchor: 'Center', rotationDegrees: 0, scale: 1 };
const node = (id: string): OrchestrationNode => ({ id, placement, referenceRect: { widthRatio: 1, heightRatio: 1 } });
const clips: OrchestrationClip[] = [
  { id: 'a', name: '第一段', lineIds: ['l1', 'l2'], containerId: 'regular' },
  { id: 'b', name: '第二段', lineIds: ['l4'], containerId: 'regular' },
];
const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const dispose of cleanup.splice(0)) dispose();
  vi.unstubAllGlobals();
});

async function mount(readOnly = false) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const lines = LINES.map((line, i) => ({ ...line, startUs: i * 1_000_000, endUs: (i + 1) * 1_000_000 }));
  const fake = fakeSession({
    lines, readOnly, supports: feature => feature === ORCHESTRATION_READ || feature === LINE_PRESENTATION_READ,
    projects: {
      orchestration: async (projectSessionId, projectRevision) => ({
        ...emptySong(), projectSessionId, projectRevision, protocolVersion: '1',
        nodes: [node('root'), { ...node('stack'), parentId: 'root',
          layout: { kind: 'Stack', safeArea: { left: 0, top: 0, right: 1, bottom: 1 }, maxWidthRatio: 1, slotIds: [] } },
          { ...node('child'), parentId: 'stack' }, { ...node('regular'), parentId: 'root',
          layout: { kind: 'Auto', safeArea: { left: 0, top: 0, right: 1, bottom: 1 }, maxWidthRatio: 1, slotIds: [] } }],
        programs: [{ id: 'p', branchId: 'main', rootContainerId: 'root', defaultContainerId: 'regular', paragraphs: null, clips,
          leadIns: [{ id: 'intro', enabled: true, targetLineId: 'l2', origin: 'Manual', startUs: '0', endUs: '1000000', durationUs: '1000000' }] }],
      }),
      linePresentation: async (projectSessionId, projectRevision, branchId, lineId) => ({
        projectSessionId, projectRevision, branchId, lineId, protocolVersion: '1',
        localTransform: { offsetXRatio: 0, offsetYRatio: -.04, rotationDegrees: 5, scale: 1.25 },
      }),
    },
  });
  const session = Object.assign(fake.session, { linesOf: () => lines, undoRevisionAfter: () => undefined }) as unknown as EditorSession;
  const store = new OrchestrationStore(fake.client, session);
  const options: PictureOrchestrationOptions = {
    selectedClipIds: [],
    onRevealNode: vi.fn(), onSelectClips: vi.fn(), onSelectClipLines: vi.fn(), onSelectBranch: vi.fn(), onSelectNode: vi.fn(),
    onClearLines: vi.fn(), onSelectLeadInStyle: vi.fn(), onSelectLeadIn: vi.fn(),
    applications: indexApplications([{
      applicationId: 'app', target: { kind: 'node', nodeId: 'regular', includeDescendants: true }, targetValid: true, enabled: true,
      snapshot: { templateId: 't', name: '海蓝', kind: 'line', properties: [], hasEffectRecipes: false,
        hasPackages: false, hasPackageMaterials: false, hasRecipeOverrides: false },
      source: { libraryId: null, revision: null, comparable: false, newVersionAvailable: null }, branchInputs: {},
    }]),
  };
  let parts: ReturnType<typeof usePictureOrchestration>;
  function View() {
    parts = usePictureOrchestration({
      session, store, audio: null, onOpenBlockAppearance: vi.fn(), onUndo: vi.fn(), onRedo: vi.fn(), onSave: vi.fn(),
    }, options);
    return <>{parts.structure}{parts.assignment}<div id="position">{parts.position}</div><div id="layout">{parts.layout}</div></>;
  }
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  cleanup.push(() => { act(() => root.unmount()); host.remove(); store.dispose(); fake.store.dispose(); });
  await act(async () => { root.render(<View />); });
  const button = (label: string) => [...host.querySelectorAll('button')].find(b => b.textContent === label || b.getAttribute('aria-label') === label)!;
  return { host, options, store, button, commands: fake.commands, get parts() { return parts; } };
}

describe('画面页复用编排', () => {
  it('结构与分配独立，节点的变换在常用区，参考框只在布局详情', async () => {
    const { host, store } = await mount();
    await act(async () => store.select('regular'));
    expect(host.querySelector('.orch-left:not(.picture-assignment) .assign')).toBeNull();
    expect(host.querySelector('.picture-assignment .assign')).toBeTruthy();
    expect(host.querySelector('[data-node-id="regular"] [title="模板：海蓝"]')).toBeTruthy();
    expect(host.querySelectorAll('#position .node-placement input')).toHaveLength(2);
    expect(host.querySelector('#position details:not([open])')?.textContent).toContain('锚点');
    expect(host.querySelector('#layout .node-reference')).toBeTruthy();
    expect(host.querySelector('.ihead, #layout .node-placement, #position .node-reference')).toBeNull();
  });

  it('自动排列的子项没有自由 X/Y，仍可在折叠区调旋转与缩放', async () => {
    const { host, store } = await mount();
    await act(async () => store.select('child'));
    expect(host.querySelector('#position .node-placement')).toBeNull();
    expect(host.querySelector('#position')?.textContent).toContain('父级自动排列');
    expect(host.querySelectorAll('#position details input')).toHaveLength(2);
  });

  it('单句微调与画布使用同一份展示参数，检查器保留注音和前奏', async () => {
    const page = await mount();
    await act(async () => page.store.clickLine('l2', false));
    expect(page.parts.canvasProps.line).toMatchObject({ lineId: 'l2', transform: { offsetYRatio: -.04 }, ready: true });
    const visible = page.host.querySelectorAll<HTMLInputElement>('#position .line-transform input');
    expect([...visible].map(field => field.value)).toEqual(['0', '-4']);
    const more = page.host.querySelector<HTMLDetailsElement>('#position details')!;
    expect(more.open).toBe(false);
    expect(more.querySelector('summary')?.textContent).toContain('5° · 1.25×');
    expect(more.querySelectorAll('input')).toHaveLength(2);
    expect(page.host.querySelector('#layout .line-transform, #layout .ihead')).toBeNull();
    expect(page.host.querySelector('#layout')?.textContent).toContain('注音');
    await act(async () => page.button('查看前奏').click());
    expect(page.options.onSelectLeadIn).toHaveBeenCalledWith('intro');
  });

  it('收起变换时输入 Y 百分比，保留旋转和缩放，合成一条命令', async () => {
    const page = await mount();
    await act(async () => page.store.clickLine('l2', false));
    const y = page.host.querySelectorAll<HTMLInputElement>('#position .line-transform input')[1]!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(y, '-6');
      y.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      y.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    expect(page.commands).toEqual([{
      type: 'orchestration.setLineLocalTransform', branchId: 'main', lineId: 'l2',
      transform: { offsetXRatio: 0, offsetYRatio: -.06, rotationDegrees: 5, scale: 1.25 },
    }]);
  });

  it('单句复位清除整个变换，折叠开关本身不写入工程', async () => {
    const page = await mount();
    await act(async () => page.store.clickLine('l2', false));
    const more = page.host.querySelector<HTMLDetailsElement>('#position details')!;
    await act(async () => { more.open = true; });
    expect(page.commands).toHaveLength(0);
    await act(async () => page.button('清除本句微调').click());
    expect(page.commands).toEqual([{ type: 'orchestration.setLineLocalTransform', branchId: 'main', lineId: 'l2', transform: null }]);
  });

  it('只读工程在常用区说明原因，不必展开句子详情', async () => {
    const page = await mount(true);
    await act(async () => page.store.clickLine('l2', false));
    expect(page.host.querySelector('#position .property-block')?.textContent).toContain('只读');
    expect(page.button('清除本句微调').disabled).toBe(true);
    expect(page.host.querySelectorAll('#position input:disabled')).toHaveLength(4);
  });

  it('多选直接提供应用布局，沿用原始选择并移除检查器新建操作', async () => {
    const page = await mount();
    await act(async () => page.store.selectLines(['l1', 'l3'], false));
    const editor = page.host.querySelector('#layout')!;
    expect(editor.textContent).toContain('不连续');
    expect(editor.textContent).not.toContain('新建片段');
    await act(async () => page.button('应用布局…').click());
    expect(page.store.state.layoutTarget?.selectedIds).toEqual(['l1', 'l3']);
    expect(page.commands).toEqual([]);
  });

  it('试看阻止布局时，批量入口保留原因', async () => {
    const page = await mount();
    page.options.layoutRestriction = '请先退出模板试看。';
    await act(async () => page.store.selectLines(['l1', 'l2'], false));
    expect(page.host.querySelector('#layout')?.textContent).toContain('请先退出模板试看');
    expect(page.button('应用布局…').disabled).toBe(true);
  });

  it('片段关联容器不能直接操作，两个显式按钮分别选中容器或歌词', async () => {
    const page = await mount();
    page.options.selectedClipIds = ['a'];
    await act(async () => page.store.selectClip('a'));
    expect(page.host.querySelector('.orch-left [aria-label="复制"]')).toBeNull();
    expect(page.button('更多结构操作')).toBeTruthy();
    const remove = vi.spyOn(page.store, 'removeNode');
    page.parts.onDelete();
    expect(remove).not.toHaveBeenCalled();
    expect(page.parts.position).toBeNull();
    await act(async () => page.button('查看布局').click());
    expect(page.options.onRevealNode).toHaveBeenCalledWith('regular');
    await act(async () => page.button('选中成员').click());
    expect(page.options.onSelectClipLines).toHaveBeenCalledWith(clips[0]);
    expect(page.button('调整范围…')).toBeTruthy();
    expect(page.button('更多片段操作')).toBeTruthy();
    expect(page.host.querySelector('#layout')?.textContent).not.toContain('删除片段');
  });

  it('检查器更多菜单仅显示次要片段操作，打开不会修改工程', async () => {
    const page = await mount();
    page.options.selectedClipIds = ['a'];
    await act(async () => page.store.selectClip('a'));
    await act(async () => page.button('更多片段操作').click());
    const menu = document.querySelector('[role="menu"]');
    expect(menu?.textContent).toContain('拆分…');
    expect(menu?.textContent).toContain('删除片段，保留歌词');
    expect(menu?.textContent).not.toContain('调整范围');
    expect(page.commands).toEqual([]);
  });

  it('在分配区 Ctrl 点选第二个片段，完整选区交由画面页接管', async () => {
    const page = await mount();
    page.options.selectedClipIds = ['a'];
    await act(async () => page.store.selectClip('a'));
    const second = page.host.querySelector('[data-clip-id="b"]')!;
    await act(async () => {
      second.dispatchEvent(new MouseEvent('click', { ctrlKey: true, bubbles: true, cancelable: true }));
    });
    expect(page.options.onSelectClips).toHaveBeenCalledWith(['a', 'b']);
  });

  it('前奏使用专属检查器，切换分配列表仍保留默认前奏样式目标', async () => {
    const page = await mount();
    await act(async () => page.store.selectLeadIn('intro'));
    expect(page.parts.position).toBeNull();
    expect(page.parts.canvasProps.leadIn?.id).toBe('intro');
    expect(page.host.querySelector('.assign-range')?.textContent).not.toContain('为这几句新建片段');
    expect(page.host.querySelector('.lead-in-inspector .ihead')?.textContent).toContain('前奏提示');
    const selected = page.host.querySelector('.lead-in-inspector')!;
    expect(selected.textContent).toContain('时长');
    expect(selected.textContent).toContain('样式来源');
    expect(selected.textContent).not.toContain('在“外观”');
    expect(selected.querySelector('.lead-in-style')).toBeNull();
    await act(async () => page.button('查看默认前奏倒计时样式').click());
    expect(page.options.onSelectLeadInStyle).toHaveBeenCalledOnce();
    await act(async () => page.store.selectLeadInStyle());
    await act(async () => page.host.querySelector<HTMLElement>('.assign-panels .seg-btn')!.click());
    expect(page.host.querySelector('.clip-list')).toBeTruthy();
    expect(page.host.querySelector('.lead-in-inspector .ihead')?.textContent).toContain('默认前奏倒计时样式');
    expect(page.parts.canvasProps.leadIn).toBeUndefined();
    const inspector = page.host.querySelector('.lead-in-inspector')!;
    expect(inspector.querySelector('.lead-in-presets')).toBeTruthy();
    expect(inspector.querySelector('[aria-label="样式来源"]')).toBeNull();
    const groups = [...inspector.querySelectorAll<HTMLDetailsElement>('.lead-in-style > details')];
    expect(groups.every(group => !group.open)).toBe(true);
    expect(groups.map(group => group.querySelector('summary')?.textContent)).toEqual([
      '定位与留存行首内联', '图形与尺寸音量柱', '前奏倒计时动画闪烁后逐个点亮', '外观与特效联动继承歌词外观',
    ]);
    expect(groups[2]?.textContent).toContain('时序微调');
  });

  it('多片段隐藏单片段动作，时间轨和循环合并成员句且不高亮间隔句', async () => {
    const page = await mount();
    page.options.selectedClipIds = ['a', 'b'];
    await act(async () => page.store.selectClip('b'));
    expect(page.parts.position).toBeNull();
    expect(page.parts.layout).toBeNull();
    const tracks = buildContentTracks(page.parts.state, page.parts.view.model);
    const content = markBands(packContent(tracks, 0), page.parts.selectedBands);
    const clips = content.find(item => item.track.id === 'clip:main');
    expect(clips?.bandRows.flat().filter(b => b.selected).map(b => b.id)).toEqual(['a', 'b']);
    expect([...page.parts.marked]).toEqual(['l1', 'l2', 'l4']);
    expect(page.parts.loopSpan).toEqual({ startUs: 0, endUs: 4_000_000 });
    expect(page.host.querySelectorAll('.clip-list [aria-selected=true]')).toHaveLength(2);
    await act(async () => page.button('取消选中片段').click());
    expect(page.options.onClearLines).toHaveBeenCalledOnce();
  });
});
