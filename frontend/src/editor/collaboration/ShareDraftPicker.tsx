import { useEffect, useState } from 'react';
import type { MakoClient } from '../../client';
import type { AuthorDraft } from '../../protocol';
import { List } from '../ui/collections';
import { FormDialog } from '../ui/FormDialog';
import { ProgressBar } from '../ui/indicators';

export function ShareDraftPicker({ client, onSelect, onCancel, busy }: {
  client: MakoClient;
  onSelect: (draftId: string, expectedDraftRevision: string) => void;
  onCancel: () => void;
  busy: boolean;
}) {
  const [drafts, setDrafts] = useState<AuthorDraft[]>();
  const [failed, setFailed] = useState(false);
  const [selected, setSelected] = useState<string>();

  useEffect(() => {
    let active = true;
    setDrafts(undefined);
    setSelected(undefined);
    setFailed(false);
    client.drafts.list().then(
      result => { if (active) setDrafts(result.drafts); },
      () => { if (active) setFailed(true); },
    );
    return () => { active = false; };
  }, [client]);

  const current = drafts?.find(draft => draft.draftId === selected);
  return (
    <FormDialog open headline="与 Agent 共享草稿" className="recovery-dialog"
      description="本次连接期间，Agent 可以读取和修改所选草稿的源码、资源与历史版本。其他草稿不会共享。"
      submitText="共享所选草稿" busy={busy} submitDisabled={!current} onClose={onCancel}
      onSubmit={() => { if (current && !busy) onSelect(current.draftId, current.draftRevision); }}>
      {failed ? <p role="alert">读取草稿失败，请关闭后重试。</p> :
        !drafts ? <ProgressBar label="正在读取草稿" /> :
        drafts.length === 0 ? <p className="recovery-empty">当前窗口没有草稿。可先在样式库中恢复已有草稿。</p> :
        <List label="当前窗口的草稿" className="recovery-list"
          items={drafts.map(draft => ({ ...draft, id: draft.draftId }))}
          textValue={draft => draft.name} selectedKeys={current ? [current.draftId] : []}
          onSelectionChange={keys => setSelected(keys.size ? String([...keys][0]) : undefined)}
          rowClassName={() => 'recovery-item'}>
          {draft => <span className="recovery-text">
            <span className="recovery-name">{draft.name}</span>
            <span className="recovery-meta">{draft.packageId} · {draft.exportId} · {draft.draftRevision.slice(0, 8)}</span>
          </span>}
        </List>}
    </FormDialog>
  );
}
