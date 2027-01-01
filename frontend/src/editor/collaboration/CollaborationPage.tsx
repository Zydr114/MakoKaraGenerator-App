import type { EditorSession } from '../session/editor-session';
import { Button } from '../ui/Button';
import { useObservable, useObservableSelector } from '../ui/hooks';
import { Tag } from '../ui/indicators';
import { GrantList } from './GrantList';
import type { McpGrantStore } from './mcp-grants';
import { ReviewDesk } from './ReviewDesk';
import '../theme/collaboration.css';

export function CollaborationPage({ session, store, onSettings, onBack }: {
  session: EditorSession; store: McpGrantStore; onSettings: () => void; onBack: () => void;
}) {
  const summary = useObservableSelector(session.state$, s => s.summary);
  const state = useObservable(store.state$);
  const writer = state.grants.find(g => g.attached && g.allowEdit);
  const header = (
    <header className="mcp-row">
      <h2>本机 Agent 协作</h2>
      {writer?.paused && <Tag tone="warn">写入已暂停</Tag>}
      <span className="spacer" />
      <Button variant="ghost" icon="settings" onPress={onSettings}>管理授权</Button>
      <Button variant="tonal" icon="arrow_back" onPress={onBack}>返回编辑</Button>
    </header>
  );
  if (session.supports('mcp.review')) return (
    <section className="review-page" aria-label="Agent 协作">
      {header}
      <ReviewDesk session={session} grants={store} />
    </section>
  );
  return (
    <div className="mcp-workspace">
      <section className="mcp-page" aria-label="Agent 协作">
        {header}
        <section className="sset">
          <div className="mcp-row">
            <h3>{summary.name}</h3>
            <Tag tone="accent">修订 {summary.projectRevision}</Tag>
            {summary.isDirty && <Tag tone="warn">未保存</Tag>}
          </div>
          <p>{!writer ? '当前连接仅可读取工程。' : writer.paused
            ? '已暂停 Agent 写入。连接仍然有效，Agent 可以继续读取工程。'
            : 'Agent 的修改会直接同步到工程。需要接管时，可先暂停写入，再返回编辑。'}</p>
        </section>
        <section className="sset">
          <h4>已连接的授权</h4>
          <GrantList store={store} state={state} attachedOnly />
        </section>
        {writer && (
          <section className="sset">
            <h4>恢复到本轮开始前</h4>
            <p>每轮开始前会备份工程。在首页选择「从备份恢复…」，查找名称中带有「MCP R」和修订号的备份。恢复会打开独立副本，原工程保持不变。</p>
          </section>
        )}
      </section>
    </div>
  );
}
