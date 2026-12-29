// @vitest-environment happy-dom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ObservableValue, type MakoClient } from '../../src/client';
import { revision, type FullTemplateDefinition, type PresetApplication, type TemplateSummary } from '../../src/protocol';
import { templateFacts } from '../../src/editor/connection';
import { currentLibrarySource, updateBlocked, updateProjectSnapshot } from '../../src/editor/appearance/ApplicationsPanel';
import { TemplatePicker } from '../../src/editor/appearance/TemplatePicker';
import type { TemplateThumbnails } from '../../src/editor/library/template-thumbnails';
import { ReturnBar } from '../../src/editor/library/LibraryPage';
import { TemplateLibraryStore } from '../../src/editor/library/template-library-store';
import { useObservable } from '../../src/editor/ui/hooks';
import { fakeSession, LINES, resolvedResponse, STYLE } from '../support/appearance';
import type { EditorSession } from '../../src/editor/session/editor-session';
import { SaveAppearanceTemplate } from '../../src/editor/appearance/SaveAppearanceTemplate';
import { TemplateCopyDialog, copyName } from '../../src/editor/appearance/TemplateCopyDialog';
import { lineTarget } from '../../src/editor/model/appearance-targets';
import { indexApplications } from '../../src/editor/model/preset-applications';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let mounted: { root: Root; host: HTMLDivElement } | undefined;
async function render(element: ReactNode) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  mounted = { host, root };
  await act(async () => root.render(element));
}
afterEach(async () => {
  if (!mounted) return;
  const { host, root } = mounted;
  await act(async () => root.unmount());
  host.remove();
  mounted = undefined;
});

function button(text: string) {
  return [...document.querySelectorAll('button')].find(el => el.textContent?.trim() === text);
}
async function click(text: string) {
  const el = button(text);
  expect(el, text).toBeDefined();
  await act(async () => el!.click());
}

const definition: FullTemplateDefinition = { name: '原模板', kind: 'line', style: STYLE, properties: ['sung.fill'], effectRecipes: [], packages: [] };
const source: TemplateSummary = {
  templateId: 'original', name: definition.name, kind: 'line', templateRevision: 'old',
  properties: ['sung.fill'], hasEffectRecipes: false, hasPackageMaterials: false, hasPackages: false,
};
const copy = { ...source, templateId: 'copy', name: '个人副本' };
async function testLibrary(choices: TemplateSummary[] = [source, copy], builtin: TemplateSummary[] = []) {
  const templates = {
    listAll: async (id: string) => ({ revision: 'r1', templates: id === 'personal' ? choices : builtin }),
    fullDetail: async (libraryId: string, templateId: string) => {
      const summary = templateId === copy.templateId ? copy : source;
      return { libraryId, summary, revision: 'r1', definition: { ...definition, name: summary.name }, packageClosureDetails: [] };
    },
    command: vi.fn(),
  };
  const library = new TemplateLibraryStore({ templates } as unknown as MakoClient);
  await library.load();
  return { templates, library };
}

describe('样式库副本返回栏', () => {
  it('查看其他个人模板时只能回到原副本，不能借返回覆盖当前草稿', async () => {
    const { templates, library } = await testLibrary();
    await library.select({ libraryId: 'personal', templateId: source.templateId });
    library.edit({ ...definition, name: '其他草稿' });
    const onReturn = vi.fn();
    const onChoose = vi.fn();
    function Panel() {
      const state = useObservable(library.state$);
      return <ReturnBar store={library} state={state} bar={{ templateId: 'copy', text: '主歌词 / 第 2 行', onReturn, onDismiss: vi.fn() }} onChoose={onChoose} />;
    }
    await render(<Panel />);
    expect(button('保存并返回试看')).toBeUndefined();
    await click('回到副本');
    expect(onChoose).toHaveBeenCalledWith('copy');
    expect(templates.command).not.toHaveBeenCalled();
    expect(onReturn).not.toHaveBeenCalled();
    expect(library.state.draft?.definition.name).toBe('其他草稿');
    await act(async () => library.select({ libraryId: 'personal', templateId: copy.templateId }));
    await click('保存并返回试看');
    expect(onReturn).toHaveBeenCalledOnce();
    expect(templates.command).not.toHaveBeenCalled();
  });

  it('副本已在别处变化时在返回按钮旁说明，核对前不会自动试看', async () => {
    const { library, templates } = await testLibrary();
    await library.select({ libraryId: 'personal', templateId: 'copy' });
    templates.listAll = async id => ({ revision: 'r2', templates: id === 'personal' ? [source, { ...copy, templateRevision: 'new' }] : [] });
    const onReturn = vi.fn();
    function Panel() {
      const state = useObservable(library.state$);
      return <ReturnBar store={library} state={state} bar={{ templateId: 'copy', text: '第 2 行', onReturn, onDismiss: vi.fn() }} onChoose={vi.fn()} />;
    }
    await render(<Panel />);
    await click('保存并返回试看');
    expect(onReturn).not.toHaveBeenCalled();
    expect(templates.command).not.toHaveBeenCalled();
    expect(document.querySelector('.library-return [role=status]')?.textContent).toContain('副本已在别处变化');
  });

  it('连点返回只检查一次，离开样式库后迟到的保存结果不导航', async () => {
    const { library } = await testLibrary();
    await library.select({ libraryId: 'personal', templateId: copy.templateId });
    let finish!: () => void;
    const pending = vi.spyOn(library, 'saveCopyForTrial').mockReturnValue(new Promise(resolve => { finish = () => resolve(true); }));
    const onReturn = vi.fn();
    await render(<ReturnBar store={library} state={library.state} bar={{ templateId: 'copy', text: '第 2 行', onReturn, onDismiss: vi.fn() }} onChoose={vi.fn()} />);
    const submit = button('保存并返回试看')!;
    await act(async () => { submit.click(); submit.click(); });
    expect(pending).toHaveBeenCalledOnce();
    await act(async () => mounted!.root.render(null));
    await act(async () => finish());
    expect(onReturn).not.toHaveBeenCalled();
  });
});

describe('外观工程快照与样式库最新版', () => {
  async function openCopy(removed = false) {
    const { library, templates } = await testLibrary();
    if (removed) templates.listAll = async () => ({ revision: 'r2', templates: [] });
    const snapshotDefinition = { ...definition, name: '工程旧版', style: { ...STYLE, scale: 1.5 } };
    const snapshot = vi.fn<MakoClient['projects']['presetApplicationSnapshot']>(async (projectSessionId, applicationId, projectRevision) =>
      ({ projectSessionId, projectRevision, applicationId, definition: snapshotDefinition, protocolVersion: '1' }));
    const { store, session, commands } = fakeSession({ projects: { presetApplicationSnapshot: snapshot } });
    const target = lineTarget(LINES[1]!);
    const app: PresetApplication = {
      applicationId: 'a2', target: { ...target, includeDescendants: false }, targetValid: true, enabled: true,
      snapshot: { ...source, name: snapshotDefinition.name, hasRecipeOverrides: true }, branchInputs: {},
      source: { libraryId: 'personal', revision: 'r0', comparable: true, newVersionAvailable: true },
    };
    store.setTargets([target]);
    store.state$.update(state => ({ ...state, applications: { revision: revision('0'), status: 'ready', index: indexApplications([app]) } }));
    const origin = { targets: store.state.targets, projectSessionId: 's1', revision: revision('0'), applications: [app], targetText: '主歌词 / 第 2 行' };
    const onEditCopy = vi.fn();
    const createCopy = vi.spyOn(library, 'createEditableCopy').mockResolvedValue({ templateId: 'copy', selected: true });
    await render(<TemplateCopyDialog origin={origin} session={session as unknown as EditorSession} store={store} library={library} onClose={vi.fn()} onEditCopy={onEditCopy} />);
    return { library, templates, store, session, snapshot, snapshotDefinition, origin, createCopy, onEditCopy, commands };
  }

  it('选工程快照直接取得原始完整定义而非当前有效样式，原模板删除后仍可另存副本', async () => {
    const { snapshot, snapshotDefinition, origin, createCopy, onEditCopy, commands } = await openCopy(true);
    expect(document.body.textContent).toContain('原模板已移除');
    await click('复制工程快照并编辑');
    expect(snapshot).toHaveBeenCalledWith('s1', 'a2', '0');
    expect(createCopy.mock.calls[0]?.[0]).toEqual({ kind: 'snapshot', definition: { ...snapshotDefinition, name: '工程旧版（副本）' } });
    expect(onEditCopy).toHaveBeenCalledWith({ targets: origin.targets, templateId: 'copy', targetText: origin.targetText });
    expect(commands).toHaveLength(0);
  });

  it('选择库中最新版，只复制卡片上确认的模板及库修订', async () => {
    const { snapshot, createCopy, commands } = await openCopy();
    const latest = [...document.querySelectorAll<HTMLButtonElement>('.radio-btn')].find(el => el.textContent?.includes('库中最新版'));
    await act(async () => latest!.click());
    await click('复制库中最新版并编辑');
    expect(snapshot).not.toHaveBeenCalled();
    expect(createCopy.mock.calls[0]?.[0]).toEqual({ kind: 'library', libraryId: 'personal', revision: 'r1', templateId: 'original', name: '原模板（副本）' });
    expect(commands).toHaveLength(0);
  });

  it('已选的库版本消失时禁止自动回退到工程快照', async () => {
    const { library, templates, createCopy } = await openCopy();
    const latest = [...document.querySelectorAll<HTMLButtonElement>('.radio-btn')].find(el => el.textContent?.includes('库中最新版'));
    await act(async () => latest!.click());
    templates.listAll = async () => ({ revision: 'r2', templates: [] });
    await act(async () => library.load());
    expect(document.body.textContent).toContain('库中版本已变化');
    expect(button('复制库中最新版并编辑')?.disabled).toBe(true);
    expect(button('复制工程快照并编辑')).toBeUndefined();
    expect(createCopy).not.toHaveBeenCalled();
  });

  it.each(['selection', 'revision', 'application', 'close'])('等待快照时 %s 变化，不再创建或抢回焦点', async (change) => {
    const { store, session, snapshot, createCopy, onEditCopy } = await openCopy();
    let release!: () => void;
    const wait = new Promise<void>(r => { release = r; });
    const original = snapshot.getMockImplementation()!;
    snapshot.mockImplementation(async (...args) => { await wait; return original(...args); });
    const submit = button('复制工程快照并编辑')!;
    await act(async () => { submit.click(); submit.click(); });
    expect(snapshot).toHaveBeenCalledOnce();
    await act(async () => {
      if (change === 'selection') store.setTargets([lineTarget(LINES[2]!)]);
      if (change === 'revision') session.state$.update(s => ({ ...s, summary: { ...s.summary, projectRevision: '1' } }));
      if (change === 'application') store.state$.update(s => ({ ...s, applications: { revision: revision('0'), status: 'ready', index: indexApplications([]) } }));
      if (change === 'close') mounted!.root.render(null);
    });
    await act(async () => release());
    expect(createCopy).not.toHaveBeenCalled();
    expect(onEditCopy).not.toHaveBeenCalled();
  });

  it('超长名称按后端 UTF-16 上限截短，保留完整的扩展字', () => {
    const name = copyName('歌'.repeat(251) + '𠮷田');
    expect(name).toBe('歌'.repeat(251) + '（副本）');
  });
});

describe('另存个人模板', () => {
  async function openSave() {
    const { library } = await testLibrary();
    const { store, commands } = fakeSession();
    const targets = [lineTarget(LINES[1]!)];
    store.state$.set({ targets,
      applications: { revision: revision('0'), status: 'ready', index: indexApplications([]) },
      styles: { status: 'ready', revision: revision('0'), key: JSON.stringify(targets), resolved: resolvedResponse(STYLE) },
    });
    const create = vi.spyOn(library, 'create').mockResolvedValue(true);
    await render(<SaveAppearanceTemplate store={store} library={library} direct={[]} targetText="主歌词 / 第 2 行" />);
    await click('另存为我的模板…');
    const input = document.querySelector('input')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '星空');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    return { store, commands, create, input };
  }

  it('解析有效样式期间改选目标，迟到结果不能保存到个人模板库', async () => {
    const { store, create, input } = await openSave();
    let release!: () => void;
    const wait = new Promise<void>(r => { release = r; });
    const build = vi.spyOn(store, 'templateFromSelection').mockImplementation(async () => { await wait; return definition; });
    await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    expect(build).toHaveBeenCalledOnce();
    await act(async () => store.setTargets([lineTarget(LINES[2]!)]));
    await act(async () => release());
    expect(create).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('目标或外观已变化');
  });

  it('另存显示原目标，按当前外观新增模板且不写工程', async () => {
    const { create, commands } = await openSave();
    expect(document.body.textContent).toContain('主歌词 / 第 2 行');
    await click('新增个人模板');
    expect(create).toHaveBeenCalledOnce();
    expect(create.mock.calls[0]?.[0]).toMatchObject({ name: '星空', style: STYLE });
    expect(commands).toHaveLength(0);
  });
});

describe('工程快照发送前再次检查', () => {
  const app: PresetApplication = {
    applicationId: 'a2', target: { ...lineTarget(LINES[1]!), includeDescendants: false }, targetValid: true, enabled: true,
    snapshot: { ...source, name: '工程旧版', hasRecipeOverrides: false }, branchInputs: {},
    source: { libraryId: 'personal', revision: 'r0', comparable: true, newVersionAvailable: true },
  };
  async function forUpdate() {
    const { library, templates } = await testLibrary();
    const { store, session, commands } = fakeSession();
    const current = session as unknown as EditorSession;
    current.undoRevisionAfter = vi.fn(() => undefined);
    store.setTargets([lineTarget(LINES[1]!)]);
    store.state$.update(state => ({ ...state, applications: { revision: revision('0'), status: 'ready', index: indexApplications([app]) } }));
    return { library, templates, store, session, current, commands };
  }

  it('更新只写原工程分配，保留模板身份和库修订，不触碰库命令', async () => {
    const { library, templates, store, current, commands } = await forUpdate();
    await updateProjectSnapshot(current, store, library, app, () => true);
    expect(commands).toEqual([{ type: 'presetApplications.update', applicationId: 'a2', templateLibraryId: 'personal',
      templateId: source.templateId, templateRevision: 'r1' }]);
    expect(templates.command).not.toHaveBeenCalled();
  });

  it.each(['selection', 'revision', 'application', 'library', 'inputs', 'unmount'])('读取分配输入时 %s 变化不更新工程快照', async change => {
    const { library, templates, store, session, current, commands } = await forUpdate();
    let active = true;
    const lookup = vi.spyOn(templateFacts, 'loadBranchInputs').mockImplementationOnce(async () => {
      if (change === 'selection') store.setTargets([lineTarget(LINES[2]!)]);
      if (change === 'revision') session.state$.update(state => ({ ...state, summary: { ...state.summary, projectRevision: '1' } }));
      if (change === 'application') store.state$.update(state => ({ ...state, applications: { revision: revision('0'), status: 'ready', index: indexApplications([]) } }));
      if (change === 'library') {
        templates.listAll = async () => ({ revision: 'r2', templates: [] });
        await library.load();
      }
      if (change === 'unmount') active = false;
      return change === 'inputs' ? ['翻译'] : [];
    });
    try {
      await updateProjectSnapshot(current, store, library, app, () => active);
      expect(lookup).toHaveBeenCalledOnce();
      expect(commands).toHaveLength(0);
      expect(templates.command).not.toHaveBeenCalled();
      if (active) expect(session.state.notice?.message).toContain(change === 'inputs' ? '不能直接更新' : '未更新快照');
      else expect(session.state.notice).toBeUndefined();
    } finally {
      lookup.mockRestore();
    }
  });

  it('进入队列后仍核对原分配、库版本和工程修订', async () => {
    const { library, templates, store, current } = await forUpdate();
    const send = vi.spyOn(current, 'command').mockImplementation(async (_, options) => {
      expect(options?.guard?.(revision('0'))).toBe(true);
      expect(options?.guard?.(revision('1'))).toBe(false);
      templates.listAll = async () => ({ revision: 'r2', templates: [source] });
      await library.load();
      expect(options?.guard?.(revision('0'))).toBe(false);
      return undefined;
    });
    await updateProjectSnapshot(current, store, library, app, () => true);
    expect(send).toHaveBeenCalledOnce();
    expect(templates.command).not.toHaveBeenCalled();
  });

  it('无来源库的旧分配不能在一个库读取失败或两个库同 ID 时猜测来源', async () => {
    const { library, templates } = await forUpdate();
    const legacy = { ...app, source: { ...app.source, libraryId: null } };
    templates.listAll = async id => {
      if (id === 'builtin') throw new Error('无法读取');
      return { revision: 'r2', templates: [source] };
    };
    await library.load();
    expect(currentLibrarySource(library, legacy)).toBeUndefined();
    expect(currentLibrarySource(library, app)).toBe('personal');
    templates.listAll = async () => ({ revision: 'r3', templates: [source] });
    await library.load();
    expect(currentLibrarySource(library, legacy)).toBeUndefined();
    expect(updateBlocked(library, legacy)).toContain('两个库');
  });

  it.each(['apply', 'update'])('在发送 %s 时保留保护条件，目标或修订改变就阻断', async action => {
    const { store, session } = fakeSession();
    const current = session as unknown as EditorSession;
    store.setTargets([lineTarget(LINES[1]!)]);
    const targets = store.state.targets;
    const guard = (value: string) => value === '0' && store.state.targets === targets;
    const command = vi.spyOn(current, 'command').mockImplementation(async (_, options) => {
      expect(options?.guard?.(revision('0'))).toBe(true);
      expect(options?.guard?.(revision('1'))).toBe(false);
      store.setTargets([lineTarget(LINES[2]!)]);
      expect(options?.guard?.(revision('0'))).toBe(false);
      return undefined;
    });
    const result = action === 'apply'
      ? await store.apply('personal', 'r1', source, undefined, guard)
      : await store.update(app, 'personal', 'r1', guard);
    expect(command).toHaveBeenCalledOnce();
    expect(result).toBe('failed');
  });
});

it('外观选择器先列个人模板，同一标识在两个库之间切换时按所在库试看', async () => {
  const { library } = await testLibrary([{ ...copy, templateId: source.templateId }], [source]);
  const thumbs = { state$: new ObservableValue({ available: false }), request: vi.fn(), cancelQueued: vi.fn() } as unknown as TemplateThumbnails;
  const targets = vi.spyOn(templateFacts, 'targetKeys').mockReturnValue({ status: 'ready', value: ['line'] });
  const inputs = vi.spyOn(templateFacts, 'branchInputs').mockReturnValue({ status: 'ready', value: [] });
  const trial = vi.fn();
  try {
    await render(<TemplatePicker open targetKind="line" nodeScope={undefined} onNodeScope={vi.fn()}
      countText="本行" targetPath="主歌词 / 第 2 行" branches={[]} library={library}
      thumbnails={thumbs} busy={false} previewSize={{ width: 256, height: 144 }}
      canTrial trial={undefined} onTrial={trial} onEndTrial={vi.fn()} onApply={vi.fn()} onClose={vi.fn()} />);
    const groups = [...document.querySelectorAll('.template-picker .picker-group')];
    expect(groups.map(group => group.getAttribute('aria-label'))).toEqual(['我的模板', '内置模板']);
    for (const group of groups) {
      const card = group.querySelector<HTMLButtonElement>('.template-card')!;
      await act(async () => card.click());
      expect(document.querySelector('.template-picker .template-card[aria-pressed="true"]')).toBe(card);
    }
    expect(trial.mock.calls.map(([id]) => id)).toEqual(['personal', 'builtin']);
  } finally {
    targets.mockRestore();
    inputs.mockRestore();
  }
});

describe('文本块的效果配方', () => {
  it('字幕的行和逐字配方可直接试看，实际绑定由后端核验', async () => {
    const effect = { ...copy, hasEffectRecipes: true, hasPackages: true, properties: [] };
    const { library } = await testLibrary([effect]);
    const thumbs = { state$: new ObservableValue({ available: false }), request: vi.fn(), cancelQueued: vi.fn() } as unknown as TemplateThumbnails;
    const targets = vi.spyOn(templateFacts, 'targetKeys').mockReturnValue({ status: 'ready', value: ['group'] });
    const inputs = vi.spyOn(templateFacts, 'branchInputs').mockReturnValue({ status: 'ready', value: [] });
    const apply = vi.fn().mockResolvedValue('failed');
    const trial = vi.fn();
    try {
      await render(<TemplatePicker open targetKind="textBlock" nodeScope={undefined} onNodeScope={vi.fn()}
        countText="这个文本块" targetPath="字幕与独立节点 / 片头" branches={[]} library={library}
        thumbnails={thumbs} busy={false} previewSize={{ width: 256, height: 144 }}
        canTrial trial={undefined} onTrial={trial} onEndTrial={vi.fn()}
        onApply={apply} applyError={() => '该模板没有可用配方'} onClose={vi.fn()}
        initialChoice={{ libraryId: 'personal', templateId: effect.templateId }} />);
      expect(button('应用到 这个文本块')?.disabled).toBe(false);
      expect(document.querySelector('.template-picker')?.textContent).toContain('文本块没有演唱进度');
      expect(targets).not.toHaveBeenCalled();
      await click('应用到 这个文本块');
      expect(trial).toHaveBeenCalledOnce();
      expect(apply).toHaveBeenCalledOnce();
      expect(document.querySelector('.template-picker')?.textContent).toContain('该模板没有可用配方');
    } finally {
      targets.mockRestore();
      inputs.mockRestore();
    }
  });
});

describe('副本回到工程后的试看', () => {
  it.each(['readOnly', 'changed', 'valid'])('%s 情况下仅允许当前目标和已保存的副本版本', async mode => {
    const { library } = await testLibrary();
    const thumbs = { state$: new ObservableValue({ available: false }), request: vi.fn(), cancelQueued: vi.fn() } as unknown as TemplateThumbnails;
    const options = vi.spyOn(templateFacts, 'targetKeys').mockReturnValue({ status: 'ready', value: ['line'] });
    const apply = vi.fn().mockResolvedValue('applied');
    const trial = vi.fn();
    try {
      await render(<TemplatePicker open targetKind="line" nodeScope={undefined} onNodeScope={vi.fn()}
        countText="本行" targetPath="主歌词 / 第 2 行" branches={[]} library={library}
        thumbnails={thumbs} busy={false} previewSize={{ width: 256, height: 144 }}
        canTrial applyBlocked={mode === 'readOnly' ? '工程只读，不能应用模板。' : undefined} trial={undefined} onTrial={trial} onEndTrial={vi.fn()}
        onApply={apply} onClose={vi.fn()}
        initialChoice={{ libraryId: 'personal', templateId: copy.templateId, templateRevision: mode === 'changed' ? 'stale' : copy.templateRevision }} />);
      expect(document.body.textContent).toContain('主歌词 / 第 2 行');
      if (mode === 'readOnly') expect(document.body.textContent).toContain('工程只读');
      expect(button('应用到 本行')?.disabled).toBe(mode !== 'valid');
      if (mode === 'changed') {
        expect(document.querySelector('.picker-trial')?.textContent).toContain('副本已变化');
        expect(trial).not.toHaveBeenCalled();
      } else expect(trial).toHaveBeenCalledWith('personal', 'r1', copy, undefined);
      await click('应用到 本行');
      if (mode === 'valid') expect(apply).toHaveBeenCalledWith('personal', 'r1', copy, undefined);
      else expect(apply).not.toHaveBeenCalled();
    } finally {
      options.mockRestore();
    }
  });
});
