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

type FileSelection = { handleId: string; displayPath: string };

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
  const [allowNetwork, setAllowNetwork] = useState(false);
  const [allowSave, setAllowSave] = useState(false);
  const [target, setTarget] = useState<FileSelection>();
  const [importDirectory, setImportDirectory] = useState<FileSelection>();
  const [picking, setPicking] = useState(false);
  const [receipt, setReceipt] = useState<McpCreateGrantResponse>();
  const hasWriter = state.grants.some(g => g.allowEdit);
  const supportsLocal = session.supports('mcp.local');
  const local = state.grants.some(g => g.local);
  const canEdit = !summary.isReadOnly && !hasWriter;
  const edit = allowEdit && canEdit;
  const localFiles = edit && session.supports('mcp.localFiles');
  const canPickDirectory = localFiles && !!window.makoDesktopFiles?.pickMcpImportDirectory;
  const grantIds = state.grants.map(g => g.grantId).join(',');
  const issued = receipt && state.grants.some(g => g.grantId === receipt.grant.grantId);

  useEffect(() => { void store.refresh(); }, [store]);
  useEffect(() => { if (!issued) setReceipt(undefined); }, [issued]);
  useEffect(() => { setImportDirectory(undefined); }, [store, grantIds, canPickDirectory]);

  const missingTarget = edit && allowSave && !summary.hasPath && !target;
  const pick = async (purpose: 'save' | 'import') => {
    setPicking(true);
    try {
      if (purpose === 'import') {
        const selected = await store.pickImportDirectory();
        if (selected) setImportDirectory(selected);
      } else {
        const selected = await store.pickSaveTarget(summary.name, summary.displayPath);
        if (selected?.canWrite) setTarget(selected);
      }
    } catch {
      toast(purpose === 'import' ? '无法选择素材目录，请选择专用的本地文件夹。' : '无法选择工程保存位置');
    } finally { setPicking(false); }
  };
  const clearSave = () => { setTarget(undefined); setAllowSave(false); };

  const create = async (local: boolean) => {
    if (!validPort || picking || missingTarget) return;
    const result = await store.create(edit, {
      local, port, allowLibrary: edit && allowLibrary,
      ...(edit && allowSave && { allowSave: true, ...(target && { saveTargetHandleId: target.handleId }) }),
      ...(edit && allowLibrary && allowNetwork && { allowNetwork: true }),
      ...(canPickDirectory && importDirectory && { importDirectoryHandleId: importDirectory.handleId }),
    });
    if (result) {
      if (!result.grant.local && result.token) setReceipt(result);
      clearSave();
      setImportDirectory(undefined);
      setAllowNetwork(false);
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
          if (!value) { setAllowLibrary(false); setAllowNetwork(false); clearSave(); }
        }} disabled={!canEdit || state.busy || !!issued || picking}
          description={summary.isReadOnly ? '当前工程以只读方式打开。' : hasWriter
            ? '此工程已有可编辑授权。更换编辑者前，请先撤销该授权。'
            : 'Agent 将直接修改当前工程。每轮开始前会创建恢复点。'} />
        {session.supports('mcp.authoring') && <Switch label="允许效果包与模板库" checked={edit && allowLibrary} onChange={value => {
            setAllowLibrary(value);
            if (!value) setAllowNetwork(false);
          }}
          disabled={!edit || state.busy || !!issued} description="需同时允许编辑。Agent 可导入效果包，管理共享模板、个人脚本配置和本机音频模型。" />}
        {session.supports('mcp.save') && <>
          <Switch label="允许保存工程" checked={edit && allowSave} onChange={value => value ? setAllowSave(true) : clearSave()}
            disabled={!edit || state.busy || !!issued || picking || (!summary.hasPath && !window.makoDesktopFiles)}
            description={!summary.hasPath && !window.makoDesktopFiles ? '请先为工程设置保存位置。'
              : 'Agent 可将工程写入下方位置，覆盖已有版本。另存到其他位置后请重新授权。'} />
          {edit && allowSave && <div className="mcp-row">
            <span style={{ overflowWrap: 'anywhere' }}>{target?.displayPath ?? summary.displayPath ??
              (summary.hasPath ? '工程当前位置' : '请先选择保存位置')}</span>
            {window.makoDesktopFiles && <Button size="sm" variant="tonal" isDisabled={state.busy || picking}
              onPress={() => void pick('save')}>选择保存位置</Button>}
            {summary.hasPath && target && <Button size="sm" variant="ghost" isDisabled={state.busy || picking}
              onPress={() => setTarget(undefined)}>使用当前位置</Button>}
          </div>}
        </>}
        {session.supports('mcp.network') && edit && allowLibrary && <Switch
          label="允许访问官方效果市场和模型源" checked={allowNetwork} onChange={setAllowNetwork}
          disabled={state.busy || !!issued} description="可在线搜索、获取效果包和下载内置音频模型。可能产生较大流量。" />}
        {localFiles && !issued && <>
          <p>Agent 可把文件复制到本次授权的临时投递目录后导入。
            {canPickDirectory && '也可允许读取指定目录及其子目录。请只选不含私密文件的专用素材目录。'}</p>
          {canPickDirectory && <div className="mcp-row">
            {importDirectory && <span style={{ overflowWrap: 'anywhere' }}>{importDirectory.displayPath}</span>}
            <Button size="sm" variant="tonal" isDisabled={state.status !== 'ready' || state.busy || picking}
              onPress={() => void pick('import')}>{importDirectory ? '更换导入目录' : '选择导入目录'}</Button>
            {importDirectory && <Button size="sm" variant="ghost" isDisabled={state.busy || picking}
              onPress={() => setImportDirectory(undefined)}>撤销选择</Button>}
          </div>}
        </>}
        {issued ? <Credential key={receipt.grant.grantId} receipt={receipt} onDismiss={() => setReceipt(undefined)} /> : (
          <div className="mcp-row">
            {supportsLocal && <Button variant="filled" icon="link" isDisabled={!validPort || picking || missingTarget || state.status !== 'ready' || state.busy || busy}
              onPress={() => void create(true)}>
              开启本机 MCP
            </Button>}
            <details open={!supportsLocal || undefined}>
              <summary>高级设置</summary>
              <Button variant="ghost" isDisabled={!validPort || picking || missingTarget || state.status !== 'ready' || state.busy || busy}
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
