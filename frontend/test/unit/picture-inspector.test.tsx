// @vitest-environment happy-dom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ObservableValue, type MakoClient } from '../../src/client';
import type { TemplateSummary } from '../../src/protocol';
import { usePictureAppearance, type AppearancePageProps, type ReturnTrial } from '../../src/editor/appearance/AppearancePanels';
import type { AudioController } from '../../src/editor/audio/audio-controller';
import { templateFacts } from '../../src/editor/connection';
import { TemplateLibraryStore } from '../../src/editor/library/template-library-store';
import { TemplateThumbnails } from '../../src/editor/library/template-thumbnails';
import { lineTarget, tokenTarget, type AppearanceTarget } from '../../src/editor/model/appearance-targets';
import { OrchestrationStore } from '../../src/editor/orchestration/orchestration-store';
import type { EditorSession } from '../../src/editor/session/editor-session';
import type { PictureTab } from '../../src/editor/picture/PictureInspectorTabs';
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

async function mount(initialTab: PictureTab = 'layout', lines = LINES) {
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
  const props: AppearancePageProps = {
    session: editor, store, orchestration, library, thumbnails, audio, onUndo: vi.fn(), onRedo: vi.fn(),
    onSave: vi.fn(), onEditCopy: vi.fn(), returnTrial: null, onReturnTrialDone: done,
  };
  function Workspace({ enabled, returnTrial }: { enabled: boolean; returnTrial: ReturnTrial | null }) {
    const [tab, onTabChange] = useState<PictureTab>(initialTab);
    const { targets } = useObservable(store.state$);
    const lines = targets.every(t => t.kind === 'line');
    const [showingTrial, onShowTrial] = useState(false);
    const panels = usePictureAppearance({ ...props, returnTrial }, {
      enabled, tab, onTabChange, showingTrial, onShowTrial, onTargets,
      position: lines && targets.length === 1 && <span data-position>本句位置</span>,
      layout: lines && <span data-layout>布局详情</span>,
    });
    return <>{panels.browser}{panels.inspector}{panels.dialogs}</>;
  }
  store.projectTargets([lineTarget(first)]);
  cleanups.push(() => store.dispose(), () => orchestration.dispose());
  const render = (enabled = true, returnTrial: ReturnTrial | null = null) =>
    act(async () => root.render(<Workspace enabled={enabled} returnTrial={returnTrial} />));
  await render();
  return { store, commands, session, render, audio, onTargets, still, done };
}

const active = () => host.querySelector<HTMLElement>('.picture-tabs > [role="tabpanel"]')!;

it('右栏按三个页签显示同一个对象的不同参数，切换不写入工程', async () => {
  const { commands, store } = await mount();
  expect(host.querySelectorAll('[role="tree"]')).toHaveLength(1);
  expect([...host.querySelectorAll('.picture-tabs > .tab-list > [role="tab"]')].map(el => el.textContent))
    .toEqual(['编排', '外观', '材质与效果']);
  expect(active().querySelector('[data-position]')).toBeTruthy();
  expect(active().querySelector('[data-layout]')).toBeTruthy();
  expect(active().querySelector('.picture-template-picker')).toBeNull();
  await click('外观');
  expect(active().querySelector('[data-position], [data-layout]')).toBeNull();
  expect(active().querySelector('.picture-template-picker')).toBeTruthy();
  expect(active().querySelector('.picture-fills')).toBeTruthy();
  await click('填充详情');
  expect(active().querySelector('.picture-fills')).toBeNull();
  for (const path of ['typography.fontSizePx', 'typography.fontFamilyName', 'sung.fill', 'unsung.fill']) {
    expect(active().querySelectorAll('[data-property="' + path + '"]')).toHaveLength(1);
  }
  await click('材质与效果');
  expect(active().querySelector('[aria-label="效果参数"]')).toBeTruthy();
  expect(active().querySelector('[aria-label="材质参数"]')).toBeTruthy();
  expect(active().querySelector('[data-position], .picture-template-picker')).toBeNull();
  expect(store.state.targets).toEqual([lineTarget(first)]);
  expect(commands).toEqual([]);
});

it('字级可设置字体和字号，编排需回到本句调整位置', async () => {
  const { store, onTargets } = await mount('basic');
  await act(async () => store.projectTargets([tokenTarget(first, first.tokens[0]!.id)]));
  expect(control('编排').getAttribute('aria-disabled')).toBe('true');
  expect([...active().querySelectorAll('[data-property^="typography."]')].map(el => el.getAttribute('data-property')))
    .toEqual(['typography.fontFamilyName', 'typography.fontSizePx']);
  await click('回到本句调整位置');
  expect(onTargets).toHaveBeenCalledWith([lineTarget(first)]);
  expect(active().querySelector('[data-position]')).toBeTruthy();
  await click('外观');
  expect(active().querySelector('[data-property="typography.fontSizePx"]')).toBeTruthy();
});

it('在不适用的对象上暂时显示外观，回到可用对象时保留页签偏好', async () => {
  const { store, commands } = await mount();
  for (const target of [{ kind: 'project' }, { kind: 'branch', branchId: 'main' }] as const) {
    await act(async () => store.projectTargets([target]));
    expect(control('编排').getAttribute('aria-disabled')).toBe('true');
    expect(control('外观').getAttribute('aria-selected')).toBe('true');
  }
  await act(async () => store.projectTargets([lineTarget(second)]));
  expect(control('编排').getAttribute('aria-selected')).toBe('true');
  await click('材质与效果');
  await act(async () => store.projectTargets([lineTarget(first), lineTarget(second)]));
  expect(control('材质与效果').getAttribute('aria-disabled')).toBe('true');
  expect(control('外观').getAttribute('aria-selected')).toBe('true');
  await act(async () => store.projectTargets([lineTarget(first)]));
  expect(control('材质与效果').getAttribute('aria-selected')).toBe('true');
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
  expect(control('外观').getAttribute('aria-selected')).toBe('true');
  const candidate = store.state.trial;
  await click('编排');
  expect(active().querySelector('[data-position]')).toBeTruthy();
  expect(host.querySelector('.picture-template-picker')?.closest('[data-inert]')).toBeTruthy();
  await click('材质与效果');
  expect(store.state.trial).toBe(candidate);
  await act(async () => host.querySelector<HTMLButtonElement>('.picture-heading button.picture-template-summary')!.click());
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
  await click('取消试调');
  expect(store.state.trial).toBeUndefined();
  expect(still).toHaveBeenCalledOnce();
  expect(commands).toEqual([]);
});

it('搜索后 Shift 连选两条结果，排除中间被过滤的行', async () => {
  const third = line('l3', ['朝', '日']);
  const { store, commands } = await mount('layout', [first, second, third]);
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
