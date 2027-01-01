import { afterEach, describe, expect, it, vi } from 'vitest';
import { MakoClient, MemoryIdentityStore, staticBootstrapProvider } from '../../src/client';
import { undoAfter } from '../../src/editor/session/undo-action';
import { EditorSession, selectionHint } from '../../src/editor/session/editor-session';
import { LYRIC_WINDOW_MAX_LIMIT, micros, revision, type ProjectCommand } from '../../src/protocol';
import { createFakeFetch, installFakeBackend, json, problem, type FakeFetch } from '../support/fake-fetch';

const disposables: { dispose(): void }[] = [];
afterEach(() => {
  for (const item of disposables.splice(0)) item.dispose();
});

async function connect(fake: FakeFetch) {
  const client = await MakoClient.connect(staticBootstrapProvider({ baseUrl: 'http://127.0.0.1:4000', bootstrapToken: 'boot-token' }), {
    fetch: fake.fetch,
    identityStore: new MemoryIdentityStore(),
    environment: null,
  });
  disposables.push(client);
  return client;
}

const EDITABLE = ['project-sessions.lyrics.branches.read', 'project-sessions.lyrics.window.read', 'project-sessions.settings.read'];

/** 默认只有一行两个元素；setTimeRange 支持修改行或元素的时间。 */
function installFakeProject(fake: FakeFetch, options: { editable?: boolean; lineCount?: number } = {}) {
  const timed = () => ({ start: undefined as number | undefined, end: undefined as number | undefined });
  const lines = Array.from({ length: options.lineCount ?? 1 }, (_, i) => ({
    id: `l${i + 1}`,
    text: '朝の',
    tokens: [
      { id: `t${2 * i + 1}`, text: '朝', ...timed() },
      { id: `t${2 * i + 2}`, text: 'の', ...timed() },
    ],
    ...timed(),
  }));
  const project = {
    revision: 0,
    conflictNext: false,
    /** 大于 0 时，窗口读取先让修订前进一步再返回 409（模拟读取途中别处有修改）。 */
    windowConflicts: 0,
    /** 为 true 时窗口读取一直返回 409，修订不动。 */
    windowStuck: false,
    windowBudget: LYRIC_WINDOW_MAX_LIMIT,
    /** 为 true 时命令响应报告的修订比读模型领先一步（模拟读取期间又有命令返回）。 */
    reportAhead: false,
    /** 额外的空翻译来源。 */
    translation: false,
    /** 读窗口时调用（模拟读取途中用户操作）。 */
    onWindowRead: undefined as ((branchId: string | null) => void) | undefined,
    /** 每次 project.applyEdits 带的修改条数。 */
    editBatches: [] as number[],
    /** 第几次 project.applyEdits（从 1 起）被拒绝。 */
    rejectBatch: 0,
    /** 历史操作在回执中移动到对侧的条目。 */
    historyItem: '',
  };
  const time = (t: { start?: number | undefined; end?: number | undefined }) =>
    t.start === undefined ? {} : { startUs: String(t.start), endUs: String(t.end) };
  const summary = () => ({
    projectSessionId: 'p1',
    hostInstanceId: 'host-A',
    projectRevision: String(project.revision),
    name: '示例',
    audioAssetId: 'a1',
    lyricsLineCount: lines.length,
    audioDurationUs: 3_000_000,
    isDirty: project.revision > 0,
    canUndo: project.revision > 0,
    canRedo: false,
    protocolVersion: '1',
    hasPath: false,
    isReadOnly: false,
  });

  if (options.editable) {
    fake.route('GET', '/api/v1/capabilities', () =>
      json(200, { protocolVersion: '1', hostInstanceId: 'host-A', features: EDITABLE, assetMimeTypes: [], maxAssetBytes: 1, serverTimeUtc: '2026-10-16T10:00:00Z' }),
    );
  }
  fake.route('GET', '/api/v1/project-sessions/p1', () => json(200, summary()));
  fake.route('GET', '/api/v1/project-sessions/p1/lyrics/lines', () =>
    json(200, {
      projectSessionId: 'p1',
      projectRevision: String(project.revision),
      branchId: 'primary',
      lines: lines.map((line) => ({
        branchId: 'primary', id: line.id, text: line.text, time: time(line),
        tokens: line.tokens.map((t) => ({ id: t.id, text: t.text, time: time(t) })),
      })),
      protocolVersion: '1',
    }),
  );
  const checkRevision = (url: URL) => url.searchParams.get('expectedRevision') === String(project.revision);
  fake.route('GET', '/api/v1/project-sessions/p1/lyrics/branches', (req) =>
    checkRevision(req.url)
      ? json(200, {
          projectSessionId: 'p1',
          projectRevision: String(project.revision),
          primaryBranchId: 'primary',
          offset: 0,
          totalCount: project.translation ? 2 : 1,
          branches: [
            { id: 'primary', name: '主歌词', role: 'primary', timingMode: 'independent', lineCount: lines.length },
            ...(project.translation ? [{ id: 'trans', name: '翻译', role: 'translation', timingMode: 'followPrimary', lineCount: 0 }] : []),
          ],
        })
      : problem(409, 'revisionConflict'),
  );
  fake.route('GET', '/api/v1/project-sessions/p1/settings', (req) =>
    checkRevision(req.url)
      ? json(200, { projectSessionId: 'p1', projectRevision: String(project.revision), frameRateNumerator: 24, frameRateDenominator: 1 })
      : problem(409, 'revisionConflict'),
  );
  fake.route('GET', '/api/v1/project-sessions/p1/lyrics/window', (req) => {
    project.onWindowRead?.(req.url.searchParams.get('branchId'));
    if (req.url.searchParams.get('branchId') === 'trans') {
      return json(200, { projectSessionId: 'p1', projectRevision: String(project.revision), branchId: 'trans', offset: 0, totalCount: 0, lines: [] });
    }
    if (project.windowConflicts > 0) {
      project.windowConflicts--;
      project.revision++;
      return problem(409, 'revisionConflict');
    }
    if (project.windowStuck) return problem(409, 'revisionConflict');
    const offset = Number(req.url.searchParams.get('offset'));
    const limit = Number(req.url.searchParams.get('limit'));
    if (limit > project.windowBudget) return problem(413, 'resourceTooLarge');
    const end = offset + limit;
    return checkRevision(req.url)
      ? json(200, {
          projectSessionId: 'p1',
          projectRevision: String(project.revision),
          branchId: 'primary',
          offset,
          totalCount: lines.length,
          ...(end < lines.length ? { nextOffset: end } : {}),
          lines: lines.slice(offset, end).map((line) => ({
            branchId: 'primary',
            id: line.id,
            text: line.text,
            time: time(line),
            timingStatus: line.start === undefined ? 'missing' : 'edited',
            tokens: line.tokens.map((t) => ({ id: t.id, text: t.text, time: time(t), timingStatus: t.start === undefined ? 'missing' : 'edited' })),
            rubyAnnotations: [],
          })),
        })
      : problem(409, 'revisionConflict');
  });
  fake.route('POST', '/api/v1/project-sessions/p1/commands', (req) => {
    const body = req.body as { expectedRevision: string; command: ProjectCommand };
    if (project.conflictNext || body.expectedRevision !== String(project.revision)) {
      project.conflictNext = false;
      return problem(409, 'revisionConflict');
    }
    const previous = project.revision;
    const command = body.command;
    if (command.type === 'project.applyEdits') {
      project.editBatches.push(command.edits.length);
      if (project.editBatches.length === project.rejectBatch) return problem(422, 'commandRejected', 'rejected', { failureCode: 'TargetStale' });
    }
    const edits = command.type === 'project.applyEdits' ? command.edits : [command];
    const timingEdits = edits.filter((edit) => edit.type === 'lyrics.setTimeRange');
    if (timingEdits.length > 0) {
      const lineIds = new Set<string>();
      for (const { target, startUs, endUs } of timingEdits) {
        const line = lines.find((l) => l.id === target.lineId)!;
        const item = target.tokenId ? line.tokens.find((t) => t.id === target.tokenId)! : line;
        if (item.start === Number(startUs) && item.end === Number(endUs)) continue;
        item.start = Number(startUs);
        item.end = Number(endUs);
        lineIds.add(line.id);
      }
      if (lineIds.size === 0) return json(200, commandBody(previous, previous, false));
      const receipt = commandBody(previous, ++project.revision, true);
      return json(200, { ...receipt, changeSet: { ...receipt.changeSet, lineIds: [...lineIds] } });
    }
    project.revision++;
    if (command.type === 'composition.setBackgroundColor' || command.type === 'composition.clearBackground') {
      const areas = command.type === 'composition.setBackgroundColor'
        ? ['composition', 'timeline', 'renderInputs'] : ['background', 'settings', 'resources', 'renderInputs'];
      return json(200, { ...commandBody(previous, project.revision, true),
        changeSet: { ...emptyChangeSet, areas, requiresFullRefresh: true } });
    }
    if (command.type === 'composition.useAudioDuration' || command.type === 'composition.setMotionBlur') {
      return json(200, { ...commandBody(previous, project.revision, true),
        undoName: command.type === 'composition.useAudioDuration' ? 'composition.duration' : 'composition.motion-blur',
        changeSet: { ...emptyChangeSet, areas: ['composition', 'timeline', 'renderInputs'], requiresFullRefresh: true } });
    }
    if (project.historyItem && (command.type === 'history.undo' || command.type === 'history.redo')) {
      return json(200, { ...commandBody(previous, project.revision, true),
        [command.type === 'history.undo' ? 'redoName' : 'undoName']: project.historyItem,
        changeSet: { ...emptyChangeSet, areas: ['project'], requiresFullRefresh: true } });
    }
    if (body.command.type === 'lyrics.splitToken') {
      return json(200, {
        ...commandBody(previous, project.revision, true),
        tokenResult: { changedLineCount: 1, selection: { branchId: 'primary', lineId: 'l1', hasTokenSelection: true, tokenId: 't2' } },
      });
    }
    if (command.type === 'orchestration.setNode') {
      return json(200, { ...commandBody(previous, project.revision, true),
        changeSet: { ...emptyChangeSet, areas: ['orchestration', 'renderInputs'], requiresFullRefresh: true } });
    }
    if (body.command.type === 'orchestration.setDefaultContainer') {
      return json(200, { ...commandBody(previous, project.revision, true), changeSet: { ...emptyChangeSet, areas: ['orchestration', 'renderInputs'] } });
    }
    if (project.reportAhead) return json(200, { ...commandBody(previous, project.revision + 1, true), changeSet: { ...emptyChangeSet, requiresFullRefresh: true } });
    return json(200, commandBody(previous, project.revision, true));
  });
  return project;
}

const emptyChangeSet = { areas: [], branchIds: [], lineIds: [], tokenIds: [], requiresFullRefresh: false };
const commandBody = (prev: number, next: number, changed: boolean) => ({
  projectSessionId: 'p1',
  previousRevision: String(prev),
  projectRevision: String(next),
  changed,
  isDirty: next > 0,
  canUndo: next > 0,
  canRedo: false,
  changeSet: changed
    ? { areas: ['lyricsTiming', 'timeline', 'renderInputs'], branchIds: ['primary'], lineIds: ['l1'], tokenIds: ['t1'], requiresFullRefresh: false }
    : emptyChangeSet,
  protocolVersion: '1',
});

async function settle(session: EditorSession) {
  for (let i = 0; i < 50 && (session.state.syncing || session.state.pendingCommands > 0); i++) await new Promise((r) => setTimeout(r, 1));
}

const setLineTime = (lineId: string, start: number) => ({
  type: 'lyrics.setTimeRange' as const,
  target: { branchId: 'primary', lineId },
  startUs: micros(start),
  endUs: micros(start + 100),
});

describe('EditorSession', () => {
  it('完成编排后仅能恢复那条历史，迟到的提示不撤销后续同类型操作', async () => {
    const fake = createFakeFetch();
    installFakeBackend(fake);
    const project = installFakeProject(fake, { editable: true });
    const session = await EditorSession.attach(await connect(fake), 'p1');
    disposables.push(session);
    const command = { type: 'orchestration.setDefaultContainer', branchId: 'primary', containerId: 'node' } as const;
    const before = session.latestRevision;
    expect(undoAfter(session, before)).toBeUndefined();
    await session.command(command);
    const first = undoAfter(session, before)!;
    expect(first).toBeDefined();
    const middle = session.latestRevision;
    await session.command(command);
    expect(undoAfter(session, before)).toBeUndefined();
    first.run();
    await settle(session);
    expect(project.revision).toBe(2);
    const second = undoAfter(session, middle)!;
    second.run();
    await settle(session);
    expect(project.revision).toBe(3);
    expect(undoAfter(session, middle)).toBeUndefined();
  });

  it('没有 S1 能力时用最小投影，来源固定 primary，没有时间状态', async () => {
    const fake = createFakeFetch();
    installFakeBackend(fake);
    installFakeProject(fake);
    const session = await EditorSession.attach(await connect(fake), 'p1', { composition: { frameRateNumerator: 30 } });
    disposables.push(session);
    expect(session.state.readModel).toBe('minimal');
    expect(session.state.lines[0]!.tokens.map((t) => t.text)).toEqual(['朝', 'の']);
    expect(session.state.lines[0]!.tokens[0]!.status).toBeUndefined();
    expect(session.state.linesRevision).toBe('0');
    expect(session.frameRate).toEqual({ numerator: 30, denominator: 1 });
  });

  it('有 S1 能力时按同一修订读来源、设置与窗口，帧率取自设置', async () => {
    const fake = createFakeFetch();
    installFakeBackend(fake);
    installFakeProject(fake, { editable: true });
    const session = await EditorSession.attach(await connect(fake), 'p1');
    disposables.push(session);
    expect(session.state.readModel).toBe('editable');
    expect(fake.calls.filter(c => c.path === '/api/v1/project-sessions/p1')).toHaveLength(1);
    expect(session.state.branches?.map((b) => b.id)).toEqual(['primary']);
    expect(session.state.lines[0]!.tokens[0]!.status).toBe('missing');
    expect(session.frameRate).toEqual({ numerator: 24, denominator: 1 });
    const reads = fake.calls.filter((c) => c.url.searchParams.has('expectedRevision'));
    expect(new Set(reads.map((c) => c.url.searchParams.get('expectedRevision')))).toEqual(new Set(['0']));
  });

  it('打开时复用任务摘要，同修订并行读取名单、来源和设置，再并行读取两个来源', async () => {
    const fake = createFakeFetch();
    installFakeBackend(fake);
    const project = installFakeProject(fake, { editable: true });
    project.translation = true;
    fake.route('GET', '/api/v1/capabilities', () => json(200, {
      protocolVersion: '1', hostInstanceId: 'host-A', features: [...EDITABLE, 'project-sessions.performers.read'],
      assetMimeTypes: [], maxAssetBytes: 1, serverTimeUtc: '2026-10-16T10:00:00Z',
    }));
    const client = await connect(fake);
    const summary = await client.projects.get('p1');
    const reads: string[][] = [];
    const active = new Set<string>();
    async function track<T>(label: string, read: () => Promise<T>) {
      active.add(label);
      reads.push([...active].sort());
      try { return await read(); } finally { active.delete(label); }
    }
    const { branches, settings, allLines } = client.projects;
    const get = vi.spyOn(client.projects, 'get');
    vi.spyOn(client.projects, 'branches').mockImplementation((...args) => track('branches', () => branches(...args)));
    vi.spyOn(client.projects, 'settings').mockImplementation((...args) => track('settings', () => settings(...args)));
    vi.spyOn(client.projects, 'allLines').mockImplementation((...args) => track(args[1], () => allLines(...args)));
    vi.spyOn(client.projects, 'performers').mockImplementation((_id, rev) =>
      track('performers', async () => ({ revision: Number(rev), performers: [] })));
    const session = await EditorSession.attach(client, 'p1', { summary });
    disposables.push(session);
    expect(get).not.toHaveBeenCalled();
    expect(reads).toContainEqual(['branches', 'performers', 'settings']);
    expect(reads).toContainEqual(['primary', 'trans']);
    expect(Object.keys(session.state.linesByBranch)).toEqual(['primary', 'trans']);
    expect(session.state.linesRevision).toBe('0');
    expect(session.state.syncing).toBe(false);
  });

  it('挂载前任务摘要已过时，修订冲突重新获取摘要，下一次完整刷新也不复用旧摘要', async () => {
    const fake = createFakeFetch();
    installFakeBackend(fake);
    const project = installFakeProject(fake, { editable: true });
    const client = await connect(fake);
    const summary = await client.projects.get('p1');
    const from = fake.calls.length;
    project.revision++;
    const session = await EditorSession.attach(client, 'p1', { summary });
    disposables.push(session);
    const reads = () => fake.calls.slice(from).filter(c => c.path === '/api/v1/project-sessions/p1');
    expect(reads()).toHaveLength(1);
    expect(session.state.summary.projectRevision).toBe('1');
    expect(session.state.linesRevision).toBe('1');
    project.revision++;
    await session.refresh();
    expect(reads()).toHaveLength(2);
    expect(session.state.linesRevision).toBe('2');
  });

  it('默认首拍不抢其他页面的目标，用户明确点击后才共享，换轨后立即失效', async () => {
    const fake = createFakeFetch();
    installFakeBackend(fake);
    installFakeProject(fake, { editable: true });
    const session = await EditorSession.attach(await connect(fake), 'p1');
    disposables.push(session);
    const token = { lineId: 'l1', tokenId: 't1' };
    session.select(token, { automatic: true });
    expect(session.navigationCursor).toBeUndefined();
    session.select({ ...token });
    expect(session.navigationCursor).toBe(session.state.selection);
    expect(session.navigationCursor).toEqual(token);
    session.selectBranch('translation');
    expect(session.navigationCursor).toBeUndefined();
  });

  it('页面共享多选只保留 ID 快照，用户单点同一拍和换轨均结束多选', async () => {
    const fake = createFakeFetch();
    installFakeBackend(fake);
    installFakeProject(fake, { editable: true });
    const session = await EditorSession.attach(await connect(fake), 'p1');
    disposables.push(session);
    const beat = { lineId: 'l1', tokenId: 't1' };
    session.select(beat);
    const ids = ['l1', 'l3'];
    session.shareLineRange(ids, 'l3');
    ids.push('l4');
    expect(session.navigationRange).toEqual({ branchId: 'primary', lineIds: ['l1', 'l3'], anchorId: 'l3' });
    expect(session.navigationCursor).toBe(beat);
    session.select({ ...beat });
    expect(session.navigationRange).toBeUndefined();
    session.shareLineRange(ids);
    session.selectBranch('translation');
    session.selectBranch('primary');
    expect(session.navigationRange).toBeUndefined();
  });

  it('从其他页选中一段时同步发布选区与段内光标，单击同一行会通知列表退出多选', async () => {
    const fake = createFakeFetch();
    installFakeBackend(fake);
    installFakeProject(fake, { editable: true, lineCount: 6 });
    const session = await EditorSession.attach(await connect(fake), 'p1');
    disposables.push(session);
    session.select({ lineId: 'l6' });
    const snapshots: string[][] = [];
    const off = session.state$.subscribe(() => snapshots.push([session.state.selection?.lineId ?? '',
      ...session.state.lineRange?.lineIds ?? []]));
    session.shareLineRange(['l2', 'l5'], 'l5');
    expect(session.navigationCursor).toBeUndefined();
    expect(session.state.lineRange).toBe(session.navigationRange);
    session.select({ lineId: 'l5' });
    off();
    expect(snapshots).toEqual([['l5', 'l2', 'l5'], ['l5']]);
    expect(session.navigationCursor?.lineId).toBe('l5');
    expect(session.navigationRange).toBeUndefined();
  });

  it('新修改清理先前普通操作提示，但不清除错误和在途新消息', async () => {
    const fake = createFakeFetch();
    installFakeBackend(fake);
    installFakeProject(fake, { editable: true });
    const session = await EditorSession.attach(await connect(fake), 'p1');
    disposables.push(session);
    const target = { branchId: 'primary', lineId: 'l1', tokenId: 't1' };
    const edit = (end: number) => session.command({ type: 'lyrics.setTimeRange', target, startUs: micros(100), endUs: micros(end) });
    session.notify({ level: 'warning', message: '副本时间重叠' });
    await edit(200);
    expect(session.state.notice).toBeUndefined();
    session.notify({ level: 'error', message: '另存失败' });
    await edit(300);
    expect(session.state.notice?.message).toBe('另存失败');
    session.notify({ level: 'info', message: '上一处' });
    const pending = edit(400);
    session.notify({ level: 'info', message: '下一处' });
    await pending;
    expect(session.state.notice?.message).toBe('下一处');
    await settle(session);
  });

  it('命令 changed 后重读，选择按稳定 ID 保留；no-op 不重读并提示', async () => {
    const fake = createFakeFetch();
    installFakeBackend(fake);
    installFakeProject(fake, { editable: true });
    const session = await EditorSession.attach(await connect(fake), 'p1');
    disposables.push(session);
    session.select({ lineId: 'l1', tokenId: 't1' });
    const target = { branchId: 'primary', lineId: 'l1', tokenId: 't1' };
    const changed = await session.command({ type: 'lyrics.setTimeRange', target, startUs: micros(100), endUs: micros(200) });
    expect(changed?.changed).toBe(true);
    await settle(session);
    expect(session.state.linesRevision).toBe('1');
    expect(session.state.lines[0]!.tokens[0]).toMatchObject({ startUs: 100, endUs: 200, status: 'edited' });
    expect(session.state.selection).toEqual({ lineId: 'l1', tokenId: 't1' });
    expect(session.navigationCursor).toBe(session.state.selection);
    expect(session.state.summary.canUndo).toBe(true);

    // 按 changeSet 只重读受影响的行：一次 limit=1 的窗口读取，不重读摘要、来源与设置。
    const afterCommand = fake.calls.slice(fake.calls.findIndex((c) => c.path.endsWith('/commands')) + 1);
    expect(afterCommand.filter((c) => c.method === 'GET').map((c) => `${c.url.pathname.split('/').pop()}?limit=${c.url.searchParams.get('limit')}`)).toEqual([
      'window?limit=1',
    ]);

    const windowReads = fake.calls.filter((c) => c.path.endsWith('/lyrics/window')).length;
    const noop = await session.command({ type: 'lyrics.setTimeRange', target, startUs: micros(100), endUs: micros(200) });
    expect(noop?.changed).toBe(false);
    await settle(session);
    expect(fake.calls.filter((c) => c.path.endsWith('/lyrics/window')).length).toBe(windowReads);
    expect(session.state.notice?.message).toContain('没有变化');
  });

  it.each([true, false])('较旧的命令回执不会回退摘要（changed=%s）', async (changed) => {
    const fake = createFakeFetch();
    installFakeBackend(fake);
    const project = installFakeProject(fake, { editable: true });
    const client = await connect(fake);
    const session = await EditorSession.attach(client, 'p1');
    disposables.push(session);

    const newerSummary = { projectRevision: '2', canUndo: true, isDirty: true };
    const observed = new Set<string>();
    const unsubscribe = session.state$.subscribe(({ summary }) => {
      observed.add(JSON.stringify([summary.projectRevision, summary.canUndo, summary.isDirty]));
    });
    const receipt = { ...commandBody(0, changed ? 1 : 0, changed), canUndo: false, isDirty: false };
    fake.route('POST', '/api/v1/project-sessions/p1/commands', () => {
      project.revision = 2;
      (client as unknown as { emit(name: string, value: unknown): void }).emit('event', {
        type: 'project.changed',
        summary: { projectSessionId: 'p1', ...newerSummary },
        changeSet: { ...emptyChangeSet, areas: ['orchestration'] },
      });
      observed.clear();
      return json(200, receipt);
    });

    expect(await session.command(setLineTime('l1', 100))).toMatchObject(receipt);
    await settle(session);
    unsubscribe();
    expect(session.state.summary).toMatchObject(newerSummary);
    expect([...observed]).toEqual([JSON.stringify(['2', true, true])]);
  });

  it.each([
    { name: '合并相邻行', budget: LYRIC_WINDOW_MAX_LIMIT, conflicts: 0, windows: [[1, 4, '1']] },
    { name: '超预算时将窗口减半', budget: 2, conflicts: 0, windows: [[1, 4, '1'], [1, 2, '1'], [3, 2, '1']] },
    { name: '修订冲突时整体刷新', budget: LYRIC_WINDOW_MAX_LIMIT, conflicts: 1, windows: [[1, 4, '1'], [0, LYRIC_WINDOW_MAX_LIMIT, '2']] },
  ])('批量打轴后$name', async ({ budget, conflicts, windows }) => {
    const fake = createFakeFetch();
    installFakeBackend(fake);
    const project = installFakeProject(fake, { editable: true, lineCount: 6 });
    const session = await EditorSession.attach(await connect(fake), 'p1');
    disposables.push(session);
    project.windowBudget = budget;
    project.windowConflicts = conflicts;
    const before = fake.calls.length;
    const edits = [setLineTime('l4', 700), setLineTime('l2', 300), setLineTime('l5', 900), setLineTime('l3', 500)];

    expect(await session.applyEdits(edits)).toEqual({ applied: 4, batches: 1, total: 1 });
    await settle(session);

    const reads = fake.calls.slice(before).filter((call) => call.method === 'GET');
    const windowReads = reads.filter((call) => call.path.endsWith('/lyrics/window'));
    expect(windowReads.map(({ url: { searchParams: query } }) => [
      Number(query.get('offset')), Number(query.get('limit')), query.get('expectedRevision'),
    ])).toEqual(windows);
    expect(reads.filter((call) => !windowReads.includes(call)).map((call) => call.path)).toEqual(conflicts ? [
      '/api/v1/project-sessions/p1',
      '/api/v1/project-sessions/p1/lyrics/branches',
      '/api/v1/project-sessions/p1/settings',
    ] : []);
    expect(session.state.linesRevision).toBe(conflicts ? '2' : '1');
    expect(session.state.lines.map(({ id, startUs, endUs }) => [id, startUs, endUs])).toEqual([
      ['l1', undefined, undefined], ['l2', 300, 400], ['l3', 500, 600],
      ['l4', 700, 800], ['l5', 900, 1000], ['l6', undefined, undefined],
    ]);
  });

  it('只有连续的本地背景命令可以跨修订复用编排，同类区域的时长修改和远端回执不能复用', async () => {
    const fake = createFakeFetch();
    installFakeBackend(fake);
    const project = installFakeProject(fake, { editable: true });
    const client = await connect(fake);
    const session = await EditorSession.attach(client, 'p1');
    disposables.push(session);
    const onlyBackground = (from: string, to: string) => session.hasOnlyBackgroundChanges(revision(from), revision(to));
    await session.command({ type: 'composition.setBackgroundColor', red: 1, green: 2, blue: 3, alpha: 255 });
    await session.waitForRefresh();
    await session.command({ type: 'composition.clearBackground' });
    await session.waitForRefresh();
    expect(onlyBackground('0', '2')).toBe(true);
    expect(onlyBackground('1', '2')).toBe(true);
    expect(onlyBackground('0', '1')).toBe(false);
    expect(onlyBackground('2', '2')).toBe(false);
    expect(session.state.settings?.projectRevision).toBe('2');
    await session.command({ type: 'composition.useAudioDuration' });
    await session.waitForRefresh();
    expect(onlyBackground('2', '3')).toBe(false);
    await session.command({ type: 'composition.setBackgroundColor', red: 0, green: 0, blue: 0, alpha: 255 });
    await session.waitForRefresh();
    expect(onlyBackground('2', '4')).toBe(false);
    expect(onlyBackground('3', '4')).toBe(true);
    project.revision++;
    (client as unknown as { emit(name: string, value: unknown): void }).emit('event', {
      type: 'project.changed', summary: { projectSessionId: 'p1', projectRevision: String(project.revision) },
      changeSet: { ...emptyChangeSet, areas: ['composition', 'timeline', 'renderInputs'], requiresFullRefresh: true },
    });
    await session.waitForRefresh();
    expect(onlyBackground('4', '5')).toBe(false);
  });

  it('连续的纯计时变化可跨多个修订复用；非计时变化后从新修订重新累计', async () => {
    const fake = createFakeFetch();
    installFakeBackend(fake);
    installFakeProject(fake, { editable: true });
    const session = await EditorSession.attach(await connect(fake), 'p1');
    disposables.push(session);
    const onlyTiming = (from: string, to: string) => session.hasOnlyTimingChanges(revision(from), revision(to));

    await session.command(setLineTime('l1', 100));
    await settle(session);
    expect(onlyTiming('0', '1')).toBe(true);
    await session.command(setLineTime('l1', 200));
    await settle(session);
    expect(onlyTiming('0', '2')).toBe(true);
    expect(onlyTiming('1', '2')).toBe(true);
    expect(onlyTiming('2', '2')).toBe(false);
    expect(onlyTiming('0', '3')).toBe(false);

    await session.command({ type: 'orchestration.setDefaultContainer', branchId: 'primary', containerId: 'c2' });
    expect(onlyTiming('0', '3')).toBe(false);
    expect(onlyTiming('2', '3')).toBe(false);
    await session.command(setLineTime('l1', 300));
    await settle(session);
    expect(onlyTiming('2', '4')).toBe(false);
    expect(onlyTiming('3', '4')).toBe(true);
  });

  it('同一修订的命令响应与 project.changed 事件只触发一次重读；changeSet 要求整体刷新时整体重读', async () => {
    const fake = createFakeFetch();
    installFakeBackend(fake);
    installFakeProject(fake, { editable: true });
    const client = await connect(fake);
    const session = await EditorSession.attach(client, 'p1');
    disposables.push(session);
    const target = { branchId: 'primary', lineId: 'l1', tokenId: 't1' };
    await session.command({ type: 'lyrics.setTimeRange', target, startUs: micros(100), endUs: micros(200) });
    await settle(session);
    const reads = () => fake.calls.filter((c) => c.method === 'GET' && c.path.startsWith('/api/v1/project-sessions/')).length;
    const before = reads();
    // 自己命令的回声事件：同一修订 1，不再读。
    (client as unknown as { emit(name: string, value: unknown): void }).emit('event', {
      type: 'project.changed',
      summary: { projectSessionId: 'p1', projectRevision: '1' },
      changeSet: { areas: ['lyricsTiming'], branchIds: ['primary'], lineIds: ['l1'], tokenIds: [], requiresFullRefresh: false },
    });
    await settle(session);
    expect(reads()).toBe(before);
    // 别处的修改（修订 9）且要求整体刷新：重读摘要、来源、设置与窗口。
    (client as unknown as { emit(name: string, value: unknown): void }).emit('event', {
      type: 'project.changed',
      summary: { projectSessionId: 'p1', projectRevision: '9' },
      changeSet: { areas: ['lyricsTiming'], branchIds: [], lineIds: [], tokenIds: [], requiresFullRefresh: true },
    });
    await settle(session);
    const paths = fake.calls.slice(-4).map((c) => c.url.pathname.split('/').slice(4).join('/'));
    expect(paths).toEqual(['p1', 'p1/lyrics/branches', 'p1/settings', 'p1/lyrics/window']);
  });

  it('画面修改只重读设置，样式、局部变换和本地编排不重新分页读取歌词', async () => {
    const fake = createFakeFetch();
    installFakeBackend(fake);
    const project = installFakeProject(fake, { editable: true, lineCount: 2 * LYRIC_WINDOW_MAX_LIMIT + 1 });
    const client = await connect(fake);
    const session = await EditorSession.attach(client, 'p1');
    disposables.push(session);
    const { lines, linesByBranch, branches } = session.state;
    const from = fake.calls.length;
    const reads = () => fake.calls.slice(from).filter(c => c.method === 'GET').map(c => c.path.split('/').slice(4).join('/'));
    const changed = (areas: string[], targets = {}) => (client as unknown as { emit(name: string, value: unknown): void }).emit('event', {
      type: 'project.changed', summary: { projectSessionId: 'p1', projectRevision: String(project.revision) },
      changeSet: { ...emptyChangeSet, areas, requiresFullRefresh: true, ...targets },
    });

    await session.command({ type: 'composition.useAudioDuration' });
    changed(['composition', 'timeline', 'renderInputs']); // 命令回声
    await session.waitForRefresh();
    expect(reads()).toEqual(['p1/settings']);
    expect(session.state.settings?.projectRevision).toBe('1');

    project.revision++;
    changed(['background', 'settings', 'resources', 'renderInputs']);
    await session.waitForRefresh();
    expect(session.state.settings?.projectRevision).toBe('2');

    await session.command({ type: 'orchestration.setNode', nodeId: 'c1', name: '字幕' });
    await session.waitForRefresh();
    project.revision++;
    changed(['styles', 'renderInputs'], { branchIds: ['primary'], lineIds: ['l1'], tokenIds: ['t1'] });
    project.revision++;
    changed(['orchestration', 'lineLocalTransform', 'renderInputs']);
    await session.waitForRefresh();
    expect(reads()).toEqual(['p1/settings', 'p1/settings']);
    expect(session.state.linesRevision).toBe('5');
    expect(session.state.lines).toBe(lines);
    expect(session.state.linesByBranch).toBe(linesByBranch);
    expect(session.state.branches).toBe(branches);
    expect(session.state.syncing).toBe(false);
  });

  it('跳过修订、混有歌词修改、没有本地回执的通用编排事件仍然整体读取', async () => {
    const fake = createFakeFetch();
    installFakeBackend(fake);
    const project = installFakeProject(fake, { editable: true });
    const client = await connect(fake);
    const session = await EditorSession.attach(client, 'p1');
    disposables.push(session);
    for (const [next, areas] of [
      [2, ['composition', 'timeline', 'renderInputs']],
      [3, ['styles', 'lyricsContent', 'renderInputs']],
      [4, ['orchestration', 'renderInputs']],
      [5, ['settings', 'renderInputs']],
    ] as const) {
      const from = fake.calls.length;
      project.revision = next;
      (client as unknown as { emit(name: string, value: unknown): void }).emit('event', {
        type: 'project.changed', summary: { projectSessionId: 'p1', projectRevision: String(next) },
        changeSet: { ...emptyChangeSet, areas, requiresFullRefresh: true },
      });
      await session.waitForRefresh();
      expect(fake.calls.slice(from).map(c => c.path.split('/').slice(4).join('/'))).toEqual([
        'p1', 'p1/lyrics/branches', 'p1/settings', 'p1/lyrics/window',
      ]);
      expect(session.state.linesRevision).toBe(String(next));
    }
  });

  it('设置读取期间修改多次，只补读最后的设置，旧响应不回写', async () => {
    const fake = createFakeFetch();
    installFakeBackend(fake);
    const project = installFakeProject(fake, { editable: true });
    const client = await connect(fake);
    const session = await EditorSession.attach(client, 'p1');
    disposables.push(session);
    const from = fake.calls.length;
    const applied: (string | undefined)[] = [];
    const off = session.state$.subscribe(() => applied.push(session.state.settings?.projectRevision));
    for (let next = 1; next <= 4; next++) {
      project.revision = next;
      (client as unknown as { emit(name: string, value: unknown): void }).emit('event', {
        type: 'project.changed', summary: { projectSessionId: 'p1', projectRevision: String(next) },
        changeSet: { ...emptyChangeSet, areas: ['composition', 'timeline', 'renderInputs'], requiresFullRefresh: true },
      });
    }
    await session.waitForRefresh();
    off();
    expect(fake.calls.slice(from).map(c => c.url.searchParams.get('expectedRevision'))).toEqual(['1', '4']);
    expect([...new Set(applied)]).toEqual(['0', '4']);
    expect(session.state.linesRevision).toBe('4');
  });

  it('单独读取设置遇到未知修订冲突回退整体读取', async () => {
    const fake = createFakeFetch();
    installFakeBackend(fake);
    const project = installFakeProject(fake, { editable: true });
    const client = await connect(fake);
    const session = await EditorSession.attach(client, 'p1');
    disposables.push(session);
    project.revision = 2;
    const from = fake.calls.length;
    (client as unknown as { emit(name: string, value: unknown): void }).emit('event', {
      type: 'project.changed', summary: { projectSessionId: 'p1', projectRevision: '1' },
      changeSet: { ...emptyChangeSet, areas: ['composition', 'timeline', 'renderInputs'], requiresFullRefresh: true },
    });
    await session.waitForRefresh();
    expect(fake.calls.slice(from).map(c => c.path.split('/').slice(4).join('/'))).toEqual([
      'p1/settings', 'p1', 'p1/lyrics/branches', 'p1/settings', 'p1/lyrics/window',
    ]);
    expect(session.state.settings?.projectRevision).toBe('2');
    expect(session.state.linesRevision).toBe('2');
    expect(session.state.refreshFailed).toBeUndefined();
  });

  it('只涉及编排或分配的变化只更新摘要、不重读歌词；混有其他区域时仍整体重读', async () => {
    const fake = createFakeFetch();
    installFakeBackend(fake);
    installFakeProject(fake, { editable: true });
    const client = await connect(fake);
    const session = await EditorSession.attach(client, 'p1');
    disposables.push(session);
    const reads = () => fake.calls.filter((c) => c.method === 'GET' && c.path.startsWith('/api/v1/project-sessions/')).length;
    const before = reads();
    // 命令回执：摘要直接取自回执。
    await session.command({ type: 'orchestration.setDefaultContainer', branchId: 'primary', containerId: 'c2' });
    await settle(session);
    expect(reads()).toBe(before);
    expect(session.state.summary).toMatchObject({ projectRevision: '1', canUndo: true });
    expect(session.state.linesRevision).toBe('1');
    // 事件：摘要取自事件。
    const emit = (value: unknown) => (client as unknown as { emit(name: string, value: unknown): void }).emit('event', value);
    const area = (areas: string[]) => ({ areas, branchIds: [], lineIds: [], tokenIds: [], requiresFullRefresh: false });
    emit({ type: 'project.changed', summary: { projectSessionId: 'p1', projectRevision: '5', isDirty: true }, changeSet: area(['presetApplications', 'renderInputs']) });
    await settle(session);
    expect(reads()).toBe(before);
    expect(session.state.summary.projectRevision).toBe('5');
    expect(session.state.linesRevision).toBe('1'); // 跳过修订，不能仅凭最后一个事件证明投影有效。
    // 混有其他区域：整体重读。
    emit({ type: 'project.changed', summary: { projectSessionId: 'p1', projectRevision: '6' }, changeSet: area(['orchestration', 'project']) });
    await settle(session);
    expect(fake.calls.slice(-4).map((c) => c.url.pathname.split('/').slice(4).join('/'))).toEqual(['p1', 'p1/lyrics/branches', 'p1/settings', 'p1/lyrics/window']);
  });

  it('建议选择在刷新后应用；刷新完成前用户已改选择时不覆盖用户的选择', async () => {
    const fake = createFakeFetch();
    installFakeBackend(fake);
    installFakeProject(fake, { editable: true });
    const session = await EditorSession.attach(await connect(fake), 'p1');
    disposables.push(session);
    const target = { branchId: 'primary', lineId: 'l1', tokenId: 't1' };

    session.select({ lineId: 'l1', tokenId: 't1' });
    await session.command({ type: 'lyrics.splitToken', target });
    await settle(session);
    expect(session.state.selection).toEqual({ lineId: 'l1', tokenId: 't2' });

    session.select({ lineId: 'l1', tokenId: 't1' });
    await session.command({ type: 'lyrics.splitToken', target });
    session.select({ lineId: 'l1' });
    await settle(session);
    expect(session.state.selection).toEqual({ lineId: 'l1' });
  });

  it('重读到的摘要比命令响应旧时，内容照常更新，修订与撤销状态不回退', async () => {
    const fake = createFakeFetch();
    installFakeBackend(fake);
    const project = installFakeProject(fake, { editable: true });
    const session = await EditorSession.attach(await connect(fake), 'p1');
    disposables.push(session);
    project.reportAhead = true;
    await session.command({ type: 'lyrics.setLineText', target: { branchId: 'primary', lineId: 'l1' }, text: '朝の' });
    await settle(session);
    expect(session.state.linesRevision).toBe('1');
    expect(session.state.summary.projectRevision).toBe('2');
  });

  it('整体重读途中用户换了来源：读完后保留用户选的来源', async () => {
    const fake = createFakeFetch();
    installFakeBackend(fake);
    const project = installFakeProject(fake, { editable: true });
    project.translation = true;
    const session = await EditorSession.attach(await connect(fake), 'p1');
    disposables.push(session);
    expect(session.state.branchId).toBe('primary');
    project.onWindowRead = (branchId) => {
      if (branchId !== 'primary') return;
      project.onWindowRead = undefined;
      session.selectBranch('trans');
    };
    await session.refresh();
    expect(session.state.branchId).toBe('trans');
    expect(session.state.lines).toEqual([]);
  });

  it('applyEdits 每 200 条一批、每批一次请求；某一批被拒绝就停下，返回已提交的条数与批数', async () => {
    const fake = createFakeFetch();
    installFakeBackend(fake);
    const project = installFakeProject(fake, { editable: true });
    const session = await EditorSession.attach(await connect(fake), 'p1');
    disposables.push(session);
    const edits = Array.from({ length: 450 }, (_, i) => ({ type: 'lyrics.removeLine' as const, target: { branchId: 'primary', lineId: `l${i}` } }));
    expect(await session.applyEdits(edits)).toEqual({ applied: 450, batches: 3, total: 3 });
    expect(project.editBatches).toEqual([200, 200, 50]);
    await settle(session);

    project.editBatches = [];
    project.rejectBatch = 2;
    expect(await session.applyEdits(edits)).toEqual({ applied: 200, batches: 1, total: 3 });
    expect(project.editBatches).toEqual([200, 200]);
    expect(session.state.notice?.level).toBe('error');
    expect(await session.applyEdits([])).toEqual({ applied: 0, batches: 0, total: 0 });
  });

  it('批量编辑分段时，首批响应前观察到外部新修订会阻止旧目标的续批', async () => {
    const fake = createFakeFetch();
    installFakeBackend(fake);
    const project = installFakeProject(fake, { editable: true });
    const client = await connect(fake);
    const session = await EditorSession.attach(client, 'p1');
    disposables.push(session);
    const command = client.projects.command;
    vi.spyOn(client.projects, 'command').mockImplementationOnce(async (...args) => {
      const response = await command(...args);
      project.revision++;
      await client.projects.get('p1');
      return response;
    });
    const edits = ['a', 'b'].map(lineId => ({ type: 'lyrics.removeLine' as const, target: { branchId: 'primary', lineId } }));
    expect(await session.applyEdits(edits, { batchSize: 1 })).toEqual({ applied: 1, batches: 1, total: 2 });
    expect(project.editBatches).toEqual([1]);
    expect(fake.calls.filter(c => c.path.endsWith('/commands'))).toHaveLength(1);
    await settle(session);
    expect(session.latestRevision).toBe('2');
  });

  it('只记录成功且连续的按字数估算，普通同命令微调或失败后不追加来源', async () => {
    const fake = createFakeFetch();
    installFakeBackend(fake);
    const project = installFakeProject(fake, { editable: true });
    const session = await EditorSession.attach(await connect(fake), 'p1');
    disposables.push(session);
    const update = async (tokenId: string, estimate = true) => {
      const target = { branchId: 'primary', lineId: 'l1', tokenId };
      await session.command({ type: 'lyrics.setTokenTimes',
        changes: [{ target, startUs: micros(0), endUs: micros(1000) }] }, { estimatedByLength: estimate });
      await settle(session);
    };
    await update('t1');
    await update('t2');
    const last = session.state.estimates;
    expect(last?.revision).toBe(session.latestRevision);
    expect(last?.targets.map(t => t.tokenId)).toEqual(['t1', 't2']);
    project.conflictNext = true;
    await update('t3');
    expect(session.state.estimates).toBe(last);
    await update('t3', false);
    expect(session.state.estimates?.revision).not.toBe(session.latestRevision);
    await update('t4');
    expect(session.state.estimates?.targets.map(t => t.tokenId)).toEqual(['t4']);
  });

  it.each(['composition.duration', 'composition.motion-blur'])('估算后修改、撤销、重做 %s 与修改布局均保留核对清单，未知历史和后续设置不能复活它', async historyItem => {
    const fake = createFakeFetch();
    installFakeBackend(fake);
    const project = installFakeProject(fake, { editable: true });
    const session = await EditorSession.attach(await connect(fake), 'p1');
    disposables.push(session);
    const target = { branchId: 'primary', lineId: 'l1', tokenId: 't1' };
    await session.command({ type: 'lyrics.setTokenTimes',
      changes: [{ target, startUs: micros(0), endUs: micros(1000) }] }, { estimatedByLength: true });
    await settle(session);
    const targets = session.state.estimates!.targets;
    project.historyItem = historyItem;
    const edit: ProjectCommand = historyItem === 'composition.duration' ? { type: 'composition.useAudioDuration' } : {
      type: 'composition.setMotionBlur', motionBlur: { enabled: true, shutterAngle: 90, sampleCount: 4, samplePattern: 'Uniform' },
    };
    for (const command of [edit, { type: 'history.undo' }, { type: 'history.redo' },
      { type: 'orchestration.setDefaultContainer', branchId: 'primary', containerId: 'c2' }] as const) {
      expect((await session.command(command))?.changed).toBe(true);
      await settle(session);
      expect(session.state.estimates?.revision).toBe(session.latestRevision);
      expect(session.state.estimates?.targets).toBe(targets);
      expect(session.state.linesRevision).toBe(session.latestRevision);
    }
    project.historyItem = 'lyrics.setTokenTimes';
    await session.command({ type: 'history.undo' });
    await settle(session);
    expect(session.state.estimates?.revision).not.toBe(session.latestRevision);
    await session.command({ type: 'composition.useAudioDuration' });
    await settle(session);
    expect(session.state.estimates?.revision).not.toBe(session.latestRevision);
  });

  it('只移除同一目标重试成功的旧拒绝提示，不清理其他操作的错误', async () => {
    const fake = createFakeFetch();
    installFakeBackend(fake);
    const project = installFakeProject(fake, { editable: true });
    const session = await EditorSession.attach(await connect(fake), 'p1');
    disposables.push(session);
    project.rejectBatch = 1;
    const edit = { type: 'lyrics.removeLine' as const, target: { branchId: 'primary', lineId: 'l1' } };
    const command = { type: 'project.applyEdits' as const, edits: [edit] };
    await session.command(command, { retryKey: 'first' });
    await settle(session);
    expect(session.state.notice?.code).toBe('TargetStale');
    await session.command(command, { retryKey: 'other' });
    await settle(session);
    expect(session.state.notice?.code).toBe('TargetStale');
    await session.command(command, { retryKey: 'first' });
    await settle(session);
    expect(session.state.notice).toBeUndefined();
  });

  it('revisionConflict：提示工程已在别处修改并重读，返回 undefined', async () => {
    const fake = createFakeFetch();
    installFakeBackend(fake);
    const project = installFakeProject(fake);
    const session = await EditorSession.attach(await connect(fake), 'p1');
    disposables.push(session);
    project.conflictNext = true;
    const result = await session.command({ type: 'history.undo' });
    expect(result).toBeUndefined();
    await settle(session);
    expect(session.state.notice).toMatchObject({ level: 'warning', code: 'revisionConflict' });
  });

  it('读取途中修订变化（409）时从摘要重来；修订每次都前进就一直重试（连续快速撤销），同一修订再冲突才提示错误', async () => {
    const fake = createFakeFetch();
    installFakeBackend(fake);
    const project = installFakeProject(fake, { editable: true });
    project.windowConflicts = 1;
    const session = await EditorSession.attach(await connect(fake), 'p1');
    disposables.push(session);
    expect(session.state.linesRevision).toBe('1');
    expect(session.state.notice).toBeUndefined();

    project.windowConflicts = 10;
    await session.refresh();
    expect(session.state.linesRevision).toBe('11');
    expect(session.state.notice).toBeUndefined();

    project.windowStuck = true;
    const before = fake.calls.length;
    await session.refresh();
    expect(session.state.notice?.level).toBe('error');
    expect(fake.calls.slice(before).filter((c) => c.path === '/api/v1/project-sessions/p1')).toHaveLength(2);
  });
});

describe('selectionHint', () => {
  const base = {
    projectSessionId: 'p1',
    previousRevision: '1',
    projectRevision: '2',
    changed: true,
    isDirty: true,
    canUndo: true,
    canRedo: false,
    changeSet: { areas: [], branchIds: [], lineIds: [], tokenIds: [], requiresFullRefresh: true },
    protocolVersion: '1' as const,
  } as unknown as import('../../src/protocol').ProjectCommandResponse;

  it('正文／行操作：选中新行，或清空选择', () => {
    expect(selectionHint({ ...base, feedback: { selection: { branchId: 'b', hasSelection: true, lineId: 'l2' }, createdLineId: 'l2' } })).toEqual({
      branchId: 'b',
      selection: { lineId: 'l2' },
    });
    expect(selectionHint({ ...base, feedback: { selection: { branchId: 'b', hasSelection: false } } })).toEqual({ branchId: 'b', selection: null });
    expect(selectionHint({ ...base, feedback: { preservedTokenCount: 3, resetTokenCount: 1 } })).toBeUndefined();
  });

  it('文本单元结构：选中元素或只选行', () => {
    expect(
      selectionHint({ ...base, tokenResult: { changedLineCount: 1, selection: { branchId: 'b', lineId: 'l', hasTokenSelection: true, tokenId: 't9' } } }),
    ).toEqual({ branchId: 'b', selection: { lineId: 'l', tokenId: 't9' } });
    expect(
      selectionHint({ ...base, tokenResult: { changedLineCount: 1, selection: { branchId: 'b', lineId: 'l', hasTokenSelection: false } } }),
    ).toEqual({ branchId: 'b', selection: { lineId: 'l' } });
  });

  it('project.applyEdits：取最后一条带建议的结果', () => {
    const removed = (lineId: string) => ({ index: 0, type: 'lyrics.removeLine', changed: true, feedback: { selection: { branchId: 'b', hasSelection: true, lineId } } });
    expect(selectionHint({ ...base, editResults: [removed('l3'), removed('l1'), { index: 2, type: 'lyrics.linkPrimaryLine', changed: true }] } as never)).toEqual({
      branchId: 'b',
      selection: { lineId: 'l1' },
    });
    expect(selectionHint({ ...base, editResults: [{ index: 0, type: 'lyrics.linkPrimaryLine', changed: true }] } as never)).toBeUndefined();
  });

  it('注音片段：加、删时选中建议的片段或只留文本单元；改字、改时间时选中被改的片段', () => {
    const target = { branchId: 'b', lineId: 'l', tokenId: 't', rubyId: 'r' };
    expect(selectionHint({ ...base, rubyResult: { changedSegmentCount: 1, target, selectedSegmentId: 's2', createdSegmentId: 's2', selectionChanged: true } })).toEqual({
      branchId: 'b',
      selection: { lineId: 'l', tokenId: 't', segmentId: 's2' },
    });
    expect(selectionHint({ ...base, rubyResult: { changedSegmentCount: 1, target, selectionChanged: true } })).toEqual({ branchId: 'b', selection: { lineId: 'l', tokenId: 't' } });
    expect(selectionHint({ ...base, rubyResult: { changedSegmentCount: 1, target, selectedSegmentId: 's1', selectionChanged: false } })).toEqual({
      branchId: 'b',
      selection: { lineId: 'l', tokenId: 't', segmentId: 's1' },
    });
    expect(selectionHint({ ...base, rubyResult: { changedSegmentCount: 2, selectionChanged: false } })).toBeUndefined();
    // 按字拆开：几次加片段之后最后一条是改原片段的字，选中原片段。
    const add = (id: string) => ({ index: 0, type: 'lyrics.addRubySegment', changed: true, rubyResult: { changedSegmentCount: 1, target, selectedSegmentId: id, createdSegmentId: id, selectionChanged: true } });
    const setText = { index: 2, type: 'lyrics.setRubySegmentText', changed: true, rubyResult: { changedSegmentCount: 1, target, selectedSegmentId: 's1', selectionChanged: false } };
    expect(selectionHint({ ...base, editResults: [add('s3'), add('s2'), setText] } as never)?.selection).toEqual({ lineId: 'l', tokenId: 't', segmentId: 's1' });
  });

  it('导入与来源：切换到建议来源', () => {
    expect(selectionHint({ ...base, importResult: { lineCount: 3, selectedBranchId: 'tr', selectedLineId: 'tl1' } })).toEqual({
      branchId: 'tr',
      selection: { lineId: 'tl1' },
    });
    expect(selectionHint({ ...base, branchResult: { selectedBranchId: 'tr' } })).toEqual({ branchId: 'tr', selection: null });
  });
});
