import type { LyricBranchSummary, PresetApplication } from '../../protocol';
import type { AppearanceTarget } from '../model/appearance-targets';
import { inputMappingText } from '../model/branch-inputs';
import { applicationsOn, countByTemplate, orphanTargetText, scopeText } from '../model/preset-applications';
import { Button, IconButton } from '../ui/Button';
import { cls } from '../ui/cls';
import { Switch } from '../ui/choices';
import { Icon } from '../ui/Icon';
import { ProgressBar, Tag } from '../ui/indicators';
import { Note, ReadError } from '../workspace/panel';
import type { AppearanceState } from './appearance-store';

export interface ApplicationActions {
  setEnabled: (application: PresetApplication, enabled: boolean) => void;
  remove: (applications: readonly PresetApplication[], text: string) => void;
  update: (application: PresetApplication) => void;
  /** 能用库里的当前版本更新时返回 undefined，否则返回原因。 */
  updateBlocked: (application: PresetApplication) => string | undefined;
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
  const newVersion = app.source.comparable && app.source.newVersionAvailable === true;
  const scope = scopeText(app);
  return (
    <div className={cls('acard', 'application-row', !app.enabled && 'disabled')} data-application-id={app.applicationId}>
      <div className="acard-top">
        <Icon name="style" className="acard-ic" />
        <div className="ainfo">
          <b className="application-name">{app.snapshot.name}</b>
          {(scope || newVersion) && (
            <div className="ameta">
              {scope && <span className="small">{scope}</span>}
              {newVersion && <Tag tone="accent">可更新</Tag>}
            </div>
          )}
        </div>
        <div className="acard-controls">
          <Switch label={`启用 ${app.snapshot.name}`} hideLabel checked={app.enabled} disabled={props.busy} onChange={enabled => actions.setEnabled(app, enabled)} />
          <span className="tool-wrap" title={blocked ?? '改用库里这个模板的当前版本'}>
            <IconButton icon="update" size="sm" label="更新" tooltip={blocked ? false : '更新模板'} isDisabled={props.busy || !!blocked} onPress={() => actions.update(app)} />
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
        {props.targets} 个目标上有 {applications.length} 个直接分配：{counts.map(([name, n]) => (n > 1 ? `${name} ×${n}` : name)).join('、')}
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
