// 工程的新建、打开、恢复、保存、关闭（W1 设计 §2、W5 设计 §2.6）。打开、恢复、保存、关闭都是 202 job，等到成功终态才算完成。

import { BackendError, type MakoClient } from '../../client';
import type { BackendDiagnostic, ClosePolicy, Composition, FileAccess, JobResponse, ProjectSessionSummary, Revision, SplitRule } from '../../protocol';
import { t, type MessageKey } from '../i18n';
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
  if (!clientId) throw new Error(t('session.files.notConnected'));
  return clientId;
}

/**
 * 新建工程。歌词在选择时已上传；未被引用的资源 600 秒后过期，对话框开太久导致创建时歌词资源已不存在，
 * 就重新上传一次再建（W5 设计 §2.6）。
 */
export async function createProject(client: MakoClient, input: NewProjectInput, progress: ProgressReporter = () => undefined): Promise<ProjectSessionSummary> {
  let audioAssetId: string | undefined;
  if (input.audio) {
    progress(t('session.files.uploadingAudio', { name: input.audio.name }));
    audioAssetId = await uploadMedia(client, input.audio);
  }
  const lyrics = input.lyrics;
  const create = (lyricsAssetId: string | undefined) => {
    progress(audioAssetId ? t('session.files.preparingAudioAndCreating') : t('session.files.creating'));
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
    progress(t('session.files.reuploadingLyrics', { name: lyrics.file.name }));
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
  progress(t('session.files.recovering'));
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
  progress(access === 'read' ? t('session.files.openingReadOnly', { path: displayPath }) : t('session.files.opening', { path: displayPath }));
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
        throw new Error(t('session.files.saveProjectChanged'));
      }
    };
    ensureCurrent();
    const desktopFiles = window.makoDesktopFiles;
    if (!desktopFiles) {
      session.notify({ level: 'error', message: t('shell.app.saveDesktopOnly') });
      return false;
    }
    const summary = session.state.summary;
    let targetHandleId: string | undefined;
    if (!summary.hasPath || saveAs) {
      const grant = await desktopFiles.pickSaveProject({
        clientId: currentClientId(client),
        defaultName: summary.name,
        ...(summary.displayPath ? { currentPath: summary.displayPath } : {}),
        title: saveAs ? t('shell.app.saveAsTitle') : t('shell.app.saveTitle'),
      });
      if (!grant) return false;
      ensureCurrent();
      targetHandleId = grant.handleId;
    }
    await saveProjectByHandle(client, session.projectSessionId, targetHandleId);
    await session.refresh();
    return true;
  } catch (error) {
    session.notify({ level: 'error', message: t('shell.app.saveFailed', { error: errorText(error) }) });
    return false;
  }
}

export async function saveProjectByHandle(
  client: MakoClient,
  projectSessionId: string,
  targetHandleId?: string,
  progress: ProgressReporter = () => undefined,
): Promise<ProjectSessionSummary> {
  progress(t('session.files.saving'));
  return finish(client, await client.projects.save(projectSessionId, targetHandleId ? { targetHandleId } : {}), progress);
}

export async function closeProject(client: MakoClient, projectSessionId: string, policy: ClosePolicy, progress: ProgressReporter = () => undefined): Promise<void> {
  progress(t('session.files.closing'));
  await finish(client, await client.projects.close(projectSessionId, { policy }), progress);
}

function kindText(kind: string): string {
  const key = KIND_KEYS[kind];
  return key ? t(key) : kind;
}

function stateText(state: string): string {
  const key = STATE_KEYS[state];
  return key ? t(key) : state;
}

async function finish(client: MakoClient, accepted: JobResponse, progress: ProgressReporter): Promise<ProjectSessionSummary> {
  const job = await client.jobs.waitForTerminal(accepted.jobId, {
    onProgress: (current) => progress(t('session.files.jobProgress', { kind: kindText(current.kind), state: stateText(current.state) })),
  });
  if (job.state === 'succeeded' && job.result) return job.result;
  if (job.state === 'unknown') throw new Error(t('session.files.outcomeUnknown'));
  if (job.kind === 'open' && job.state === 'failed' && job.diagnostics) {
    const unsupportedSchema = job.diagnostics.find(({ code }) => code === 'UnsupportedSchemaVersion');
    if (unsupportedSchema) throw new UnsupportedProjectSchemaError(unsupportedSchema.message, job.diagnostics);
  }
  if (job.error) throw new BackendError(422, job.error);
  throw new Error(t('session.files.jobFailedWithState', { kind: kindText(job.kind), state: job.state }));
}

const KIND_KEYS: Record<string, MessageKey> = {
  open: 'session.files.kind.open',
  save: 'session.files.kind.save',
  close: 'session.files.kind.close',
  recover: 'session.files.kind.recover',
};
const STATE_KEYS: Record<string, MessageKey> = {
  queued: 'session.files.state.queued',
  running: 'session.files.state.running',
  committing: 'session.files.state.committing',
};
