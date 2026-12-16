import { useRef, useState } from 'react';
import type { PresetApplication } from '../../protocol';
import { checkTemplateName, type TemplateLibraryStore } from '../library/template-library-store';
import { errorText } from '../session/editor-session';
import { Button } from '../ui/Button';
import { toast } from '../ui/feedback';
import { FormDialog } from '../ui/FormDialog';
import { Select, TextField } from '../ui/fields';
import { Note } from '../workspace/panel';
import type { AppearanceStore } from './appearance-store';

export function SaveAppearanceTemplate({ store, library, direct }: {
  store: AppearanceStore; library: TemplateLibraryStore; direct: readonly PresetApplication[];
}) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [source, setSource] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const view = store.state;
  if (view.targets.length !== 1) return null;
  const effects = direct.filter(app => app.snapshot.hasEffectRecipes);
  const application = effects.find(app => app.applicationId === source) ?? effects.find(app => app.enabled) ?? effects[0];
  const ready = store.hasFreshStyles(view.styles) && view.styles.resolved && (view.applications?.status === 'ready' || view.styles.local?.hasPresetApplications === false)
    && !!library.state.personal && !library.state.refreshing && !library.state.busy;
  const submit = async () => {
    if (!ready || !store.hasFreshStyles(view.styles) || saving.current || checkTemplateName(name)) return;
    saving.current = true;
    setBusy(true);
    setError('');
    try {
      const definition = await store.templateFromSelection(name.trim(), library, application);
      if (!await library.create(definition)) throw new Error(library.state.notice?.message ?? '个人模板库暂时无法写入。');
      setOpen(false);
      toast(`已保存到我的模板：“${definition.name}”`);
    } catch (cause) {
      const message = errorText(cause);
      setError(message);
      toast(message);
    } finally {
      saving.current = false;
      setBusy(false);
    }
  };
  return <>
    <Button className="save-appearance" size="sm" variant="text" icon="save" isDisabled={!ready || busy} onPress={() => {
      setName(''); setError(''); setSource(''); setOpen(true);
    }}>另存为我的模板…</Button>
    <FormDialog open={open} headline="另存为我的模板" submitText="保存" busy={busy}
      submitDisabled={!ready || !!checkTemplateName(name)} onSubmit={() => void submit()} onClose={() => setOpen(false)}>
      <TextField label="模板名称" value={name} onChange={setName} disabled={busy} onEnter={() => void submit()}
        error={name ? checkTemplateName(name) : undefined} />
      {effects.length > 1 && application && <Select label="包含此分配的效果配方" value={application.applicationId}
        options={effects.map(app => ({ value: app.applicationId, label: app.snapshot.name }))} disabled={busy} onChange={setSource} />}
      {error && <Note error>{error}</Note>}
    </FormDialog>
  </>;
}
