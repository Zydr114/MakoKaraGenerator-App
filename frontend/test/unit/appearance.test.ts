import { emptySong } from '../support/empty-song';
import { BRANCHES, BY_BRANCH, LINES, GROUP_APPEARANCE, STYLE, fakeSession, line, resolvedResponse } from '../support/appearance';
import { describe, expect, it, vi } from 'vitest';
import { BackendError, type MakoClient } from '../../src/client';
import { STYLE_SELECTION_LIMIT, CANDIDATE_PREVIEW, PRESETS_PREVIEW_PROFILE, RESOLVED_STYLE_READ } from '../../src/editor/appearance/appearance-store';
import {
  applicability,
  clipTarget,
  commandTargets,
  describeTargets,
  lineTarget,
  pickTarget,
  PROJECT_TARGET,
  rangeTargets,
  reconcileTargets,
  sampleKeyOf,
  sampleTargetKeys,
  targetCountText,
  targetKey,
  targetsSignature,
  tokenTarget,
  type NodeTarget,
} from '../../src/editor/model/appearance-targets';
import { appearanceTemplate, effectiveRecipes, groupsForTarget, groupSummary, summarizeStyles, styleTarget } from '../../src/editor/appearance/appearance-style';
import { TemplateLibraryStore } from '../../src/editor/library/template-library-store';
import { DEFAULT_SHADOW } from '../../src/editor/model/template-groups';
import { lineAppearance, linePlacement } from '../../src/editor/model/line-placement';
import type { EditorLine } from '../../src/editor/model/lyrics';
import { buildOrchestration } from '../../src/editor/model/orchestration';
import { applicationNames, applicationsOn, indexApplications, nodeScopeOf, orphanTargetText, scopeText, updateSource } from '../../src/editor/model/preset-applications';
import { DEFAULT_SCENE_TEXT_APPEARANCE, lyricStyleToLeadInAppearance, overrideRows, toStaticSceneAppearance } from '../../src/editor/model/style-overrides';
import { parseSourcePath, sourceGroups, sourceTarget, sourceText, STYLE_PROPERTY_TEXT, type SourceContext } from '../../src/editor/model/style-sources';
import { TEMPLATE_GROUPS } from '../../src/editor/model/template-groups';
import { fitPreviewSize } from '../../src/editor/preview/preview-controller';
import { revision, STYLE_PROPERTY_PATHS, type TemplateEffectRecipe, type ProjectPresetRecipe, type StyleChange, type StyleTarget, type CanonicalStyle, type OrchestrationNode, type PresetApplication, type PresetApplicationTargetRead, type SceneTextAppearance, type TemplateSummary } from '../../src/protocol';

describe('外观目标', () => {
  it('首次进入只跟随主动选中的字，同句换字也生效，原拍和本页多选不被改写', () => {
    const { store, session, commands } = fakeSession();
    store.followCurrentLine();
    expect(store.state.targets).toEqual([PROJECT_TARGET]);
    const cursor = { lineId: 'l1', tokenId: 'l1-t0', segmentId: 's1' };
    const shared = Object.assign(session, { navigationCursor: cursor });
    const select = vi.spyOn(session, 'select');
    store.followCurrentLine();
    expect(store.state.targets).toEqual([tokenTarget(LINES[0]!, cursor.tokenId)]);
    shared.navigationCursor = { ...cursor, tokenId: 'l1-t1' };
    store.followCurrentLine();
    expect(store.state.targets).toEqual([tokenTarget(LINES[0]!, 'l1-t1')]);
    const range = LINES.slice(0, 2).map(lineTarget);
    store.setTargets(range);
    store.followCurrentLine();
    expect(store.state.targets).toEqual(range);
    store.setTargets([PROJECT_TARGET]);
    store.followCurrentLine();
    expect(store.state.targets).toEqual([PROJECT_TARGET]);
    expect(select).not.toHaveBeenCalled();
    expect(commands).toHaveLength(0);
    store.dispose();
  });

  it('同轨多选只传选中的句子，编排页传回不同范围时不会写入样式或截断成可用子集', () => {
    const { store, session, commands } = fakeSession();
    store.setTargets([lineTarget(LINES[0]!), lineTarget(LINES[3]!)], 'line:main/l1');
    expect(session.navigationRange).toEqual({ branchId: 'main', lineIds: ['l1', 'l4'], anchorId: 'l1' });
    session.shareLineRange(['l3', 'l2'], 'l3');
    store.followCurrentLine();
    expect(store.state.targets).toEqual(LINES.slice(1, 3).map(lineTarget));
    expect(store.state.anchorKey).toBe('line:main/l3');
    session.shareLineRange(['l3', 'removed']);
    store.followCurrentLine();
    expect(store.state.reselect).toContain('重新选择');
    expect(commands).toHaveLength(0);
    store.dispose();
  });

  it('歌词看成片只定位一帧，保留连续或非连续的多选和锚点，缺行时不改剩余行', () => {
    const { store, session, commands } = fakeSession();
    const select = vi.spyOn(session, 'select');
    for (const lineIds of [['l1', 'l2', 'l3', 'l4'], ['l1', 'l4']]) {
      session.shareLineRange(lineIds, 'l4');
      const original = session.navigationRange;
      store.followCurrentLine();
      store.setTargets([PROJECT_TARGET]);
      store.focusLyricLine(LINES[0]!);
      store.followCurrentLine();
      expect(store.state.targets).toEqual(LINES.filter(l => lineIds.includes(l.id)).map(lineTarget));
      expect(store.state.anchorKey).toBe('line:main/l4');
      expect(session.navigationRange).toBe(original);
    }
    session.shareLineRange(['l1', 'gone']);
    store.focusLyricLine(LINES[0]!);
    expect(store.state.reselect).toContain('重新选择');
    expect(select).not.toHaveBeenCalled();
    expect(commands).toHaveLength(0);
    store.dispose();
  });

  it('从选中的读音拍看整句外观，保留原拍和时间轴光标，切到其他句时才定位那一句', () => {
    const { store, session, commands } = fakeSession();
    const cursor = { lineId: 'l1', tokenId: 'l1-t0', segmentId: 's1' };
    Object.assign(session, { navigationCursor: cursor });
    const selected = { ...session.state, selection: cursor };
    session.state$.set(selected);
    const select = vi.spyOn(session, 'select');
    store.focusLyricLine(LINES[0]!);
    store.followCurrentLine();
    expect(store.state.targets).toEqual([lineTarget(LINES[0]!)]);
    expect(select).not.toHaveBeenCalled();
    store.focusLyricLine(LINES[1]!);
    expect(select).toHaveBeenCalledExactlyOnceWith({ lineId: 'l2' });
    expect(commands).toHaveLength(0);
    store.dispose();
  });

  it('点选：加选只在同一层级内，最后一个不能取消；换层级或工程默认时只选一个；Shift 连选取锚点到目标一段', () => {
    const [l1, l2, l3, l4] = LINES.map(lineTarget);
    let targets = pickTarget([l1!], l3!, true);
    expect(targets.map(targetKey)).toEqual(['line:main/l1', 'line:main/l3']);
    targets = pickTarget(targets, l1!, true);
    expect(targets).toEqual([l3]);
    expect(pickTarget(targets, l3!, true)).toEqual([l3]);
    expect(pickTarget(targets, tokenTarget(LINES[0]!, 'l1-t0'), true)).toEqual([tokenTarget(LINES[0]!, 'l1-t0')]);
    expect(pickTarget(targets, PROJECT_TARGET, true)).toEqual([PROJECT_TARGET]);
    expect(rangeTargets(LINES.map(lineTarget), targetKey(l4!), l2!)).toEqual([l2, l3, l4]);
    expect(rangeTargets(LINES.map(lineTarget), undefined, l2!)).toEqual([l2]);
  });

  it('路径：行号压缩成区间，文本单元列出文字；失效的目标去掉，全部失效回到工程默认', () => {
    const lines = [LINES[0]!, LINES[1]!, LINES[2]!, LINES[3]!].map(lineTarget);
    expect(describeTargets([lines[0]!, lines[1]!, lines[2]!, lines[3]!], BRANCHES, BY_BRANCH)).toBe('主歌词 / 第 1～4 行');
    expect(describeTargets([lines[0]!, lines[2]!, lines[3]!], BRANCHES, BY_BRANCH)).toBe('主歌词 / 第 1、3、4 行');
    expect(describeTargets([tokenTarget(LINES[0]!, 'l1-t0'), tokenTarget(LINES[0]!, 'l1-t1')], BRANCHES, BY_BRANCH)).toBe('主歌词 / 第 1 行 / 「朝」「の」');

    const targets = [lines[0]!, { kind: 'line' as const, branchId: 'main', lineId: 'gone' }];
    expect(reconcileTargets(targets, ['main'], BY_BRANCH)).toEqual([lines[0]]);
    const unchanged = [lines[1]!];
    expect(reconcileTargets(unchanged, ['main'], BY_BRANCH)).toBe(unchanged);
    expect(reconcileTargets([{ kind: 'branch', branchId: 'deleted' }], ['main'], BY_BRANCH)).toEqual([PROJECT_TARGET]);
  });

  it('直接覆盖的显示与预览尺寸', () => {
    const rows = overrideRows([
      { property: 'typography.fontSizePx', value: 80 },
      { property: 'unsung.strokes', value: [] },
      { property: 'sung.fill', value: { kind: 'solid', color: { red: 255, green: 0, blue: 0, alpha: 255 } } },
      { property: 'sung.shadow', value: { kind: 'follow' } },
      { property: 'sung.glow', value: { kind: 'set', value: null } },
      { property: 'wipe.featherRatio', value: 0.2 },
      { property: 'future.property' as never, value: 1 },
    ]);
    expect(rows.map((r) => `${r.label}=${r.text}`)).toEqual([
      '字号=80 px',
      '未唱描边=关',
      '已唱填充=#ff0000',
      '已唱阴影=跟随未唱',
      '已唱辉光=关',
      '擦除羽化=0.2 倍字号',
      'future.property=1',
    ]);
    expect(rows[2]!.swatch).toBe('rgb(255 0 0 / 1)');

    expect(fitPreviewSize(1920, 1080)).toEqual({ width: 1280, height: 720 });
    expect(fitPreviewSize(1080, 1920)).toEqual({ width: 404, height: 720 });
    expect(fitPreviewSize(640, 360)).toEqual({ width: 640, height: 360 });
  });
});

const TEMPLATE: TemplateSummary = {
  templateId: 'p1',
  name: '红色',
  kind: 'line',
  templateRevision: 't1',
  properties: ['typography.fontSizePx', 'sung.fill'],
  hasEffectRecipes: false,
  hasPackageMaterials: false,
  hasPackages: false,
};

/** 一个可以从外面结束的候选试看请求。 */
interface PendingTrial {
  input: Parameters<MakoClient['preview']['renderCandidateStill']>[1];
  resolve: (sha: string) => void;
  reject: (error: unknown) => void;
}

function trialSession() {
  const pending: PendingTrial[] = [];
  const renderCandidateStill = (_id: string, input: PendingTrial['input']) =>
    new Promise((resolve, reject) => {
      pending.push({ input, reject, resolve: (sha) => resolve({ blob: new Blob([sha]), sha256: sha, verified: true }) });
    });
  const runtimeInfo = () => Promise.resolve({ enabled: true, sourceProfiles: [PRESETS_PREVIEW_PROFILE] });
  const fake = fakeSession({ preview: { runtimeInfo, renderCandidateStill } as unknown as Partial<MakoClient['preview']>, supports: (f) => f === CANDIDATE_PREVIEW });
  return { ...fake, pending };
}

const SIZE = { width: 640, height: 360 };
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('外观应用', () => {
  it('从样式库返回只试看原句的原字，字已删除时不回落到整句或工程', async () => {
    const { store, session, pending, commands } = trialSession();
    await flush();
    const original = [tokenTarget(LINES[1]!, 'l2-t0')];
    store.setTargets([lineTarget(LINES[3]!)]);
    expect(store.restoreTargets(original)).toBe(true);
    store.trial('personal', 'copy-r1', { ...TEMPLATE, kind: 'token' }, 1_200_000, SIZE);
    await flush();
    expect(pending[0]?.input.targets).toEqual(original);
    store.endTrial();
    store.setTargets([lineTarget(LINES[3]!)]);
    session.state$.update(state => ({ ...state, linesByBranch: { main: LINES.filter(l => l.id !== 'l2') } }));
    expect(store.restoreTargets(original)).toBe(false);
    expect(store.state.targets).toEqual([lineTarget(LINES[3]!)]);
    expect(commands).toHaveLength(0);
  });

  it('一条命令应用到全部目标，带库修订；之后工程没再变才能一键撤销；库修订对不上时提示重新确认', async () => {
    const { store, commands, control, session } = fakeSession();
    const targets = LINES.slice(0, 2).map(lineTarget);
    store.setTargets(targets);
    expect(await store.apply('personal', 'lib-r1', TEMPLATE)).toBe('applied');
    expect(commands).toEqual([{ type: 'presetApplications.apply', templateLibraryId: 'personal', templateId: 'p1', templateRevision: 'lib-r1', targets }]);
    expect(store.state.lastApplied).toEqual({ templateName: '红色', targetText: '2 行', revision: '1' });
    expect(store.canUndoApply).toBe(true);

    await session.command({ type: 'history.redo' });
    expect(store.canUndoApply).toBe(false);

    control.reply = 'stale';
    expect(await store.apply('personal', 'lib-r0', TEMPLATE)).toBe('stale');
    control.reply = 'ok';
    await store.apply('personal', 'lib-r1', TEMPLATE, { 翻译: 'zh' });
    expect(commands.at(-1)).toMatchObject({ type: 'presetApplications.apply', branchInputs: { 翻译: 'zh' } });
    expect(session.state.notice?.level).toBe('warning');
    expect(store.state.applying).toBeUndefined();
  });

  it('适用规则：有试样选项的目标键时以它为准，没有时按本地规则（文本单元用途只能用于文本单元；文本单元可覆盖字体和字号）', () => {
    const token: TemplateSummary = { ...TEMPLATE, kind: 'token', properties: ['sung.fill'] };
    expect(applicability(token, 'line')).toMatch('只能用于文本单元');
    expect(applicability(token, 'token')).toBeUndefined();
    expect(applicability(TEMPLATE, 'token')).toBeUndefined();
    expect(applicability({ ...TEMPLATE, properties: ['typography.fontFamilyName'] }, 'token')).toBeUndefined();
    expect(applicability({ ...TEMPLATE, properties: ['typography.fallbackFamilyNames'] }, 'token')).toBe('含文本单元不能用的属性：字体');
    expect(applicability(TEMPLATE, 'project')).toBeUndefined();
    // 含效果的模板本地不拦，以后端为准。
    const effect: TemplateSummary = { ...TEMPLATE, properties: ['sung.fill'], hasEffectRecipes: true, hasPackages: true };
    expect(applicability(effect, 'line')).toBeUndefined();
    expect(applicability(effect, 'token')).toBeUndefined();
    const lineKeys = ['line', 'project', 'branch', 'clip', 'group', 'mark'];
    expect(applicability(effect, 'textBlock', lineKeys)).toBeUndefined();
    expect(applicability(effect, 'textBlock', ['line'])).toBeUndefined();
    expect(applicability(effect, 'textBlock', [])).toBeUndefined();
    expect(applicability({ ...token, properties: ['unsung.fill'] }, 'textBlock', ['token'])).toBeUndefined();
    expect(applicability({ ...token, hasEffectRecipes: true }, 'textBlock', ['token'])).toBeUndefined();
    expect(applicability(token, 'textBlock', lineKeys)).toContain('没有可用于文本块');
    expect(applicability({ ...TEMPLATE, properties: ['wipe.featherRatio', 'sung.fill'] }, 'textBlock', lineKeys)).toContain('没有可用于文本块');
    expect(applicability({ ...TEMPLATE, properties: ['unsung.shadow.blurRadiusPx', 'sung.fill'] }, 'textBlock', lineKeys)).toBeUndefined();
    expect(applicability(effect, 'token', lineKeys)).toBe('含作用于整行的效果，不能用于文本单元');
    expect(applicability(effect, 'token', [...lineKeys, 'token'])).toBeUndefined();
    expect(applicability(TEMPLATE, 'token', lineKeys)).toBe('这个模板不能用于文本单元');
    expect(applicability({ ...TEMPLATE, properties: ['sung.fill'] }, 'branch', ['line'])).toBe('这个模板不能用于来源');
    expect(
      sampleTargetKeys({
        samples: [
          { sampleId: 'workshop-single-line-v1', multiLine: false, durationUs: '12000000', targets: [{ key: 'line', binding: { kind: 'lines', ids: [], includeDescendants: false } }] },
          { sampleId: 'workshop-multi-line-v1', multiLine: true, durationUs: '12000000', targets: ['line', 'mark'].map((key) => ({ key, binding: { kind: key, ids: [], includeDescendants: false } })) },
        ],
      }),
    ).toEqual(['line', 'mark']);
  });
});

describe('模板试看（G16）', () => {
  it('用当前修订、播放头和全部目标请求候选帧；换模板中止上一次，只显示最新的；不发命令', async () => {
    const { store, pending, commands } = trialSession();
    await flush();
    expect(store.canTrial).toBe(true);
    const targets = LINES.slice(0, 2).map(lineTarget);
    store.setTargets(targets);
    store.trial('personal', 'lib-r1', TEMPLATE, 1_500_000.4, SIZE);
    expect(store.state.trial).toMatchObject({ status: 'loading', templateName: '红色', targetText: '2 行', revision: '0', timeUs: 1_500_000 });
    expect(pending[0]!.input).toMatchObject({
      expectedProjectRevision: '0',
      templateLibraryId: 'personal',
      templateLibraryRevision: 'lib-r1',
      templateId: 'p1',
      templateRevision: 't1',
      targets,
      size: SIZE,
      timeUs: '1500000',
    });

    store.trial('builtin', 'lib-b', { ...TEMPLATE, templateId: 'b1', name: '蓝色' }, 1_500_000, SIZE);
    expect(pending[0]!.input.signal?.aborted).toBe(true);
    pending[0]!.resolve('old');
    pending[1]!.resolve('new');
    await flush();
    expect(store.state.trial).toMatchObject({ status: 'ready', templateName: '蓝色', sha256: 'new' });

    // 同一个模板、同一时刻不重复请求。
    store.trial('builtin', 'lib-b', { ...TEMPLATE, templateId: 'b1', name: '蓝色' }, 1_500_000, SIZE);
    expect(pending).toHaveLength(2);
    expect(commands).toEqual([]);
  });

  it('来源输入映射带进候选；换映射是另一次试看', async () => {
    const { store, pending } = trialSession();
    await flush();
    store.trial('personal', 'lib-r1', TEMPLATE, 0, SIZE, { 翻译: 'zh' });
    expect(pending[0]!.input).toMatchObject({ branchInputs: { 翻译: 'zh' } });
    store.trial('personal', 'lib-r1', TEMPLATE, 0, SIZE, { 翻译: 'en' });
    expect(pending).toHaveLength(2);
    expect(pending[1]!.input).toMatchObject({ branchInputs: { 翻译: 'en' } });
    store.trial('personal', 'lib-r1', TEMPLATE, 0, SIZE);
    expect('branchInputs' in pending[2]!.input).toBe(false);
  });

  it('工程修订变了（含 409）按新修订重来；后端拒绝时写明原因；结束后不再请求', async () => {
    const { store, pending, session } = trialSession();
    await flush();
    store.trial('personal', 'lib-r1', TEMPLATE, 0, SIZE);
    pending[0]!.reject(new BackendError(409, { code: 'revisionConflict', message: '修订过期', protocolVersion: '1' }));
    await flush();
    expect(store.state.trial?.status).toBe('loading');

    await session.command({ type: 'history.redo' });
    expect(pending[1]!.input.expectedProjectRevision).toBe('1');
    pending[1]!.reject(new BackendError(422, { code: 'commandRejected', message: '所选预设包含不适用于文字目标的属性或相对配方。', protocolVersion: '1' }));
    await flush();
    expect(store.state.trial).toMatchObject({ status: 'error', revision: '1', error: '不能试看：所选预设包含不适用于文字目标的属性或相对配方。' });

    store.endTrial();
    expect(store.state.trial).toBeUndefined();
    await session.command({ type: 'history.redo' });
    expect(pending).toHaveLength(2);
  });
});

describe('工程里的分配', () => {
  const app = (applicationId: string, target: Partial<PresetApplicationTargetRead> & { kind: string }, extra: Partial<PresetApplication> = {}): PresetApplication => ({
    applicationId,
    target: { includeDescendants: false, ...target },
    targetValid: true,
    enabled: true,
    snapshot: { templateId: 'builtin.line', name: '经典整行', kind: 'line', properties: [], hasEffectRecipes: false, hasPackageMaterials: false, hasPackages: false, hasRecipeOverrides: false },
    source: { libraryId: null, revision: null, comparable: false, newVersionAvailable: null },
    branchInputs: {},
    ...extra,
  });

  it('按目标归组；失效目标单独列出；停用的标明；更新只在一个库里找到模板时可用', () => {
    const index = indexApplications([
      app('a1', { kind: 'line', branchId: 'main', lineId: 'l1' }),
      app('a2', { kind: 'line', branchId: 'main', lineId: 'l1' }, { enabled: false }),
      app('a3', { kind: 'line', lineId: 'gone' }, { targetValid: false }),
      app('a4', { kind: 'node', nodeId: 'n1', includeDescendants: true }),
      app('a5', { kind: 'project' }),
    ]);
    expect([...index.byTarget.keys()]).toEqual([targetKey(lineTarget(LINES[0]!)), 'node:n1', 'project']);
    expect(applicationNames(index.byTarget.get('line:main/l1'))).toBe('经典整行、经典整行（已停用）');
    expect(index.invalid.map((a) => [a.applicationId, orphanTargetText(a)])).toEqual([['a3', '已删除的行']]);
    expect(index.other).toEqual([]);
    expect(index.byTarget.get('node:n1')?.map((a) => a.applicationId)).toEqual(['a4']);

    const a = app('a1', { kind: 'project' });
    expect(updateSource(a, (lib) => lib === 'builtin')).toBe('builtin');
    expect(updateSource(a, () => true)).toBeUndefined();
    expect(updateSource(a, () => false)).toBeUndefined();
    expect(updateSource({ ...a, source: { ...a.source, libraryId: 'personal' } }, () => true)).toBe('personal');
  });

  it('保留启用但目标缺失的分配；原编排对象恢复后，重新归到同一目标', () => {
    const target: NodeTarget = { kind: 'node', nodeId: 'harmony', includeDescendants: true };
    const orphan = app('harmony-effect', target, { targetValid: false });
    const project = app('main-style', { kind: 'project' });
    const index = indexApplications([project, orphan]);
    expect(index.byId.get(orphan.applicationId)).toBe(orphan);
    expect(applicationsOn(index, [target])).toEqual([]);
    expect(applicationsOn(index, [PROJECT_TARGET])).toEqual([project]);

    const restored = { ...orphan, targetValid: true };
    const restoredIndex = indexApplications([project, restored]);
    expect(restoredIndex.invalid).toEqual([]);
    expect(applicationsOn(restoredIndex, [target])).toEqual([restored]);
    expect(applicationsOn(restoredIndex, [PROJECT_TARGET])).toEqual([project]);
  });
});

// ── W7 第 8 步：编排对象作为目标（W7 设计 §2.7、§2.8） ──

const placement = { x: 0.5, y: 0.5, anchor: 'Center', rotationDegrees: 0, scale: 1 };
const rect = { widthRatio: 1, heightRatio: 1 };
const onode = (id: string, extra: Partial<OrchestrationNode> = {}): OrchestrationNode => ({ id, placement, referenceRect: rect, ...extra });
/** 主歌词：画面 → 常规（自动）与副歌组；两个片段，读模型里“c2”在前。 */
const MODEL = buildOrchestration({
  ...emptySong(),
  projectSessionId: 's1',
  projectRevision: revision('3'),
  nodes: [
    onode('main/display'),
    onode('main/display/regular', { parentId: 'main/display', layout: { kind: 'Auto', safeArea: { left: 0, top: 0, right: 1, bottom: 1 }, maxWidthRatio: 0.9, slotIds: [] } }),
    onode('chorus', { name: '副歌组', parentId: 'main/display' }),
    onode('backing', { name: '和声组', parentId: 'chorus' }),
  ],
  programs: [
    {
      id: 'program/main',
      branchId: 'main',
      rootContainerId: 'main/display',
      defaultContainerId: 'main/display/regular',
      paragraphs: null,
      clips: [
        { id: 'c2', lineIds: ['l3', 'l4'], containerId: 'main/display/regular' },
        { id: 'c1', name: '主歌', lineIds: ['l1', 'l2'], containerId: 'main/display/regular' },
      ],
    },
  ],
  protocolVersion: '1',
});
const nodeTarget = (nodeId: string, includeDescendants = true): NodeTarget => ({ kind: 'node', nodeId, includeDescendants });

describe('编排对象目标', () => {
  it('点选：节点只选一个；片段只和同一来源的片段加选；同一来源的片段合成一个 clips 目标', () => {
    const [c1, c2] = [clipTarget('main', 'c1'), clipTarget('main', 'c2')];
    expect(pickTarget([nodeTarget('chorus')], nodeTarget('backing'), true)).toEqual([nodeTarget('backing')]);
    expect(pickTarget([c1], c2, true)).toEqual([c1, c2]);
    expect(pickTarget([c1], clipTarget('zh', 'c9'), true)).toEqual([clipTarget('zh', 'c9')]);
    expect(pickTarget([c1], nodeTarget('chorus'), true)).toEqual([nodeTarget('chorus')]);
    expect(commandTargets([c2, nodeTarget('chorus', false), c1, clipTarget('zh', 'c9')])).toEqual([
      { kind: 'clips', branchId: 'main', clipIds: ['c2', 'c1'] },
      { kind: 'node', nodeId: 'chorus', includeDescendants: false },
      { kind: 'clips', branchId: 'zh', clipIds: ['c9'] },
    ]);
    // 应用范围不属于目标身份，但换了范围是另一次试看。
    expect(targetKey(nodeTarget('chorus', false))).toBe(targetKey(nodeTarget('chorus')));
    expect(targetsSignature([nodeTarget('chorus', false)])).not.toBe(targetsSignature([nodeTarget('chorus')]));
  });

  it('路径、数量、试样键与适用规则', () => {
    expect(describeTargets([nodeTarget('backing')], BRANCHES, BY_BRANCH, MODEL)).toBe('主歌词 / 画面 / 副歌组 / 和声组');
    expect(describeTargets([nodeTarget('backing')], BRANCHES, BY_BRANCH)).toBe('编排对象');
    // 没有名称的片段按来源里的顺序编号：c1 从第 1 句开始，排在前面。
    expect(describeTargets([clipTarget('main', 'c2'), clipTarget('main', 'c1')], BRANCHES, BY_BRANCH, MODEL)).toBe('主歌词 / 片段 2、主歌');
    expect(['main/display', 'main/display/regular', 'chorus', 'backing'].map((id) => targetCountText([nodeTarget(id)], MODEL))).toEqual(['这个组', '这个容器', '这个组', '这个组']);
    expect(targetCountText([clipTarget('main', 'c1'), clipTarget('main', 'c2')])).toBe('2 个片段');
    expect([nodeTarget('backing'), nodeTarget('chorus'), clipTarget('main', 'c1'), PROJECT_TARGET].map((t) => sampleKeyOf(t))).toEqual(['group', 'group', 'clip', 'project']);
    expect(sampleKeyOf(nodeTarget('backing'))).toBe('group');
    expect(applicability(TEMPLATE, 'clip', ['line', 'clip'])).toBeUndefined();
    expect(applicability({ ...TEMPLATE, kind: 'token' }, 'group')).toMatch('只能用于文本单元');
  });

  it('编排结构读到之后去掉已不存在的片段和节点；没读到时先保留', () => {
    const targets = [clipTarget('main', 'c1'), clipTarget('main', 'gone')];
    expect(reconcileTargets(targets, ['main'], BY_BRANCH, MODEL)).toEqual([clipTarget('main', 'c1')]);
    expect(reconcileTargets(targets, ['main'], BY_BRANCH)).toBe(targets);
    expect(reconcileTargets([nodeTarget('gone')], ['main'], BY_BRANCH, MODEL)).toEqual([PROJECT_TARGET]);
    expect(reconcileTargets([clipTarget('deleted', 'c1')], ['main'], BY_BRANCH)).toEqual([PROJECT_TARGET]);
  });

  it('分配归到各自的对象上：片段按每个片段，节点写应用范围；失效的写明种类', () => {
    const app = (applicationId: string, target: Partial<PresetApplicationTargetRead> & { kind: string }, targetValid = true): PresetApplication => ({
      applicationId,
      target: { includeDescendants: false, ...target },
      targetValid,
      enabled: true,
      snapshot: { templateId: 't', name: '模板', kind: 'line', properties: [], hasEffectRecipes: false, hasPackageMaterials: false, hasPackages: false, hasRecipeOverrides: false },
      source: { libraryId: null, revision: null, comparable: false, newVersionAvailable: null },
      branchInputs: {},
    });
    const index = indexApplications([
      app('a1', { kind: 'clips', branchId: 'main', clipIds: ['c1'] }),
      app('a2', { kind: 'clips', branchId: 'main', clipIds: ['c1', 'c2'] }),
      app('a3', { kind: 'node', nodeId: 'chorus', includeDescendants: false }),
      app('a4', { kind: 'node', nodeId: 'gone' }, false),
      app('a5', { kind: 'clips', clipIds: ['gone'] }, false),
      app('a6', { kind: 'future' }),
    ]);
    expect(index.byTarget.get('clip:c1')?.map((a) => a.applicationId)).toEqual(['a1', 'a2']);
    expect(applicationsOn(index, [clipTarget('main', 'c1'), clipTarget('main', 'c2')]).map((a) => a.applicationId)).toEqual(['a1', 'a2']);
    expect(nodeScopeOf(index, 'chorus')).toBe(false);
    expect(nodeScopeOf(index, 'backing')).toBeUndefined();
    expect(index.byTarget.get('node:chorus')!.map(scopeText)).toEqual(['只作用于对象本身']);
    expect(scopeText(app('x', { kind: 'node', nodeId: 'n', includeDescendants: true }))).toBe('包括里面的内容');
    expect(scopeText(app('x', { kind: 'project' }))).toBeUndefined();
    expect(index.invalid.map(orphanTargetText)).toEqual(['已删除的编排对象', '已删除的片段']);
    expect(index.other.map(orphanTargetText)).toEqual(['认不出的目标（future）']);
  });

  it('修订先到时等编排确认片段存在，避免删除后预读失效样式', () => {
    const read = vi.fn<MakoClient['projects']['style']>(() => new Promise(() => undefined));
    const { session, store } = fakeSession({ projects: { style: read }, supports: f => f === 'project-sessions.style.read' });
    const target = clipTarget('main', 'c1');
    store.setOrchestration(MODEL);
    store.setTargets([target]);
    read.mockClear();
    const change = (projectRevision: string) => session.state$.set({ ...session.state,
      summary: { ...session.state.summary, projectRevision } });
    change('4');
    expect(read).not.toHaveBeenCalled();
    store.setOrchestration({ ...MODEL, revision: revision('4') });
    expect(read.mock.calls.map(call => call[1])).toEqual([target]);
    read.mockClear();
    change('5');
    store.setOrchestration({ ...MODEL, revision: revision('5'), programByBranch: new Map() });
    expect(read.mock.calls.some(call => call[1].kind === 'clip')).toBe(false);
    expect(store.state.reselect).toBeTruthy();
  });

  it('外观状态：片段合成一个目标应用；节点样式读取使用稳定 ID，应用范围独立可改；编排结构更新后去掉失效目标', async () => {
    const read = vi.fn<MakoClient['projects']['style']>(() => new Promise(() => undefined));
    const { store, commands } = fakeSession({ projects: { style: read }, supports: f => f === 'project-sessions.style.read' });
    store.setOrchestration(MODEL);
    store.setTargets([clipTarget('main', 'c1'), clipTarget('main', 'c2')]);
    await store.apply('builtin', 'lib-r1', TEMPLATE);
    expect(commands.at(-1)).toMatchObject({ targets: [{ kind: 'clips', branchId: 'main', clipIds: ['c1', 'c2'] }] });
    expect(store.state.lastApplied?.targetText).toBe('2 个片段');

    store.setTargets([nodeTarget('chorus')]);
    store.setIncludeDescendants(false);
    expect(store.state.targets).toEqual([nodeTarget('chorus', false)]);
    await store.apply('builtin', 'lib-r1', TEMPLATE);
    expect(commands.at(-1)).toMatchObject({ targets: [{ kind: 'node', nodeId: 'chorus', includeDescendants: false }] });
    expect(store.state.lastApplied?.targetText).toBe('这个组');
    expect(read.mock.calls.map(call => call[1])).toContainEqual({ kind: 'node', nodeId: 'chorus' });
    expect(read.mock.calls.map(call => call[1])).toContainEqual(clipTarget('main', 'c1'));

    store.setOrchestration(buildOrchestration({ ...emptySong(), projectSessionId: 's1', projectRevision: revision('4'), nodes: [onode('main/display')], programs: [], protocolVersion: '1' }));
    expect(store.state.targets).toEqual([PROJECT_TARGET]);
  });
});

it('纯计时修订复用模板分配，但缺少来源上下文的歌词行仍重新读取样式', async () => {
  const applicationsFeature = 'project-sessions.preset-applications.read';
  const styleFeature = 'project-sessions.style.read';
  const presetApplications = vi.fn<MakoClient['projects']['presetApplications']>(async (projectSessionId, projectRevision) => ({
    projectSessionId, projectRevision, applications: [], protocolVersion: '1',
  }));
  const style = vi.fn<MakoClient['projects']['style']>(async (projectSessionId, target, projectRevision) => ({
    projectSessionId, projectRevision, target, baseline: STYLE, local: [], staticHierarchy: STYLE,
    hasPresetApplications: false, resolution: 'staticHierarchy', protocolVersion: '1',
  }));
  const { store, session } = fakeSession({
    projects: { presetApplications, style },
    supports: (feature) => feature === applicationsFeature || feature === styleFeature,
    hasOnlyTimingChanges: (from, to) => from === '0' && to === '1',
  });
  const target = lineTarget(LINES[0]!);
  store.setTargets([target]);
  await flush();
  const { applications, styles } = store.state;
  expect(applications?.status).toBe('ready');
  expect(styles?.status).toBe('ready');

  const publishRevision = (projectRevision: string) => session.state$.update((state) => ({
    ...state, summary: { ...state.summary, projectRevision },
  }));
  publishRevision('1');
  await flush();
  expect(presetApplications.mock.calls).toEqual([['s1', '0']]);
  expect(style.mock.calls.map(call => call.slice(0, 3))).toEqual([['s1', PROJECT_TARGET, '0'], ['s1', target, '0'], ['s1', target, '1']]);
  expect(store.state.applications).toMatchObject({ revision: '1', status: 'ready' });
  expect(store.state.applications?.index).toBe(applications?.index);
  expect(store.state.styles).toMatchObject({ revision: '1', status: 'ready' });
  expect(store.state.styles?.local?.projectRevision).toBe('1');

  publishRevision('2');
  await flush();
  expect(presetApplications.mock.calls).toEqual([['s1', '0'], ['s1', '2']]);
  expect(style.mock.calls.map(call => call.slice(0, 3))).toEqual([['s1', PROJECT_TARGET, '0'], ['s1', target, '0'], ['s1', target, '1'], ['s1', target, '2']]);
  expect(store.state.applications).toMatchObject({ revision: '2', status: 'ready' });
  expect(store.state.styles).toMatchObject({ revision: '2', status: 'ready', local: { projectRevision: '2' } });
  store.dispose();
});

describe('外观来源', () => {
  const app = (applicationId: string, name: string, target: Partial<PresetApplicationTargetRead> & { kind: string }, targetValid = true): PresetApplication => ({
    applicationId,
    target: { includeDescendants: false, ...target },
    targetValid,
    enabled: true,
    snapshot: { templateId: 't', name, kind: 'line', properties: [], hasEffectRecipes: false, hasPackageMaterials: false, hasPackages: false, hasRecipeOverrides: false },
    source: { libraryId: null, revision: null, comparable: false, newVersionAvailable: null },
    branchInputs: {},
  });
  const apps = [
    app('a1', '红字', { kind: 'line', branchId: 'main', lineId: 'l2' }),
    app('a2', '大字', { kind: 'node', nodeId: 'main/display/regular', includeDescendants: true }),
    app('a3', '片段样式', { kind: 'clips', branchId: 'main', clipIds: ['c1'] }),
    app('a4', '光', { kind: 'token', branchId: 'main', lineId: 'l1', tokenId: 'l1-t1' }),
    app('a5', '旧', { kind: 'line', branchId: 'main', lineId: 'gone' }, false),
  ];
  const ctx: SourceContext = { branches: BRANCHES, linesByBranch: BY_BRANCH, applications: indexApplications(apps).byId, model: MODEL };

  it('来源路径：工程样式、三层直接覆盖、分配；认不出的原样保留', () => {
    expect(parseSourcePath('default')).toEqual({ kind: 'default' });
    expect(parseSourcePath('styleOverride')).toEqual({ kind: 'project' });
    expect(parseSourcePath('lyricPresentation.nodes.main/display.styleOverride')).toEqual({ kind: 'node', nodeId: 'main/display' });
    expect(parseSourcePath('lyricPresentation.programs.program/main.clips.c1.styleOverride')).toEqual({ kind: 'clip', programId: 'program/main', clipId: 'c1' });
    expect(parseSourcePath('lyricStyle')).toEqual({ kind: 'project' });
    expect(parseSourcePath('lyrics.branches.main.styleOverride')).toEqual({ kind: 'branch', branchId: 'main' });
    expect(parseSourcePath('lyrics.branches.main.lines.l2.styleOverride')).toEqual({ kind: 'line', branchId: 'main', lineId: 'l2' });
    expect(parseSourcePath('lyrics.branches.main.lines.l1.tokens.l1-t1.styleOverride')).toEqual({ kind: 'token', branchId: 'main', lineId: 'l1', tokenId: 'l1-t1' });
    expect(parseSourcePath('presetApplications.a1.snapshot.style')).toEqual({ kind: 'application', applicationId: 'a1' });
    expect(parseSourcePath('somewhere.else')).toEqual({ kind: 'unknown', path: 'somewhere.else' });
  });

  it('来源写成一句话，点它选中的目标', () => {
    const text = (path: string) => sourceText(parseSourcePath(path), ctx);
    expect(text('lyricStyle')).toBe('工程样式');
    expect(text('lyrics.branches.main.styleOverride')).toBe('来源“主歌词”的直接覆盖');
    expect(text('lyrics.branches.main.lines.l1.tokens.l1-t1.styleOverride')).toBe('主歌词 / 第 1 行 / 「の」的直接覆盖');
    expect(['a1', 'a2', 'a3', 'a4', 'a5', 'nope'].map((id) => text(`presetApplications.${id}.snapshot.style`))).toEqual([
      '分配“红字”（第 2 行）',
      '分配“大字”（画面 / 常规）',
      '分配“片段样式”（片段“主歌”）',
      '分配“光”（第 1 行「の」）',
      '分配“旧”（目标已不存在）',
      '一个分配（还没读到）',
    ]);
    const target = (path: string) => sourceTarget(parseSourcePath(path), ctx);
    expect(target('default')).toEqual(PROJECT_TARGET);
    expect(target('styleOverride')).toEqual(PROJECT_TARGET);
    expect(target('lyricPresentation.nodes.main/display.styleOverride')).toEqual(nodeTarget('main/display'));
    expect(target('lyricPresentation.programs.program/main.clips.c1.styleOverride')).toEqual(clipTarget('main', 'c1'));
    expect(text('lyricPresentation.programs.program/main.clips.c1.styleOverride')).toContain('主歌');
    expect(target('lyricStyle')).toEqual(PROJECT_TARGET);
    expect(target('lyrics.branches.main.lines.l2.styleOverride')).toEqual({ kind: 'line', branchId: 'main', lineId: 'l2' });
    expect(target('presetApplications.a2.snapshot.style')).toEqual(nodeTarget('main/display/regular'));
    expect(target('presetApplications.a3.snapshot.style')).toEqual(clipTarget('main', 'c1'));
    expect(target('presetApplications.a5.snapshot.style')).toBeUndefined();
    expect(target('somewhere.else')).toBeUndefined();
  });

  it('按属性分组：组里来源相同时合成一行，不同时逐个属性列出', () => {
    const sources = TEMPLATE_GROUPS.flatMap((g) => g.properties).map((property) => ({
      property,
      sourcePath: property === 'unsung.shadow.color' ? 'presetApplications.a1.snapshot.style' : 'lyricStyle',
    }));
    const groups = sourceGroups({ style: STYLE, sources });
    expect(groups.map((g) => g.label)).toEqual(TEMPLATE_GROUPS.map((g) => g.label));
    expect(groups[0]).toMatchObject({ value: { text: 'Noto Sans CJK JP · 回退：Arial' }, rows: [{ path: 'lyricStyle' }] });
    const unsung = groups.find((g) => g.id === 'unsung')!;
    expect(unsung).toMatchObject({ value: { text: '#ffffff', swatch: 'rgb(255 255 255 / 1)' }, rows: [{ path: 'lyricStyle' }] });
    expect(groups.find((g) => g.id === 'sungShadow')?.value).toEqual({ text: '跟随未唱' });
    const shadow = groups.find((g) => g.id === 'shadow')!;
    expect(shadow.rows.map((r) => `${r.property ? `${STYLE_PROPERTY_TEXT[r.property]} · ` : ''}来自 ${sourceText(r.source, ctx)}`)).toEqual([
      '未唱阴影 · 来自 工程样式',
      '未唱阴影颜色 · 来自 分配“红字”（第 2 行）',
      '未唱阴影渐变 · 来自 工程样式',
      '未唱阴影不透明度 · 来自 工程样式',
      '未唱阴影角度 · 来自 工程样式',
      '未唱阴影距离 · 来自 工程样式',
      '未唱阴影模糊 · 来自 工程样式',
      '未唱阴影扩张 · 来自 工程样式',
    ]);
    // 来源里没有的组不列。
    expect(sourceGroups({ style: STYLE, sources: sources.filter((s) => s.property === 'scale') }).map((g) => g.id)).toEqual(['scale']);
  });
});

describe('歌词页的“外观”和“显示在”（界面改版批 4）', () => {
  const app = (name: string, target: Partial<PresetApplicationTargetRead> & { kind: string }, enabled = true): PresetApplication => ({
    applicationId: name,
    target: { includeDescendants: false, ...target },
    targetValid: true,
    enabled,
    snapshot: { templateId: 't', name, kind: 'line', properties: [], hasEffectRecipes: false, hasPackageMaterials: false, hasPackages: false, hasRecipeOverrides: false },
    source: { libraryId: null, revision: null, comparable: false, newVersionAvailable: null },
    branchInputs: {},
  });
  const lines = [...LINES, line('l5', ['夜'])];
  const [l1, l2, l3, , l5] = lines as [EditorLine, EditorLine, EditorLine, EditorLine, EditorLine];

  it('显示在：所在片段与容器；不在片段里时是默认容器', () => {
    expect(linePlacement(MODEL, l1, lines)).toEqual({ title: '主歌', detail: '片段 第 1～2 句，容器：常规', clipId: 'c1', containerId: 'main/display/regular' });
    expect(linePlacement(MODEL, l3, lines)?.title).toBe('片段 2');
    expect(linePlacement(MODEL, l5, lines)).toEqual({ title: '常规', detail: '不在片段里，用默认容器', containerId: 'main/display/regular' });
  });

  it('外观：从行往上找最近一层启用的分配；节点要包括里面的内容才算', () => {
    const index = indexApplications([
      app('基础', { kind: 'project' }),
      app('来源样式', { kind: 'branch', branchId: 'main' }),
      app('只对象', { kind: 'node', nodeId: 'main/display/regular', includeDescendants: false }),
      app('大字', { kind: 'node', nodeId: 'main/display', includeDescendants: true }),
      app('片段样式', { kind: 'clips', branchId: 'main', clipIds: ['c1'] }),
      app('红字', { kind: 'line', branchId: 'main', lineId: 'l2' }),
      app('停用', { kind: 'line', branchId: 'main', lineId: 'l1' }, false),
    ]);
    expect(lineAppearance(index, MODEL, l2, lines, '主歌词')).toEqual({ name: '红字', source: '本行直接分配' });
    expect(lineAppearance(index, MODEL, l1, lines, '主歌词')).toEqual({ name: '片段样式', source: '继承自片段「主歌」' });
    expect(lineAppearance(index, MODEL, l3, lines, '主歌词')).toEqual({ name: '大字', source: '继承自「画面」' });
    // 编排结构还没读到时跳过片段和节点。
    expect(lineAppearance(index, undefined, l3, lines, '主歌词')).toEqual({ name: '来源样式', source: '继承自来源「主歌词」' });
    expect(lineAppearance(indexApplications([app('基础', { kind: 'project' })]), MODEL, l3, lines, '主歌词').source).toBe('继承自工程默认');
    expect(lineAppearance(indexApplications([]), MODEL, l3, lines, '主歌词')).toEqual({ source: '没有分配模板，用默认样式' });
  });

  it('前奏独立外观转换：静态收敛包材质，同步配色时保留前奏字号和字距', () => {
    expect(DEFAULT_SCENE_TEXT_APPEARANCE.pending.strokes).toEqual([]);
    expect(DEFAULT_SCENE_TEXT_APPEARANCE.typography.fontSizePx).toBe(32);

    const withPackage: SceneTextAppearance = {
      ...DEFAULT_SCENE_TEXT_APPEARANCE,
      pending: {
        fill: { kind: 'package', packageId: 'pkg', revision: '1', exportId: 'f', parametersJson: '{}' },
        strokes: [{ material: { kind: 'package', packageId: 'pkg', revision: '1', exportId: 's', parametersJson: '{}' }, widthPx: 3, join: 'round' }],
        shadow: null,
        glow: null,
      },
    };
    const staticConverted = toStaticSceneAppearance(withPackage);
    expect(staticConverted.pending.fill).toEqual({ kind: 'solid', color: { red: 255, green: 255, blue: 255, alpha: 255 } });
    expect(staticConverted.pending.strokes[0]?.material).toEqual({ kind: 'solid', color: { red: 255, green: 255, blue: 255, alpha: 255 } });

    const lyricStyle: CanonicalStyle = {
      typography: { fontFamilyName: 'Noto Sans JP', fallbackFamilyNames: ['Meiryo'], fontSizePx: 64, fontWeight: 700, isBold: true, isItalic: false, letterSpacingPx: 2 },
      ruby: { relativeScale: null, gapPx: null },
      unsung: { fill: { kind: 'solid', color: { red: 240, green: 240, blue: 240, alpha: 255 } }, strokes: [], shadow: null, glow: null },
      sung: {
        fill: { kind: 'solid', color: { red: 255, green: 90, blue: 160, alpha: 255 } },
        strokes: { kind: 'follow' },
        shadow: { kind: 'follow' },
        glow: { kind: 'follow' },
      },
      wipe: { featherRatio: 0.1, highlight: null },
      verticalCenterRatio: 0.85,
      horizontalAlignment: 'center',
      opacity: 0.9,
      scale: 1,
    };
    const synced = lyricStyleToLeadInAppearance(lyricStyle, { ...DEFAULT_SCENE_TEXT_APPEARANCE, typography: { ...DEFAULT_SCENE_TEXT_APPEARANCE.typography, fontSizePx: 28, letterSpacingPx: 1 } });
    expect(synced.typography).toMatchObject({ fontFamilyName: 'Noto Sans JP', fontSizePx: 28, letterSpacingPx: 1, fontWeight: 700, isBold: true });
    expect(synced.pending.fill).toEqual(lyricStyle.unsung.fill);
    expect(synced.elapsed.fill).toEqual(lyricStyle.sung.fill);
    expect(synced.opacity).toBe(0.9);

  });
});

const localOverrides = (target: StyleTarget): StyleChange[] => target.kind === 'line' && target.lineId === 'l2'
  ? [{ property: 'unsung.shadow', value: null }]
  : [{ property: 'opacity', value: 1 }, { property: 'unsung.shadow.opacity', value: 0.4 }];

function styleSession(options: Parameters<typeof fakeSession>[0] = {}, local = localOverrides) {
  const style = vi.fn<MakoClient['projects']['style']>(async (projectSessionId, target, projectRevision) => ({
    projectSessionId, target, projectRevision, baseline: STYLE, staticHierarchy: STYLE, local: local(target),
    resolution: 'staticHierarchy', hasPresetApplications: false, protocolVersion: '1',
  }));
  const resolvedStyle = vi.fn<MakoClient['projects']['resolvedStyle']>(async (_, rev) => resolvedResponse(STYLE, rev));
  return { style, resolvedStyle, ...fakeSession({ ...options, projects: { style, resolvedStyle, ...options.projects },
    supports: feature => feature === RESOLVED_STYLE_READ || feature === 'project-sessions.style.read' }) };
}

it('仅背景修改复用本地样式与解析来源，后续修改重新读取', async () => {
  const { session, store, style, resolvedStyle } = styleSession({
    hasOnlyBackgroundChanges: (from, to) => from === '0' && to === '1',
  });
  await flush();
  const previous = store.state.styles;
  const publish = (projectRevision: string) => session.state$.update(s => ({ ...s, summary: { ...s.summary, projectRevision } }));
  publish('1');
  await flush();
  expect(store.state.styles).toMatchObject({
    revision: '1', status: 'ready', local: { projectRevision: '1' }, resolved: { projectRevision: '1' },
  });
  expect(previous?.local?.projectRevision).toBe('0');
  publish('2');
  await flush();
  expect(style.mock.calls.map(c => c[2])).toEqual(['0', '2']);
  expect(resolvedStyle.mock.calls.map(c => c[1])).toEqual(['0', '2']);
  store.dispose();
});

function lineStyleTimingSession(firstContext: 'container' | 'scheduledSlot', secondLayout: 'Auto' | 'SlotSequence') {
  const targets = LINES.slice(0, 2).map(lineTarget);
  const layoutModel = (kind: typeof secondLayout, rev: string) => buildOrchestration({
    ...emptySong(),
    projectSessionId: 's1', projectRevision: revision(rev), programs: [], protocolVersion: '1',
    nodes: ['l1', 'l2'].map(lineId => {
      const layoutKind = lineId === 'l1' ? (firstContext === 'scheduledSlot' ? 'SlotSequence' : 'Auto') : kind;
      return onode(lineId, { layout: { ...MODEL.byId.get('main/display/regular')!.layout!, kind: layoutKind,
        slotIds: layoutKind === 'Auto' ? [] : [lineId + '/a', lineId + '/b'] } });
    }),
  });
  let finishRead!: () => void;
  const pending = new Promise<void>(resolve => { finishRead = resolve; });
  const read = vi.fn<MakoClient['projects']['resolvedStyle']>(async (_, rev, query) => {
    if (!('lineId' in query)) return resolvedResponse(STYLE, rev);
    if (rev === '1') await pending;
    const { lineId, branchId } = query;
    const moved = rev !== '0' && fake.store.orchestrationModel?.byId.get(lineId)?.layout?.kind === 'SlotSequence';
    const contextKind = moved || (lineId === 'l1' && firstContext === 'scheduledSlot') ? 'scheduledSlot' : 'container';
    const nodeId = contextKind === 'scheduledSlot' ? lineId + (rev === '0' ? '/a' : '/b') : lineId;
    const textNodeId = nodeId + '/text';
    return { ...resolvedResponse({ ...STYLE, opacity: moved ? 0.8 : 0.2 }, rev),
      context: { contextKind, lineId, branchId, tokenId: null, clipId: null, containerId: lineId,
        nodeId, textNodeId, nodePath: [nodeId, textNodeId] } };
  });
  const fake = styleSession({ projects: { resolvedStyle: read }, hasOnlyTimingChanges: (from, to) => from === '0' && to === '1' }, () => []);
  fake.store.setOrchestration(layoutModel(secondLayout, '0'));
  fake.store.setTargets(targets);
  const editTiming = () => fake.session.state$.update(state => ({ ...state, summary: { ...state.summary, projectRevision: '1' } }));
  return { ...fake, targets, read, finishRead, layoutModel, editTiming };
}

describe('基础样式检查器', () => {
  it('八组恰好覆盖所有属性，Token 保留注音与透明度，过滤行排版及变换', () => {
    const groups = groupsForTarget('project');
    expect(groups.map(g => g.label)).toEqual(['文字', '填充', '描边', '阴影', '辉光', '擦除与高亮', '注音', '位置与整体']);
    expect(groups.flatMap(g => g.properties).sort()).toEqual([...STYLE_PROPERTY_PATHS].sort());
    const token = groupsForTarget('token');
    expect(token.find(g => g.id === 'text')?.properties).toEqual(['typography.fontFamilyName', 'typography.fontSizePx']);
    expect(token.at(-1)?.properties).toEqual(['opacity']);
    expect(token.find(g => g.id === 'ruby')?.properties).toHaveLength(2);
  });

  it('逐属性汇总共同值、混合态及本层覆写并集，已唱跟随读取未唱有效分量', () => {
    const first = { ...STYLE, unsung: { ...STYLE.unsung, shadow: DEFAULT_SHADOW } };
    const second = structuredClone(first);
    second.unsung.shadow.blurRadiusPx = 12;
    const selection = summarizeStyles([
      { style: first, local: [{ property: 'unsung.shadow.color', value: DEFAULT_SHADOW.color }] },
      { style: second, local: [{ property: 'unsung.shadow.color', value: DEFAULT_SHADOW.color }, { property: 'sung.shadow', value: { kind: 'follow' } }] },
    ]);
    expect(selection.mixed).toEqual(new Set(['unsung.shadow', 'unsung.shadow.blurRadiusPx', 'sung.shadow.blurRadiusPx']));
    expect(selection.mixedModes.size).toBe(0);
    const partlyOff = summarizeStyles([{ style: STYLE, local: [] }, { style: second, local: [] }]);
    expect(partlyOff.mixedModes.has('unsung.shadow')).toBe(true);
    expect(partlyOff.leafSamples.get('unsung.shadow.blurRadiusPx')).toBe(12);
    const groups = groupsForTarget('line');
    expect(groupSummary(groups.find(g => g.id === 'ruby')!, selection)).toEqual({ text: '跟随歌词注音', count: 0 });
    expect(groupSummary(groups.find(g => g.id === 'shadow')!, selection)).toEqual({ text: '混合', count: 2 });
    expect(groupSummary(groups.find(g => g.id === 'fill')!, selection)).toEqual({ text: '未唱 #ffffff · 已唱 #ff0000', count: 0 });
  });

  it('六类单选立即读取两种投影，开合来源不会产生额外请求', async () => {
    const { store, style, resolvedStyle } = styleSession();
    store.setOrchestration(MODEL);
    const targets = [PROJECT_TARGET, { kind: 'branch' as const, branchId: 'main' }, nodeTarget('chorus'),
      clipTarget('main', 'c1'), lineTarget(LINES[0]!), tokenTarget(LINES[0]!, 'l1-t0')];
    for (const target of targets) {
      store.setTargets([target]);
      await flush();
      expect(store.state.styles?.status).toBe('ready');
      expect(store.state.styles?.resolved).toBeDefined();
    }
    store.setSourcesOpen(true);
    store.setSourcesOpen(false);
    expect(style.mock.calls.map(c => c[1])).toEqual(targets.map(styleTarget));
    expect(resolvedStyle.mock.calls.map(c => c[2])).toEqual([
      { targetKind: 'project' }, { targetKind: 'branch', branchId: 'main' }, { targetKind: 'node', nodeId: 'chorus' },
      { targetKind: 'clip', branchId: 'main', clipId: 'c1' }, { branchId: 'main', lineId: 'l1' }, { branchId: 'main', lineId: 'l1', tokenId: 'l1-t0' },
    ]);
    store.dispose();
  });

  it('批量 patch、单项恢复与全部恢复各写一条命令，合并父子冲突，拒绝重入、只读和缺失能力', async () => {
    const { store, commands } = styleSession();
    const targets = LINES.slice(0, 2).map(lineTarget);
    store.setTargets(targets);
    await flush();
    const changes: StyleChange[] = [{ property: 'opacity', value: 0.7 }];
    expect(await store.patchStyles([{ property: 'unsung.fill', value: structuredClone(STYLE.unsung.fill) }])).toBe(true);
    expect(commands).toEqual([]);
    const first = store.patchStyles(changes);
    expect(await store.patchStyles(changes)).toBe(false);
    expect(await first).toBe(true);
    await flush();
    await store.restoreStyles(['opacity']);
    await flush();
    await store.restoreAllLocal();
    expect(commands).toEqual([
      { type: 'styles.patch', targets, changes },
      { type: 'styles.restore', targets, properties: ['opacity'] },
      { type: 'styles.restore', targets, properties: ['opacity', 'unsung.shadow'] },
    ]);
    for (const options of [{ readOnly: true }, { supportsCommand: () => false }]) {
      const locked = styleSession(options);
      await flush();
      expect(await locked.store.patchStyles(changes)).toBe(false);
      expect(await locked.store.restoreAllLocal()).toBe(false);
      expect(locked.commands).toEqual([]);
      locked.store.dispose();
    }
    store.dispose();
  });

  it.each([
    ['scheduledSlot', 'SlotSequence'],
    ['container', 'SlotSequence'],
    ['scheduledSlot', 'Auto'],
  ] as const)('多选计时修改后重读槽位样式（首行 %s、次行 %s），按新值去重写入', async (firstContext, secondLayout) => {
    const { store, commands, targets, read, finishRead, editTiming } = lineStyleTimingSession(firstContext, secondLayout);
    await flush();
    const previous = store.state.styles?.selection;
    expect(previous?.first.opacity).toBe(0.2);
    editTiming();
    expect(read.mock.calls.filter(call => call[1] === '1').map(call => call[2])).toEqual([
      { branchId: 'main', lineId: 'l1' }, { branchId: 'main', lineId: 'l2' },
    ]);
    expect(store.state.styles?.status).toBe('loading');
    expect(store.state.styles?.selection).toBe(previous);
    expect(store.hasFreshStyles(store.state.styles)).toBe(false);
    expect(store.canPatchStyles).toBe(false);
    const changes: StyleChange[] = [{ property: 'opacity', value: 0.2 }];
    expect(await store.patchStyles(changes)).toBe(false);
    expect(await store.restoreStyles(['opacity'])).toBe(false);
    expect(commands).toEqual([]);

    finishRead();
    await flush();
    expect(store.state.styles?.selection?.first.opacity).toBe(firstContext === 'scheduledSlot' ? 0.8 : 0.2);
    expect(store.state.styles?.selection?.mixed.has('opacity')).toBe(firstContext === 'container' || secondLayout === 'Auto');
    expect(store.hasFreshStyles(store.state.styles)).toBe(true);
    expect(await store.patchStyles(changes)).toBe(true);
    expect(commands).toEqual([{ type: 'styles.patch', targets, changes }]);
    store.dispose();
  });

  it('多选自动容器跨计时修订复用，迟到的编排模型指出轮换容器时重读', async () => {
    const { store, read, style, layoutModel, finishRead, editTiming } = lineStyleTimingSession('container', 'Auto');
    await flush();
    const previous = store.state.styles?.selection;
    read.mockClear();
    style.mockClear();
    editTiming();
    expect(store.hasFreshStyles(store.state.styles)).toBe(true);
    expect(store.state.styles?.selection).toBe(previous);
    expect(read).not.toHaveBeenCalled();
    expect(style).not.toHaveBeenCalled();

    store.setOrchestration(layoutModel('SlotSequence', '1'));
    expect(store.hasFreshStyles(store.state.styles)).toBe(false);
    expect(read).toHaveBeenCalledTimes(2);
    finishRead();
    await flush();
    expect(store.hasFreshStyles(store.state.styles)).toBe(true);
    expect(store.state.styles?.selection?.mixed.has('opacity')).toBe(true);
    store.dispose();
  });

  it('编排模型缺失时，多选容器在计时修订后重新读取', async () => {
    const { store, read, editTiming, finishRead } = lineStyleTimingSession('container', 'Auto');
    await flush();
    store.setOrchestration(undefined);
    read.mockClear();
    editTiming();
    expect(read).toHaveBeenCalledTimes(2);
    expect(store.canPatchStyles).toBe(false);
    finishRead();
    await flush();
    expect(store.hasFreshStyles(store.state.styles)).toBe(true);
    store.dispose();
  });

  it('选区部分读取失败时不发布共同值，重试读取完整选区后才允许编辑', async () => {
    let fail = true;
    const { store } = styleSession({ projects: {
      resolvedStyle: async (_, rev, query) => {
        if (fail && 'lineId' in query && query.lineId === 'l2') throw new Error('读取失败');
        return resolvedResponse(STYLE, rev);
      },
    } });
    store.setTargets(LINES.slice(0, 2).map(lineTarget));
    await flush();
    expect(store.state.styles?.status).toBe('error');
    expect(store.state.styles?.selection).toBeUndefined();
    expect(store.canPatchStyles).toBe(false);
    fail = false;
    store.reloadStyles();
    await flush();
    expect(store.canPatchStyles).toBe(true);
    store.dispose();
  });

  it('限制请求并发，超限不读取样本，旧选区迟到响应不会发布', async () => {
    const lines = Array.from({ length: STYLE_SELECTION_LIMIT + 1 }, (_, i) => line('row' + i, ['词']));
    const releases: (() => void)[] = [];
    const read = vi.fn<MakoClient['projects']['resolvedStyle']>((_, rev) => new Promise(resolve => {
      releases.push(() => resolve(resolvedResponse(STYLE, rev)));
    }));
    const { store } = styleSession({ lines, projects: { resolvedStyle: read } });
    store.setTargets(lines.slice(0, 12).map(lineTarget));
    expect(read.mock.calls).toHaveLength(5); // 初始工程 + 4 个工作协程
    releases[1]!();
    await flush();
    expect(read.mock.calls).toHaveLength(6);
    store.setTargets(lines.map(lineTarget));
    expect(store.state.styles?.status).toBe('limited');
    releases.forEach(release => release());
    await flush();
    expect(read.mock.calls).toHaveLength(6);
    expect(store.state.styles?.selection).toBeUndefined();
    expect(store.canPatchStyles).toBe(false);
    store.dispose();
  });

  it.each(['已删除', '已更新'])('原模板%s时仍从工程固定快照及有效覆写另存模板', async sourceState => {
    const recipe: TemplateEffectRecipe = { recipeId: 'fx', name: '光', target: 'line', packageId: 'pkg', revision: 'sha', exportId: 'controller',
      parametersJson: '{}', overlayLayer: 'aboveText', enabled: true, readScope: 'boundSources', branchInput: null, fixedSeed: '42', configurationId: null };
    const app: PresetApplication = { applicationId: 'a', enabled: true, targetValid: true, target: { kind: 'project', includeDescendants: false },
      snapshot: { ...TEMPLATE, hasEffectRecipes: true, hasPackages: true, hasRecipeOverrides: true }, branchInputs: {},
      source: { comparable: false, newVersionAvailable: null, revision: null, libraryId: null } };
    const definition = appearanceTemplate('来源', 'line', resolvedResponse(STYLE), [recipe]);
    const command = vi.fn<MakoClient['templates']['command']>().mockResolvedValue({
      libraryId: 'personal', changed: true, previousRevision: 'lib', revision: 'next', templateId: 'new', protocolVersion: '1',
    });
    const updated = { ...TEMPLATE, templateRevision: 'changed' };
    const snapshot = vi.fn<MakoClient['projects']['presetApplicationSnapshot']>(async (projectSessionId, applicationId, projectRevision) =>
      ({ projectSessionId, applicationId, projectRevision, definition, protocolVersion: '1' }));
    const fake = styleSession({
      templates: {
        command, listAll: async () => ({ revision: 'lib', templates: sourceState === '已删除' ? [] : [updated] }),
        fullDetail: async id => ({ libraryId: id, revision: 'lib', summary: updated, definitionFormat: 'full', definitionAvailability: 'fullAvailable',
          definition: { ...definition, effectRecipes: [] }, packageClosureDetails: [], protocolVersion: '1' }),
      },
      projects: {
        presetApplicationSnapshot: snapshot, presetApplicationRecipes: async (projectSessionId, applicationId, projectRevision) => ({
          projectSessionId, applicationId, projectRevision, protocolVersion: '1', packages: [], recipes: [{ ...recipe, snapshotEnabled: true,
            overrideEnabled: false, effectiveEnabled: false, snapshotParametersJson: '{}', overrideParametersJson: '{"size":3}',
            effectiveParametersJson: '{"size":3}', hasOverrides: true }],
        }),
      },
    });
    await flush();
    const library = new TemplateLibraryStore(fake.client);
    await library.load();
    if (sourceState === '已更新') {
      await library.select({ libraryId: 'personal', templateId: TEMPLATE.templateId });
      library.edit({ ...definition, name: '正在编辑' });
    }
    const captured = await fake.store.templateFromSelection('保存的外观', app);
    expect(snapshot).toHaveBeenCalledWith('s1', 'a', '0');
    expect(captured.packages).toEqual([{ kind: 'project', projectSessionId: 's1', projectRevision: '0', packageId: 'pkg', packageRevision: 'sha' }]);
    expect(captured.effectRecipes).toEqual([{ ...recipe, enabled: false, parametersJson: '{"size":3}' }]);
    expect(await library.create(captured)).toBe(true);
    expect(command.mock.calls).toEqual([['personal', 'lib', { type: 'create', definitionFormat: 'full', definition: captured }]]);
    if (sourceState === '已更新') expect(library.state.draft?.definition.name).toBe('正在编辑');
    fake.store.dispose();
  });

  it('另存有效样式与配方，固定工程包并去重，保留精确的参数文本与来源输入', () => {
    const packageMaterial = { kind: 'package' as const, packageId: 'p', revision: 'p1', exportId: 'fill', parametersJson: '{}' };
    const resolved = resolvedResponse({ ...STYLE, unsung: { ...STYLE.unsung, fill: packageMaterial } });
    const recipe: TemplateEffectRecipe = { recipeId: 'e1', name: '粒子', target: 'tokenFamily', packageId: 'p', revision: 'p1',
      exportId: 'particles', parametersJson: '{}', enabled: true, overlayLayer: 'aboveText', fixedSeed: '18446744073709551615',
      configurationId: 'c1', readScope: 'branchInput', branchInput: '译文' };
    const params = '{"seed":9007199254740993}';
    const project: ProjectPresetRecipe = { ...recipe, snapshotEnabled: true, overrideEnabled: false, effectiveEnabled: false,
      snapshotParametersJson: '{}', effectiveParametersJson: params, overrideParametersJson: params, hasOverrides: true };
    resolved.definition = { ...resolved.style, sung: { ...resolved.style.sung, fill: { kind: 'expression', expression: 'performer.color ?? #112233' } } };
    const saved = appearanceTemplate('星', 'token', resolved, effectiveRecipes([recipe], [project]));
    expect(saved.style).toEqual(resolved.definition);
    expect(saved.properties).not.toContain('scale');
    expect(saved.properties).toContain('unsung.shadow');
    expect(saved.properties).not.toContain('unsung.shadow.color');
    expect(saved.effectRecipes).toEqual([{ ...recipe, enabled: false, parametersJson: params }]);
    expect(saved.packages).toEqual([{ kind: 'project', projectSessionId: 's1', projectRevision: '0', packageId: 'p', packageRevision: 'p1' }]);
  });
});
