import { useState } from 'react';
import { client } from '../connection';
import { useI18n } from '../i18n';
import { errorText, type EditorSession } from '../session/editor-session';
import { RadioGroup } from '../ui/choices';
import { FormDialog } from '../ui/FormDialog';
import { ProgressBar } from '../ui/indicators';
import { demoOptions, demoTitle, DEMO_ARTIST, type DemoKind } from './demo-options';

export function DemoProjectDialog(props: {
  ready: boolean;
  onClose: () => void;
  onEnter: (session: EditorSession, page: 'orchestration' | 'appearance') => void;
}) {
  const { t } = useI18n();
  const [kind, setKind] = useState<DemoKind>('classic');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  async function open() {
    if (busy || !props.ready) return;
    setBusy(t('home.demo.preparing'));
    setError('');
    try {
      const { openDemoProject } = await import('./demo-project');
      const session = await openDemoProject(client, kind, setBusy);
      props.onEnter(session, kind === 'neon' ? 'appearance' : 'orchestration');
    } catch (e) {
      setError(t('home.demo.openFailed', { error: errorText(e) }));
      setBusy('');
    }
  }

  return (
    <FormDialog
      open headline={t('home.demo.dialogTitle')} submitText={t('home.demo.submit')} onSubmit={() => void open()} onClose={props.onClose}
      description={t('home.demo.descBase', { title: demoTitle(), artist: DEMO_ARTIST }) +
        (window.makoDesktopFiles ? t('home.demo.descDesktop') : t('home.demo.descWeb'))}
      busy={!!busy} submitDisabled={!props.ready}
    >
      <RadioGroup label={t('home.demo.radioLabel')} hideLabel variant="card" value={kind} options={demoOptions()}
        disabled={!!busy} onChange={next => { setKind(next); setError(''); }} />
      {busy && <div role="status"><ProgressBar label={busy} />{busy}</div>}
      {error && <p className="errline" role="alert">{error}</p>}
    </FormDialog>
  );
}
