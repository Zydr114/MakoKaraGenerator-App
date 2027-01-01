import { useEffect, useState } from 'react';
import type { McpCreateGrantResponse } from '../../protocol';
import type { EditorSession } from '../session/editor-session';
import { Button } from '../ui/Button';
import { Switch } from '../ui/choices';
import { toast } from '../ui/feedback';
import { useObservable, useObservableShallow } from '../ui/hooks';
import { GrantList } from './GrantList';
import { TextField } from '../ui/fields';
import { DEFAULT_MCP_PORT, type McpGrantStore } from './mcp-grants';

export function AgentSettings({ session, store }: { session: EditorSession; store: McpGrantStore }) {
  const { summary, busy } = useObservableShallow(session.state$, s => ({
    summary: s.summary, busy: s.syncing || s.pendingCommands > 0,
  }));
  const state = useObservable(store.state$);
  const [allowEdit, setAllowEdit] = useState(true);
  const [portDraft, setPortDraft] = useState<string>();
  const portText = portDraft ?? String(state.port ?? DEFAULT_MCP_PORT);
  const port = Number(portText);
  const validPort = /^\d{4,5}$/.test(portText) && port >= 1024 && port <= 65535;
  const [allowLibrary, setAllowLibrary] = useState(false);
  const [receipt, setReceipt] = useState<McpCreateGrantResponse>();
  const hasWriter = state.grants.some(g => g.allowEdit);
  const supportsLocal = session.supports('mcp.local');
  const local = state.grants.some(g => g.local);
  const canEdit = !summary.isReadOnly && !hasWriter;
  const edit = allowEdit && canEdit;
  const issued = receipt && state.grants.some(g => g.grantId === receipt.grant.grantId);

  useEffect(() => { void store.refresh(); }, [store]);
  useEffect(() => { if (!issued) setReceipt(undefined); }, [issued]);

  const create = async (local: boolean) => {
    if (!validPort) return;
    const result = await store.create(edit, local, edit && allowLibrary, port);
    if (result) {
      if (!result.grant.local && result.token) setReceipt(result);
      setPortDraft(undefined);
      setAllowLibrary(false);
    }
  };

  return (
    <>
      <section className="sset">
        <h4>本机 Agent · {summary.name}</h4>
        <p>{supportsLocal ? '开启免令牌连接后，本机其他程序也能按所选权限访问当前工程，包括未保存的内容。请仅在可信设备上开启。'
          : '此后端需要使用令牌连接。授权后可读取当前工程，包括未保存的内容。'}</p>
        {local ? <p>本机 MCP 已开启。更改权限或切换工程前，请先关闭下方的本机 MCP。</p> : <>
        <div className="mcp-row">
          <TextField label="监听端口" value={portText} onChange={setPortDraft} size="sm"
            style={{ width: 130 }} disabled={state.busy || !!issued || !!state.grants.length}
            error={validPort ? undefined : '请输入 1024 至 65535 的整数'} />
          {!state.grants.length && <Button size="sm" variant="ghost" isDisabled={state.busy || !!issued}
            onPress={() => setPortDraft(String(DEFAULT_MCP_PORT))}>恢复默认</Button>}
          {state.portConflict && !state.grants.length && <Button size="sm" variant="tonal" isDisabled={state.busy}
            onPress={() => setPortDraft(String(validPort && port < 65535 ? port + 1 : DEFAULT_MCP_PORT))}>
            使用其他端口
          </Button>}
        </div>
        <Switch label="允许编辑当前工程" checked={edit} onChange={value => {
          setAllowEdit(value);
          if (!value) setAllowLibrary(false);
        }} disabled={!canEdit || state.busy || !!issued}
          description={summary.isReadOnly ? '当前工程以只读方式打开。' : hasWriter
            ? '此工程已有可编辑授权。更换编辑者前，请先撤销该授权。'
            : 'Agent 将直接修改当前工程。每轮开始前会创建恢复点。'} />
        {session.supports('mcp.authoring') && <Switch label="允许效果包与模板库" checked={edit && allowLibrary} onChange={setAllowLibrary}
          disabled={!edit || state.busy || !!issued} description="需同时允许编辑。Agent 可以导入效果包，创建或修改共享模板。" />}
        {issued ? <Credential key={receipt.grant.grantId} receipt={receipt} onDismiss={() => setReceipt(undefined)} /> : (
          <div className="mcp-row">
            {supportsLocal && <Button variant="filled" icon="link" isDisabled={!validPort || state.status !== 'ready' || state.busy || busy}
              onPress={() => void create(true)}>
              开启本机 MCP
            </Button>}
            <details open={!supportsLocal || undefined}>
              <summary>高级设置</summary>
              <Button variant="ghost" isDisabled={!validPort || state.status !== 'ready' || state.busy || busy}
              onPress={() => void create(false)}>创建兼容令牌</Button>
            </details>
          </div>
        )}
        </>}
      </section>
      <section className="sset">
        <div className="mcp-row">
          <strong>当前工程授权</strong>
          <Button variant="ghost" icon="refresh" size="sm" isDisabled={state.busy} onPress={() => void store.refresh()}>刷新</Button>
        </div>
        <GrantList store={store} state={state} />
        <p>Agent 连接后，可在「画面」中添加批注。</p>
      </section>
    </>
  );
}

function Credential({ receipt, onDismiss }: { receipt: McpCreateGrantResponse; onDismiss: () => void }) {
  const [visible, setVisible] = useState(false);
  const [failed, setFailed] = useState(false);
  const copy = async (value: string, name: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setFailed(false);
      toast(`${name}已复制`);
    } catch {
      setFailed(true);
    }
  };
  return (
    <div className="mcp-credential">
      <strong>已创建{receipt.grant.allowEdit ? '可编辑' : '只读'}授权 · …{receipt.grant.grantId.slice(-8)}</strong>
      <p>在本机 MCP 客户端中配置 HTTP 地址和 Bearer 令牌。离开此面板后无法再次查看令牌。请勿将令牌发到聊天中。</p>
      <code>{receipt.endpoint}</code>
      <div className="mcp-row">
        <Button variant="tonal" size="sm" icon="content_copy" onPress={() => void copy(receipt.endpoint, '地址')}>复制地址</Button>
      </div>
      <code>{visible ? receipt.token : '••••••••••••••••'}</code>
      <div className="mcp-row">
        <Button variant="tonal" size="sm" icon="content_copy" onPress={() => void copy(receipt.token, '令牌')}>复制令牌</Button>
        <Button variant="ghost" size="sm" icon={visible ? 'visibility_off' : 'visibility'} onPress={() => setVisible(!visible)}>
          {visible ? '隐藏令牌' : '显示令牌'}
        </Button>
      </div>
      {failed && <p role="alert">无法写入剪贴板。请选中文字手动复制。</p>}
      <Button variant="outlined" onPress={onDismiss}>完成并关闭凭证</Button>
    </div>
  );
}
