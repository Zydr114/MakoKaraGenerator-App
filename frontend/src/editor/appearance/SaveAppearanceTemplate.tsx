import { useEffect, useRef, useState } from 'react';
import type { PresetApplication } from '../../protocol';
import { checkTemplateName, type TemplateLibraryStore } from '../library/template-library-store';
import { errorText } from '../session/editor-session';
import { Button } from '../ui/Button';
import { toast } from '../ui/feedback';
import { FormDialog } from '../ui/FormDialog';
import { Select, TextField } from '../ui/fields';
import { Note } from '../workspace/panel';
import type { AppearanceState, AppearanceStore } from './appearance-store';

interface SaveOrigin extends Pick<AppearanceState, 'targets' | 'styles' | 'applications'> {
  targetText: string;
  effects: readonly PresetApplication[];
}

export function SaveAppearanceTemplate({ store, library, direct, targetText }: {
  store: AppearanceStore;
  library: TemplateLibraryStore;
  direct: readonly PresetApplication[];
  targetText: string;
}) {
  const [origin, setOrigin] = useState<SaveOrigin | null>(null);
  const [name, setName] = useState('');
  const [source, setSource] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const mountedStore = useRef<AppearanceStore | null>(null);
  useEffect(() => {
    mountedStore.current = store;
    return () => { mountedStore.current = null; };
  }, [store]);
  const view = store.state;
  if (!origin && view.targets.length !== 1) return null;
  const effects = origin?.effects ?? [];
  const application = effects.find(app => app.applicationId === source);
  const fresh = () => !!origin && origin.targets === store.state.targets && store.hasFreshStyles(origin.styles) &&
    origin.applications === store.state.applications && (!source || !!application);
  const ready = store.hasFreshStyles(view.styles) && !!view.styles.resolved &&
    ((view.applications?.status === 'ready' && view.applications.revision === view.styles.revision) ||
      view.styles.local?.hasPresetApplications === false) && !view.applying && !view.writingStyle &&
    !!library.state.personal && !library.state.refreshing && !library.state.busy;
  const stale = !!origin && !fresh();
  const open = () => {
    if (!ready || view.targets !== store.state.targets) return;
    const options = direct.filter(app => app.snapshot.hasEffectRecipes);
    setName('');
    setError('');
    setSource((options.find(app => app.enabled) ?? options[0])?.applicationId ?? '');
    setOrigin({ targets: view.targets, targetText, effects: options,
      ...(view.styles && { styles: view.styles }), ...(view.applications && { applications: view.applications }) });
  };
  const submit = async () => {
    if (!ready || !fresh() || saving.current || checkTemplateName(name)) return;
    saving.current = true;
    setBusy(true);
    setError('');
    try {
      const definition = await store.templateFromSelection(name.trim(), application);
      if (mountedStore.current !== store || !fresh()) return;
      if (store.state.applying || store.state.writingStyle) throw new Error('正在更新外观，请稍后重试。');
      if (!await library.create(definition)) throw new Error(library.state.notice?.message ?? '个人模板库暂时无法写入。');
      if (mountedStore.current !== store) return;
      setOrigin(null);
      toast(`已新增个人模板“${definition.name}”，当前工程保持不变。`);
    } catch (cause) {
      if (mountedStore.current === store) setError(errorText(cause));
    } finally {
      saving.current = false;
      if (mountedStore.current === store) setBusy(false);
    }
  };
  return <>
    <Button className="save-appearance" size="sm" variant="text" icon="save" isDisabled={!ready || busy} onPress={open}>
      另存为我的模板…
    </Button>
    <FormDialog open={!!origin} headline="另存为我的模板" description={origin?.targetText ?? ''} submitText="新增个人模板" busy={busy}
      submitDisabled={!ready || stale || !!checkTemplateName(name)} onSubmit={() => void submit()} onClose={() => setOrigin(null)}>
      <Note>保存当前目标的样式，含继承值和工程内调整。原模板和当前工程都保持不变。</Note>
      <TextField label="模板名称" value={name} onChange={setName} disabled={busy || stale} onEnter={() => void submit()}
        error={name ? checkTemplateName(name) : undefined} />
      {effects.length > 1 && application && <Select label="包含此分配的效果配方" value={application.applicationId}
        options={effects.map((app, i) => ({ value: app.applicationId, label: `${i + 1}. ${app.snapshot.name}` }))}
        disabled={busy || stale} onChange={setSource} />}
      {effects.length === 1 && application && <Note>包含“{application.snapshot.name}”在工程中的效果配方。</Note>}
      {stale && !busy ? <Note error>目标或外观已变化，未保存。请关闭后重新选择。</Note> : error && <Note error>{error}</Note>}
    </FormDialog>
  </>;
}
