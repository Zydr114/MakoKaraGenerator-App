import { useCallback, useEffect, useMemo, useState } from 'react';
import type { EffectPackageSchema, PresetApplication, ProjectPresetRecipe, Revision } from '../../protocol';
import { describeTargets, TARGET_KIND_TEXT, targetKey } from '../model/appearance-targets';
import { stringifyObjectEntries } from '../model/json-text';
import type { OrchestrationModel } from '../model/orchestration';
import { applicationNames, applicationsOn } from '../model/preset-applications';
import type { EditorState } from '../session/editor-session';
import { Button, IconButton } from '../ui/Button';
import { Switch } from '../ui/choices';
import { cls } from '../ui/cls';
import { Icon } from '../ui/Icon';
import { Tag } from '../ui/indicators';
import { Note, ReadError } from '../workspace/panel';
import { AppearanceParameterFields, useParameterRead } from './AppearanceParameterFields';
import { inheritedEffectApplications, recipeEffectiveSchema } from './appearance-parameters';
import type { AppearanceStore } from './appearance-store';

export function EffectParamsTab({ store, state, model }: {
  store: AppearanceStore; state: EditorState; model: OrchestrationModel | undefined;
}) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [forkedTemplate, setForkedTemplate] = useState<string>();
  const { targets, applications, styles } = store.state;
  const activeKey = targets.length === 1 ? targetKey(targets[0]!) : '';
  useEffect(() => { setForkedTemplate(undefined); }, [activeKey]);

  if (targets.length !== 1) return <Note className="appearance-pane-note">选中单个目标以调节效果配方或复制上层效果。</Note>;
  const target = targets[0]!;
  if (applications?.status === 'error' && !applications.index) {
    return <ReadError error={applications.error} onRetry={() => store.reloadApplications()} />;
  }
  if (!applications?.index) {
    return applications?.status === 'loading'
      ? <Note className="appearance-pane-note">正在读取模板分配…</Note>
      : <Note className="appearance-pane-note">当前连接无法读取模板分配。</Note>;
  }
  const directAll = applicationsOn(applications.index, targets);
  const directWithRecipes = directAll.filter(app => app.snapshot.hasEffectRecipes);
  if (directWithRecipes.length) {
    return (
      <div className="appearance-parameters">
        {directWithRecipes.map(app => (
          <ApplicationRecipes
            key={app.applicationId}
            app={app}
            showHeader={directWithRecipes.length > 1}
            store={store}
            revision={applications.revision}
            expanded={expanded}
            onExpand={(id, open) => setExpanded(old => ({ ...old, [id]: open }))}
            afterFork={forkedTemplate === app.snapshot.templateId}
          />
        ))}
      </div>
    );
  }

  if (styles?.status === 'error') return <ReadError error={styles.error} onRetry={() => store.reloadStyles()} />;
  if (!styles?.resolved) {
    return styles?.status === 'loading'
      ? <Note className="appearance-pane-note">正在读取继承来源…</Note>
      : <Note className="appearance-pane-note">当前连接无法读取继承来源。</Note>;
  }
  const inherited = inheritedEffectApplications(target, applications.index, styles.resolved.context);
  if (!inherited.length) return <Note className="appearance-pane-note">当前目标没有生效的效果配方，可在上方选择含效果的模板。</Note>;
  return (
    <div className="appearance-parameters fx-inherited-list">
      <Note className="fx-inherited-intro">{directAll.length
        ? `当前目标已直接应用模板“${applicationNames(directAll)}”。每个目标只能分配一个模板，复制继承效果会覆盖现有模板。请先移除当前模板，或前往来源层调整。`
        : '以下效果继承自上层。复制后，已启用的上层效果仍会同时生效。如需替代，请前往来源层停用或调整。'}</Note>
      {inherited.map(({ app, source }) => (
        <section className="fx-inherited-card" key={app.applicationId}>
          <div className="fx-inherited-head">
            <Icon name="wand_stars" className="fx-card-ic" />
            <div className="fx-inherited-info">
              <b>{app.snapshot.name}</b>
              <span className="small">
                {source.kind !== 'project' && `${TARGET_KIND_TEXT[source.kind]} · `}
                {describeTargets([source], state.branches, state.linesByBranch, model)}
              </span>
            </div>
            <Tag tone={app.enabled ? 'accent' : 'neutral'}>{app.enabled ? '已启用' : '已停用'}</Tag>
          </div>
          <div className="fx-inherited-actions">
            <Button size="sm" variant="tonal" icon="content_copy" isDisabled={!store.canWriteApplication('presetApplications.forkToTargets')}
              onPress={async () => {
                setForkedTemplate(app.snapshot.templateId);
                if (!await store.forkApplication(app.applicationId, styles)) setForkedTemplate(undefined);
              }}>
              复制并叠加到本目标
            </Button>
            <Button size="sm" variant="text" icon="open_in_new" onPress={() => store.setTargets([source])}>
              前往来源层调整
            </Button>
          </div>
        </section>
      ))}
    </div>
  );
}

function ApplicationRecipes({ app, showHeader, store, revision, expanded, onExpand, afterFork }: {
  app: PresetApplication; showHeader: boolean; store: AppearanceStore; revision: Revision; expanded: Record<string, boolean>;
  onExpand: (id: string, open: boolean) => void; afterFork: boolean;
}) {
  const cached = store.peekRecipes(app.applicationId, revision);
  const load = useCallback(() => store.applicationRecipes(app.applicationId, revision), [store, app.applicationId, revision]);
  const { data, error, retry } = useParameterRead(load, cached);
  if (error !== undefined) return <ReadError error={error} onRetry={retry} />;
  if (!data) return <Note className="appearance-pane-note">正在读取效果配方…</Note>;
  const canPatch = store.canWriteApplication('presetApplications.patchRecipeOverride');
  const canRestore = store.canWriteApplication('presetApplications.restoreRecipeOverride');
  const hasAnyOverrides = data.recipes.some(r => r.hasOverrides);

  return (
    <section className="fx-app-section">
      {(showHeader || !app.enabled || hasAnyOverrides) && (
        <div className="fx-app-bar">
          {showHeader && <strong className="fx-app-name">{app.snapshot.name}</strong>}
          {!app.enabled && <Tag>整个模板已停用</Tag>}
          <span className="spacer" />
          {hasAnyOverrides && (
            <Button
              size="sm"
              variant="text"
              icon="settings_backup_restore"
              isDisabled={!canRestore}
              onPress={() => void store.restoreRecipeOverride(app.applicationId)}
            >
              全部恢复模板默认
            </Button>
          )}
        </div>
      )}
      <div className="fx-cards">
        {data.recipes.map((recipe, i) => {
          const key = JSON.stringify([app.applicationId, recipe.recipeId]);
          const open = expanded[key] ?? (data.recipes.length === 1 || (afterFork && i === 0));
          const pkg = data.packages.find(p => p.packageId === recipe.packageId && p.packageRevision === recipe.revision);
          const enabled = recipe.effectiveEnabled;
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
                  <Icon name="wand_stars" className="fx-card-ic" />
                  <span className="fx-card-title">{recipe.name}</span>
                  {recipe.hasOverrides && <i className="override-dot" aria-label="已微调" title="已相对模板默认微调" />}
                </button>
                <div className="fx-card-controls">
                  <Switch
                    label={`启用 ${recipe.name}`}
                    hideLabel
                    checked={enabled}
                    disabled={!canPatch || !app.enabled}
                    onChange={next => void store.patchRecipeOverride(app.applicationId, recipe.recipeId, { enabled: next })}
                  />
                  <IconButton
                    size="sm"
                    icon="settings_backup_restore"
                    label="恢复模板默认"
                    tooltip="恢复模板默认"
                    isDisabled={!recipe.hasOverrides || !canRestore}
                    onPress={() => void store.restoreRecipeOverride(app.applicationId, recipe.recipeId)}
                  />
                </div>
              </div>
              {open && (
                <div className="fx-card-body">
                  {pkg ? (
                    <RecipeFields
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

function RecipeFields({ store, applicationId, recipe, pkg, canPatch, canRestore }: {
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
        if (raw === undefined) return store.restoreRecipeOverride(applicationId, recipe.recipeId, id);
        return store.patchRecipeOverride(applicationId, recipe.recipeId, { parametersJson: stringifyObjectEntries([[id, raw]]) });
      }}
    />
  );
}
