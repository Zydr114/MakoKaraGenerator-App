import { useCallback, useMemo, useState } from 'react';
import type { EffectPackageSchema, PresetApplication, ProjectPresetRecipe, Revision } from '../../protocol';
import { describeTargets, TARGET_KIND_TEXT } from '../model/appearance-targets';
import { stringifyObjectEntries } from '../model/json-text';
import type { OrchestrationModel } from '../model/orchestration';
import { applicationsOn } from '../model/preset-applications';
import type { EditorState } from '../session/editor-session';
import { Button } from '../ui/Button';
import { Switch } from '../ui/choices';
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
  if (targets.length !== 1) return <Note>选中单个目标以调节效果配方或独立覆盖继承的模板。</Note>;
  const target = targets[0]!;
  if (applications?.status === 'loading') return <Note>正在读取模板分配…</Note>;
  if (applications?.status === 'error') return <ReadError error={applications.error} onRetry={() => store.reloadApplications()} />;
  if (!applications?.index) return <Note>当前连接无法读取模板分配。</Note>;
  const direct = applicationsOn(applications.index, targets).filter(app => app.snapshot.hasEffectRecipes);
  if (direct.length) return <div className="appearance-parameters">
    {direct.map(app => <ApplicationRecipes key={app.applicationId} app={app} store={store} revision={applications.revision}
      expanded={expanded} onExpand={(id, open) => setExpanded(old => ({ ...old, [id]: open }))}
      afterFork={forkedTemplate === app.snapshot.templateId} />)}
  </div>;

  if (styles?.status === 'loading') return <Note>正在读取继承来源…</Note>;
  if (styles?.status === 'error') return <ReadError error={styles.error} onRetry={() => store.reloadStyles()} />;
  if (!styles?.resolved) return <Note>当前连接无法读取继承来源。</Note>;
  const inherited = inheritedEffectApplications(target, applications.index, styles.resolved.context);
  if (!inherited.length) return <Note>当前目标没有生效的效果配方，可在上方选择含效果的模板。</Note>;
  return <div className="appearance-parameters">{inherited.map(({ app, source }) =>
    <section className="basic-group basic-fields" key={app.applicationId}>
      <strong>{app.snapshot.name} · {app.enabled ? '已启用' : '已停用'}</strong>
      <small>{source.kind !== 'project' && TARGET_KIND_TEXT[source.kind] + ' · '}{describeTargets([source], state.branches, state.linesByBranch, model)}</small>
      <div className="btnrow">
        <Button size="sm" variant="text" onPress={() => store.setTargets([source])}>前往来源层调整</Button>
        <Button size="sm" variant="tonal" isDisabled={!store.canWriteApplication('presetApplications.forkToTargets')}
          onPress={async () => {
            setForkedTemplate(app.snapshot.templateId);
            if (!await store.forkApplication(app.applicationId)) setForkedTemplate(undefined);
          }}>为本目标独立覆盖此模板</Button>
      </div>
    </section>)}</div>;
}

function ApplicationRecipes({ app, store, revision, expanded, onExpand, afterFork }: {
  app: PresetApplication; store: AppearanceStore; revision: Revision; expanded: Record<string, boolean>;
  onExpand: (id: string, open: boolean) => void; afterFork: boolean;
}) {
  const load = useCallback(() => store.applicationRecipes(app.applicationId, revision), [store, app.applicationId, revision]);
  const { data, error, retry } = useParameterRead(load);
  if (error !== undefined) return <ReadError error={error} onRetry={retry} />;
  if (!data) return <Note>正在读取效果配方…</Note>;
  const canPatch = store.canWriteApplication('presetApplications.patchRecipeOverride');
  const canRestore = store.canWriteApplication('presetApplications.restoreRecipeOverride');
  return <section>
    <div className="basic-toolbar"><strong>{app.snapshot.name}</strong>
      {!app.enabled && <small>整个模板已停用</small>}
      {data.recipes.some(r => r.hasOverrides) && <Button size="sm" variant="text" isDisabled={!canRestore}
        onPress={() => void store.restoreRecipeOverride(app.applicationId)}>全部恢复模板默认</Button>}
    </div>
    {data.recipes.map((recipe, i) => {
      const key = JSON.stringify([app.applicationId, recipe.recipeId]);
      const open = expanded[key] ?? (data.recipes.length === 1 || (afterFork && i === 0));
      const pkg = data.packages.find(p => p.packageId === recipe.packageId && p.packageRevision === recipe.revision);
      return <section key={key} aria-label={recipe.name} className="basic-group basic-fields" data-template-disabled={!app.enabled || undefined}>
        <div className="basic-toolbar">
          <button type="button" className="recipe-heading" aria-expanded={open} onClick={() => onExpand(key, !open)}>
            {open ? '▾' : '▸'} {recipe.name}
          </button>
          <Switch label="启用" checked={recipe.overrideEnabled ?? recipe.snapshotEnabled}
            disabled={!canPatch || !app.enabled} onChange={enabled => void store.patchRecipeOverride(app.applicationId, recipe.recipeId, { enabled })} />
          {recipe.hasOverrides && <small>已微调</small>}
          <Button size="sm" variant="text" isDisabled={!recipe.hasOverrides || !canRestore}
            onPress={() => void store.restoreRecipeOverride(app.applicationId, recipe.recipeId)}>恢复模板默认</Button>
        </div>
        {open && (pkg ? <RecipeFields store={store} applicationId={app.applicationId}
          recipe={recipe} pkg={pkg} canPatch={canPatch && app.enabled} canRestore={canRestore && app.enabled} /> : <Note error>缺少配方引用的效果包。</Note>)}
      </section>;
    })}
  </section>;
}

function RecipeFields({ store, applicationId, recipe, pkg, canPatch, canRestore }: {
  store: AppearanceStore; applicationId: string; recipe: ProjectPresetRecipe; pkg: EffectPackageSchema;
  canPatch: boolean; canRestore: boolean;
}) {
  const schema = useMemo(() => recipeEffectiveSchema(pkg, recipe.snapshotParametersJson), [pkg, recipe.snapshotParametersJson]);
  return <AppearanceParameterFields key={recipe.overrideParametersJson} pkg={schema} exportId={recipe.exportId}
    parametersJson={recipe.overrideParametersJson} disabled={!canPatch || !canRestore} onCommit={(_, { id, raw }) => {
      if (raw === undefined) return store.restoreRecipeOverride(applicationId, recipe.recipeId, id);
      return store.patchRecipeOverride(applicationId, recipe.recipeId, { parametersJson: stringifyObjectEntries([[id, raw]]) });
    }} />;
}
