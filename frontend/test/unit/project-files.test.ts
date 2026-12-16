import { describe, expect, it, vi } from 'vitest';
import type { MakoClient } from '../../src/client';
import {
  createAndSaveProject,
  openProjectByHandle,
  UnsupportedProjectSchemaError,
  type NewProjectInput,
} from '../../src/editor/session/project-files';
import { revision, type BackendDiagnostic, type JobResponse, type ProjectSessionSummary } from '../../src/protocol';

const input: NewProjectInput = { name: '新工程', audio: null, lyrics: null, composition: {} };
const created: ProjectSessionSummary = {
  name: input.name,
  projectSessionId: 'project-1',
  hostInstanceId: 'host-1',
  projectRevision: revision('1'),
  audioAssetId: '',
  lyricsLineCount: 0,
  performerCount: 0,
  isDirty: true,
  canUndo: false,
  canRedo: false,
  hasPath: false,
  isReadOnly: false,
  protocolVersion: '1',
};

function job(kind: JobResponse['kind'], state: JobResponse['state']): JobResponse {
  return {
    jobId: `${kind}-1`,
    kind,
    state,
    expiresAtUtc: '2026-12-06T12:00:00Z',
    cancellationRequested: false,
    canCancel: false,
  };
}

function mockClient() {
  const projects = {
    create: vi.fn<MakoClient['projects']['create']>().mockResolvedValue(created),
    save: vi.fn<MakoClient['projects']['save']>().mockResolvedValue(job('save', 'queued')),
    close: vi.fn<MakoClient['projects']['close']>().mockResolvedValue(job('close', 'queued')),
    open: vi.fn<MakoClient['projects']['open']>().mockResolvedValue(job('open', 'queued')),
  };
  const waitForTerminal = vi.fn<MakoClient['jobs']['waitForTerminal']>();
  const client = { projects, jobs: { waitForTerminal } } as unknown as MakoClient;
  return { client, projects, waitForTerminal };
}

describe('createAndSaveProject', () => {
  it('新建后立即保存，返回保存成功后的摘要', async () => {
    const { client, projects, waitForTerminal } = mockClient();
    const saved = { ...created, isDirty: false, hasPath: true, displayPath: '/projects/new.mkgproj' };
    waitForTerminal.mockResolvedValueOnce({ ...job('save', 'succeeded'), result: saved });

    await expect(createAndSaveProject(client, input, 'target-1', vi.fn())).resolves.toBe(saved);
    expect(projects.create).toHaveBeenCalledWith({ name: input.name, composition: input.composition });
    expect(projects.save).toHaveBeenCalledExactlyOnceWith(created.projectSessionId, { targetHandleId: 'target-1' });
    expect(projects.create).toHaveBeenCalledBefore(projects.save);
    expect(waitForTerminal).toHaveBeenCalledWith('save-1', expect.anything());
    expect(projects.close).not.toHaveBeenCalled();
  });

  it('初次保存失败时丢弃并关闭新会话，返回原保存错误', async () => {
    const { client, projects, waitForTerminal } = mockClient();
    waitForTerminal
      .mockResolvedValueOnce({
        ...job('save', 'failed'),
        error: { code: 'pathNotAllowed', message: '无法保存到所选位置。', protocolVersion: '1' },
      })
      .mockResolvedValueOnce({ ...job('close', 'succeeded'), result: created });

    await expect(createAndSaveProject(client, input, 'target-1', vi.fn())).rejects.toMatchObject({
      code: 'pathNotAllowed',
      message: '无法保存到所选位置。',
    });
    expect(projects.close).toHaveBeenCalledExactlyOnceWith(created.projectSessionId, { policy: 'discard' });
    expect(waitForTerminal).toHaveBeenNthCalledWith(1, 'save-1', expect.anything());
    expect(waitForTerminal).toHaveBeenNthCalledWith(2, 'close-1', expect.anything());
  });
});

describe('openProjectByHandle', () => {
  it('打开任务报告格式版本不受支持时抛出 UnsupportedProjectSchemaError', async () => {
    const { client, projects, waitForTerminal } = mockClient();
    const diagnostic: BackendDiagnostic = {
      code: 'UnsupportedSchemaVersion',
      severity: 'Error',
      message: '文件格式太旧（版本 35），当前程序只支持版本 36。',
    };
    waitForTerminal.mockResolvedValueOnce({
      ...job('open', 'failed'),
      diagnostics: [diagnostic],
      error: { code: 'validationFailed', message: '工程打开失败。', protocolVersion: '1' },
    });

    const opening = openProjectByHandle(client, 'handle-1', '/projects/old.mkgproj', vi.fn(), 'read');
    await expect(opening).rejects.toBeInstanceOf(UnsupportedProjectSchemaError);
    await expect(opening).rejects.toMatchObject({ message: diagnostic.message, diagnostics: [diagnostic] });
    expect(projects.open).toHaveBeenCalledExactlyOnceWith({ projectDirectoryHandleId: 'handle-1', access: 'read' });
    expect(waitForTerminal).toHaveBeenCalledWith('open-1', expect.anything());
  });
});
