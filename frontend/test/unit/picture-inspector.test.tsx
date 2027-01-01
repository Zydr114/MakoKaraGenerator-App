// @vitest-environment happy-dom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ObservableValue, type MakoClient } from '../../src/client';
import { revision, type TemplateSummary } from '../../src/protocol';
import { usePictureAppearance, type AppearancePageProps, type ReturnTrial } from '../../src/editor/appearance/AppearancePanels';
import type { AudioController } from '../../src/editor/audio/audio-controller';
import { templateFacts } from '../../src/editor/connection';
import { TemplateLibraryStore } from '../../src/editor/library/template-library-store';
import { TemplateThumbnails } from '../../src/editor/library/template-thumbnails';
import { clipTarget, lineTarget, tokenTarget, type AppearanceTarget } from '../../src/editor/model/appearance-targets';
import { buildOrchestration } from '../../src/editor/model/orchestration';
import { emptySong } from '../support/empty-song';
import { OrchestrationStore } from '../../src/editor/orchestration/orchestration-store';
import type { EditorSession } from '../../src/editor/session/editor-session';
import { useObservable } from '../../src/editor/ui/hooks';
import { fakeSession, line, LINES, resolvedResponse, STYLE } from '../support/appearance';

let host: HTMLDivElement;
let root: Root;
const cleanups: (() => void)[] = [];
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  cleanups.splice(0).forEach(dispose => dispose());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const summary: TemplateSummary = {
  templateId: 'style', name: '副本', kind: 'line', templateRevision: 'v1',
  properties: ['sung.fill'], hasEffectRecipes: false, hasPackages: false, hasPackageMaterials: false,
};
const first = LINES[0]!;
const second = LINES[1]!;
const control = (label: string) => [...host.querySelectorAll<HTMLElement>('button,[role="tab"]')]
  .find(el => el.textContent?.trim() === label)!;
const click = (label: string) => act(async () => control(label).click());

async function mount(lines = LINES) {
  const { client, session, store, commands } = fakeSession({
    lines,
    supports: feature => feature.endsWith('style.read'),
    projects: {
      resolvedStyle: async (_, rev) => resolvedResponse(STYLE, rev),
      style: async (projectSessionId, target, projectRevision) => ({
        projectSessionId, target, projectRevision, staticHierarchy: STYLE, baseline: STYLE, local: [],
        hasPresetApplications: false, resolution: 'staticHierarchy', protocolVersion: '1',
      }),
    },
  });
  const editor = session as unknown as EditorSession;
  const orchestration = new OrchestrationStore(client, editor);
  const library = new TemplateLibraryStore({ templates: {
    listAll: async (libraryId: string) => ({ revision: 'r1', templates: libraryId === 'personal' ? [summary] : [] }),
  } } as unknown as MakoClient);
  await library.load();
  const thumbnails = new TemplateThumbnails(client);
  vi.spyOn(templateFacts, 'targetKeys').mockReturnValue({ status: 'ready', value: ['line'] });
  vi.spyOn(templateFacts, 'branchInputs').mockReturnValue({ status: 'ready', value: [] });
  vi.spyOn(store, 'canTrial', 'get').mockReturnValue(true);
  const still = vi.fn<MakoClient['preview']['renderCandidateStill']>().mockResolvedValue({ blob: new Blob() } as never);
  client.preview.renderCandidateStill = still;
  const audio = { pause: vi.fn(), playheadUs: () => 400, state: { durationUs: 4000 }, state$: new ObservableValue({ playing: false }) } as unknown as AudioController;
  const onTargets = vi.fn((targets: readonly AppearanceTarget[], anchor?: string) => store.projectTargets(targets, anchor));
  const done = vi.fn();
  const onRevealNode = vi.fn();
  const props: AppearancePageProps = {
    session: editor, store, orchestration, library, thumbnails, audio, onUndo: vi.fn(), onRedo: vi.fn(),
    onSave: vi.fn(), onEditCopy: vi.fn(), returnTrial: null, onReturnTrialDone: done,
  };
  function Workspace({ enabled, returnTrial }: { enabled: boolean; returnTrial: ReturnTrial | null }) {
    const { targets } = useObservable(store.state$);
    const lines = targets.every(t => t.kind === 'line');
    const [showingTrial, onShowTrial] = useState(false);
    const panels = usePictureAppearance({ ...props, returnTrial }, {
      enabled, showingTrial, onShowTrial, onTargets, onRevealNode,
      position: lines && targets.length === 1 && <span data-position>本句位置</span>,
      layout: (lines || targets[0]?.kind === 'clip') && <span data-layout>布局详情</span>,
    });
    return <>{panels.browser}{panels.inspector}{panels.dialogs}</>;
  }
  store.projectTargets([lineTarget(first)]);
  cleanups.push(() => store.dispose(), () => orchestration.dispose());
  const render = (enabled = true, returnTrial: ReturnTrial | null = null) =>
    act(async () => root.render(<Workspace enabled={enabled} returnTrial={returnTrial} />));
  await render();
  return { store, commands, session, render, audio, onTargets, still, done, orchestration, onRevealNode };
}

const active = () => host.querySelector<HTMLElement>('.picture-scroll')!;

it('同一选区的位置、模板和样式同时可用，展开详细属性不写入工程', async () => {
  const { commands, store } = await mount();
  expect(host.querySelectorAll('[role="tree"]')).toHaveLength(1);
  expect(host.querySelector('.picture-inspector [role="tablist"]')).toBeNull();
  const position = active().querySelector('[data-position]');
  expect(position).toBeTruthy();
  expect(active().querySelector('[data-layout]')).toBeNull();
  const choose = active().querySelector<HTMLButtonElement>('.template-grp .template-pick')!;
  expect(choose.getAttribute('aria-haspopup')).toBe('dialog');
  await act(async () => choose.click());
  expect(document.querySelector('.template-picker [role="dialog"] .template-card')).toBeTruthy();
  expect(active().querySelector('.template-card')).toBeNull();
  const cancel = [...document.querySelectorAll<HTMLButtonElement>('.template-picker button')].find(b => b.textContent === '取消')!;
  await act(async () => cancel.click());
  expect(document.querySelector('.template-picker')).toBeNull();
  expect(active().querySelector('.appearance-parameters, .basic-toolbar')).toBeNull();
  expect(active().querySelector('.picture-fills')).toBeTruthy();
  await click('填充详情');
  expect(active().querySelector('.picture-fills')).toBeNull();
  for (const path of ['typography.fontSizePx', 'typography.fontFamilyName', 'sung.fill', 'unsung.fill']) {
    expect(active().querySelectorAll('[data-property="' + path + '"]')).toHaveLength(1);
  }
  for (const label of ['句子信息、注音与前奏', '效果参数', '材质参数']) {
    await click(label);
    expect(control(label).getAttribute('aria-expanded')).toBe('true');
  }
  expect(active().querySelector('[data-layout]')).toBeTruthy();
  await click('句子信息、注音与前奏');
  expect(active().querySelector('[data-layout]')?.closest('[hidden]')).toBeTruthy();
  expect(active().querySelector('[data-position]')).toBe(position);
  expect(store.state.targets).toEqual([lineTarget(first)]);
  expect(commands).toEqual([]);
});

it('字级保留字体字号且不显示句位置，返回本句可以同时调位置和字号', async () => {
  const { store, onTargets } = await mount();
  await act(async () => store.projectTargets([tokenTarget(first, first.tokens[0]!.id)]));
  expect(active().querySelector('[data-position]')).toBeNull();
  expect([...active().querySelectorAll('[data-property^="typography."]')].map(el => el.getAttribute('data-property')))
    .toEqual(['typography.fontFamilyName', 'typography.fontSizePx']);
  await click('回到本句调整位置');
  expect(onTargets).toHaveBeenCalledWith([lineTarget(first)]);
  expect(active().querySelector('[data-position]')).toBeTruthy();
  expect(active().querySelector('[data-property="typography.fontSizePx"]')).toBeTruthy();
});

it('不适用的字段按选择隐藏，多选保留批量入口，切换选区回到常用属性', async () => {
  const { store, commands } = await mount();
  for (const target of [{ kind: 'project' }, { kind: 'branch', branchId: 'main' }] as const) {
    active().scrollTop = 123;
    await act(async () => store.projectTargets([target]));
    expect(active().scrollTop).toBe(0);
    expect(active().querySelector('[data-position]')).toBeNull();
    expect(active().querySelector('.picture-common')).toBeTruthy();
  }
  await act(async () => store.projectTargets([lineTarget(first), lineTarget(second)]));
  expect(active().querySelector('.picture-parameters, [data-position]')).toBeNull();
  expect(active().querySelector('[data-layout]')).toBeTruthy();
  expect(active().querySelector('[data-layout]')?.closest('[hidden]')).toBeNull();
  expect(host.querySelector('.picture-heading')?.textContent).toContain('已选 2 句');
  expect(host.querySelector('.picture-heading')?.textContent).toContain('第 1～2 句');
  await act(async () => store.projectTargets([lineTarget(first), lineTarget(LINES[2]!)]));
  expect(host.querySelector('.picture-heading')?.textContent).toContain('第 1、3 句');
  await act(async () => store.projectTargets([lineTarget(first)]));
  expect(control('材质参数')).toBeTruthy();
  expect(active().querySelector('[data-position]')).toBeTruthy();
  expect(commands).toEqual([]);
});

it('成员所属片段与当前布局是独立跳转，选段后只给整段动作', async () => {
  const { store, commands, orchestration, onRevealNode, onTargets } = await mount();
  const model = buildOrchestration({
    ...emptySong(), projectSessionId: 's1', projectRevision: revision('0'), protocolVersion: '1',
    nodes: ['regular', 'alternate'].map(id => ({
      id, placement: { x: .5, y: .5, anchor: 'Center', rotationDegrees: 0, scale: 1 },
      referenceRect: { widthRatio: 1, heightRatio: 1 },
    })),
    programs: [{ id: 'p', branchId: 'main', rootContainerId: 'root', defaultContainerId: 'regular', paragraphs: null,
      clips: [{ id: 'a', name: '副歌 A', lineIds: [first.id, second.id], containerId: 'alternate' }] }],
  });
  await act(async () => {
    orchestration.state$.set({ ...orchestration.state, model });
    store.setOrchestration(model);
  });
  const header = () => host.querySelector('.picture-heading')!;
  expect(header().textContent).toContain('只改本句');
  expect(header().querySelector('.as-segment')?.textContent).toBe('副歌 A');
  await click('查看布局');
  expect(onRevealNode).toHaveBeenCalledWith('alternate');
  await act(async () => header().querySelector<HTMLElement>('.as-segment')!.click());
  expect(onTargets).toHaveBeenCalledWith([clipTarget('main', 'a')]);
  expect(header().textContent).toContain('第 1～2 句');
  expect(header().textContent).toContain('整段');
  expect(active().querySelector('[data-position]')).toBeNull();
  expect(active().querySelector('.picture-appearance')?.firstElementChild?.querySelector('[data-layout]')).toBeTruthy();
  await act(async () => store.projectTargets([lineTarget(LINES[2]!)]));
  expect(header().querySelector('.as-segment')).toBeNull();
  await click('查看布局');
  expect(onRevealNode).toHaveBeenLastCalledWith('regular');
  expect(commands).toEqual([]);
});

it('返回副本恢复原目标，只在当前播放头试看，切换前奏终止试看并撤下检查器', async () => {
  const { store, audio, commands, render, onTargets, still, done } = await mount();
  const targets = [lineTarget(second)];
  await render(true, { targets, projectSessionId: 's1', templateRevision: 'v1', templateId: 'style' });
  expect(done).toHaveBeenCalledOnce();
  expect(onTargets).toHaveBeenCalledWith(targets);
  expect(audio.pause).toHaveBeenCalledOnce();
  expect(still.mock.calls[0]![1].targets).toEqual(targets);
  expect(store.state.trial).toMatchObject({ status: 'ready', timeUs: 400 });
  const candidate = store.state.trial;
  expect(active().querySelector('[data-position]')).toBeTruthy();
  expect(active().querySelector('.picture-style-notice')?.textContent).toContain('试调颜色会结束模板试看');
  await click('效果参数');
  await click('材质参数');
  expect(store.state.trial).toBe(candidate);
  expect(active().querySelector('.picture-template-candidate')).toBeTruthy();
  expect(still).toHaveBeenCalledOnce();
  await render(false);
  expect(store.state.trial).toBeUndefined();
  expect(host.querySelector('.picture-inspector')).toBeNull();
  expect(host.querySelector('.atree')).toBeTruthy();
  expect(commands).toEqual([]);
});

it('副本原选区中任一目标丢失时，不向剩余目标试看或写入', async () => {
  const { render, commands, session, onTargets, still } = await mount();
  const targets = [lineTarget(first), lineTarget({ ...second, id: 'missing' })];
  await render(true, { targets, projectSessionId: 's1', templateRevision: 'v1', templateId: 'style' });
  expect(session.state.notice?.level).toBe('warning');
  expect(onTargets).not.toHaveBeenCalled();
  expect(still).not.toHaveBeenCalled();
  expect(commands).toEqual([]);
});

it('从模板试看开始颜色试调后释放画布，取消颜色也不恢复旧候选', async () => {
  const { store, commands, render, still } = await mount();
  const targets = [lineTarget(first)];
  await render(true, { targets, projectSessionId: 's1', templateRevision: 'v1', templateId: 'style' });
  expect(store.state.trial?.status).toBe('ready');
  await click('填充详情');
  await click('试调已唱色');
  expect(store.state.trial).toBeUndefined();
  expect(active().querySelector('.picture-style-notice')).toBeNull();
  await click('取消试调');
  expect(store.state.trial).toBeUndefined();
  expect(still).toHaveBeenCalledOnce();
  expect(commands).toEqual([]);
});

it('搜索后 Shift 连选两条结果，排除中间被过滤的行', async () => {
  const third = line('l3', ['朝', '日']);
  const { store, commands } = await mount([first, second, third]);
  const search = host.querySelector<HTMLInputElement>('.tsearch input')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, '朝');
    search.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const rows = host.querySelectorAll('.line-row');
  expect(rows).toHaveLength(2);
  await act(async () => { rows[1]!.dispatchEvent(new MouseEvent('click', { shiftKey: true, bubbles: true })); });
  expect(store.state.targets).toEqual([lineTarget(first), lineTarget(third)]);
  expect(commands).toEqual([]);
});
