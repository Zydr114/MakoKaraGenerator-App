import { useEffect, useRef, useState } from 'react';
import type { PresetApplication, Revision, TemplateLibraryId } from '../../protocol';
import { TEMPLATE_NAME_MAX_LENGTH, type EditableCopySource, type TemplateLibraryStore } from '../library/template-library-store';
import type { AppearanceTarget } from '../model/appearance-targets';
import { updateSource } from '../model/preset-applications';
import { errorText, type EditorSession } from '../session/editor-session';
import { RadioGroup } from '../ui/choices';
import { Select } from '../ui/fields';
import { FormDialog } from '../ui/FormDialog';
import { useObservable } from '../ui/hooks';
import { Note } from '../workspace/panel';
import type { EditCopyRequest } from './AppearancePage';
import type { AppearanceStore } from './appearance-store';

export interface CopyOrigin {
  projectSessionId: string;
  revision: Revision;
  targets: readonly AppearanceTarget[];
  targetText: string;
  applications: readonly PresetApplication[];
}

export function copyName(name: string): string {
  const suffix = '（副本）';
  // 上限按 UTF-16 计，不能在代理对中间截断。
  const prefix = name.slice(0, TEMPLATE_NAME_MAX_LENGTH - suffix.length).replace(/[\uD800-\uDBFF]$/, '');
  return prefix + suffix;
}

/** 不使用后来的选区、同名模板或其他工程里的同名分配。 */
export function assignmentIsCurrent(
  session: EditorSession,
  store: AppearanceStore,
  origin: Pick<CopyOrigin, 'projectSessionId' | 'revision' | 'targets'>,
  app: PresetApplication,
) {
  const { applications, targets } = store.state;
  return session.projectSessionId === origin.projectSessionId && session.latestRevision === origin.revision &&
    targets === origin.targets && applications?.status === 'ready' && applications.revision === origin.revision &&
    applications.index?.byId.get(app.applicationId) === app && app.targetValid;
}

interface LibraryVersion {
  libraryId: TemplateLibraryId;
  revision: string;
  templateId: string;
  name: string;
}

function currentVersion(library: TemplateLibraryStore, app: PresetApplication): LibraryVersion | undefined {
  if (!app.source.libraryId && (!library.state.builtin || !library.state.personal)) return undefined;
  const libraryId = updateSource(app, (id, templateId) => !!library.summary(id, templateId));
  if (!libraryId) return undefined;
  const current = library.summary(libraryId, app.snapshot.templateId);
  const list = library.state[libraryId];
  return current && list ? { libraryId, revision: list.revision, templateId: current.templateId, name: current.name } : undefined;
}

export function TemplateCopyDialog(props: {
  session: EditorSession;
  store: AppearanceStore;
  library: TemplateLibraryStore;
  origin: CopyOrigin;
  onClose: () => void;
  onEditCopy: (request: EditCopyRequest) => void;
}) {
  const { session, store, library, origin } = props;
  const state = useObservable(session.state$);
  const view = useObservable(store.state$);
  const libraries = useObservable(library.state$);
  const [app, setApp] = useState(() => origin.applications.find(a => a.enabled) ?? origin.applications[0]!);
  // null 明确表示工程快照。库中选项失效时禁止改用快照或新版本。
  const [chosen, setChosen] = useState<LibraryVersion | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const mountedSession = useRef<EditorSession | null>(null);
  const writing = useRef(false);
  useEffect(() => {
    mountedSession.current = session;
    void library.load();
    return () => { mountedSession.current = null; };
  }, [library, session]);

  const latest = currentVersion(library, app);
  const stale = !assignmentIsCurrent(session, store, origin, app);
  const versionChanged = chosen && (chosen.revision !== latest?.revision || chosen.libraryId !== latest.libraryId);
  const blocked = stale ? '工程或目标已变化，请关闭并重新选择。'
    : versionChanged ? '库中版本已变化，请重新选择复制来源。'
    : library.isDirty ? '样式库中有未保存的草稿，请先保存或放弃修改。'
    : !libraries.refreshing && !libraries.personal ? '无法读取我的模板，请关闭后重试。'
    : undefined;
  const disabled = !!blocked || busy || state.syncing || state.pendingCommands > 0 || !!view.applying ||
    !!view.writingStyle || libraries.busy || libraries.refreshing || libraries.detailLoading;
  const submit = async () => {
    const active = () => mountedSession.current === session && assignmentIsCurrent(session, store, origin, app);
    if (disabled || !active() || writing.current) return;
    writing.current = true;
    setBusy(true);
    setError('');
    try {
      let source: EditableCopySource;
      if (chosen) {
        source = { kind: 'library', ...chosen, name: copyName(chosen.name) };
      } else {
        // 快照是稀疏的完整模板定义，不能拿解析后的有效样式或库里同 ID 的定义替代。
        const snapshot = await store.client.projects.presetApplicationSnapshot(origin.projectSessionId, app.applicationId, origin.revision);
        if (!active() || snapshot.projectSessionId !== origin.projectSessionId ||
            snapshot.projectRevision !== origin.revision || snapshot.applicationId !== app.applicationId) {
          throw new Error('工程快照已变化，未创建副本，请重新选择。');
        }
        source = { kind: 'snapshot', definition: { ...snapshot.definition, name: copyName(snapshot.definition.name) } };
      }
      if (!active() || session.state.syncing || session.state.pendingCommands || store.state.writingStyle || store.state.applying) {
        throw new Error('目标正在变化，未创建副本，请重新选择。');
      }
      const result = await library.createEditableCopy(source, active);
      if (mountedSession.current !== session) return;
      if (!result) throw new Error(library.state.notice?.message ?? '未能新建副本，请核对模板后重试。');
      const openCopy = active() && result.selected;
      props.onClose();
      if (!openCopy) {
        session.notify({ level: 'warning', message: '副本已保存到我的模板。目标或选择已变化，未自动打开。' });
        return;
      }
      props.onEditCopy({ targets: origin.targets, targetText: origin.targetText, templateId: result.templateId });
    } catch (cause) {
      if (mountedSession.current === session) setError(errorText(cause));
    } finally {
      writing.current = false;
      if (mountedSession.current === session) setBusy(false);
    }
  };

  return (
    <FormDialog open headline="在样式库中编辑副本" description={origin.targetText}
      submitText={chosen ? '复制库中最新版并编辑' : '复制工程快照并编辑'} busy={busy}
      submitDisabled={disabled} onSubmit={() => void submit()} onClose={props.onClose} className="template-copy-dialog">
      {origin.applications.length > 1 && (
        <Select label="要复制的分配" value={app.applicationId} disabled={busy}
          options={origin.applications.map((item, index) => ({
            value: item.applicationId, label: `${index + 1}. ${item.snapshot.name}${item.enabled ? '' : '（已停用）'}`,
          }))}
          onChange={id => {
            setApp(origin.applications.find(a => a.applicationId === id)!);
            setChosen(null);
            setError('');
          }} />
      )}
      <RadioGroup<'snapshot' | 'library'> label="复制来源" variant="card" value={chosen ? 'library' : 'snapshot'} disabled={busy}
        options={[
          { value: 'snapshot', label: `工程快照 · ${app.snapshot.name}`, description: '应用时保存的模板，不包含后来的工程内调整。' },
          { value: 'library', label: latest ? `库中最新版 · ${latest.name}` : '库中最新版', disabled: !latest || libraries.refreshing,
            description: libraries.refreshing ? '正在读取样式库…' : latest
              ? `来自${latest.libraryId === 'personal' ? '我的模板' : '内置模板'}。可能与工程快照不同。`
              : '无法确定库中版本。' },
        ]}
        onChange={kind => {
          if (kind === 'library' && !latest) return;
          setChosen(kind === 'library' ? latest! : null);
          setError('');
        }} />
      {!latest && !libraries.refreshing && <Note>原模板已移除或来源不明确，仍可复制工程快照。</Note>}
      <Note>只在“我的模板”中新建副本。原模板和当前工程都保持不变。</Note>
      {(blocked || error) && <Note error>{blocked || error}</Note>}
    </FormDialog>
  );
}
