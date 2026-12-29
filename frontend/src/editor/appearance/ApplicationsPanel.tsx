import type { LyricBranchSummary, PresetApplication, Revision } from '../../protocol';
import { templateFacts } from '../connection';
import type { TemplateLibraryStore } from '../library/template-library-store';
import { errorText, type EditorSession } from '../session/editor-session';
import { undoAfter } from '../session/undo-action';
import { toast } from '../ui/feedback';
import type { AppearanceTarget } from '../model/appearance-targets';
import { inputMappingText, sameInputNames } from '../model/branch-inputs';
import { applicationsOn, countByTemplate, orphanTargetText, scopeText, updateSource } from '../model/preset-applications';
import { Button, IconButton } from '../ui/Button';
import { cls } from '../ui/cls';
import { Switch } from '../ui/choices';
import { Icon } from '../ui/Icon';
import { ProgressBar, Tag } from '../ui/indicators';
import { Note, ReadError } from '../workspace/panel';
import type { AppearanceState, AppearanceStore } from './appearance-store';

export interface ApplicationActions {
  setEnabled: (application: PresetApplication, enabled: boolean) => void;
  remove: (applications: readonly PresetApplication[], text: string) => void;
  update: (application: PresetApplication) => void;
  updatingId: string | null;
  /** 能用库里的当前版本更新时返回 undefined，否则返回原因。 */
  updateBlocked: (application: PresetApplication) => string | undefined;
}

export interface AssignmentOrigin {
  projectSessionId: string;
  revision: Revision;
  targets: readonly AppearanceTarget[];
}

/** 不使用后来的选区、同名模板或其他工程里的同名分配。 */
export function assignmentIsCurrent(
  session: EditorSession,
  store: AppearanceStore,
  origin: AssignmentOrigin,
  app: PresetApplication,
) {
  const { applications, targets } = store.state;
  return session.projectSessionId === origin.projectSessionId && session.latestRevision === origin.revision &&
    targets === origin.targets && applications?.status === 'ready' && applications.revision === origin.revision &&
    applications.index?.byId.get(app.applicationId) === app && app.targetValid && applicationsOn(applications.index, targets).includes(app);
}

export function currentLibrarySource(library: TemplateLibraryStore, app: PresetApplication) {
  // 旧工程没有记录来源库时，必须查齐两个库，不能碰巧选中另一个库中的同 ID 模板。
  if (!app.source.libraryId && (!library.state.builtin || !library.state.personal)) return undefined;
  return updateSource(app, (id, templateId) => !!library.summary(id, templateId));
}

export function updateBlocked(library: TemplateLibraryStore, app: PresetApplication): string | undefined {
  if (currentLibrarySource(library, app)) return undefined;
  const { libraryId } = app.source;
  if (libraryId ? !library.state[libraryId] : !library.state.personal || !library.state.builtin) return undefined;
  if (!libraryId && library.summary('personal', app.snapshot.templateId)) return '两个库中存在同一标识的模板，请用“换模板…”重新选择。';
  return '库里已经没有这个模板，不能更新。';
}

export async function updateProjectSnapshot(
  session: EditorSession, store: AppearanceStore, library: TemplateLibraryStore,
  app: PresetApplication, active: () => boolean,
) {
  const origin = { projectSessionId: session.projectSessionId, revision: session.latestRevision, targets: store.state.targets };
  const originalSource = currentLibrarySource(library, app);
  const current = () => active() && assignmentIsCurrent(session, store, origin, app) &&
    !session.state.summary.isReadOnly && !session.state.syncing && !store.state.writingStyle;
  const ready = () => current() && !session.state.pendingCommands && !store.state.applying;
  const warn = (message = '工程、目标或模板已变化，未更新快照。请核对后重试。') => {
    if (active()) session.notify({ level: 'warning', message });
  };
  if (!ready()) return warn();
  await library.load();
  if (!ready()) return warn();
  const libraryId = currentLibrarySource(library, app);
  const list = libraryId ? library.state[libraryId] : undefined;
  const summary = libraryId ? library.summary(libraryId, app.snapshot.templateId) : undefined;
  if (!libraryId || !list || !summary) return warn(updateBlocked(library, app) ?? '无法读取模板库，未更新快照。请重试。');
  if (originalSource && libraryId !== originalSource) return warn();
  // 保留原分配的来源映射，不把输入名已改变的新模板直接套用到旧分配。
  let names: readonly string[];
  try {
    names = await templateFacts.loadBranchInputs(libraryId, list.revision, summary);
  } catch (error) {
    if (active()) session.notify({ level: 'error', message: `无法读取“${app.snapshot.name}”所需的来源：${errorText(error)}` });
    return;
  }
  const sameTemplate = () => currentLibrarySource(library, app) === libraryId &&
    library.state[libraryId]?.revision === list.revision &&
    library.summary(libraryId, app.snapshot.templateId)?.templateRevision === summary.templateRevision;
  if (!ready() || !sameTemplate()) return warn();
  if (!sameInputNames(names, Object.keys(app.branchInputs))) {
    const text = names.length > 0 ? `需要读取 ${names.join('、')}` : '不再读取其他来源';
    return warn(`库里的“${app.snapshot.name}”现在${text}，和原分配不同，不能直接更新。请用“换模板…”重新应用。`);
  }
  const result = await store.update(app, libraryId, list.revision,
    revision => revision === origin.revision && current() && sameTemplate());
  if (!active()) return;
  if (result === 'applied') toast(`已更新“${app.snapshot.name}”的工程快照`, undoAfter(session, origin.revision));
  else if (result === 'stale') await library.load();
}

/**
 * 检查器的“模板”组（W3 设计 §2.6，G15）：选中目标上的直接分配，一个分配一张紧凑卡片，停用／启用、更新、移除。
 * 工程默认另外列出目标已失效的分配和认不出的目标上的分配。
 */
export function ApplicationsPanel(props: {
  view: AppearanceState;
  targets: readonly AppearanceTarget[];
  branches: readonly LyricBranchSummary[];
  busy: boolean;
  actions: ApplicationActions;
  onRetry: () => void;
}) {
  const { view, targets, actions } = props;
  const applications = view.applications;
  if (!applications) return <Note>暂时无法读取模板分配，仍可直接应用。</Note>;
  if (!applications.index) {
    return applications.status === 'error' ? <ReadError error={applications.error} onRetry={props.onRetry} /> : <ProgressBar label="正在读取模板分配" />;
  }
  const { index } = applications;
  const direct = applicationsOn(index, targets);
  const isProject = targets[0]?.kind === 'project';

  return (
    <>
      {applications.status === 'error' && <ReadError error={applications.error} onRetry={props.onRetry} />}
      {targets.length > 1 ? (
        <MultiSummary targets={targets.length} applications={direct} busy={props.busy} actions={actions} />
      ) : direct.length === 0 ? (
        null
      ) : (
        <div className="acards">
          {direct.map((app) => (
            <ApplicationCard key={app.applicationId} application={app} branches={props.branches} busy={props.busy} actions={actions} />
          ))}
        </div>
      )}
      {direct.length > 1 && targets.length === 1 && <Note>同一目标有多个分配时，后面的覆盖前面的同类属性。</Note>}
      {isProject && (index.invalid.length > 0 || index.other.length > 0) && <Orphans invalid={index.invalid} other={index.other} busy={props.busy} actions={actions} />}
    </>
  );
}

function ApplicationCard(props: {
  application: PresetApplication;
  branches: readonly LyricBranchSummary[];
  busy: boolean;
  actions: ApplicationActions;
}) {
  const { application: app, actions } = props;
  const blocked = actions.updateBlocked(app);
  const newVersion = !blocked && app.source.comparable && app.source.newVersionAvailable === true;
  const scope = scopeText(app);
  return (
    <div className={cls('acard', 'application-row', !app.enabled && 'disabled')} data-application-id={app.applicationId}>
      <div className="acard-top">
        <Icon name="style" className="acard-ic" />
        <div className="ainfo">
          <b className="application-name">{app.snapshot.name}</b>
          <div className="ameta">
            <span className="small">工程快照{scope ? ` · ${scope}` : ''}</span>
            {newVersion && <Tag tone="accent">库中有新版</Tag>}
          </div>
        </div>
        <div className="acard-controls">
          <Switch label={`启用 ${app.snapshot.name}`} hideLabel checked={app.enabled} disabled={props.busy} onChange={enabled => actions.setEnabled(app, enabled)} />
          <span className="tool-wrap" title={blocked ?? '用库中最新版更新这份工程快照，原模板保持不变'}>
            <Button variant="text" size="sm" icon="update" isPending={actions.updatingId === app.applicationId}
              isDisabled={props.busy || !!blocked || !!actions.updatingId} onPress={() => actions.update(app)}>更新</Button>
          </span>
          <IconButton icon="delete" size="sm" label="移除" tooltip="移除模板" isDisabled={props.busy} onPress={() => actions.remove([app], `“${app.snapshot.name}”`)} />
        </div>
      </div>
      {Object.keys(app.branchInputs).length > 0 && <span className="small application-inputs">读取：{inputMappingText(app.branchInputs, props.branches)}</span>}
      {blocked && <Note className="ablocked">{blocked}</Note>}
    </div>
  );
}

function MultiSummary(props: { targets: number; applications: readonly PresetApplication[]; busy: boolean; actions: ApplicationActions }) {
  const { applications } = props;
  if (applications.length === 0) return null;
  const counts = countByTemplate(applications);
  return (
    <div className="application-summary">
      <p>
        {props.targets} 个目标上有 {applications.length} 个直接分配：
        <span className="application-name">{counts.map(([name, n]) => (n > 1 ? `${name} ×${n}` : name)).join('、')}</span>
      </p>
      <Button variant="text" size="sm" icon="delete" isDisabled={props.busy} onPress={() => props.actions.remove(applications, `${applications.length} 个分配`)}>
        全部移除
      </Button>
    </div>
  );
}

function Orphans(props: { invalid: readonly PresetApplication[]; other: readonly PresetApplication[]; busy: boolean; actions: ApplicationActions }) {
  return (
    <div className="application-orphans">
      {props.invalid.length > 0 && (
        <>
          <div className="sub">
            目标已不存在的分配 · {props.invalid.length}
            <Button variant="text" size="sm" isDisabled={props.busy} onPress={() => props.actions.remove(props.invalid, `${props.invalid.length} 个失效分配`)}>
              全部移除
            </Button>
          </div>
          <ul className="orphan-list">
            {props.invalid.map((app) => (
              <li key={app.applicationId} data-application-id={app.applicationId}>
                {app.snapshot.name} <span className="faint">· {orphanTargetText(app)}</span>
              </li>
            ))}
          </ul>
          <Note>渲染时会跳过这些分配。恢复原目标（例如撤销删除）后会重新生效，不需要时可以移除。</Note>
        </>
      )}
      {props.other.length > 0 && (
        <>
          <div className="sub">无法识别目标的分配 · 只读</div>
          <ul className="orphan-list">
            {props.other.map((app) => (
              <li key={app.applicationId}>
                {app.snapshot.name} <span className="faint">· {orphanTargetText(app)}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
