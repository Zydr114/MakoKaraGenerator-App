// 模板里的效果包（W7 设计 §2.3）：材质和效果页签顶部共用。列出模板用到的包和这份草稿里导入过的包，
// 导入 .mkfx 时先上传、检查，看过包的信息和诊断再加入；同一包的别的修订在用时改为“替换为新版本”。

import { useState } from 'react';
import type { EffectPackageInspectResponse, EffectPackageReference, FullTemplateDefinition } from '../../protocol';
import { EXPORT_KIND_TEXT, packageUsers, referenceKey, shortRevision, usedPackageKeys } from '../model/full-template';
import { Button, IconButton } from '../ui/Button';
import { toast } from '../ui/feedback';
import { MultiFileButton } from '../ui/fields';
import { Icon } from '../ui/Icon';
import { Group, Note } from '../workspace/panel';
import { classifyTemplatePackage } from './batch-mkfx-import';
import { PackageDiagnostics, PackageInspectionProblem, PackageInspectionProgress, PackageInspectionTitle, packageDropHandlers, usePackageInspection } from './package-import';
import type { TemplateDraft, TemplateLibraryStore } from './template-library-store';

const STATUS_TEXT = {
  present: '已在模板里（跳过）',
  replace: '替换为新版本',
  add: '可加入',
};

export function PackagesPanel(props: {
  store: TemplateLibraryStore;
  definition: FullTemplateDefinition;
  /** 没有草稿（内置模板）时只读。 */
  draft: TemplateDraft | undefined;
  catalog: ReadonlyMap<string, EffectPackageInspectResponse>;
  disabled: boolean;
}) {
  const { store, definition, draft, catalog } = props;
  const selection = store.state.selection;
  const { pending, pick, close } = usePackageInspection((file) => store.inspectPackageFile(file), selection);
  const [notice, setNotice] = useState<string | null>(null);
  const editable = !!draft && !props.disabled;
  const references = listed(definition, draft);
  const used = new Set(usedPackageKeys(definition));
  const importDisabled = !editable || pending?.status === 'inspecting';
  const rows = pending?.status === 'ready' ? pending.results.map((result) => ({ result, status: classifyTemplatePackage(result, references, used) })) : [];
  const actionable = rows.flatMap(({ result, status }) =>
    result.status === 'inspected' && (status === 'add' || status === 'replace') ? [{ pkg: result.pkg, status }] : [],
  );

  const selectFiles = (files: File[]) => {
    if (importDisabled || files.length === 0) return;
    setNotice(null);
    pick(files);
  };
  const add = () => {
    const [first] = actionable;
    if (!first || !editable || store.state.busy || store.state.selection !== selection) return;
    for (const { pkg } of actionable) store.addPackage(pkg);
    close();
    const skipped = rows.length - actionable.length;
    const summary = actionable.length > 1
      ? `已加入模板 ${actionable.length} 个效果包`
      : first.status === 'replace' ? `已把“${first.pkg.name}”换成新版本` : `已加入“${first.pkg.name}”`;
    toast(skipped > 0 ? `${summary}（${skipped} 个包已跳过）` : summary);
  };
  const remove = (reference: EffectPackageReference) => {
    const users = store.removePackage(referenceKey(reference));
    setNotice(users.length > 0 ? `不能移除：${users.join('、')}在用它。` : null);
  };

  return (
    <Group
      title="效果包"
      hint={references.length > 0 ? `${references.length} 个` : undefined}
      className="package-panel"
      {...packageDropHandlers(importDisabled, selectFiles)}
      extra={
        draft && (
          <MultiFileButton
            label="导入效果包…"
            accept=".mkfx"
            variant="ghost"
            size="sm"
            icon="upload"
            onPick={selectFiles}
            disabled={importDisabled}
          />
        )
      }
    >
      {references.length === 0 && <Note>模板里还没有效果包。{draft ? '导入 .mkfx 后可以用作材质或效果。' : ''}</Note>}
      {references.length > 0 && (
        <ul className="pkg-list package-list">
          {references.map((reference) => {
            const key = referenceKey(reference);
            const pkg = catalog.get(key);
            const users = packageUsers(definition, key);
            return (
              <li key={key} className="pkg package-item" data-package-id={reference.packageId} data-revision={reference.packageRevision}>
                <span className="cic">
                  <Icon name="package_2" />
                </span>
                <span className="package-item-text">
                  <b className="package-name">{pkg ? `${pkg.name} ${pkg.version}` : reference.packageId}</b>
                  <span className="small">
                    修订 {shortRevision(reference.packageRevision)}
                    {pkg ? `，${pkg.files.length} 个文件，${pkg.exports.length} 个导出` : '，没有读到包信息'}
                  </span>
                  <span className="small">{used.has(key) ? `用于${users.join('、')}` : '未使用（保存时不带上）'}</span>
                </span>
                {draft ? (
                  <IconButton icon="delete" size="sm" label={`移除 ${pkg?.name ?? reference.packageId}`} isDisabled={!editable} onPress={() => remove(reference)} />
                ) : (
                  <span />
                )}
              </li>
            );
          })}
        </ul>
      )}
      {notice && (
        <Note error className="package-notice">
          {notice}
        </Note>
      )}
      {pending?.status === 'inspecting' && (
        <div className="package-pending" data-status="inspecting">
          <PackageInspectionProgress done={pending.done} total={pending.total} />
          <div className="package-pending-actions">
            <Button variant="text" size="sm" onPress={close}>取消</Button>
          </div>
        </div>
      )}
      {pending?.status === 'ready' && (
        <div className="package-pending" data-status="ready">
          {rows.map(({ result, status }, index) => (
            <div key={index} className="package-inspection">
              {status === 'invalid' || result.status === 'failed' ? (
                <PackageInspectionProblem result={result} />
              ) : (
                <>
                  <PackageInspectionTitle pkg={result.pkg} />
                  <Note>{STATUS_TEXT[status]}</Note>
                  <ul className="package-exports">
                    {result.pkg.exports.map((e) => (
                      <li key={e.id}>{e.name}（{EXPORT_KIND_TEXT[e.kind]}，{e.parameterIds.length} 个参数）</li>
                    ))}
                  </ul>
                  <PackageDiagnostics pkg={result.pkg} />
                </>
              )}
            </div>
          ))}
          {actionable.some(({ status }) => status === 'replace') && (
            <Note>用到旧版本的材质和效果会改用新版本。新版本缺少的参数会标出来。</Note>
          )}
          <div className="package-pending-actions">
            <Button variant="text" size="sm" onPress={close}>{actionable.length > 0 ? '取消' : '关闭'}</Button>
            {actionable.length > 0 && (
              <Button variant="tonal" size="sm" isDisabled={!editable} onPress={add}>
                {actionable.length > 1 ? `全部加入（${actionable.length} 个）` : actionable[0]?.status === 'replace' ? '替换为新版本' : '加入模板'}
              </Button>
            )}
          </div>
        </div>
      )}
    </Group>
  );
}

/** 列出的包：模板 packages 里的，加上草稿里导入过、还没用到的。 */
function listed(definition: FullTemplateDefinition, draft: TemplateDraft | undefined): EffectPackageReference[] {
  const seen = new Set<string>();
  return [...definition.packages, ...(draft?.imported ?? [])].filter((r) => {
    const key = referenceKey(r);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
