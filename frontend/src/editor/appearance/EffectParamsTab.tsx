import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { EffectPackageSchema, PresetApplication, ProjectPresetRecipe, Revision } from '../../protocol';
import { describeTargets, reconcileTargets, targetKey, type AppearanceTarget } from '../model/appearance-targets';
import { stringifyObjectEntries } from '../model/json-text';
import type { OrchestrationModel } from '../model/orchestration';
import { applicationNames, applicationsOn } from '../model/preset-applications';
import type { EditorState } from '../session/editor-session';
import { useSkin } from '../theme/SkinProvider';
import { Button, IconButton } from '../ui/Button';
import { Switch } from '../ui/choices';
import { cls } from '../ui/cls';
import { Icon } from '../ui/Icon';
import { Tag } from '../ui/indicators';
import { Note, ReadError } from '../workspace/panel';
import { AppearanceParameterFields, useParameterRead } from './AppearanceParameterFields';
import { effectForkBlock, inheritedEffectApplications, recipeEffectiveSchema, recipeState, recipeUnavailable } from './appearance-parameters';
import { useAppearancePick } from './picture-actions';
import type { AppearanceStore } from './appearance-store';

const scopes = { project: '工程默认', branch: '本条歌词轨', node: '本编排对象', clip: '本片段', line: '本句', token: '本字词' };

function reveal(element: HTMLElement | null) {
  element?.focus({ preventScroll: true });
  element?.scrollIntoView?.({ block: 'start' });
}

export function EffectParamsTab({ store, state, model, onPickTemplate }: {
  store: AppearanceStore; state: EditorState; model: OrchestrationModel | undefined;
  onPickTemplate?: (() => void) | undefined;
}) {
  const pick = useAppearancePick(store);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [fork, setFork] = useState<{ templateId: string; revision: Revision }>();
  const [origin, setOrigin] = useState<AppearanceTarget>();
  const navigation = useRef<string | undefined>(undefined);
  const pane = useRef<HTMLDivElement>(null);
  const inheritedList = useRef<HTMLElement>(null);
  const { targets, applications, styles } = store.state;
  const activeKey = targets.length === 1 ? targetKey(targets[0]!) : '';
  useEffect(() => {
    setFork(undefined);
    if (navigation.current === activeKey) {
      reveal(pane.current);
    } else {
      // 用户另选了目标，结束从效果来源进入的往返。
      setOrigin(undefined);
    }
    navigation.current = undefined;
  }, [activeKey]);

  function navigate(next: AppearanceTarget) {
    navigation.current = targetKey(next);
    pick(next);
  }

  function targetName(item: AppearanceTarget) {
    if (item.kind === 'node' && !model?.byId.has(item.nodeId)) return `编排对象 · ${item.nodeId}`;
    const name = describeTargets([item], state.branches, state.linesByBranch, model);
    return item.kind === 'branch' ? `歌词轨 · ${name}` : name;
  }

  if (targets.length !== 1) return <Note className="appearance-pane-note">选中单个目标以调节效果配方或复制上层效果。</Note>;
  const target = targets[0]!;
  const scope = scopes[target.kind];
  const canReturn = origin && reconcileTargets([origin], state.branches?.map(b => b.id) ?? [state.branchId],
    state.linesByBranch, model)[0] === origin;
  if (applications?.status === 'error') {
    return <ReadError error={applications.error} onRetry={() => store.reloadApplications()} />;
  }
  if (!applications?.index) {
    return applications?.status === 'loading'
      ? <Note className="appearance-pane-note">正在读取模板分配…</Note>
      : <Note className="appearance-pane-note">当前连接无法读取模板分配。</Note>;
  }
  const directAll = applicationsOn(applications.index, targets);
  const direct = directAll.filter(app => app.snapshot.hasEffectRecipes);
  const copied = fork?.revision === applications.revision && applications.status === 'ready'
    ? direct.find(app => app.snapshot.templateId === fork.templateId) : undefined;
  const inherited = styles?.resolved ? inheritedEffectApplications(target, applications.index, styles.resolved.context) : [];
  const stale = applications.status !== 'ready' || !store.hasFreshStyles(styles);
  const sourceError = target.kind === 'project' ? null
    : styles?.status === 'error' ? <ReadError error={styles.error} onRetry={() => store.reloadStyles()} />
    : !styles?.resolved ? <Note className="appearance-pane-note">{styles?.status === 'loading'
      ? '正在读取上层来源…' : '当前连接无法读取上层来源。'}</Note> : null;

  return (
    <div className="appearance-parameters fx-sources" tabIndex={-1} ref={pane} role="region" aria-label="效果分配">
      {origin && (
        <div className="fx-return">
          {canReturn ? (
            <Button size="sm" variant="tonal" icon="arrow_back" onPress={() => {
              setOrigin(undefined);
              navigate(origin);
            }}>返回 {targetName(origin)}</Button>
          ) : <Note>原目标已不存在，不能返回。</Note>}
          <Note>正在查看来源层。修改可能影响这里的其他歌词。</Note>
        </div>
      )}
      {!direct.length && !inherited.length && !sourceError && (
        <Note className="appearance-pane-note">{applications.status === 'loading' ? '正在更新模板分配…'
          : onPickTemplate ? <>尚未分配效果配方。<Button size="sm" variant="text" onPress={onPickTemplate}>去外观选模板</Button></>
          : '没有分配效果配方。可在上方选择含效果的模板。'}</Note>
      )}
      {(direct.length > 0 || inherited.length > 0) && (
        <div className="fx-scope">
          <div className="fx-scope-head">
            <strong>{direct.length ? `${scope}的效果` : `上层分配 · ${inherited.length}`}</strong>
            {direct.length > 0 && inherited.length > 0 && (
              <Button size="sm" variant="text" trailingIcon="arrow_downward" onPress={() => reveal(inheritedList.current)}>
                查看上层来源（{inherited.length}）
              </Button>
            )}
          </div>
          {copied && (
            <div role="status" className="fx-copy-result" ref={reveal} tabIndex={-1}>
              <Icon name="check_circle" />
              <span>已复制到{scope}。{copied.enabled ? '两层可分别调整，同时启用时效果会叠加。' : '复制的模板保持停用。'}</span>
            </div>
          )}
          <Note>
            {!copied && direct.length > 0 && inherited.length > 0 && '本层开关不影响上层。'}
            {store.state.presetsPreview === false ? '当前预览不支持模板效果，无法确认当前帧是否可见。' : '当前帧是否可见请看预览。'}
          </Note>
        </div>
      )}
      {direct.map(app => (
        <ApplicationRecipes
          key={app.applicationId}
          app={app}
          store={store}
          revision={applications.revision}
          expanded={expanded}
          onExpand={(id, open) => setExpanded(old => ({ ...old, [id]: open }))}
          afterFork={fork?.templateId === app.snapshot.templateId}
        />
      ))}
      {sourceError}
      {!sourceError && inherited.length > 0 && (
        <section className="fx-inherited-list" aria-label="上层分配" tabIndex={-1} ref={inheritedList}>
          {direct.length > 0 && <strong>上层分配 · {inherited.length}</strong>}
          {stale ? <Note>正在更新上层来源，以下是上次读取的结果。</Note> : !copied && (
            <Note className="fx-inherited-intro">{direct.length ? `${scope}已有模板，不能再复制其他模板。`
              : directAll.length ? `${scope}已直接应用模板“${applicationNames(directAll)}”，不能再复制其他模板。`
              : `复制整份模板快照（含样式、微调和启停）到${scope}。上层不变，启用后效果会叠加。`}</Note>
          )}
          {inherited.map(({ app, source }) => (
            <InheritedRecipes key={app.applicationId} app={app} store={store} revision={applications.revision}
              target={target} stale={stale} occupied={directAll.length > 0}
              sourceName={targetName(source)}
              onSource={() => {
                if (!store.hasFreshStyles(styles) || store.state.applications !== applications) return;
                setOrigin(origin ?? target);
                navigate(source);
              }}
              onCopy={async () => {
                if (!store.hasFreshStyles(styles) || store.state.applications !== applications) return;
                if (!await store.forkApplication(app.applicationId, styles)) return;
                const latest = store.state;
                if (latest.targets === targets && latest.applications && latest.applications.revision !== applications.revision) {
                  setFork({ templateId: app.snapshot.templateId, revision: latest.applications.revision });
                }
              }} />
          ))}
        </section>
      )}
    </div>
  );
}

interface RecipeSource {
  app: PresetApplication;
  store: AppearanceStore;
  revision: Revision;
}

function useRecipes({ store, app, revision }: RecipeSource) {
  const cached = store.peekRecipes(app.applicationId, revision);
  const load = useCallback(() => store.applicationRecipes(app.applicationId, revision), [store, app.applicationId, revision]);
  const result = useParameterRead(load, cached);
  // 共享读取器允许保留上一份数据。启停和复制只能基于本次读取。
  const fresh = result.data?.applicationId === app.applicationId && result.data.projectRevision === revision;
  return { ...result, fresh };
}

function InheritedRecipes({ store, app, revision, sourceName, target, stale, occupied, onSource, onCopy }: RecipeSource & {
  sourceName: string; target: AppearanceTarget; stale: boolean; occupied: boolean;
  onSource: () => void; onCopy: () => Promise<void>;
}) {
  const { data, error, retry, fresh } = useRecipes({ store, app, revision });
  const reason = data && !occupied ? effectForkBlock(target, app, data.recipes) : undefined;
  const enabledCount = data?.recipes.filter(recipe => recipe.effectiveEnabled).length;
  const status = !app.enabled ? '模板已停用' : fresh && data ? `${enabledCount}/${data.recipes.length} 已启用` : '模板已启用';
  return (
    <section className="fx-inherited-card" aria-label={`${sourceName} · ${app.snapshot.name}`}>
      <div className="fx-inherited-head">
        <div className="fx-inherited-info">
          <b>{sourceName}</b>
          <span className="small">{app.snapshot.name}</span>
        </div>
        <Tag tone={app.enabled && enabledCount ? 'accent' : 'neutral'}>{status}</Tag>
      </div>
      {error !== undefined ? <ReadError error={error} onRetry={retry} />
        : !fresh || !data ? <Note>正在读取上层配方…</Note>
        : <ul className="fx-source-recipes">{data.recipes.map(recipe => (
          <li key={recipe.recipeId}>
            <span>{recipe.name}</span>
            <span className="fx-status" data-enabled={recipe.effectiveEnabled}>{recipeState(app, recipe)}</span>
          </li>
        ))}</ul>}
      {reason && <Note>{reason}</Note>}
      <div className="fx-inherited-actions">
        <Button size="sm" variant="tonal" icon="open_in_new" isDisabled={stale} onPress={onSource}>
          前往来源层调整
        </Button>
        {!occupied && <Button size="sm" variant="text" icon="content_copy"
          isDisabled={stale || !fresh || !!reason || !store.canWriteApplication('presetApplications.forkToTargets')}
          onPress={() => void onCopy()}>复制到{scopes[target.kind]}</Button>}
      </div>
    </section>
  );
}

function ApplicationRecipes({ app, store, revision, expanded, onExpand, afterFork }: RecipeSource & {
  expanded: Record<string, boolean>; onExpand: (id: string, open: boolean) => void; afterFork: boolean;
}) {
  const controls = useSkin().layout.inspector?.parameterControls;
  const rack = controls === 'rack';
  // 只在挂载时决定初始展开范围，切换皮肤时不要折叠正在编辑的配方。
  const [expandAll] = useState(rack);
  const { data, error, retry, fresh } = useRecipes({ store, app, revision });
  if (error !== undefined) return <ReadError error={error} onRetry={retry} />;
  if (!data) return <Note className="appearance-pane-note">正在读取效果配方…</Note>;
  const current = () => {
    const { applications, targets } = store.state;
    return fresh && targets.length === 1 && applications?.status === 'ready' && applications.revision === revision
      && !!applications.index && applicationsOn(applications.index, targets).includes(app);
  };
  const writable = current();
  const canPatch = writable && store.canWriteApplication('presetApplications.patchRecipeOverride');
  const canRestore = writable && store.canWriteApplication('presetApplications.restoreRecipeOverride');
  const hasAnyOverrides = data.recipes.some(r => r.hasOverrides);

  return (
    <section className="fx-app-section">
      <div className="fx-app-bar">
        <strong className="fx-app-name">{app.snapshot.name}</strong>
        {!app.enabled && <Tag>整个模板已停用</Tag>}
        <span className="spacer" />
        {hasAnyOverrides && (
          <Button
            size="sm"
            variant="text"
            icon="settings_backup_restore"
            isDisabled={!canRestore}
            onPress={() => { if (current()) void store.restoreRecipeOverride(app.applicationId); }}
          >
            恢复本层配方默认
          </Button>
        )}
      </div>
      {!writable && <Note>正在更新配方，暂时不能修改。</Note>}
      <div className="fx-cards" data-controls={controls}>
        {data.recipes.map((recipe, i) => {
          const key = JSON.stringify([app.applicationId, recipe.recipeId]);
          const open = expanded[key] ?? (expandAll || data.recipes.length === 1 || (afterFork && i === 0));
          const pkg = data.packages.find(p => p.packageId === recipe.packageId && p.packageRevision === recipe.revision);
          const enabled = recipe.effectiveEnabled;
          const unavailable = recipeUnavailable(app, recipe);
          return (
            <section
              key={key}
              aria-label={recipe.name}
              className={cls('fx-card', open && 'open', !enabled && 'off')}
              data-template-disabled={!app.enabled || undefined}
            >
              <div className="fx-card-head">
                <button
                  type="button"
                  className="recipe-heading"
                  aria-expanded={open}
                  onClick={() => onExpand(key, !open)}
                >
                  <Icon name="chevron_right" className="chev" />
                  {rack ? <span className="fx-card-number" aria-hidden>{String(i + 1).padStart(2, '0')}</span>
                    : <Icon name="wand_stars" className="fx-card-ic" />}
                  <span className="fx-card-title">{recipe.name}
                    <span className="fx-status" data-enabled={enabled}>{recipeState(app, recipe)}</span>
                  </span>
                  {recipe.hasOverrides && <i className="override-dot" aria-label="已微调" title="已相对模板默认微调" />}
                </button>
                <div className="fx-card-controls">
                  {rack && <span className="fx-bypass-label" aria-hidden>旁路</span>}
                  <Switch
                    label={`${rack ? '旁路' : '启用'} ${recipe.name}`}
                    hideLabel
                    checked={rack ? unavailable || !(recipe.overrideEnabled ?? recipe.snapshotEnabled) : enabled}
                    disabled={!canPatch || !app.enabled || unavailable}
                    onChange={next => { if (current()) void store.patchRecipeOverride(app.applicationId, recipe.recipeId, { enabled: rack ? !next : next }); }}
                  />
                  <IconButton
                    size="sm"
                    icon="settings_backup_restore"
                    label="恢复模板默认"
                    tooltip={`恢复“${recipe.name}”的默认参数和启停状态`}
                    isDisabled={!recipe.hasOverrides || !canRestore}
                    onPress={() => { if (current()) void store.restoreRecipeOverride(app.applicationId, recipe.recipeId); }}
                  />
                </div>
              </div>
              {open && (
                <div className="fx-card-body">
                  {pkg ? (
                    <RecipeFields
                      current={current}
                      store={store}
                      applicationId={app.applicationId}
                      recipe={recipe}
                      pkg={pkg}
                      canPatch={canPatch && app.enabled}
                      canRestore={canRestore && app.enabled}
                    />
                  ) : (
                    <Note error>缺少配方引用的效果包。</Note>
                  )}
                </div>
              )}
            </section>
          );
        })}
      </div>
    </section>
  );
}

function RecipeFields({ current, store, applicationId, recipe, pkg, canPatch, canRestore }: {
  current: () => boolean;
  store: AppearanceStore; applicationId: string; recipe: ProjectPresetRecipe; pkg: EffectPackageSchema;
  canPatch: boolean; canRestore: boolean;
}) {
  const schema = useMemo(() => recipeEffectiveSchema(pkg, recipe.snapshotParametersJson), [pkg, recipe.snapshotParametersJson]);
  return (
    <AppearanceParameterFields
      key={recipe.overrideParametersJson}
      pkg={schema}
      exportId={recipe.exportId}
      parametersJson={recipe.overrideParametersJson}
      disabled={!canPatch || !canRestore}
      onCommit={(_, { id, raw }) => {
        if (!current()) return Promise.resolve(false);
        if (raw === undefined) return store.restoreRecipeOverride(applicationId, recipe.recipeId, id);
        return store.patchRecipeOverride(applicationId, recipe.recipeId, { parametersJson: stringifyObjectEntries([[id, raw]]) });
      }}
    />
  );
}
