import { useState } from 'react';
import { client } from '../connection';
import { errorText, type EditorSession } from '../session/editor-session';
import { RadioGroup } from '../ui/choices';
import { FormDialog } from '../ui/FormDialog';
import { ProgressBar } from '../ui/indicators';
import { DEMOS, DEMO_TITLE, DEMO_TTML_AUTHOR, type DemoKind } from './demo-options';

export function DemoProjectDialog(props: {
  ready: boolean;
  onClose: () => void;
  onEnter: (session: EditorSession, page: 'orchestration' | 'appearance') => void;
}) {
  const [kind, setKind] = useState<DemoKind>('classic');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  async function open() {
    if (busy || !props.ready) return;
    setBusy('正在准备示例');
    setError('');
    try {
      const { openDemoProject } = await import('./demo-project');
      const session = await openDemoProject(client, kind, setBusy);
      props.onEnter(session, kind === 'neon' ? 'appearance' : 'orchestration');
    } catch (e) {
      setError('打开示例失败：' + errorText(e));
      setBusy('');
    }
  }

  return (
    <FormDialog
      open headline="打开示例工程" submitText="打开副本" onSubmit={() => void open()} onClose={props.onClose}
      description={`《${DEMO_TITLE}》日语逐字歌词片段，静音。TTML 制作：${DEMO_TTML_AUTHOR}。每次打开都是可编辑的独立副本。` +
        (window.makoDesktopFiles ? '首次保存时选择位置。' : '浏览器中仅供试编，保存工程需要桌面应用。')}
      busy={!!busy} submitDisabled={!props.ready}
    >
      <RadioGroup label="示例工程" hideLabel variant="card" value={kind} options={DEMOS}
        disabled={!!busy} onChange={next => { setKind(next); setError(''); }} />
      {busy && <div role="status"><ProgressBar label={busy} />{busy}</div>}
      {error && <p className="errline" role="alert">{error}</p>}
    </FormDialog>
  );
}
