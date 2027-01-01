import type { McpGrantDto } from '../../protocol';
import { Button } from '../ui/Button';
import { Tag } from '../ui/indicators';
import type { McpGrantStore, McpState } from './mcp-grants';
import { ConnectionPrompt } from './ConnectionPrompt';

const expiry = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

export function GrantList({ store, state, attachedOnly = false }: {
  store: McpGrantStore; state: McpState; attachedOnly?: boolean;
}) {
  const grants = state.grants.filter(grant => !attachedOnly || grant.attached);
  return (
    <>
      {state.error && <p role="alert">{state.error}</p>}
      {state.status === 'loading' && <p role="status">正在查询授权…</p>}
      {state.status === 'unavailable' && <p role="alert">暂时无法查询连接状态，稍后会自动重试。</p>}
      {state.status === 'ready' && !grants.length && <p>此工程尚无有效授权。</p>}
      {!!grants.length && (
        <ul className="mcp-grants">
          {grants.map(grant => (
            <li key={grant.grantId}>
              <div>
                <div className="mcp-row">
                  <GrantStatus grant={grant} known={state.status === 'ready'} />
                  {grant.allowEdit && grant.paused && state.status === 'ready'
                    ? <Tag tone="warn">写入已暂停</Tag>
                    : <strong>{grant.allowEdit ? '可编辑' : '只读'}</strong>}
                  {grant.allowLibrary && <Tag>效果包与模板库</Tag>}
                  {grant.allowNetwork && <Tag>官方源联网</Tag>}
                  {grant.allowSave && <Tag>可保存工程</Tag>}
                  {grant.allowImportDirectory && <Tag>可读指定素材目录</Tag>}
                  {grant.local ? <span>本机 MCP</span> : <span title={grant.grantId}>…{grant.grantId.slice(-8)}</span>}
                </div>
                {!grant.local && <div>有效至 <time dateTime={grant.expiresAtUtc}>{expiry.format(Date.parse(grant.expiresAtUtc))}</time></div>}
                {grant.allowEdit && <div>已创建 {grant.checkpointCount} 个恢复点</div>}
                {grant.lastEditRevision != null && <div>Agent 最近修改 · 修订 {grant.lastEditRevision}</div>}
              </div>
              <div className="mcp-row">
                {grant.allowEdit && (
                  <Button size="sm" variant="tonal" icon={grant.paused ? 'play_arrow' : 'pause'}
                    isDisabled={state.busy || state.status !== 'ready'}
                    onPress={() => void store.setPaused(grant.grantId, !grant.paused)}>
                    {grant.paused ? '恢复写入' : '暂停写入'}
                  </Button>
                )}
                <Button size="sm" variant="outlined" icon="link_off" isDisabled={state.busy}
                  onPress={() => void store.revoke(grant.grantId)}>
                  {grant.local ? '关闭本机 MCP' : grant.attached ? '断开并撤销' : '撤销'}
                </Button>
              </div>
              {grant.local && grant.endpoint && <ConnectionPrompt endpoint={grant.endpoint} />}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function GrantStatus({ grant, known }: { grant: McpGrantDto; known: boolean }) {
  if (!known) return <Tag tone="warn">状态未知</Tag>;
  return grant.attached ? <Tag tone="ok">已连接</Tag> : <Tag>等待连接</Tag>;
}
