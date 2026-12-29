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
import { fakeSession, LINES, resolvedResponse, STYLE } from '../support/appearance';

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

async function mount(initialLayout = false) {
  const { client, session, store, commands } = fakeSession({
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
  function Workspace({ enabled, effectRequest, returnTrial }: { enabled: boolean; effectRequest: number; returnTrial: ReturnTrial | null }) {
    const [showingTrial, onShowTrial] = useState(false);
    const panels = usePictureAppearance({ ...props, returnTrial }, {
      enabled, effectRequest, initialLayout, showingTrial, onShowTrial, onTargets,
      position: <span data-position>本句位置</span>, layout: <span data-layout>布局详情</span>,
    });
    return <>{panels.browser}{panels.inspector}{panels.dialogs}</>;
  }
  store.projectTargets([lineTarget(first)]);
  cleanups.push(() => store.dispose(), () => orchestration.dispose());
  const render = (enabled = true, effectRequest = 0, returnTrial: ReturnTrial | null = null) =>
    act(async () => root.render(<Workspace enabled={enabled} effectRequest={effectRequest} returnTrial={returnTrial} />));
  await render();
  return { store, commands, session, render, audio, onTargets, still, done };
}

it('画面只有歌词目标树，位置、模板和常用样式常驻，展开详情不重复字段', async () => {
  const { commands, render } = await mount();
  expect(host.querySelectorAll('[role="tree"]')).toHaveLength(1);
  expect(host.querySelector('.picture-template-picker')).toBeTruthy();
  expect(host.querySelector('.picture-fills')).toBeTruthy();
  await click('填充详情');
  expect(host.querySelector('.picture-fills')).toBeNull();
  for (const path of ['typography.fontSizePx', 'typography.fontFamilyName', 'sung.fill', 'unsung.fill']) {
    expect(host.querySelectorAll('[data-property="' + path + '"]')).toHaveLength(1);
  }
  await click('布局');
  expect(host.querySelector('[data-layout]')).toBeTruthy();
  await render(true, 1);
  expect(control('效果').getAttribute('aria-selected')).toBe('true');
  expect(host.querySelector('[data-position]')).toBeTruthy();
  expect(host.querySelector('.picture-template-picker')).toBeTruthy();
  expect(commands).toEqual([]);
});

it('字级不提供字体和字号，回到本句走共享选区', async () => {
  const { store, onTargets } = await mount();
  await act(async () => store.projectTargets([tokenTarget(first, first.tokens[0]!.id)]));
  expect(host.querySelector('[data-property^="typography."]')).toBeNull();
  await click('回到本句调整位置');
  expect(onTargets).toHaveBeenCalledWith([lineTarget(first)]);
  expect(host.querySelector('[data-property="typography.fontSizePx"]')).toBeTruthy();
});

it('返回副本恢复原目标，只在当前播放头试看，切换前奏终止试看并撤下检查器', async () => {
  const { store, audio, commands, render, onTargets, still, done } = await mount();
  const targets = [lineTarget(second)];
  await render(true, 0, { targets, projectSessionId: 's1', templateRevision: 'v1', templateId: 'style' });
  expect(done).toHaveBeenCalledOnce();
  expect(onTargets).toHaveBeenCalledWith(targets);
  expect(audio.pause).toHaveBeenCalledOnce();
  expect(still.mock.calls[0]![1].targets).toEqual(targets);
  expect(store.state.trial).toMatchObject({ status: 'ready', timeUs: 400 });
  await render(false);
  expect(store.state.trial).toBeUndefined();
  expect(host.querySelector('.picture-inspector')).toBeNull();
  expect(host.querySelector('.atree')).toBeTruthy();
  expect(commands).toEqual([]);
});

it('副本原选区中任一目标丢失时，不向剩余目标试看或写入', async () => {
  const { render, commands, session, onTargets, still } = await mount();
  const targets = [lineTarget(first), lineTarget({ ...second, id: 'missing' })];
  await render(true, 0, { targets, projectSessionId: 's1', templateRevision: 'v1', templateId: 'style' });
  expect(session.state.notice?.level).toBe('warning');
  expect(onTargets).not.toHaveBeenCalled();
  expect(still).not.toHaveBeenCalled();
  expect(commands).toEqual([]);
});

it('从模板试看开始颜色试调后释放画布，取消颜色也不恢复旧候选', async () => {
  const { store, commands, render, still } = await mount();
  const targets = [lineTarget(first)];
  await render(true, 0, { targets, projectSessionId: 's1', templateRevision: 'v1', templateId: 'style' });
  expect(store.state.trial?.status).toBe('ready');
  await click('填充详情');
  await click('试调已唱色');
  expect(store.state.trial).toBeUndefined();
  await click('取消试调');
  expect(store.state.trial).toBeUndefined();
  expect(still).toHaveBeenCalledOnce();
  expect(commands).toEqual([]);
});

it('从所属布局进入时直接展示布局详情，保留位置与模板入口', async () => {
  await mount(true);
  expect(host.querySelector('[data-layout]')).toBeTruthy();
  expect(host.querySelector('[data-position]')).toBeTruthy();
  expect(host.querySelector('.picture-template-picker')).toBeTruthy();
});
