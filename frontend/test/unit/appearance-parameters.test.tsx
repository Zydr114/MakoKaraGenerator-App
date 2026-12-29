// @vitest-environment happy-dom
import { act, type ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BackendError, type MakoClient } from '../../src/client';
import { BasicStyleTab } from '../../src/editor/appearance/BasicStyleTab';
import { EffectParamsTab } from '../../src/editor/appearance/EffectParamsTab';
import { MaterialParamsTab } from '../../src/editor/appearance/MaterialParamsTab';
import { effectForkBlock, inheritedEffectApplications, materialParameterChange, packageMaterialSlots, recipeEffectiveSchema, recipeState } from '../../src/editor/appearance/appearance-parameters';
import type { AppearanceStore } from '../../src/editor/appearance/appearance-store';
import { lineTarget, PROJECT_TARGET, tokenTarget } from '../../src/editor/model/appearance-targets';
import { parameterRaw } from '../../src/editor/model/effect-params';
import { indexApplications } from '../../src/editor/model/preset-applications';
import type { EditorState } from '../../src/editor/session/editor-session';
import { SkinContext } from '../../src/editor/theme/SkinProvider';
import { useObservable } from '../../src/editor/ui/hooks';
import { revision, type CanonicalStyle, type EffectPackageInspectResponse, type EffectPackageSchema, type PresetApplication, type ProjectPresetRecipe,
  type ResolvedLineStyleContext } from '../../src/protocol';
import { fakeSession, LINES, resolvedResponse, STYLE } from '../support/appearance';

const material = { kind: 'package' as const, packageId: 'ink', revision: 'sha', exportId: 'fill', parametersJson: '{"other":"保留"}' };
const inner = { widthPx: 2, join: 'bevel' as const, material };
const outer = { widthPx: 5, join: 'round' as const, material: STYLE.unsung.fill };
const layers = [inner, outer];
const style: CanonicalStyle = { ...STYLE, unsung: { ...STYLE.unsung, fill: material, strokes: layers },
  sung: { ...STYLE.sung, fill: material, strokes: { kind: 'set', value: layers } } };
const pkg: EffectPackageSchema = { structureValid: true, files: [], exports: [
  { id: 'fill', name: '填充', kind: 'material', bindingKinds: [], parameterIds: ['size', 'other'], declaration: {} },
], parameters: [
  { id: 'size', label: '大小', type: 'integer', defaultValueJson: '2', maximumJson: '10', options: [] },
  { id: 'other', label: '名称', type: 'text', defaultValueJson: '"原名"', options: [] },
] };
const packageSchema = { ...pkg, name: '效果包', version: '1', packageId: 'ink', packageRevision: 'sha' };
const recipe: ProjectPresetRecipe = { recipeId: 'wave', name: '波纹', packageId: 'ink', revision: 'sha', exportId: 'fill', target: 'line',
  snapshotParametersJson: '{"size":5}', overrideParametersJson: '{"other":"保留"}', effectiveParametersJson: '{"size":5,"other":"保留"}',
  snapshotEnabled: true, overrideEnabled: false, effectiveEnabled: false, hasOverrides: true };
const context: ResolvedLineStyleContext = {
  contextKind: 'scheduledSlot', branchId: 'main', lineId: 'l1', tokenId: 'l1-t0', clipId: 'clip1',
  containerId: 'container', nodeId: 'slot', textNodeId: 'text', nodePath: ['root', 'container', 'slot', 'text'],
};
function app(applicationId: string, target: Omit<PresetApplication['target'], 'includeDescendants'> & { includeDescendants?: boolean }): PresetApplication {
  return { applicationId, target: { includeDescendants: false, ...target }, targetValid: true, enabled: true,
    snapshot: { templateId: 'tmpl', name: '模板', kind: 'line', properties: [], hasEffectRecipes: true,
      hasPackages: true, hasPackageMaterials: false, hasRecipeOverrides: true },
    source: { libraryId: null, revision: null, comparable: false, newVersionAvailable: null }, branchInputs: {} };
}

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  vi.unstubAllGlobals();
});

async function mount(store: AppearanceStore, renderPanel: () => ReactElement) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  function View() {
    useObservable(store.state$);
    return renderPanel();
  }
  cleanups.push(() => { act(() => root.unmount()); container.remove(); store.dispose(); });
  await act(async () => { root.render(<View />); });
  return container;
}
function button(container: Element, name: string) {
  const match = [...container.querySelectorAll('button')].find(b => b.textContent === name || b.getAttribute('aria-label') === name);
  expect(match, name).toBeDefined();
  return match!;
}
function field(container: Element) {
  const input = container.querySelector<HTMLInputElement>('[data-param="size"] input');
  expect(input).toBeTruthy();
  return input!;
}
async function type(input: HTMLInputElement, text: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
async function enter(input: HTMLInputElement) {
  await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
}
async function click(el: HTMLElement) {
  await act(async () => { el.click(); });
}

describe('外观材质参数', () => {
  it('只识别包填充和第 0 层包描边，跟随未唱只生成一个描边编辑器', () => {
    const { slots, sungFollows } = packageMaterialSlots(style);
    expect(slots.map(s => s.property)).toEqual(['unsung.fill', 'sung.fill', 'unsung.strokes', 'sung.strokes']);
    expect(sungFollows).toBe(false);
    const changed = { ...material, parametersJson: '{"size":6}' };
    expect(slots.map(slot => materialParameterChange({ definition: style }, slot, changed.parametersJson).value)).toEqual([
      changed, changed, [{ ...inner, material: changed }, outer], { kind: 'set', value: [{ ...inner, material: changed }, outer] },
    ]);
    const follow = packageMaterialSlots({ ...style, sung: STYLE.sung });
    expect(follow.sungFollows).toBe(true);
    expect(follow.slots.map(s => s.property)).toEqual(['unsung.fill', 'unsung.strokes']);
    expect(packageMaterialSlots(style, true)).toEqual({ slots: [slots[0], slots[2]], sungFollows: false });
    expect(packageMaterialSlots(STYLE)).toEqual({ slots: [], sungFollows: false });
  });

  it('控件按提交写整个槽位，越界就地报错，跨槽位与修订共用固定包 Schema，恢复继承只发一个属性', async () => {
    const outerExpression = { ...outer, material: { kind: 'expression' as const, expression: 'performer.color ?? #112233' } };
    const definition: CanonicalStyle = { ...style, sung: { ...style.sung, strokes: { kind: 'set', value: [inner, outerExpression] } } };
    const inspect = vi.fn<MakoClient['effectPackages']['inspect']>().mockResolvedValue(packageSchema as EffectPackageInspectResponse);
    const { store, commands } = fakeSession({ supports: f => f.endsWith('style.read'), effectPackages: { inspect }, projects: {
      resolvedStyle: async (_, rev) => ({ ...resolvedResponse(style, rev), definition, hasExpressions: true }),
      style: async (projectSessionId, target, projectRevision) => ({ projectSessionId, target, projectRevision,
        staticHierarchy: style, baseline: STYLE, local: [{ property: 'sung.strokes', value: style.sung.strokes }],
        hasPresetApplications: false, resolution: 'staticHierarchy', protocolVersion: '1' }),
    } });
    store.setTargets(LINES.slice(0, 2).map(lineTarget));
    const view = await mount(store, () => <MaterialParamsTab store={store} />);
    expect(view.textContent).toContain('选中单个目标');
    expect(inspect).not.toHaveBeenCalled();
    await act(async () => { store.setTargets([PROJECT_TARGET]); });
    expect(inspect.mock.calls).toEqual([[{ reference: { kind: 'project', projectSessionId: 's1', projectRevision: '0',
      packageId: 'ink', packageRevision: 'sha' } }]]);
    const sung = () => view.querySelectorAll('section')[3]!;
    expect(sung().textContent).toContain('本状态已覆写');
    await type(field(sung()), '12');
    expect(commands).toEqual([]);
    await enter(field(sung()));
    expect(sung().textContent).toContain('要在');
    expect(commands).toEqual([]);
    await type(field(sung()), '6');
    await enter(field(sung()));
    expect(commands).toEqual([{ type: 'styles.patch', targets: [PROJECT_TARGET], changes: [
      { property: 'sung.strokes', value: { kind: 'set', value: [{ ...inner, material: { ...material, parametersJson: '{"other":"保留","size":6}' } }, outerExpression] } },
    ] }]);
    await click(button(sung(), '恢复描边继承'));
    expect(commands[1]).toEqual({ type: 'styles.restore', targets: [PROJECT_TARGET], properties: ['sung.strokes'] });
    expect(inspect).toHaveBeenCalledTimes(1);
  });
});

describe('外观效果参数', () => {
  it('字幕允许复制整行和逐字配方，跳过的效果与手动停用分开显示', () => {
    const target = { kind: 'node' as const, nodeId: 'caption', includeDescendants: false };
    const caption = app('caption', target);
    const skipped = { ...recipe, overrideEnabled: null };
    expect(effectForkBlock(target, caption, [recipe, { ...recipe, target: 'tokenFamily' }])).toBeUndefined();
    expect(recipeState(caption, skipped)).toContain('已保留，当前文本块不支持');
    expect(recipeState(caption, recipe)).toBe('单独停用');
    expect(recipeState({ ...caption, enabled: false }, skipped)).toBe('随模板停用');
  });

  it('机架旁路仅反转对应配方的启停，整份模板停用时保留旁路位置并禁止操作', async () => {
    const { store, session, commands } = fakeSession({ supports: () => true, projects: {
      presetApplications: async (projectSessionId, projectRevision) => ({
        projectSessionId, projectRevision, protocolVersion: '1',
        applications: [{ ...app('own', { kind: 'project' }), enabled: projectRevision !== '2' }],
      }),
      presetApplicationRecipes: async (projectSessionId, applicationId, projectRevision) => ({
        projectSessionId, applicationId, projectRevision, protocolVersion: '1', packages: [packageSchema],
        recipes: [
          { ...recipe, overrideEnabled: projectRevision !== '0', effectiveEnabled: projectRevision === '1' },
          { ...recipe, recipeId: 'blur', name: '模糊', overrideEnabled: projectRevision === '2' ? false : null, effectiveEnabled: projectRevision !== '2' },
        ],
      }),
    } });
    store.setTargets([PROJECT_TARGET]);
    const view = await mount(store, () => <SkinContext value={{ id: 'md3', layout: { inspector: { parameterControls: 'rack' } } }}>
      <EffectParamsTab store={store} state={session.state as unknown as EditorState} model={undefined} />
    </SkinContext>);
    const bypass = () => view.querySelector<HTMLInputElement>('[role="switch"][aria-label="旁路 波纹"]')!;
    expect(view.querySelectorAll('.fx-card.open')).toHaveLength(2);
    expect(bypass().checked).toBe(true);
    await click(bypass());
    expect(bypass().checked).toBe(false);
    await click(view.querySelector<HTMLElement>('[role="switch"][aria-label="旁路 模糊"]')!);
    expect(bypass().checked).toBe(false);
    expect(bypass().disabled).toBe(true);
    await click(bypass());
    expect(commands).toEqual([
      { type: 'presetApplications.patchRecipeOverride', applicationId: 'own', recipeId: 'wave', enabled: true },
      { type: 'presetApplications.patchRecipeOverride', applicationId: 'own', recipeId: 'blur', enabled: false },
    ]);
  });

  it('模板快照叠加包默认，长整数保留原文，单配方 Schema 不污染同包其他配方', () => {
    const schema = recipeEffectiveSchema(pkg, '{"size":9007199254740993}');
    expect(schema.parameters.map(p => parameterRaw('{}', p))).toEqual(['9007199254740993', '"原名"']);
    expect(parameterRaw('{"size":3}', schema.parameters[0]!)).toBe('3');
    expect(pkg.parameters[0]!.defaultValueJson).toBe('2');
  });

  it('按工程、所属分支、节点路径、片段、行列出来源，过滤本节点、文字叶、无配方和失效分配', () => {
    const applications = [app('p', { kind: 'project' }), app('b', { kind: 'branch', branchId: 'main' }),
      app('other', { kind: 'branch', branchId: 'other' }), app('root', { kind: 'node', nodeId: 'root', includeDescendants: true }),
      app('selfOnly', { kind: 'node', nodeId: 'container' }), app('slot', { kind: 'node', nodeId: 'slot', includeDescendants: true }),
      app('text', { kind: 'node', nodeId: 'text', includeDescendants: true }), app('clip', { kind: 'clips', clipIds: ['clip1'] }),
      app('line', { kind: 'line', branchId: 'main', lineId: 'l1' }), app('noFx', { kind: 'project' }),
      { ...app('invalid', { kind: 'project' }), targetValid: false }];
    applications[3]!.enabled = false;
    applications[9]!.snapshot.hasEffectRecipes = false;
    const index = indexApplications(applications.reverse());
    const sources = inheritedEffectApplications(tokenTarget(LINES[0]!, 'l1-t0'), index, context);
    expect(sources.map(({ app }) => app.applicationId)).toEqual(['p', 'b', 'root', 'slot', 'clip', 'line']);
    expect(sources[2]!.app.enabled).toBe(false);
    expect(inheritedEffectApplications(lineTarget(LINES[0]!), index, { ...context, clipId: null }).map(s => s.app.applicationId))
      .toEqual(['p', 'b', 'root', 'slot']);
    const node = { kind: 'node' as const, nodeId: 'slot', includeDescendants: true };
    expect(inheritedEffectApplications(node, index, { contextKind: 'node', branchId: 'main', nodeId: 'slot', clipId: null,
      containerId: null, textNodeId: null, lineId: null, tokenId: null, nodePath: ['root', 'container', 'slot'] }).map(s => s.app.applicationId))
      .toEqual(['p', 'b', 'root']);
  });

  it('前往来源、复制叠加后展开，控件写单键增量并支持三种恢复范围', async () => {
    const source = app('source', { kind: 'project' });
    const line = lineTarget(LINES[0]!);
    const own = app('own', { kind: 'line', branchId: 'main', lineId: 'l1' });
    const read = vi.fn<MakoClient['projects']['presetApplicationRecipes']>(async (projectSessionId, applicationId, projectRevision) => ({
      projectSessionId, applicationId, projectRevision, protocolVersion: '1', packages: [packageSchema],
      recipes: [{ ...recipe, ...(projectRevision === '2' && { overrideParametersJson: '{"size":8,"other":"保留"}' }) },
        { ...recipe, recipeId: 'second', name: '第二条' }],
    }));
    const { store, session, commands } = fakeSession({ supports: () => true, projects: {
      presetApplications: async (projectSessionId, projectRevision) => ({ projectSessionId, projectRevision,
        applications: projectRevision === '0' ? [source] : [source, own], protocolVersion: '1' }),
      resolvedStyle: async (_, rev) => ({ ...resolvedResponse(STYLE, rev), context }),
      style: async (projectSessionId, target, projectRevision) => ({ projectSessionId, target, projectRevision,
        staticHierarchy: STYLE, baseline: STYLE, local: [], hasPresetApplications: true, resolution: 'staticHierarchy', protocolVersion: '1' }),
      presetApplicationRecipes: read,
    } });
    store.setTargets([line]);
    const view = await mount(store, () => <EffectParamsTab store={store} state={session.state as unknown as EditorState} model={undefined} />);
    expect(read).toHaveBeenCalledExactlyOnceWith('s1', 'source', '0');
    expect(view.querySelectorAll('.fx-source-recipes li')).toHaveLength(2);
    expect(view.querySelector('[role="switch"]')).toBeNull();
    await click(button(view, '前往来源层调整'));
    expect(store.state.targets).toEqual([PROJECT_TARGET]);
    expect(view.querySelectorAll('.param-fields')).toHaveLength(0);
    await act(async () => { store.setTargets([line]); });
    expect(view.textContent).toContain('启用后效果会叠加');
    expect(view.textContent).toContain('整份模板快照');
    await click(button(view, '复制到本句'));
    expect(view.textContent).toContain('已复制到本句');
    expect(view.textContent).toContain('两层可分别调整');
    expect(document.activeElement).toBe(view.querySelector('.fx-copy-result'));
    expect(view.querySelectorAll('.param-fields')).toHaveLength(1);
    expect(field(view).value).toBe('5');
    await type(field(view), '8');
    await enter(field(view));
    expect(view.querySelector('.fx-copy-result')).toBeNull();
    await click(button(view, '大小恢复默认'));
    expect(field(view).value).toBe('5');
    await click(button(view, '恢复模板默认'));
    await click(button(view, '恢复本层配方默认'));
    expect(commands).toEqual([
      { type: 'presetApplications.forkToTargets', applicationId: 'source', targets: [line] },
      { type: 'presetApplications.patchRecipeOverride', applicationId: 'own', recipeId: 'wave', parametersJson: '{"size":8}' },
      { type: 'presetApplications.restoreRecipeOverride', applicationId: 'own', recipeId: 'wave', parameterId: 'size' },
      { type: 'presetApplications.restoreRecipeOverride', applicationId: 'own', recipeId: 'wave' },
      { type: 'presetApplications.restoreRecipeOverride', applicationId: 'own' },
    ]);
  });

  it('目标已有纯样式模板时保留继承来源，禁用复制且 store 拒绝发送命令', async () => {
    const source = app('source', { kind: 'project' });
    const line = lineTarget(LINES[0]!);
    const own = app('own', line);
    own.snapshot = { ...own.snapshot, templateId: 'half-opacity', name: '半透明', properties: ['opacity'],
      hasEffectRecipes: false, hasRecipeOverrides: false, hasPackages: false };
    const { store, session, commands } = fakeSession({
      supports: f => f.endsWith('resolved-style.read') || f.includes('preset-applications'),
      projects: {
        presetApplications: async (projectSessionId, projectRevision) => ({ projectSessionId, projectRevision,
          applications: [source, own], protocolVersion: '1' }),
        resolvedStyle: async (_, rev) => ({ ...resolvedResponse(STYLE, rev), context }),
        presetApplicationRecipes: async (projectSessionId, applicationId, projectRevision) => ({ projectSessionId,
          applicationId, projectRevision, recipes: [recipe], packages: [packageSchema], protocolVersion: '1' }),
      },
    });
    store.setTargets([line]);
    const view = await mount(store, () => <EffectParamsTab store={store} state={session.state as unknown as EditorState} model={undefined} />);
    expect(view.textContent).toContain('已直接应用模板“半透明”');
    expect(view.textContent).toContain('不能再复制其他模板');
    expect(view.textContent).not.toContain('复制到本句');
    expect(await store.forkApplication(source.applicationId)).toBe(false);
    expect(commands).toEqual([]);
    await click(button(view, '前往来源层调整'));
    expect(store.state.targets).toEqual([PROJECT_TARGET]);
  });

  it('换行时保留旧效果来源，当前样式读取完成前禁止复制', async () => {
    const left = lineTarget(LINES[0]!);
    const right = lineTarget(LINES[1]!);
    const fromLeft = app('left', { kind: 'clips', clipIds: ['clip1'] });
    const fromRight = app('right', { kind: 'clips', clipIds: ['clip2'] });
    fromLeft.snapshot.name = '左行效果';
    fromRight.snapshot.name = '右行效果';
    const nextStyle = { ...resolvedResponse(STYLE), context: { ...context, lineId: 'l2', tokenId: null, clipId: 'clip2' } };
    let resolveNext!: (value: typeof nextStyle) => void;
    const pending = new Promise<typeof nextStyle>(resolve => { resolveNext = resolve; });
    const { store, session, commands } = fakeSession({ supports: f => f.endsWith('resolved-style.read') || f.includes('preset-applications'), projects: {
      presetApplications: async (projectSessionId, projectRevision) => ({ projectSessionId, projectRevision,
        applications: [fromLeft, fromRight], protocolVersion: '1' }),
      presetApplicationRecipes: async (projectSessionId, applicationId, projectRevision) => ({ projectSessionId,
        applicationId, projectRevision, recipes: [recipe], packages: [packageSchema], protocolVersion: '1' }),
      resolvedStyle: async (_, rev, query) => 'lineId' in query && query.lineId === 'l2'
        ? pending : { ...resolvedResponse(STYLE, rev), context },
    } });
    store.setTargets([left]);
    const view = await mount(store, () => <EffectParamsTab store={store} state={session.state as unknown as EditorState} model={undefined} />);
    const oldStyles = store.state.styles;
    expect(button(view, '复制到本句').disabled).toBe(false);

    await act(async () => { store.setTargets([right]); });
    expect(view.textContent).toContain('左行效果');
    expect(store.state.styles?.dataKey).not.toBe(store.state.styles?.key);
    const blocked = button(view, '复制到本句');
    expect(blocked.disabled).toBe(true);
    expect(button(view, '前往来源层调整').disabled).toBe(true);
    await click(blocked);
    expect(await store.forkApplication('left')).toBe(false);
    expect(commands).toEqual([]);

    await act(async () => { resolveNext(nextStyle); });
    expect(view.textContent).toContain('右行效果');
    expect(await store.forkApplication('left', oldStyles)).toBe(false);
    await click(button(view, '复制到本句'));
    expect(commands).toEqual([{ type: 'presetApplications.forkToTargets', applicationId: 'right', targets: [right] }]);
  });

  it('本句与多个上层并列，同名配方停用只写本句，不覆盖模板也不切换工程开关', async () => {
    const line = lineTarget(LINES[0]!);
    const own = app('own', line);
    const project = app('project', { kind: 'project' });
    const branch = { ...app('branch', { kind: 'branch', branchId: 'main' }), enabled: false };
    const { store, session, commands } = fakeSession({
      supports: f => f.endsWith('resolved-style.read') || f.includes('preset-applications'),
      projects: {
        presetApplications: async (projectSessionId, projectRevision) => ({ projectSessionId, projectRevision,
          applications: [project, branch, own], protocolVersion: '1' }),
        resolvedStyle: async (_, rev) => ({ ...resolvedResponse(STYLE, rev), context }),
        presetApplicationRecipes: async (projectSessionId, applicationId, projectRevision) => {
          const enabled = applicationId === 'project' || (applicationId === 'own' && projectRevision === '0');
          const name = applicationId === 'project' ? '星芒' : applicationId === 'own' ? '缩放' : '辉光';
          const main = { ...recipe, name, effectiveEnabled: enabled, overrideEnabled: enabled || applicationId === 'branch' ? null : false };
          return { projectSessionId, applicationId, projectRevision, protocolVersion: '1', packages: [packageSchema],
            recipes: applicationId === 'project' ? [main, { ...recipe, recipeId: 'dust', name: '流星' }] : [main] };
        },
      },
    });
    store.setTargets([line]);
    const view = await mount(store, () => <EffectParamsTab store={store} state={session.state as unknown as EditorState} model={undefined} />);
    const sources = () => view.querySelector('.fx-inherited-list')!;
    expect(sources().querySelectorAll('.fx-inherited-card')).toHaveLength(2);
    expect(sources().querySelectorAll('.fx-source-recipes li')).toHaveLength(3);
    expect(sources().textContent).toContain('星芒已启用');
    expect(sources().textContent).toContain('流星单独停用');
    expect(sources().textContent).toContain('辉光随模板停用');
    expect(sources().textContent).not.toContain('复制到本句');
    expect(sources().querySelector('[role="switch"]')).toBeNull();
    expect(view.querySelectorAll('[role="switch"]')).toHaveLength(1);
    expect(view.textContent).toContain('当前帧是否可见');
    expect(view.textContent).toContain('本层开关不影响上层');
    await click(view.querySelector<HTMLInputElement>('[role="switch"]')!);
    expect(commands).toEqual([{ type: 'presetApplications.patchRecipeOverride', applicationId: 'own', recipeId: 'wave', enabled: false }]);
    expect(view.querySelector('.fx-app-section')?.textContent).toContain('缩放单独停用');
    expect(sources().textContent).toContain('星芒已启用');
    expect(await store.forkApplication('project')).toBe(false);
    await click(button(sources(), '前往来源层调整'));
    expect(store.state.targets).toEqual([PROJECT_TARGET]);
    expect(document.activeElement).toBe(view.querySelector('.fx-sources'));
    await click(button(view, '返回 主歌词 / 第 1 行'));
    expect(store.state.targets).toEqual([line]);
    expect(commands).toHaveLength(1);
  });

  it('上层配方读取失败时本层仍可编辑，提供重试和来源定位', async () => {
    const line = lineTarget(LINES[0]!);
    let failed = true;
    const { store, session, commands } = fakeSession({
      supports: f => f.endsWith('resolved-style.read') || f.includes('preset-applications'),
      projects: {
        presetApplications: async (projectSessionId, projectRevision) => ({ projectSessionId, projectRevision,
          applications: [app('source', { kind: 'project' }), app('own', line)], protocolVersion: '1' }),
        resolvedStyle: async (_, rev) => ({ ...resolvedResponse(STYLE, rev), context }),
        presetApplicationRecipes: async (projectSessionId, applicationId, projectRevision) => {
          if (applicationId === 'source' && failed) throw new Error('上层读取失败');
          return { projectSessionId, applicationId, projectRevision, recipes: [recipe], packages: [packageSchema], protocolVersion: '1' };
        },
      },
    });
    store.setTargets([line]);
    const view = await mount(store, () => <EffectParamsTab store={store} state={session.state as unknown as EditorState} model={undefined} />);
    expect(view.textContent).toContain('上层读取失败');
    expect(field(view).disabled).toBe(false);
    expect(button(view, '前往来源层调整').disabled).toBe(false);
    failed = false;
    await click(button(view, '重试'));
    expect(view.querySelector('.fx-inherited-list')?.textContent).toContain('波纹单独停用');
    expect(commands).toEqual([]);
  });

  it('字词不能复制含整行配方的快照，但可前往所属行', async () => {
    const target = tokenTarget(LINES[0]!, 'l1-t0');
    const line = lineTarget(LINES[0]!);
    const { store, session, commands } = fakeSession({
      supports: f => f.endsWith('resolved-style.read') || f.includes('preset-applications'),
      projects: {
        presetApplications: async (projectSessionId, projectRevision) => ({ projectSessionId, projectRevision,
          applications: [app('owner', line)], protocolVersion: '1' }),
        resolvedStyle: async (_, rev) => ({ ...resolvedResponse(STYLE, rev), context }),
        presetApplicationRecipes: async (projectSessionId, applicationId, projectRevision) => ({ projectSessionId,
          applicationId, projectRevision, recipes: [recipe], packages: [packageSchema], protocolVersion: '1' }),
      },
    });
    store.setTargets([target]);
    const view = await mount(store, () => <EffectParamsTab store={store} state={session.state as unknown as EditorState} model={undefined} />);
    expect(view.textContent).toContain('包含整行效果');
    const copy = button(view, '复制到本字词');
    expect(copy.disabled).toBe(true);
    await click(copy);
    expect(commands).toEqual([]);
    await click(button(view, '前往来源层调整'));
    expect(store.state.targets).toEqual([line]);
  });

  it('旧修订的开关和恢复操作不可提交，来源返回目标被删后不扩大范围', async () => {
    const line = lineTarget(LINES[0]!);
    let finishRead!: () => void;
    const next = new Promise<void>(resolve => { finishRead = resolve; });
    const { store, session, commands } = fakeSession({
      supports: f => f.endsWith('resolved-style.read') || f.includes('preset-applications'),
      projects: {
        presetApplications: async (projectSessionId, projectRevision) => ({ projectSessionId, projectRevision,
          applications: [app('source', { kind: 'project' }), app('own', line)], protocolVersion: '1' }),
        resolvedStyle: async (_, rev) => ({ ...resolvedResponse(STYLE, rev), context }),
        presetApplicationRecipes: async (projectSessionId, applicationId, projectRevision) => {
          if (applicationId === 'own' && projectRevision === '1') await next;
          return { projectSessionId, applicationId, projectRevision, recipes: [recipe], packages: [packageSchema], protocolVersion: '1' };
        },
      },
    });
    store.setTargets([line]);
    const view = await mount(store, () => <EffectParamsTab store={store} state={session.state as unknown as EditorState} model={undefined} />);
    await act(async () => { session.state$.update(s => ({ ...s, summary: { ...s.summary, projectRevision: '1' } })); });
    expect(view.textContent).toContain('暂时不能修改');
    const toggle = () => view.querySelector<HTMLInputElement>('[role="switch"]')!;
    expect(toggle().disabled).toBe(true);
    expect(field(view).disabled).toBe(true);
    expect(button(view, '恢复本层配方默认').disabled).toBe(true);
    await click(toggle());
    await click(button(view, '恢复模板默认'));
    expect(commands).toEqual([]);
    await act(async () => { finishRead(); });
    expect(toggle().disabled).toBe(false);
    await click(button(view, '前往来源层调整'));
    expect(button(view, '返回 主歌词 / 第 1 行').disabled).toBe(false);
    await act(async () => {
      session.state$.update(s => ({ ...s, summary: { ...s.summary, projectRevision: '2' },
        lines: LINES.slice(1), linesByBranch: { main: LINES.slice(1) } }));
    });
    expect(view.textContent).toContain('原目标已不存在');
    expect(view.querySelector('.fx-return button')).toBeNull();
    expect(store.state.targets).toEqual([PROJECT_TARGET]);
    expect(commands).toEqual([]);
  });

  it('模板更新默认停用后，无覆写的配方开关显示关闭', async () => {
    const application = app('a', { kind: 'project' });
    const { store, session, commands } = fakeSession({ supports: f => f.includes('preset-applications'), projects: {
      presetApplications: async (projectSessionId, projectRevision) => ({ projectSessionId, projectRevision,
        applications: [{ ...application, enabled: projectRevision !== '2' }], protocolVersion: '1' }),
      presetApplicationRecipes: async (projectSessionId, applicationId, projectRevision) => {
        return { projectSessionId, applicationId, projectRevision, packages: [packageSchema], protocolVersion: '1',
          recipes: [{ ...recipe, snapshotEnabled: projectRevision !== '1', overrideEnabled: null,
            effectiveEnabled: projectRevision === '0', hasOverrides: false }] };
      },
    } });
    const view = await mount(store, () => <EffectParamsTab store={store} state={session.state as unknown as EditorState} model={undefined} />);
    const toggle = () => view.querySelector<HTMLInputElement>('[role="switch"]')!;
    expect(toggle().checked).toBe(true);
    await act(async () => { session.state$.update(s => ({ ...s, summary: { ...s.summary, projectRevision: '1' } })); });
    expect(toggle().checked).toBe(false);
    expect(toggle().disabled).toBe(false);
    await act(async () => { session.state$.update(s => ({ ...s, summary: { ...s.summary, projectRevision: '2' } })); });
    expect(toggle().checked).toBe(false);
    expect(toggle().disabled).toBe(true);
    expect(commands).toEqual([]);
  });

  it('读取配方遇到修订冲突时等候同步，单配方默认展开，显示启停覆写和模板停用状态', async () => {
    const application = app('a', { kind: 'project' });
    const read = vi.fn<MakoClient['projects']['presetApplicationRecipes']>(async (projectSessionId, applicationId, projectRevision) => {
      if (projectRevision === '0') throw new BackendError(409, { code: 'revisionConflict', message: '旧修订', protocolVersion: '1' });
      return { projectSessionId, applicationId, projectRevision, packages: [packageSchema], recipes: [recipe], protocolVersion: '1' };
    });
    const { store, session, commands } = fakeSession({ supports: f => f.includes('preset-applications'), projects: {
      presetApplicationRecipes: read,
      presetApplications: async (projectSessionId, projectRevision) => ({ projectSessionId, projectRevision,
        applications: [{ ...application, enabled: projectRevision !== '2' }], protocolVersion: '1' }),
    } });
    const view = await mount(store, () => <EffectParamsTab store={store} state={session.state as unknown as EditorState} model={undefined} />);
    expect(view.textContent).toContain('正在读取效果配方');
    expect(view.textContent).not.toContain('旧修订');
    expect(session.state.notice).toBeUndefined();
    await expect(store.applicationRecipes('a', revision('0'))).rejects.toThrow('旧修订');
    expect(read).toHaveBeenCalledTimes(1);
    await act(async () => { session.state$.update(s => ({ ...s, summary: { ...s.summary, projectRevision: '1' } })); });
    expect(field(view).value).toBe('5');
    const toggle = view.querySelector<HTMLInputElement>('[role="switch"]')!;
    expect(toggle.checked).toBe(false);
    await click(toggle);
    expect(commands).toEqual([{ type: 'presetApplications.patchRecipeOverride', applicationId: 'a', recipeId: 'wave', enabled: true }]);
    expect(view.textContent).toContain('整个模板已停用');
    expect(field(view).disabled).toBe(true);
    expect(read.mock.calls.map(c => c[2])).toEqual(['0', '1', '2']);
  });

  it('计时修订改变实际槽位时，单选行重新读取继承路径', async () => {
    const read = vi.fn<MakoClient['projects']['resolvedStyle']>(async (_, rev) => {
      const nodeId = rev === '0' ? 'first' : 'second';
      return { ...resolvedResponse(STYLE, rev), context: { ...context, tokenId: null, nodeId, nodePath: ['root', nodeId, 'text'] } };
    });
    const { store, session } = fakeSession({ projects: { resolvedStyle: read },
      supports: f => f.endsWith('resolved-style.read'), hasOnlyTimingChanges: () => true });
    store.setTargets([lineTarget(LINES[0]!)]);
    await vi.waitFor(() => expect(store.state.styles?.resolved?.context.nodeId).toBe('first'));
    session.state$.update(s => ({ ...s, summary: { ...s.summary, projectRevision: '1' } }));
    await vi.waitFor(() => expect(store.state.styles?.resolved?.context.nodeId).toBe('second'));
    store.dispose();
  });

  it('缓存按分配和修订隔离，纯计时复用，旧请求迟到不覆盖新结果，拒绝命令重入', async () => {
    const read = vi.fn<MakoClient['projects']['presetApplicationRecipes']>(async (projectSessionId, applicationId, projectRevision) =>
      ({ projectSessionId, applicationId, projectRevision, recipes: [], packages: [], protocolVersion: '1' }));
    const { store, commands, control, session } = fakeSession({
      projects: { presetApplicationRecipes: read, resolvedStyle: async (_, rev) => resolvedResponse(STYLE, rev) },
      supports: f => f.endsWith('resolved-style.read'), hasOnlyTimingChanges: (a, b) => a === '0' && b === '1',
    });
    const a = store.applicationRecipes('a', revision('0'));
    expect(store.applicationRecipes('a', revision('0'))).toBe(a);
    await a;
    await store.applicationRecipes('b', revision('0'));
    await store.applicationRecipes('a', revision('1'));
    let rejectOlder!: (reason: Error) => void;
    read.mockReturnValueOnce(new Promise((_, reject) => { rejectOlder = reject; }));
    const older = store.applicationRecipes('a', revision('2'));
    const fresh = await store.applicationRecipes('a', revision('3'));
    rejectOlder(new BackendError(409, { code: 'revisionConflict', message: '修订已过期', protocolVersion: '1' }));
    await expect(older).rejects.toThrow('修订已过期');
    expect(await store.applicationRecipes('a', revision('3'))).toBe(fresh);
    expect(read.mock.calls).toEqual([['s1', 'a', '0'], ['s1', 'b', '0'], ['s1', 'a', '2'], ['s1', 'a', '3']]);
    const write = store.patchRecipeOverride('a', 'wave', { enabled: true });
    expect(await store.restoreRecipeOverride('a')).toBe(false);
    expect(await write).toBe(true);
    expect(commands).toEqual([{ type: 'presetApplications.patchRecipeOverride', applicationId: 'a', recipeId: 'wave', enabled: true }]);
    store.setTargets([tokenTarget(LINES[0]!, 'l1-t0')]);
    await vi.waitFor(() => expect(store.hasFreshStyles(store.state.styles)).toBe(true));
    control.reply = 'stale';
    expect(await store.forkApplication('a')).toBe(false);
    expect(session.state.notice?.message).toBe('操作被拒绝');
    store.dispose();
  });

  it('切换选中目标加载期间保留上一份已就绪样式与同步缓存，不闪回加载占位', async () => {
    const inspect = vi.fn<MakoClient['effectPackages']['inspect']>().mockResolvedValue(packageSchema as EffectPackageInspectResponse);
    let resolveNext!: (value: ReturnType<typeof resolvedResponse>) => void;
    const { store, commands } = fakeSession({
      supports: f => f.endsWith('style.read'),
      effectPackages: { inspect },
      projects: {
        resolvedStyle: async (_, rev, query) => {
          if ('lineId' in query && query.lineId === LINES[1]!.id) {
            return await new Promise<ReturnType<typeof resolvedResponse>>(resolve => { resolveNext = resolve; });
          }
          return resolvedResponse(style, rev);
        },
        style: async (projectSessionId, target, projectRevision) => ({
          projectSessionId, target, projectRevision, staticHierarchy: style, baseline: STYLE,
          local: [{ property: 'unsung.fill', value: material }],
          hasPresetApplications: false, resolution: 'staticHierarchy', protocolVersion: '1',
        }),
      },
    });
    store.setTargets([lineTarget(LINES[0]!)]);
    const view = await mount(store, () => <MaterialParamsTab store={store} />);
    await vi.waitFor(() => expect(view.querySelectorAll('.param-fields')).toHaveLength(4));
    expect(field(view).disabled).toBe(false);
    expect(button(view, '恢复继承').disabled).toBe(false);
    // 切换到另一行且请求尚未返回时，保留旧内容不闪回“正在读取”
    await act(async () => { store.setTargets([lineTarget(LINES[1]!)]); });
    expect(view.textContent).not.toContain('正在读取目标样式');
    expect(view.querySelectorAll('.param-fields')).toHaveLength(4);
    expect(field(view).disabled).toBe(true);
    expect(button(view, '恢复继承').disabled).toBe(true);
    expect(await store.patchStyles([{ property: 'unsung.fill', value: { ...material, parametersJson: '{"size":8}' } }])).toBe(false);
    expect(await store.restoreStyles(['unsung.fill'])).toBe(false);
    expect(commands).toEqual([]);
    expect(store.peekMaterial('ink', 'sha')).toBeDefined();
    await act(async () => { resolveNext(resolvedResponse(style, revision('0'))); });
    expect(view.querySelectorAll('.param-fields')).toHaveLength(4);
  });

  it('阴影颜色与渐变合并为统一纯色/渐变控件，不显示独立“使用渐变”开关且可原子恢复', async () => {
    const shadow = { color: { red: 10, green: 20, blue: 30, alpha: 255 }, gradient: {
      kind: 'linear' as const, angleDegrees: 90, centerX: 0.5, centerY: 0.5, radiusX: 0.5, radiusY: 0.5,
      coordinateSpace: 'line' as const, colorSpace: 'oklch' as const, huePath: 'shorter' as const,
      stops: [{ offset: 0, color: { red: 255, green: 0, blue: 0, alpha: 255 } }, { offset: 1, color: { red: 0, green: 0, blue: 255, alpha: 255 } }],
    }, opacity: 0.8, angleDegrees: 45, distancePx: 4, blurRadiusPx: 6, spreadPx: 0 };
    const withShadow: CanonicalStyle = { ...STYLE, unsung: { ...STYLE.unsung, shadow } };
    const { store, commands } = fakeSession({
      supports: () => true,
      projects: {
        resolvedStyle: async (_, rev) => resolvedResponse(withShadow, rev),
        style: async (projectSessionId, target, projectRevision) => ({
          projectSessionId, target, projectRevision, staticHierarchy: withShadow, baseline: STYLE,
          local: [{ property: 'unsung.shadow.gradient', value: shadow.gradient }],
          hasPresetApplications: false, resolution: 'staticHierarchy', protocolVersion: '1',
        }),
      },
    });
    const view = await mount(store, () => <BasicStyleTab store={store} onOpenMaterial={() => {}} />);
    await vi.waitFor(() => expect(view.querySelector('.basic-group')).toBeTruthy());
    await click(button(view, '高级样式'));
    // 展开“阴影”组
    const shadowHeading = [...view.querySelectorAll<HTMLButtonElement>('.basic-heading')].find(b => b.textContent?.includes('阴影'))!;
    await click(shadowHeading);
    expect(view.textContent).not.toContain('使用渐变');
    expect(view.querySelector('[data-property="unsung.shadow.gradient"]')).toBeNull();
    const colorRow = view.querySelector('[data-property="unsung.shadow.color"]')!;
    expect(colorRow.querySelector('.gradient-editor')).toBeTruthy();
    expect(colorRow.textContent).not.toContain('暂不支持渲染这种渐变');
    await click(button(colorRow, '恢复继承：未唱阴影颜色'));
    expect(commands).toEqual([{ type: 'styles.restore', targets: [PROJECT_TARGET], properties: ['unsung.shadow.gradient'] }]);
  });

  it('多选目标阴影开关不一致时收起子属性并引导先统一开启，防全 0 幽灵阴影', async () => {
    const shadow = { color: { red: 12, green: 34, blue: 56, alpha: 255 }, gradient: null, opacity: 0.7, angleDegrees: 60, distancePx: 5, blurRadiusPx: 8, spreadPx: 1 };
    const withShadow: CanonicalStyle = { ...STYLE, unsung: { ...STYLE.unsung, shadow } };
    const { store } = fakeSession({
      supports: () => true,
      projects: {
        resolvedStyle: async (_, rev, query) => resolvedResponse('lineId' in query && query.lineId === LINES[1]!.id ? withShadow : STYLE, rev),
        style: async (projectSessionId, target, projectRevision) => ({
          projectSessionId, target, projectRevision, staticHierarchy: STYLE, baseline: STYLE, local: [],
          hasPresetApplications: false, resolution: 'staticHierarchy', protocolVersion: '1',
        }),
      },
    });
    store.setTargets(LINES.slice(0, 2).map(lineTarget));
    const view = await mount(store, () => <BasicStyleTab store={store} onOpenMaterial={() => {}} />);
    await vi.waitFor(() => expect(view.querySelector('.basic-group')).toBeTruthy());
    await click(button(view, '高级样式'));
    const shadowHeading = [...view.querySelectorAll<HTMLButtonElement>('.basic-heading')].find(b => b.textContent?.includes('阴影'))!;
    await click(shadowHeading);
    expect(view.textContent).toContain('开关不一致');
    // 开关混合时，不渲染无覆写的子属性编辑器
    expect(view.querySelector('[data-property="unsung.shadow.color"]')).toBeNull();
    expect(view.querySelector('[data-property="unsung.shadow.distancePx"]')).toBeNull();
    // 采样器保留了第 2 句的完整阴影规格，供统一设为“开”时沿用
    expect(store.state.styles?.selection?.leafSamples.get('unsung.shadow')).toEqual(shadow);
  });

  it('默认显示常用样式，并把阴影、辉光与擦除收进可展开的高级样式', async () => {
    const { store } = fakeSession({ supports: f => f.endsWith('style.read'), projects: {
      resolvedStyle: async (_, rev) => resolvedResponse(STYLE, rev),
      style: async (projectSessionId, target, projectRevision) => ({
        projectSessionId, target, projectRevision, staticHierarchy: STYLE, baseline: STYLE, local: [],
        hasPresetApplications: false, resolution: 'staticHierarchy', protocolVersion: '1',
      }),
    } });
    const view = await mount(store, () => <BasicStyleTab store={store} onOpenMaterial={() => {}} />);
    await vi.waitFor(() => expect(view.querySelector('.basic-category')).toBeTruthy());
    expect(view.querySelector('[aria-label="常用样式"]')).toBeTruthy();
    const text = view.querySelector('.basic-fields.paired-switches')!;
    expect([...text.querySelectorAll(':scope > [data-property]')].map(el => el.getAttribute('data-property'))).toEqual([
      'typography.fontFamilyName', 'typography.fontSizePx', 'typography.fontWeight', 'typography.letterSpacingPx',
      'typography.isBold', 'typography.isItalic', 'typography.fallbackFamilyNames',
    ]);
    expect(text.querySelectorAll('[role="switch"]')).toHaveLength(2);
    expect(text.querySelector(':scope > .font-check')).toBeTruthy();
    expect(view.querySelector('.basic-category-toggle')?.getAttribute('aria-expanded')).toBe('false');
    expect([...view.querySelectorAll('.basic-group-title')].some(node => node.textContent === '阴影')).toBe(false);
    await click(button(view, '高级样式'));
    expect(view.querySelector('.basic-category-toggle')?.getAttribute('aria-expanded')).toBe('true');
    expect([...view.querySelectorAll('.basic-group-title')].some(node => node.textContent === '阴影')).toBe(true);
  });
});
