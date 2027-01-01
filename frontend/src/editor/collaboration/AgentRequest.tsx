import { useState } from 'react';
import type { MakoClient } from '../../client';
import type { McpUserAction, Revision } from '../../protocol';
import { Button } from '../ui/Button';
import { toast } from '../ui/feedback';
import { useObservable } from '../ui/hooks';
import type { McpGrantStore } from './mcp-grants';
import { ShareDraftPicker } from './ShareDraftPicker';

export type ProjectRequest = Exclude<McpUserAction, 'shareDraft'>;
const actionText: Record<McpUserAction, string> = {
  new: '新建工程', open: '打开其他工程', recover: '从备份恢复', recent: '查看最近工程',
  close: '关闭当前工程', shareDraft: '共享一份效果包草稿',
};

export function AgentRequest({ client, store, onProject }: {
  client: MakoClient;
  store: McpGrantStore;
  onProject: (action: ProjectRequest, revision: Revision) => void;
}) {
  const { grants, status, busy } = useObservable(store.state$);
  const [selecting, setSelecting] = useState<string>();
  const grant = grants.find(g => g.attached && g.allowEdit && g.pendingRequest);
  const request = grant?.pendingRequest;
  if (status !== 'ready' || !grant || !request) return null;
  const { action, requestId, projectRevision } = request;
  const share = action === 'shareDraft';
  const desktopOnly = (action === 'open' || action === 'new') && !window.makoDesktopFiles;
  const respond = async (accept: boolean, draft?: { draftId: string; expectedDraftRevision: string }) => {
    const handled = await store.respond(grant.grantId, requestId, accept, draft);
    setSelecting(undefined);
    if (!handled) return toast('请求未确认，请核对工程修订和授权状态。');
    if (!accept) return;
    if (share) return toast('草稿已共享，撤销授权可停止访问。');
    onProject(action, projectRevision);
  };
  return (
    <div className="agent-request" role="region" aria-label="Agent 请求">
      <span role="status">Agent 请求{actionText[action]}。
        {desktopOnly ? '此操作需要桌面版。' : share ? '由你选择，允许读取和修改。' :
          action === 'close' ? '接受后暂停写入并关闭工程。' : '接受后暂停写入并关闭当前工程，再由你选择。'}
      </span>
      <Button variant="ghost" size="sm" isDisabled={busy} onPress={() => void respond(false)}>拒绝</Button>
      <Button variant="tonal" size="sm" isDisabled={busy || desktopOnly}
        onPress={() => share ? setSelecting(requestId) : void respond(true)}>{share ? '选择草稿' : '接受并接管'}</Button>
      {share && selecting === requestId && <ShareDraftPicker client={client} busy={busy}
        onSelect={(draftId, expectedDraftRevision) => void respond(true, { draftId, expectedDraftRevision })}
        onCancel={() => setSelecting(undefined)} />}
    </div>
  );
}
