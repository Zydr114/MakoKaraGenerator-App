// 工程的新建、打开、恢复、保存、关闭（W1 设计 §2、W5 设计 §2.6）。打开、恢复、保存、关闭都是 202 job，等到成功终态才算完成。

import { BackendError, type MakoClient } from '../../client';
import type { BackendDiagnostic, ClosePolicy, Composition, FileAccess, JobResponse, ProjectSessionSummary, Revision, SplitRule } from '../../protocol';
import { errorText, type EditorSession } from './editor-session';
import { uploadMedia } from './project-media';

/** 已上传并做过导入规划的歌词文件；importerId／encodingName 为空表示自动识别。 */
export interface UploadedLyrics {
  file: File;
  assetId: string;
  importerId?: string;
  encodingName?: string;
}

/** 音频、歌词都可以没有（合同 1.36.0 的四种组合）。 */
export interface NewProjectInput {
  name: string;
  audio: File | null;
  lyrics: UploadedLyrics | null;
  composition: Composition;
  splitRule?: SplitRule;
  estimateSplitTimes?: boolean;
}

export type ProgressReporter = (step: string) => void;

export function currentClientId(client: MakoClient): string {
  const { clientId } = client.state$.get();
  if (!clientId) throw new Error('尚未连接到桌面服务，请稍后再试。');
  return clientId;
}

/**
 * 新建工程。歌词在选择时已上传；未被引用的资源 600 秒后过期，对话框开太久导致创建时歌词资源已不存在，
 * 就重新上传一次再建（W5 设计 §2.6）。
 */
export async function createProject(client: MakoClient, input: NewProjectInput, progress: ProgressReporter = () => undefined): Promise<ProjectSessionSummary> {
  let audioAssetId: string | undefined;
  if (input.audio) {
    progress(`正在上传音频 ${input.audio.name}`);
    audioAssetId = await uploadMedia(client, input.audio);
  }
  const lyrics = input.lyrics;
  const create = (lyricsAssetId: string | undefined) => {
    progress(audioAssetId ? '正在准备音频并新建工程（可能需要数十秒）' : '正在新建工程');
    return client.projects.create({
      name: input.name,
      ...(audioAssetId ? { audioAssetId } : {}),
      composition: input.composition,
      ...(lyricsAssetId
        ? {
            lyricsAssetId,
            ...(lyrics?.importerId ? { importerId: lyrics.importerId } : {}),
            ...(lyrics?.encodingName ? { encodingName: lyrics.encodingName } : {}),
            ...(input.splitRule !== undefined ? { splitRule: input.splitRule } : {}),
            ...(input.estimateSplitTimes !== undefined ? { estimateSplitTimes: input.estimateSplitTimes } : {}),
          }
        : {}),
    });
  };
  try {
    return await create(lyrics?.assetId);
  } catch (error) {
    if (!lyrics || !(error instanceof BackendError) || !ASSET_GONE.has(error.code ?? '')) throw error;
    progress(`歌词文件已过期，正在重新上传 ${lyrics.file.name}`);
    const again = await client.assets.upload(lyrics.file, { fileName: lyrics.file.name });
    return create(again.assetId);
  }
}

const ASSET_GONE = new Set(['resourceNotFound', 'resourceExpired']);

export async function createAndSaveProject(
  client: MakoClient,
  input: NewProjectInput,
  targetHandleId: string,
  progress: ProgressReporter,
): Promise<ProjectSessionSummary> {
  const summary = await createProject(client, input, progress);
  try {
    return await saveProjectByHandle(client, summary.projectSessionId, targetHandleId, progress);
  } catch (error) {
    await closeProject(client, summary.projectSessionId, 'discard').catch(() => undefined);
    throw error;
  }
}

/** 从恢复候选恢复工程（W5 设计 §2.6）；成功终态的 result 是新会话的摘要。 */
export async function recoverProject(client: MakoClient, recoveryId: string, progress: ProgressReporter = () => undefined): Promise<ProjectSessionSummary> {
  progress('正在恢复');
  return finish(client, await client.projects.recover({ recoveryId }), progress);
}

export class UnsupportedProjectSchemaError extends Error {
  override readonly name = 'UnsupportedProjectSchemaError';

  constructor(message: string, readonly diagnostics: BackendDiagnostic[]) {
    super(message);
  }
}

export async function openProjectByHandle(
  client: MakoClient,
  handleId: string,
  displayPath: string,
  progress: ProgressReporter,
  access: FileAccess = 'readWrite',
): Promise<ProjectSessionSummary> {
  progress(`正在${access === 'read' ? '只读' : ''}打开 ${displayPath}`);
  return finish(client, await client.projects.open({ projectDirectoryHandleId: handleId, access }), progress);
}

/** 保存快编草稿与选择路径均可能让出控制权。任何一次等待都不能改变用户确认保存的工程修订。 */
export async function saveEditorProject(
  client: MakoClient, session: EditorSession, saveAs = false, saveDraft?: () => Promise<Revision | undefined>,
): Promise<boolean> {
  try {
    const expected = saveDraft ? await saveDraft() : session.state.summary.projectRevision;
    if (expected === undefined || session.isDisposed) return false;
    const ensureCurrent = () => {
      if (session.isDisposed || session.state.pendingCommands || session.latestRevision !== expected ||
          session.state.summary.projectRevision !== expected) {
        throw new Error('工程已变化，请检查后重新保存。');
      }
    };
    ensureCurrent();
    const desktopFiles = window.makoDesktopFiles;
    if (!desktopFiles) {
      session.notify({ level: 'error', message: '请在桌面应用中保存工程。' });
      return false;
    }
    const summary = session.state.summary;
    let targetHandleId: string | undefined;
    if (!summary.hasPath || saveAs) {
      const grant = await desktopFiles.pickSaveProject({
        clientId: currentClientId(client),
        defaultName: summary.name,
        ...(summary.displayPath ? { currentPath: summary.displayPath } : {}),
        title: saveAs ? '工程另存为' : '保存工程',
      });
      if (!grant) return false;
      ensureCurrent();
      targetHandleId = grant.handleId;
    }
    await saveProjectByHandle(client, session.projectSessionId, targetHandleId);
    await session.refresh();
    return true;
  } catch (error) {
    session.notify({ level: 'error', message: `保存失败：${errorText(error)}` });
    return false;
  }
}

export async function saveProjectByHandle(
  client: MakoClient,
  projectSessionId: string,
  targetHandleId?: string,
  progress: ProgressReporter = () => undefined,
): Promise<ProjectSessionSummary> {
  progress('正在保存');
  return finish(client, await client.projects.save(projectSessionId, targetHandleId ? { targetHandleId } : {}), progress);
}

export async function closeProject(client: MakoClient, projectSessionId: string, policy: ClosePolicy, progress: ProgressReporter = () => undefined): Promise<void> {
  progress('正在关闭');
  await finish(client, await client.projects.close(projectSessionId, { policy }), progress);
}

async function finish(client: MakoClient, accepted: JobResponse, progress: ProgressReporter): Promise<ProjectSessionSummary> {
  const job = await client.jobs.waitForTerminal(accepted.jobId, {
    onProgress: (current) => progress(`${KIND_TEXT[current.kind] ?? current.kind}：${STATE_TEXT[current.state] ?? current.state}`),
  });
  if (job.state === 'succeeded' && job.result) return job.result;
  if (job.state === 'unknown') throw new Error('结果未知：请稍候再查看工程状态。');
  if (job.kind === 'open' && job.state === 'failed' && job.diagnostics) {
    const unsupportedSchema = job.diagnostics.find(({ code }) => code === 'UnsupportedSchemaVersion');
    if (unsupportedSchema) throw new UnsupportedProjectSchemaError(unsupportedSchema.message, job.diagnostics);
  }
  if (job.error) throw new BackendError(422, job.error);
  throw new Error(`${KIND_TEXT[job.kind] ?? job.kind}没有成功（${job.state}）。`);
}

const KIND_TEXT: Record<string, string> = { open: '打开', save: '保存', close: '关闭', recover: '恢复' };
const STATE_TEXT: Record<string, string> = { queued: '排队中', running: '进行中', committing: '正在写入' };
