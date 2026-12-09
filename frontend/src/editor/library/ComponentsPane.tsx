// 样式库的“效果组件”页签（W8 设计 §2.2、§2.3）：左栏是本标签页的草稿和组件库，右侧是选中组件的摘要与试样（草稿见 DraftDetail）；
// 导入 .mkfx、编辑（新建草稿）、改名、复制、删除。试样用内置“经典整行”做底临时拼一个完整模板，走 W7 的工坊试样，不写库。

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { AUTHOR_DRAFT_LIMIT, type EffectPackageExport, type EffectPackageInspectResponse, type FullTemplateDefinition, type ScriptConfigurationFields } from '../../protocol';
import { OVERLAY_LABEL, READ_SCOPE_LABEL, RECIPE_TARGET_LABEL } from '../model/effect-recipes';
import { EXPORT_KIND_TEXT, referenceKey, shortRevision } from '../model/full-template';
import { checkComponentName, componentKindText, componentSample, filterByName, importableExports, importedName, parameterSummary } from '../model/script-components';
import { errorText } from '../session/editor-session';
import { Button, IconButton } from '../ui/Button';
import { Checkbox } from '../ui/choices';
import { List } from '../ui/collections';
import { confirmAction } from '../ui/dialogs';
import { toast } from '../ui/feedback';
import { TextField } from '../ui/fields';
import { FormDialog } from '../ui/FormDialog';
import { Icon } from '../ui/Icon';
import { ProgressBar, Tag } from '../ui/indicators';
import { Menu, MenuItem, MenuSeparator, MenuTrigger } from '../ui/Menu';
import { Group, Note, ReadError } from '../workspace/panel';
import { DRAFT_LIMIT_TEXT, draftSaveState, type AuthorDraftStore, type DraftSaveState, type DraftsState } from './author-draft-store';
import { selectedComponent, type ComponentLibraryStore, type ComponentState } from './component-library-store';
import { PackageDiagnostics, PackageInspectionProblem, PackageInspectionProgress, PackageInspectionTitle, usePackageInspection } from './package-import';
import type { TemplateLibraryStore } from './template-library-store';
import { SampleArea } from './TemplateThumb';
import type { TemplateWorkshop } from './template-workshop';

export const SAVE_STATE_TEXT: Record<DraftSaveState, string> = { saved: '已保存', unsaved: '未保存到组件库', orphan: '没有对应的组件', checking: '正在核对…' };

const kindIcon = (kind: string) => (kind === 'Material' ? 'texture' : 'wand_stars');

const OWNERSHIP_TEXT: Record<string, string> = { active: '别的客户端在用', dormant: '原客户端已不活动', orphaned: '原客户端已不存在' };

/** 左栏：本客户端的草稿、可恢复的草稿和组件库，一行一个（图标、名称、种类）。 */
export function ComponentList(props: { store: ComponentLibraryStore; state: ComponentState; drafts?: AuthorDraftStore; draftsState: DraftsState; query: string }) {
  const { store, state, draftsState } = props;
  const configurations = state.configurations;
  const shown = useMemo(() => filterByName(configurations ?? [], props.query), [configurations, props.query]);
  const draftItems = useMemo(() => draftsState.drafts.filter((d) => filterByName([d.configuration], props.query).length > 0), [draftsState.drafts, props.query]);
  const selectedDraft = state.selection?.kind === 'draft' ? state.selection.draftId : undefined;
  const selected = selectedComponent(state);
  if (state.status === 'failed') return <ReadError error="读取组件库失败。" onRetry={() => void store.load()} />;
  if (!configurations) return <ProgressBar label="正在读取组件库" className="pane-progress" />;
  return (
    <div className="llist">
      {(draftsState.drafts.length > 0 || draftsState.lost) && (
        <section className="template-list draft-list" aria-label="草稿">
          <h3 className="grouphead">
            草稿
            <span>
              本机 · {draftsState.drafts.length}/{AUTHOR_DRAFT_LIMIT}
            </span>
          </h3>
          {draftsState.lost && (
            <Note error className="list-note">
              {draftsState.lost}
            </Note>
          )}
          {draftItems.length > 0 && (
            <List
              label="草稿"
              items={draftItems.map((d) => ({ id: d.draftId, draft: d }))}
              textValue={(item) => item.draft.configuration.name}
              selectedKeys={selectedDraft ? [selectedDraft] : []}
              onSelectionChange={(keys) => {
                const [key] = keys;
                if (key !== undefined) store.selectDraft(String(key));
              }}
              className="tlist"
              rowClassName={() => 'crow'}
            >
              {({ draft: d }) => {
                const saveState = draftSaveState(draftsState, d);
                return (
                  <span className="crow-body" data-draft-id={d.draftId} data-save-state={saveState}>
                    <span className="cic">
                      <Icon name={kindIcon(d.configuration.kind)} />
                    </span>
                    <span className="crow-text">
                      <b>{d.configuration.name}</b>
                      <span className="small faint">
                        {componentKindText(d.configuration.kind)}，{SAVE_STATE_TEXT[saveState]}
                      </span>
                    </span>
                    {saveState !== 'saved' && saveState !== 'checking' && <i className="udot draft-dot" title="有没保存到组件库的改动" />}
                  </span>
                );
              }}
            </List>
          )}
        </section>
      )}
      {draftsState.recoverable.length > 0 && props.drafts && (
        <section className="template-list draft-recovery" aria-label="可恢复的草稿">
          <h3 className="grouphead">
            可恢复的草稿
            <span>{draftsState.recoverable.length}</span>
          </h3>
          <ul className="tlist recovery-list">
            {draftsState.recoverable.map((d) => (
              <li key={d.draftId} className="crow recovery-row" data-draft-id={d.draftId} data-ownership={d.ownershipState}>
                <span className="crow-body">
                  <span className="cic">
                    <Icon name="history" />
                  </span>
                  <span className="crow-text">
                    <b>{d.name}</b>
                    <span className="small faint">{OWNERSHIP_TEXT[d.ownershipState] ?? d.ownershipState}</span>
                  </span>
                  <Button variant="text" size="sm" className="recovery-claim" isPending={draftsState.claiming === d.draftId}
                    isDisabled={!d.canClaim || draftsState.busy || !!draftsState.claiming}
                    onPress={() => void props.drafts!.claim(d.draftId).then((ok) => ok && toast(`已恢复草稿“${d.name}”`))}>
                    {d.canClaim ? '恢复' : '不能恢复'}
                  </Button>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
      <section className="template-list component-list" aria-label="我的效果组件">
        <h3 className="grouphead">
          我的效果组件
          <span>{configurations.length}</span>
        </h3>
        {shown.length > 0 && (
          <List
            label="我的效果组件"
            items={shown.map((c) => ({ id: c.configurationId, summary: c }))}
            textValue={(item) => item.summary.name}
            selectedKeys={selected && !selectedDraft ? [selected] : []}
            onSelectionChange={(keys) => {
              const [key] = keys;
              if (key !== undefined) void store.select(String(key));
            }}
            className="tlist"
            rowClassName={() => 'crow'}
          >
            {({ summary: c }) => (
              <span className="crow-body" data-configuration-id={c.configurationId} title={`${c.packageId} · ${c.exportId}`}>
                <span className="cic">
                  <Icon name={kindIcon(c.kind)} />
                </span>
                <span className="crow-text">
                  <b>{c.name}</b>
                  <span className="small faint">
                    {componentKindText(c.kind)}，{c.packageId}
                  </span>
                </span>
              </span>
            )}
          </List>
        )}
        {configurations.length === 0 ? (
          <Note className="list-note component-empty">还没有效果组件，可点击下方的“导入效果包…”添加。</Note>
        ) : (
          shown.length === 0 && <Note className="list-note">没有符合条件的组件。</Note>
        )}
      </section>
    </div>
  );
}

export type NameDialog = { action: 'copy' | 'rename' | 'saveAs'; id: string; initial: string };

const NAME_DIALOG_TEXT: Record<NameDialog['action'], { headline: string; submit: string }> = {
  copy: { headline: '复制效果组件', submit: '复制' },
  rename: { headline: '效果组件改名', submit: '改名' },
  saveAs: { headline: '另存为新组件', submit: '保存' },
};

export type DetailProps = { store: ComponentLibraryStore; state: ComponentState; drafts: AuthorDraftStore; draftsState: DraftsState; templates: TemplateLibraryStore; workshop: TemplateWorkshop | null };

/** 右栏：选中组件的标题与操作、配置摘要；试样画在中栏。 */
export function ComponentDetail(props: DetailProps) {
  const { store, state, drafts, draftsState, workshop } = props;
  const [nameDialog, setNameDialog] = useState<NameDialog | null>(null);
  const starter = useStarter(props.templates);
  const selection = selectedComponent(state);
  const detail = state.detail?.configuration.configurationId === selection ? state.detail : undefined;
  const sample = useMemo(() => (detail && starter.definition ? componentSample(starter.definition, detail) : undefined), [detail, starter.definition]);
  const materialSlot = sample && 'definition' in sample ? sample.materialSlot : undefined;
  useEffect(() => workshop?.setMaterialSlot(materialSlot), [workshop, materialSlot]);

  if (selection === undefined) return <Note className="insp-empty">从左侧选择一个效果组件查看，或导入效果包。</Note>;
  if (state.detailLoading || (!detail && store.summary(selection))) return <ProgressBar label="正在读取效果组件" className="pane-progress" />;
  if (!detail) return <Note className="insp-empty">这个组件已不在库中。</Note>;

  const { configuration, package: pkg } = detail;
  const existing = drafts.draftFor(configuration.configurationId);
  const full = !existing && draftsState.drafts.length >= AUTHOR_DRAFT_LIMIT;
  const remove = async () => {
    const ok = await confirmAction({ headline: `删除“${configuration.name}”？`, description: '只会从效果组件库中删除，不影响已用在模板中的组件。', confirmText: '删除', danger: true });
    if (ok && (await store.remove(configuration.configurationId))) toast(`已删除“${configuration.name}”`);
  };
  const menu = (id: unknown) => {
    if (id === 'rename') setNameDialog({ action: 'rename', id: configuration.configurationId, initial: configuration.name });
    else if (id === 'copy') setNameDialog({ action: 'copy', id: configuration.configurationId, initial: `${configuration.name} 副本` });
    else if (id === 'delete') void remove();
  };

  return (
    <div className="lib-detail component-detail" data-configuration-id={configuration.configurationId}>
      <header className="phead">
        <div className="phead-row">
          <h2 className="template-name">{configuration.name}</h2>
          <Tag>效果组件</Tag>
          <span className="spacer" />
          <MenuTrigger>
            <IconButton icon="more_vert" size="sm" label="组件操作" />
            <Menu placement="bottom end" onAction={menu}>
              <MenuItem id="rename" icon="edit" disabled={state.busy}>
                改名…
              </MenuItem>
              <MenuItem id="copy" icon="content_copy" disabled={state.busy}>
                复制…
              </MenuItem>
              <MenuSeparator />
              <MenuItem id="delete" icon="delete" danger disabled={state.busy}>
                删除…
              </MenuItem>
            </Menu>
          </MenuTrigger>
        </div>
        <div className="phead-row template-actions">
          <span className="meta">
            {componentKindText(configuration.kind)}，{pkg?.name ?? configuration.packageId}
          </span>
          <span className="spacer" />
          <Button
            variant="filled"
            size="sm"
            icon="edit"
            isDisabled={state.busy || draftsState.busy || full || draftsState.status !== 'ready'}
            onPress={() => void drafts.edit(configuration.configurationId)}
          >
            {existing ? '打开草稿' : '编辑'}
          </Button>
        </div>
      </header>
      {full && <Note className="phead-note">{DRAFT_LIMIT_TEXT}</Note>}
      {workshop &&
        (starter.error ? (
          <Note error className="phead-note">
            无法读取试样所用的内置模板：{starter.error}
          </Note>
        ) : (
          <SampleArea
            workshop={workshop}
            source={sample && 'definition' in sample ? { kind: 'draft', definition: sample.definition } : undefined}
            scope={`component|${configuration.configurationId}|${detail.revision}`}
            blocked={sample && 'problem' in sample ? sample.problem : undefined}
            sourceNote="用内置“经典整行”做底，"
          />
        ))}
      <div className="pbody">
        <p className="pintro">编辑时会在此标签页新建草稿。用到模板中后，可在外观页预览成片。</p>
        <Group title="配置">
          <ConfigurationFacts configuration={configuration} pkg={pkg} />
        </Group>
      </div>
      <ComponentNameDialog
        dialog={nameDialog}
        busy={state.busy}
        onClose={() => setNameDialog(null)}
        onSubmit={async (dialog, name) => {
          const ok = dialog.action === 'copy' ? await store.copy(dialog.id, name) : await store.rename(dialog.id, name);
          if (!ok) return;
          setNameDialog(null);
          toast(dialog.action === 'copy' ? `已复制为“${name.trim()}”` : `已改名为“${name.trim()}”`);
        }}
      />
    </div>
  );
}

/** 组件或草稿配置的摘要；没有包信息时只写包 ID 和导出 ID。 */
export function ConfigurationFacts(props: { configuration: ScriptConfigurationFields; pkg: EffectPackageInspectResponse | undefined }) {
  const { configuration, pkg } = props;
  const exp = pkg?.exports.find((e) => e.id === configuration.exportId);
  const material = configuration.kind === 'Material';
  const parameters = pkg ? parameterSummary(pkg, configuration) : [];
  return (
    <dl className="facts component-facts">
      <Fact label="包">
        {pkg && `${pkg.name} ${pkg.version}`}
        <span className="faint">
          {pkg ? ' · ' : ''}
          {configuration.packageId} · 修订 {shortRevision(configuration.packageRevision)}
        </span>
      </Fact>
      <Fact label="导出">
        {exp ? `${exp.name}（${EXPORT_KIND_TEXT[exp.kind]}）` : configuration.exportId}
        {pkg && !exp && <span className="err"> 效果包中找不到此项</span>}
      </Fact>
      {!material && <Fact label="作用于">{RECIPE_TARGET_LABEL[configuration.relativeTarget]}</Fact>}
      <Fact label="读取范围">
        {READ_SCOPE_LABEL[configuration.readScope]}
        {configuration.branchInput ? `：${configuration.branchInput}` : ''}
      </Fact>
      {!material && <Fact label="叠放层">{OVERLAY_LABEL[configuration.overlayLayer]}</Fact>}
      {!material && <Fact label="种子">{configuration.fixedSeed ?? '不固定'}</Fact>}
      <Fact label="参数">
        {!pkg ? (
          <code>{configuration.parametersJson}</code>
        ) : parameters.length === 0 ? (
          '全部默认'
        ) : (
          <ul className="component-params">
            {parameters.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        )}
      </Fact>
    </dl>
  );
}

function Fact(props: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt>{props.label}</dt>
      <dd>{props.children}</dd>
    </div>
  );
}

/** 试样的底：内置“经典整行”的完整定义。 */
export function useStarter(templates: TemplateLibraryStore): { definition?: FullTemplateDefinition; error?: string } {
  const [starter, setStarter] = useState<{ definition?: FullTemplateDefinition; error?: string }>({});
  useEffect(() => {
    let live = true;
    templates.starterDefinition().then(
      (definition) => live && setStarter({ definition }),
      (error: unknown) => live && setStarter({ error: errorText(error) }),
    );
    return () => {
      live = false;
    };
  }, [templates]);
  return starter;
}

export function ComponentNameDialog(props: { dialog: NameDialog | null; busy: boolean; onClose: () => void; onSubmit: (dialog: NameDialog, name: string) => void }) {
  const { dialog } = props;
  const [name, setName] = useState('');
  useEffect(() => setName(dialog?.initial ?? ''), [dialog]);
  const error = dialog ? checkComponentName(name) : undefined;
  const submit = () => dialog && !error && props.onSubmit(dialog, name);
  return (
    <FormDialog
      open={!!dialog}
      headline={NAME_DIALOG_TEXT[dialog?.action ?? 'rename'].headline}
      submitText={NAME_DIALOG_TEXT[dialog?.action ?? 'rename'].submit}
      submitDisabled={!!error || (dialog?.action === 'rename' && name.trim() === dialog.initial.trim())}
      busy={props.busy}
      onSubmit={submit}
      onClose={props.onClose}
    >
      <TextField label="名称" value={name} onChange={setName} error={name ? error : undefined} onEnter={submit} autoFocus />
    </FormDialog>
  );
}

/** 导入效果包：选文件后上传并检查，在对话框里勾选导出（默认全选），每个勾选的导出新建一个组件。 */
export function useComponentImport(store: ComponentLibraryStore, busy: boolean): { pick: (files: File[]) => void; importing: boolean; dialog: ReactNode } {
  const { pending, pick, close } = usePackageInspection((file) => store.inspectPackageFile(file), store);
  const [unchecked, setUnchecked] = useState<ReadonlySet<string>>(new Set());
  const [submitting, setSubmitting] = useState(false);
  const rows = pending?.status === 'ready' ? pending.results.map((result) => {
    const pkg = result.status === 'inspected' && result.pkg.structureValid ? result.pkg : undefined;
    const exports = pkg ? importableExports(pkg) : [];
    const selected = pkg ? exports.filter((e) => !unchecked.has(exportKey(pkg, e.id))) : [];
    return { result, pkg, exports, selected };
  }) : [];
  const selectedCount = rows.reduce((total, row) => total + row.selected.length, 0);
  const toggle = (key: string) => setUnchecked((current) => {
    const next = new Set(current);
    if (!next.delete(key)) next.add(key);
    return next;
  });
  const submit = async () => {
    if (selectedCount === 0 || busy || submitting) return;
    setSubmitting(true);
    try {
      let count = 0;
      let imported = 0;
      let skipped = 0;
      for (const { pkg, selected } of rows) {
        if (!pkg || selected.length === 0) {
          skipped++;
          continue;
        }
        const added = await store.importPackage(pkg, selected);
        count += added;
        if (added > 0) imported++;
      }
      close();
      const summary = imported > 1 ? `已从 ${imported} 个包导入 ${count} 个效果组件` : count > 0 ? `已导入 ${count} 个效果组件` : '没有导入效果组件';
      const missed = selectedCount - count;
      const details = [skipped && `${skipped} 个包已跳过`, missed && `${missed} 个组件未导入`].filter(Boolean).join('，');
      toast(details ? `${summary}（${details}）` : summary);
    } finally {
      setSubmitting(false);
    }
  };
  const dialog = (
    <FormDialog
      open={!!pending}
      headline="导入效果包"
      submitText={selectedCount > 1 ? `导入 ${selectedCount} 个` : '导入'}
      submitDisabled={selectedCount === 0}
      busy={busy || submitting}
      onSubmit={() => void submit()}
      onClose={close}
      className="component-import"
    >
      {pending?.status === 'inspecting' && (
        <div className="package-pending" data-status="inspecting">
          <PackageInspectionProgress done={pending.done} total={pending.total} />
        </div>
      )}
      {rows.map(({ result, pkg, exports, selected }, index) => pkg ? (
        <ImportChoices key={referenceKey(pkg.reference)} pkg={pkg} exports={exports} selected={selected} onToggle={(id) => toggle(exportKey(pkg, id))} disabled={busy || submitting} />
      ) : (
        <div key={index} className="package-pending">
          <PackageInspectionProblem result={result} />
        </div>
      ))}
    </FormDialog>
  );
  return {
    pick: (files) => {
      if (busy || submitting || pending || files.length === 0) return;
      setUnchecked(new Set());
      pick(files);
    },
    importing: !!pending || submitting,
    dialog,
  };
}

function exportKey(pkg: EffectPackageInspectResponse, exportId: string) {
  return `${referenceKey(pkg.reference)}\u0000${exportId}`;
}

function ImportChoices(props: {
  pkg: EffectPackageInspectResponse;
  exports: readonly EffectPackageExport[];
  selected: readonly EffectPackageExport[];
  onToggle: (id: string) => void;
  disabled: boolean;
}) {
  const { pkg, exports, selected } = props;
  return (
    <div className="package-pending import-choices" data-status="ready" data-valid={pkg.structureValid}>
      <PackageInspectionTitle pkg={pkg} />
      <div className="transfer-list" role="list">
        {exports.map((e) => (
          <div key={e.id} role="listitem" className="transfer-row" data-export-id={e.id}>
            <Checkbox
              label={<span className="transfer-name">{importedName(pkg, e)}</span>}
              checked={selected.includes(e)}
              onChange={() => props.onToggle(e.id)}
              disabled={props.disabled}
            />
            <span className="transfer-meta">
              {EXPORT_KIND_TEXT[e.kind]} · {e.parameterIds.length} 个参数
            </span>
          </div>
        ))}
      </div>
      {exports.length === 0 && <Note error>效果包中没有可导入的内容。</Note>}
      <PackageDiagnostics pkg={pkg} />
    </div>
  );
}
