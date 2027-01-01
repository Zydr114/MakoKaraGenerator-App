import { describe, expect, it, vi } from 'vitest';
import type { AudioController } from '../../src/editor/audio/audio-controller';
import { followBandOnTab, registerBandFocus } from '../../src/editor/timeline/track-navigation';
import { clipTarget, lineTarget, PROJECT_TARGET, tokenTarget } from '../../src/editor/model/appearance-targets';
import { buildOrchestration } from '../../src/editor/model/orchestration';
import { OrchestrationStore } from '../../src/editor/orchestration/orchestration-store';
import { PictureSelection } from '../../src/editor/picture/picture-selection';
import type { EditorSession } from '../../src/editor/session/editor-session';
import { revision, type TemplateSummary } from '../../src/protocol';
import { fakeSession, LINES, line } from '../support/appearance';
import { emptySong } from '../support/empty-song';

function setup(lines = LINES) {
  const { store, session: fake, client, commands } = fakeSession({ lines });
  const select = vi.fn();
  const session = Object.assign(fake, {
    linesOf: () => fake.state.lines, select, navigationCursor: undefined as EditorSession['navigationCursor'],
  });
  const editor = session as unknown as EditorSession;
  const orchestration = new OrchestrationStore(client, editor);
  const model = buildOrchestration({
    ...emptySong(), projectSessionId: 's1', projectRevision: revision('0'), protocolVersion: '1',
    nodes: [{ id: 'root', placement: { x: .5, y: .5, rotationDegrees: 0, scale: 1, anchor: 'Center' },
      referenceRect: { widthRatio: 1, heightRatio: 1 } }],
    programs: [{ id: 'p', paragraphs: null, branchId: 'main', rootContainerId: 'root', defaultContainerId: 'root',
      clips: [{ id: 'a', containerId: 'root', lineIds: ['l2', 'l3'] }, { id: 'b', containerId: 'root', lineIds: ['l4'] }],
      leadIns: [{ id: 'pre', enabled: true, targetLineId: 'l1', durationUs: '4000000', origin: 'Manual' }] }],
  });
  orchestration.state$.set({ status: 'ready', branchId: 'main', model });
  const selection = new PictureSelection(editor, store, orchestration);
  return { store, session, commands, selection, orchestration };
}

describe('画面的统一目标', () => {
  it('关闭旧版编排时跟随片段、前奏或结构节点，不用关联歌词覆盖所选对象', () => {
    const { selection, orchestration, session, commands } = setup();
    session.navigationCursor = { lineId: 'l4' };
    selection.connect()();
    orchestration.projectSelection('main', { kind: 'clip', id: 'a' });
    selection.requestFromLegacy('orchestration');
    selection.connect()();
    expect(selection.targets).toEqual([clipTarget('main', 'a')]);
    orchestration.projectSelection('main', { kind: 'leadIn', id: 'pre' });
    selection.requestFromLegacy('orchestration');
    expect(selection.openingView).toBe('assignment');
    selection.connect()();
    expect(selection.focus).toEqual({ kind: 'leadIn', id: 'pre', branchId: 'main' });
    orchestration.projectSelection('main', { kind: 'node', id: 'root' });
    selection.requestFromLegacy('orchestration');
    expect(selection.openingView).toBe('structure');
    selection.connect()();
    expect(selection.targets).toMatchObject([{ kind: 'node', nodeId: 'root' }]);
    expect(session.select).not.toHaveBeenCalled();
    expect(commands).toEqual([]);
  });

  it('关闭旧版外观时保留多选与待重选状态，不回落到之前的歌词光标', () => {
    const { selection, store, session, commands } = setup();
    session.navigationCursor = { lineId: 'l1' };
    selection.connect()();
    const range = [lineTarget(LINES[1]!), lineTarget(LINES[3]!)];
    store.projectTargets(range);
    selection.requestFromLegacy('appearance');
    selection.connect()();
    expect(selection.targets).toEqual(range);
    store.requireReselection('请重新选择');
    selection.requestFromLegacy('appearance');
    selection.connect()();
    expect(selection.focus).toMatchObject({ kind: 'reselect', message: '请重新选择' });
    expect(commands).toEqual([]);
  });

  it('歌词右键打开前奏时只派发一次请求，并优先编辑已有前奏', () => {
    const { selection, orchestration, commands, session } = setup();
    orchestration.state$.set({ ...orchestration.state, revision: revision(session.latestRevision) });
    selection.request({ kind: 'lineLeadIn', branchId: 'main', lineId: 'l1' });
    const stop = selection.connect();
    expect(orchestration.takeLineLeadIn()?.existing?.id).toBe('pre');
    expect(orchestration.takeLineLeadIn()).toBeUndefined();
    expect(commands).toEqual([]);
    stop();
  });

  it('进入时只读一次明确选择。点回本句保留原字和读音拍，换字只写一次光标', () => {
    const { store, session, selection, orchestration } = setup();
    session.navigationCursor = { lineId: 'l1', tokenId: 'l1-t0', segmentId: 's1' };
    const stop = selection.connect();
    expect(store.state.targets).toEqual([tokenTarget(LINES[0]!, 'l1-t0')]);
    expect(orchestration.state.lineFocus).toBeUndefined();
    selection.lines(['l1']);
    expect(orchestration.state.lineFocus).toBe(true);
    expect(session.select).not.toHaveBeenCalled();
    selection.pick(tokenTarget(LINES[0]!, 'l1-t1'));
    expect(session.select).toHaveBeenCalledExactlyOnceWith({ lineId: 'l1', tokenId: 'l1-t1' });
    expect(orchestration.state.lineIds).toBeUndefined();
    stop();
  });

  it('保留非连续选区和锚点，Shift 连选，Ctrl 增减，框内才补无时间句', () => {
    const { store, session, selection, orchestration } = setup();
    session.shareLineRange(['l1', 'l4'], 'l4');
    const range = session.navigationRange;
    selection.connect();
    expect(session.navigationRange).toBe(range);
    expect(orchestration.state.lineIds).toEqual(['l1', 'l4']);
    selection.pick(lineTarget(LINES[1]!), { additive: true, extend: true });
    expect(orchestration.state.lineIds).toEqual(['l2', 'l3', 'l4']);
    expect(session.navigationRange?.anchorId).toBe('l4');
    selection.pick(lineTarget(LINES[2]!), { additive: true });
    expect(orchestration.state.lineIds).toEqual(['l2', 'l4']);
    selection.box(['l1', 'l3'], false);
    expect(store.state.targets).toEqual(LINES.slice(0, 3).map(lineTarget));
  });

  it('显式点选片段跨页跟随，覆盖旧歌词光标，离开时间轴后不再传递', () => {
    const { session, selection, store, orchestration, commands } = setup();
    const audio = {} as AudioController;
    const track = { kind: 'clip' as const, id: 'clip:main', name: '片段', branchId: 'main', empty: '',
      bands: [{ id: 'a', startUs: 10, endUs: 20, label: '副歌', color: 0, selected: false }] };
    session.navigationCursor = { lineId: 'l4' };
    const release = registerBandFocus(audio, track, 'a', 'main');
    followBandOnTab(audio, 'picture', orchestration, store, selection);
    expect(selection.openingView).toBe('lyrics');
    selection.connect()();
    expect(selection.targets).toEqual([clipTarget('main', 'a')]);
    orchestration.selectClip('b');
    followBandOnTab(audio, 'orchestration', orchestration, store, selection);
    orchestration.followCurrentLine();
    expect(orchestration.state.selectedClipId).toBe('a');
    store.projectTargets([PROJECT_TARGET]);
    followBandOnTab(audio, 'appearance', orchestration, store, selection);
    store.followCurrentLine();
    expect(store.state.targets).toEqual([clipTarget('main', 'a')]);
    release?.();
    store.projectTargets([PROJECT_TARGET]);
    expect(registerBandFocus(audio, track, 'gone', 'main')).toBeUndefined();
    followBandOnTab(audio, 'appearance', orchestration, store, selection);
    expect(store.state.targets).toEqual([PROJECT_TARGET]);
    expect(session.select).not.toHaveBeenCalled();
    expect(commands).toEqual([]);
  });

  it('从波形带前奏进入外观时锁住旧检查器，进入画面则直接选前奏', () => {
    const { selection, store, orchestration } = setup();
    const audio = {} as AudioController;
    const release = registerBandFocus(audio, { id: 'prelude:main', name: '前奏', kind: 'prelude', branchId: 'main', empty: '',
      bands: [{ id: 'pre', startUs: 10, endUs: 20, label: '倒数', color: 0, selected: false }] }, 'pre', 'main');
    followBandOnTab(audio, 'appearance', orchestration, store, selection);
    expect(store.state.reselect).toContain('前奏');
    followBandOnTab(audio, 'picture', orchestration, store, selection);
    selection.connect()();
    expect(selection.focus).toMatchObject({ kind: 'leadIn', id: 'pre' });
    release?.();
  });

  it('片段、前奏只关联成员。命令选中新节点经过同一个入口，离开后恢复旧页行为', () => {
    const { store, session, selection, orchestration, commands } = setup();
    const stop = selection.connect();
    selection.lines(['l1', 'l4']);
    orchestration.selectClip('a');
    expect(store.state.targets).toEqual([clipTarget('main', 'a')]);
    expect(orchestration.state.lineIds).toEqual(['l2', 'l3']);
    expect(orchestration.state.lineFocus).toBeUndefined();
    expect(session.navigationRange?.lineIds).toEqual(['l1', 'l4']);
    selection.pick(clipTarget('main', 'b'), { additive: true });
    expect(store.state.targets).toHaveLength(2);
    expect(orchestration.state.selectedId).toBeUndefined();
    orchestration.selectLeadIn('pre');
    expect(selection.targets).toEqual([]);
    expect(orchestration.state.selectedLeadInId).toBe('pre');
    selection.clearLines();
    expect(orchestration.state.lineIds).toEqual(['l1', 'l4']);
    orchestration.select('root');
    expect(store.state.targets).toEqual([{ kind: 'node', nodeId: 'root', includeDescendants: true }]);
    selection.choose([{ kind: 'node', nodeId: 'root', includeDescendants: false }]);
    selection.node('root');
    expect(store.state.targets[0]).toMatchObject({ includeDescendants: false });
    stop();
    orchestration.selectClip('b');
    expect(store.state.targets[0]?.kind).toBe('node');
    expect(commands).toEqual([]);
  });

  it('前奏不接受上一个通用目标的试看或应用，切回旧页恢复之前的目标', async () => {
    const { selection, store, commands } = setup();
    const template: TemplateSummary = {
      name: '试样', templateId: 't', templateRevision: 'v1', kind: 'line',
      properties: ['sung.fill'], hasEffectRecipes: false, hasPackages: false, hasPackageMaterials: false,
    };
    const stop = selection.connect();
    selection.lines(['l1']);
    selection.selectLeadIn('pre');
    store.trial('builtin', 'r1', template, 0, { width: 320, height: 180 });
    expect(store.state.trial).toBeUndefined();
    expect(await store.apply('builtin', 'r1', template)).toBe('failed');
    expect(commands).toEqual([]);
    stop();
    expect(await store.apply('builtin', 'r1', template)).toBe('applied');
    expect(commands[0]).toMatchObject({ targets: [lineTarget(LINES[0]!)] });
  });

  it('歌词入口区分调整本句、选中范围与所属布局，优先使用明确请求', () => {
    const { session, selection, orchestration } = setup();
    session.navigationCursor = { lineId: 'l2', tokenId: 'l2-t0', segmentId: 's1' };
    selection.request({ kind: 'lines', branchId: 'main', lineId: 'l2' });
    selection.connect()();
    expect(selection.targets).toEqual([lineTarget(LINES[1]!)]);
    expect(session.select).not.toHaveBeenCalled();
    selection.request({ kind: 'layout', branchId: 'main', lineId: 'l2' });
    expect(selection.openingView).toBe('lyrics');
    selection.connect()();
    expect(selection.targets).toEqual([clipTarget('main', 'a')]);
    selection.request({ kind: 'layout', branchId: 'main', lineId: 'l1' });
    expect(selection.openingView).toBe('structure');
    selection.connect()();
    expect(selection.targets[0]).toMatchObject({ kind: 'node', nodeId: 'root' });
    selection.request({ kind: 'lines', branchId: 'main', lineId: 'l4', lineIds: ['l1', 'l4'] });
    selection.connect()();
    expect(orchestration.state.lineIds).toEqual(['l1', 'l4']);
    expect(session.navigationRange?.anchorId).toBe('l4');
    selection.request({ kind: 'layout', branchId: 'main', lineId: 'missing' });
    selection.connect()();
    expect(selection.focus.kind).toBe('reselect');
  });

  it('切页保留工程级目标，歌词页主动改选后跟随新目标', () => {
    const { session, selection } = setup();
    session.navigationCursor = { lineId: 'l1' };
    const stop = selection.connect();
    selection.choose([PROJECT_TARGET]);
    stop();
    selection.connect()();
    expect(selection.targets).toEqual([PROJECT_TARGET]);
    session.navigationCursor = { lineId: 'l2' };
    selection.connect();
    expect(selection.targets).toEqual([lineTarget(LINES[1]!)]);
  });

  it.each([true, false])('撤销删除片段后只恢复原目标，尊重中途改选 %s', reselect => {
    const { store, selection, orchestration } = setup();
    const model = orchestration.state.model!;
    const removed = buildOrchestration({ ...emptySong(), projectSessionId: 's1', projectRevision: revision('0'),
      protocolVersion: '1', nodes: [], programs: [] });
    selection.connect();
    const target = clipTarget('main', 'a');
    selection.choose([target]);
    orchestration.state$.set({ ...orchestration.state, model: removed });
    expect(selection.focus.kind).toBe('reselect');
    expect(store.state.reselect).toContain('原片段');
    if (reselect) selection.lines(['l4']);
    orchestration.state$.set({ ...orchestration.state, model });
    expect(selection.targets).toEqual([reselect ? lineTarget(LINES[3]!) : target]);
    expect(store.state.reselect).toBeUndefined();
  });

  it('部分对象消失后不修改剩下的行，重新选中才启用', () => {
    const { session, store, selection, orchestration } = setup();
    selection.connect();
    selection.lines(['l1', 'l4']);
    const lines = LINES.slice(1);
    session.state$.set({ ...session.state, lines, linesByBranch: { main: lines } });
    expect(selection.focus.kind).toBe('reselect');
    expect(store.state.reselect).toMatch(/重新选择/);
    expect(orchestration.state.lineIds).toBeUndefined();
    selection.lines(['l4']);
    expect(store.state.reselect).toBeUndefined();
  });

  it('超限提示并保留原选择，跨页传来的超限范围也不截取', () => {
    const lines = Array.from({ length: 1001 }, (_, i) => line('l' + i, ['词']));
    const { session, selection, store } = setup(lines);
    const stop = selection.connect();
    selection.lines(['l0']);
    selection.pick(lineTarget(lines[1000]!), { additive: true, extend: true });
    expect(session.state.notice?.message).toContain('1000');
    expect(selection.targets).toEqual([lineTarget(lines[0]!)]);
    stop();
    session.shareLineRange(lines.map(l => l.id));
    selection.connect();
    expect(store.state.reselect).toContain('1000');
  });
});
