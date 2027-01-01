import { useEffect, useState } from 'react';
import type { RecoveryCandidate } from '../../protocol';
import { client } from '../connection';
import { useI18n } from '../i18n';
import { candidateDescription, isAgentCheckpoint, sortCandidates } from '../model/recovery';
import { EditorSession, errorText } from '../session/editor-session';
import { recoverProject } from '../session/project-files';
import { List } from '../ui/collections';
import { TextField } from '../ui/fields';
import { FormDialog } from '../ui/FormDialog';
import { Icon } from '../ui/Icon';
import { ProgressBar } from '../ui/indicators';

type Row = RecoveryCandidate & { id: string };

/**
 * 从备份恢复（W5 设计 §1、§2.6）：候选按保存时间倒序，可按工程名搜索（候选不能清理，会越积越多，G27）。
 * 单击选中，双击或回车直接恢复；任务进度显示在对话框里，成功后进入歌词页。恢复出的工程是否记得原位置由摘要的 hasPath 决定。
 */
export function RecoveryDialog(props: { open: boolean; onClose: () => void; onRecovered: (session: EditorSession) => void }) {
  const { t } = useI18n();
  const [candidates, setCandidates] = useState<RecoveryCandidate[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!props.open) return;
    setCandidates(null);
    setLoadError(null);
    setQuery('');
    setSelected(null);
    setError(null);
    let active = true;
    client.recoveryCandidates().then(
      (response) => active && setCandidates(response.candidates),
      (e: unknown) => active && setLoadError(t('home.recovery.loadFailed', { error: errorText(e) })),
    );
    return () => {
      active = false;
    };
  }, [props.open, t]);

  const now = new Date();
  const shown: Row[] = sortCandidates(candidates ?? [], query).map((c) => ({ ...c, id: c.recoveryId }));
  const current = shown.find(c => c.id === selected);

  const submit = async (recoveryId = current?.id) => {
    if (!recoveryId || busy !== null) return;
    setError(null);
    setBusy(t('home.recovery.recovering'));
    try {
      const summary = await recoverProject(client, recoveryId, setBusy);
      setBusy(t('home.busy.loadingProject'));
      props.onRecovered(await EditorSession.attach(client, summary.projectSessionId, { summary }));
    } catch (e) {
      setError(t('home.recovery.failed', { error: errorText(e) }));
    } finally {
      setBusy(null);
    }
  };

  return (
    <FormDialog
      open={props.open}
      headline={t('home.recovery.title')}
      description={t('home.recovery.desc')}
      submitText={current && isAgentCheckpoint(current) ? t('home.recovery.openCopy') : t('home.recovery.submit')}
      submitDisabled={!current}
      busy={busy !== null}
      onSubmit={() => void submit()}
      onClose={props.onClose}
      className="recovery-dialog"
      footerNote={candidates && candidates.length > 0 ? t('home.recovery.count', { count: candidates.length }) : undefined}
    >
      {candidates === null && !loadError && <ProgressBar label={t('home.recovery.loading')} />}
      {loadError && <p className="errline">{loadError}</p>}
      {candidates && candidates.length === 0 && <p className="recovery-empty">{t('home.recovery.empty')}</p>}
      {candidates && candidates.length > 0 && (
        <>
          <TextField label={t('home.recovery.search')} labelPlacement="none" icon="search" placeholder={t('home.recovery.search')} value={query} onChange={setQuery} onEscape={() => setQuery('')} />
          <List
            label={t('home.recovery.listLabel')}
            items={shown}
            textValue={(c) => c.projectName}
            selectedKeys={current ? [current.id] : []}
            onSelectionChange={(keys) => setSelected((([key]) => (key === undefined ? null : String(key)))([...keys]))}
            onAction={(key) => void submit(String(key))}
            disabledKeys={busy !== null ? shown.map((c) => c.id) : []}
            rowClassName={() => 'recovery-item'}
            className="recovery-list"
            emptyText={t('home.recovery.noMatch', { query: query.trim() })}
          >
            {(c) => (
              <>
                <Icon name={isAgentCheckpoint(c) ? 'link' : 'settings_backup_restore'} className="recovery-icon" />
                <span className="recovery-text" data-recovery-id={c.recoveryId}>
                  <span className="recovery-name">{c.projectName}</span>
                  <span className="recovery-meta">{candidateDescription(c, now)}</span>
                </span>
              </>
            )}
          </List>
        </>
      )}
      {busy && (
        <div className="busyline">
          <ProgressBar label={busy} />
          <span>{busy}</span>
        </div>
      )}
      {error && (
        <p className="errline" role="alert">
          {error}
        </p>
      )}
    </FormDialog>
  );
}
