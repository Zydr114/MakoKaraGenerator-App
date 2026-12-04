import { describe, expect, it, vi } from 'vitest';
import { revision, type ProjectCommandResponse, type ProjectEditCommand } from '../../src/protocol';
import { submitMetadataDraft, syncFullDurationCustomLines } from '../../src/editor/lyrics/metadata-creator-submit';
import { createIntroAndWatermarkPreset } from '../../src/editor/model/metadata-creator';
import type { EditorLine } from '../../src/editor/model/lyrics';
import type { EditorState } from '../../src/editor/session/editor-session';

const branch = '旧/角标';
const newId = 'new-intro';
const oldLine: EditorLine = { branchId: branch, id: 'old', text: '同名行', tokens: [], ruby: [] };
const template = { kind: 'template', libraryId: 'personal', templateId: '标题', templateRevision: 'personal-library-revision', name: '标题' } as const;
const tokenTemplate = { ...template, templateId: '乙' };
const red = { red: 255, green: 0, blue: 0, alpha: 160 };
function draft() {
  const blocks = createIntroAndWatermarkPreset({ primaryLines: [] }).blocks;
  const [intro, corner] = blocks;
  intro!.lines[0]!.lineTemplate = template;
  intro!.lines[1]!.segments[1]!.style = { kind: 'solidColor', color: red };
  intro!.lines[1]!.segments[3]!.style = tokenTemplate;
  corner!.targetBranchId = branch;
  corner!.lines[0]!.lineTemplate = template;
  corner!.lines[0]!.text = oldLine.text;
  return blocks;
}

function mockSession(options: { rejectBatch?: number; wrongToken?: boolean; staleRead?: boolean } = {}) {
  let rev = 1;
  let batch = 0;
  const state: EditorState = {
    branchId: 'primary', primaryBranchId: 'primary', lines: [], linesRevision: revision('1'), readModel: 'editable',
    linesByBranch: { [branch]: [oldLine] }, branches: [{ id: branch, name: '角标', role: 'custom', timingMode: 'independent', lineCount: 1 }],
    syncing: false, pendingCommands: 0, summary: { projectSessionId: 'p', hostInstanceId: 'h', projectRevision: revision('1'), name: '草稿',
      audioAssetId: '', lyricsLineCount: 1, isDirty: false, canUndo: false, canRedo: false, protocolVersion: '1', hasPath: false, isReadOnly: false },
  };
  let serverLines: Record<string, EditorLine[]> = { [branch]: [oldLine] };
  const calls: string[] = [];
  const session = {
    state,
    get latestRevision() { return revision(String(rev)); },
    supportsCommand: () => true,
    selectBranch: vi.fn(),
    refresh: vi.fn(async () => {
      calls.push('refresh');
      if (options.staleRead) return;
      state.linesByBranch = serverLines;
      state.linesRevision = revision(String(rev));
    }),
    command: vi.fn(async (): Promise<ProjectCommandResponse | undefined> => {
      calls.push('add');
      serverLines = { ...serverLines, [newId]: [] };
      return { previousRevision: revision(String(rev)), projectRevision: revision(String(++rev)), protocolVersion: '1' as const,
        projectSessionId: 'p', changed: true, isDirty: true, canUndo: true, canRedo: false, branchResult: { selectedBranchId: newId },
        changeSet: { areas: [], branchIds: [], lineIds: [], tokenIds: [], requiresFullRefresh: true } };
    }),
    applyEdits: vi.fn(async (edits: readonly ProjectEditCommand[]) => {
      calls.push('batch');
      if (++batch === options.rejectBatch) {
        state.notice = { level: 'error', message: '测试拒绝' };
        return { applied: 0, batches: 0, total: 1 };
      }
      for (const edit of edits) {
        if (edit.type === 'lyrics.applyTextDiff') {
          serverLines = { ...serverLines, [edit.branchId]: edit.lines.map((l, index) =>
            l.sourceLineId ? serverLines[edit.branchId]!.find(row => row.id === l.sourceLineId)! :
              { branchId: edit.branchId, id: edit.branchId + '-' + index, text: l.text, tokens: [], ruby: [] }) };
        }
        if (edit.type === 'lyrics.resplitLine') {
          const { branchId, lineId } = edit.target;
          serverLines = { ...serverLines, [branchId]: serverLines[branchId]!.map(line => line.id !== lineId ? line : {
            ...line, tokens: edit.segments.map((text, i) => ({ lineId, id: 't' + i, text: options.wrongToken && i === 1 ? '其他歌手' : text })),
          }) };
        }
      }
      rev++;
      return { applied: edits.length, batches: 1, total: 1 };
    }),
  };
  return { session, calls };
}

describe('静态元数据提交', () => {
  it('按修订读取新增行与词元，旧行按 ID 保留，同一行模板跨分支合批', async () => {
    const { session, calls } = mockSession();
    const blocks = draft();
    const [intro, corner] = blocks;
    const result = await submitMetadataDraft(session, blocks);
    expect(result).toEqual({ ok: true, branchId: newId });
    expect(calls).toEqual(['add', 'refresh', 'batch', 'refresh', 'batch', 'refresh', 'batch']);
    expect(session.command).toHaveBeenCalledExactlyOnceWith({ type: 'lyrics.addTranslationBranch', name: '片头信息', language: null });
    const batches = session.applyEdits.mock.calls.map(([edits]) => edits);
    expect(batches[0]).toEqual([
      { type: 'lyrics.configureBranch', branchId: newId, name: '片头信息', language: null, role: 'custom', timingMode: 'independent' },
      { type: 'lyrics.applyTextDiff', branchId: newId, lines: [{ text: '歌曲标题' }, { text: '演唱：歌手甲 ／ 歌手乙' }, { text: '专辑名' }] },
      { type: 'orchestration.setLayoutDefaultPlacement', containerId: 'branch/new-intro/display/regular', placement: intro!.placement },
      { type: 'lyrics.configureBranch', branchId: branch, name: '常驻角标', language: null, role: 'custom', timingMode: 'independent' },
      { type: 'lyrics.applyTextDiff', branchId: branch, lines: [{ sourceLineId: 'old', text: '同名行' }, { text: '同名行' }] },
      { type: 'orchestration.setLayoutDefaultPlacement', containerId: 'branch/%E6%97%A7%2F%E8%A7%92%E6%A0%87/display/regular', placement: corner!.placement },
    ]);
    const a = { branchId: newId, lineId: 'new-intro-0' };
    const b = { branchId: newId, lineId: 'new-intro-1' };
    const c = { branchId: newId, lineId: 'new-intro-2' };
    const d = { branchId: branch, lineId: branch + '-1' };
    expect(batches[1]).toEqual([
      { type: 'lyrics.setTimeRange', target: a, startUs: '0', endUs: '8000000' },
      { type: 'lyrics.setTimeRange', target: b, startUs: '0', endUs: '8000000' },
      { type: 'lyrics.resplitLine', target: b, segments: ['演唱：', '歌手甲', ' ／ ', '歌手乙'], estimateTimes: false },
      { type: 'styles.patch', targets: [{ kind: 'line', ...b }], changes: [{ property: 'typography.fontSizePx', value: 36 }] },
      { type: 'lyrics.setTimeRange', target: c, startUs: '0', endUs: '8000000' },
      { type: 'styles.patch', targets: [{ kind: 'line', ...c }], changes: [{ property: 'typography.fontSizePx', value: 28 }] },
      { type: 'lyrics.setTimeRange', target: d, startUs: '0', endUs: '90000000' },
      { type: 'presetApplications.apply', templateLibraryId: 'personal', templateId: '标题', templateRevision: 'personal-library-revision',
        targets: [{ kind: 'line', ...a }, { kind: 'line', ...d }] },
    ]);
    expect(batches[2]).toEqual([
      { type: 'styles.patch', targets: [{ kind: 'token', ...b, tokenId: 't1' }], changes: [{ property: 'unsung.fill', value: { kind: 'solid', color: red } }] },
      { type: 'presetApplications.apply', templateLibraryId: 'personal', templateId: '乙', templateRevision: 'personal-library-revision',
        targets: [{ kind: 'token', ...b, tokenId: 't3' }] },
    ]);
    expect(session.selectBranch).toHaveBeenCalledExactlyOnceWith(newId);
  });

  it('第二个新分支创建失败时报告先前创建的分支，停止正文写入', async () => {
    const { session } = mockSession();
    const blocks = createIntroAndWatermarkPreset({ primaryLines: [] }).blocks;
    const create = session.command.getMockImplementation()!;
    session.command.mockImplementationOnce(create).mockResolvedValueOnce(undefined);
    const result = await submitMetadataDraft(session, blocks);
    expect(session.command).toHaveBeenNthCalledWith(1, { type: 'lyrics.addTranslationBranch', name: '片头信息', language: null });
    expect(session.command).toHaveBeenNthCalledWith(2, { type: 'lyrics.addTranslationBranch', name: '常驻角标', language: null });
    expect(result).toMatchObject({ ok: false, completed: ['已创建「片头信息」'], failed: '创建分支' });
    expect(session.applyEdits).not.toHaveBeenCalled();
  });

  it('词元均继承外观时省略第四阶段，未启用的区块不创建分支', async () => {
    const { session } = mockSession();
    const blocks = draft();
    blocks[1]!.enabled = false;
    blocks[0]!.lines[1]!.segments.forEach(s => { s.style = { kind: 'inherit' }; });
    expect((await submitMetadataDraft(session, blocks)).ok).toBe(true);
    expect(session.applyEdits).toHaveBeenCalledTimes(2);
  });

  it('批次拒绝后返回已完成与失败阶段，草稿保留', async () => {
    const { session } = mockSession({ rejectBatch: 2 });
    const blocks = draft();
    const result = await submitMetadataDraft(session, blocks);
    expect(result).toEqual({ ok: false, completed: ['已创建「片头信息」', '写入正文和布局'], failed: '写入行时间、分词和外观',
      message: expect.stringContaining('测试拒绝') });
    expect(session.applyEdits).toHaveBeenCalledTimes(2);
    expect(session.selectBranch).not.toHaveBeenCalled();
    expect(blocks).toEqual(draft());
  });

  it('实际词元文本不匹配时不发送第四阶段', async () => {
    const { session } = mockSession({ wrongToken: true });
    expect(await submitMetadataDraft(session, draft())).toMatchObject({ ok: false, failed: '写入词元颜色和模板' });
    expect(session.applyEdits).toHaveBeenCalledTimes(2);
  });

  it('刷新没有取得目标修订时停止，已有分支不会被过期正文覆盖', async () => {
    const { session } = mockSession({ staleRead: true });
    expect(await submitMetadataDraft(session, draft())).toMatchObject({ ok: false, failed: '写入正文和布局' });
    expect(session.applyEdits).not.toHaveBeenCalled();
  });

  it('一次批量将选定角标的终点同步到成片时长', async () => {
    const { session } = mockSession();
    const targets = [{ branchId: '角标', lineId: '第一行' }, { branchId: '署名', lineId: '第二行' }];
    await syncFullDurationCustomLines(session, targets, 120_000_000);
    expect(session.applyEdits).toHaveBeenCalledExactlyOnceWith(targets.map(target => ({
      type: 'lyrics.setTimeRange', target, startUs: '0', endUs: '120000000',
    })));
  });
});
