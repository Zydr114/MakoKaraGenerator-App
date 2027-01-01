// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BackendError, ObservableValue, type MakoClient } from '../../src/client';
import { revision, type McpGrantDto, type McpStatusResponse } from '../../src/protocol';
import { hasAttachedAgent, McpGrantStore } from '../../src/editor/collaboration/mcp-grants';
import { AgentRequest } from '../../src/editor/collaboration/AgentRequest';
import type { EditorSession } from '../../src/editor/session/editor-session';
import { AppBar, type AppBarProps } from '../../src/editor/shell/AppBar';
import { AppSettings } from '../../src/editor/shell/AppSettings';
import { installTheme } from '../../src/editor/theme/theme-store';

vi.mock('../../src/editor/shell/StatusChip', () => ({ StatusChip: () => null }));

const status = (...grants: McpGrantDto[]): McpStatusResponse => ({ protocolVersion: '1', port: 27643, grants });
const grant = (overrides: Partial<McpGrantDto> = {}): McpGrantDto => ({
  projectSessionId: 'p', grantId: 'grant-001', allowEdit: false, attached: false, checkpointCount: 0, paused: false,
  local: false, allowLibrary: false, allowSave: false, allowNetwork: false, allowImportDirectory: false,
  expiresAtUtc: new Date(Date.now() + 60_000).toISOString(), ...overrides,
});
const token = 'mcp-secret-credential';
const endpoint = 'http://127.0.0.1:5180/mcp';
const receipt = (allowEdit: boolean) => ({ grant: grant({ allowEdit }), token, endpoint, protocolVersion: '1' as const });
const mcp = {
  status: vi.fn<MakoClient['mcp']['status']>(),
  createGrant: vi.fn<MakoClient['mcp']['createGrant']>(),
  setPaused: vi.fn<MakoClient['mcp']['setPaused']>(),
  respond: vi.fn<MakoClient['mcp']['respond']>(),
  revokeGrant: vi.fn<MakoClient['mcp']['revokeGrant']>(),
};
let store: McpGrantStore;
let root: Root;
let container: HTMLDivElement;
let stop: () => void;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  installTheme();
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
  mcp.status.mockReset().mockResolvedValue(status());
  mcp.respond.mockReset();
  mcp.createGrant.mockReset().mockImplementation(async (_, edit) => receipt(edit));
  mcp.setPaused.mockReset().mockImplementation(async (_, paused) => status(grant({
    attached: true, allowEdit: true, checkpointCount: 2, paused, lastEditRevision: revision('4'),
  })));
  mcp.revokeGrant.mockReset().mockResolvedValue(status());
  const client = { mcp, state$: new ObservableValue({ serverOffsetMs: 3000, clientId: "client" }) } as unknown as MakoClient;
  store = new McpGrantStore(client, 'p');
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  stop?.();
  container.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function watch() {
  stop = store.watch();
  await Promise.resolve();
}

it('只观察当前工程的有效授权，实际附着后才启用协作，过期后停止轮询', async () => {
  vi.useFakeTimers();
  const valid = grant({ expiresAtUtc: new Date(Date.now() + 6500).toISOString() });
  mcp.status.mockResolvedValueOnce(status(valid, grant({ projectSessionId: 'other', attached: true })))
    .mockResolvedValue(status({ ...valid, attached: true }));
  await watch();
  expect(store.state$.get().grants).toEqual([valid]);
  expect(hasAttachedAgent(store.state$.get())).toBe(false);
  await vi.advanceTimersByTimeAsync(2000);
  expect(hasAttachedAgent(store.state$.get())).toBe(true);
  await vi.advanceTimersByTimeAsync(1500);
  expect(hasAttachedAgent(store.state$.get())).toBe(false);
  expect(store.state$.get().grants).toEqual([]);
  await vi.advanceTimersByTimeAsync(6000);
  expect(mcp.status).toHaveBeenCalledTimes(3);
});

it('状态失联立即隐藏协作页，保留授权以便撤销，迟到的状态不能复活已撤销的授权', async () => {
  const active = grant({ attached: true });
  mcp.status.mockResolvedValueOnce(status(active)).mockRejectedValueOnce(new Error('offline'));
  await watch();
  await store.refresh();
  expect(store.state$.get().status).toBe('unavailable');
  expect(hasAttachedAgent(store.state$.get())).toBe(false);
  let finish!: (result: McpStatusResponse) => void;
  mcp.status.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const read = store.refresh();
  await store.revoke(active.grantId);
  finish(status(active));
  await read;
  expect(mcp.revokeGrant).toHaveBeenCalledWith(active.grantId);
  expect(store.state$.get().grants).toEqual([]);
});

it('授权签发结果不明时对账，不自动重复创建。已关闭的工程丢弃迟到的凭证', async () => {
  await watch();
  mcp.createGrant.mockRejectedValueOnce(new Error('timeout'));
  mcp.status.mockResolvedValueOnce(status(grant({ allowEdit: true })));
  await store.create(true);
  expect(store.state$.get().grants).toHaveLength(1);
  await store.create(true);
  expect(mcp.createGrant).toHaveBeenCalledTimes(1);
  const pending = store.create(false);
  stop();
  await expect(pending).resolves.toBeUndefined();
  expect(store.state$.get().grants).toEqual([]);
});

const session = (isReadOnly = false) => ({
  projectSessionId: 'p',
  supports: (feature: string) => feature !== 'mcp.review',
  state: { branchId: 'main' },
  state$: new ObservableValue({
    summary: { name: '打轴草稿', isReadOnly, isDirty: true, projectRevision: '5' }, pendingCommands: 0, syncing: false,
  }),
}) as unknown as EditorSession;

async function settings(editor: EditorSession) {
  await act(async () => root.render(
    <AppSettings open initialTab="agent" mcp={store} session={editor} legacyEnabled={false}
      onLegacyChange={vi.fn()} onClose={vi.fn()} onAbout={vi.fn()} />
  ));
}

async function click(label: string) {
  const button = [...document.querySelectorAll('button')].find(item => item.textContent?.trim() === label);
  expect(button, label).toBeDefined();
  await act(async () => { button!.click(); });
}

it('用户拒绝不关闭工程，接受并收到暂停回执才进入原有接管流程', async () => {
  const request = { requestId: 'p1', projectRevision: revision('4'), action: 'recover' as const };
  const attached = grant({ attached: true, allowEdit: true });
  mcp.status.mockResolvedValueOnce(status({ ...attached, pendingRequest: request }));
  mcp.respond.mockResolvedValueOnce(status(attached));
  await watch();
  const takeOver = vi.fn();
  await act(async () => root.render(<AgentRequest client={{} as MakoClient} store={store} onProject={takeOver} />));
  expect(container.textContent).toContain('从备份恢复');
  expect(takeOver).not.toHaveBeenCalled();
  await click('拒绝');
  expect(mcp.respond).toHaveBeenCalledWith(attached.grantId, { pendingRequestId: 'p1', accept: false });
  expect(takeOver).not.toHaveBeenCalled();
  expect(container.textContent).toBe('');
  mcp.status.mockResolvedValueOnce(status({ ...attached, pendingRequest: { ...request, requestId: 'p2' } }));
  mcp.respond.mockResolvedValueOnce(status({ ...attached, paused: true }));
  await act(() => store.refresh());
  await click('接受并接管');
  expect(mcp.respond).toHaveBeenCalledWith(attached.grantId, { pendingRequestId: 'p2', accept: true });
  expect(takeOver).toHaveBeenCalledWith('recover', request.projectRevision);
});

it('迟到的应答不会触发切换，其他请求 ID 不能代签', async () => {
  const pendingRequest = { requestId: 'p1', projectRevision: revision('4'), action: 'close' as const };
  const attached = grant({ attached: true, allowEdit: true });
  mcp.status.mockResolvedValueOnce(status({ ...attached, pendingRequest }));
  await watch();
  expect(await store.respond(attached.grantId, 'p2', true)).toBe(false);
  expect(mcp.respond).not.toHaveBeenCalled();
  mcp.respond.mockResolvedValueOnce(status({ ...attached, paused: true }));
  const pending = store.respond(attached.grantId, 'p1', true);
  stop();
  expect(await pending).toBe(false);
  expect(store.state$.get().grants).toEqual([]);
});

it('分享草稿前展示归属当前用户的选择器，取消不授予访问', async () => {
  const pendingRequest = { requestId: 'p1', projectRevision: revision('4'), action: 'shareDraft' as const };
  const attached = grant({ attached: true, allowEdit: true, allowLibrary: true });
  mcp.status.mockResolvedValueOnce(status({ ...attached, pendingRequest }));
  await watch();
  const client = { drafts: { list: vi.fn().mockResolvedValue({ drafts: [] }) } } as unknown as MakoClient;
  const takeOver = vi.fn();
  await act(async () => root.render(<AgentRequest client={client} store={store} onProject={takeOver} />));
  await click('选择草稿');
  expect(document.body.textContent).toContain('当前窗口没有草稿');
  await click('取消');
  expect(mcp.respond).not.toHaveBeenCalled();
  expect(takeOver).not.toHaveBeenCalled();
});

it('附着前后都不创建独立协作页', async () => {
  const onPage = vi.fn();
  const props: AppBarProps = {
    page: 'picture', connection: 'ready', legacyEnabled: false, session: session(),
    renderDevice: {} as AppBarProps['renderDevice'], onPage, onBack: vi.fn(), onSave: vi.fn(), onClose: vi.fn(),
    onProjectSettings: vi.fn(), onAppSettings: vi.fn(), onAbout: vi.fn(),
  };
  const show = async () => act(async () => root.render(
    <AppBar {...props} />
  ));
  mcp.status.mockResolvedValueOnce(status(grant()));
  await watch();
  await show();
  expect(container.querySelector('[data-page=collaboration]')).toBeNull();
  mcp.status.mockResolvedValueOnce(status(grant({ attached: true })));
  await store.refresh();
  await show();
  expect(hasAttachedAgent(store.state$.get())).toBe(true);
  expect(container.querySelector('[data-page=collaboration]')).toBeNull();
  await store.refresh();
  await show();
  expect(container.querySelector('[data-page=collaboration]')).toBeNull();
});

it('可写工程默认开启编辑，支持复制通用提示词、配置和地址', async () => {
  await watch();
  const copy = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
  const local = grant({ allowEdit: true, local: true, allowLibrary: true, endpoint, expiresAtUtc: new Date(0).toISOString() });
  mcp.createGrant.mockResolvedValueOnce({ ...receipt(true), grant: local, token: '' });
  const editor = session();
  await settings(editor);
  const switches = document.querySelectorAll<HTMLInputElement>('.app-settings input[role=switch]');
  expect(switches[0]!.checked).toBe(true);
  expect(switches[1]!.checked).toBe(false);
  await act(async () => { switches[1]!.click(); });
  await click('开启本机 MCP');
  expect(mcp.createGrant).toHaveBeenCalledWith('p', true, { local: true, allowLibrary: true, port: 27643 });
  expect(document.body.textContent).not.toContain('有效至');
  expect(document.body.textContent).not.toContain('复制令牌');
  expect(document.body.textContent).toContain('等待连接');
  await click('复制连接提示词');
  const prompt = copy.mock.calls[0]![0];
  for (const term of [endpoint, 'Streamable HTTP', '无需令牌', 'mako_attach', 'mako_status', 'mako_describe', '等待', 'overview', 'styleDiagnostics', 'relativePath', 'localFiles']) {
    expect(prompt).toContain(term);
  }
  expect(prompt).not.toContain(local.grantId);
  expect(prompt).not.toContain(token);
  mcp.status.mockResolvedValue(status({ ...local, attached: true }));
  await act(async () => { await store.refresh(); });
  expect(hasAttachedAgent(store.state$.get())).toBe(true);
  await click('复制连接提示词');
  expect(copy.mock.calls[1]![0]).toBe(prompt);
  expect(prompt).not.toContain('Pi ');
  expect(prompt).toContain('mako_help');
  expect(prompt).toContain('CodeMode');
  await click('复制配置');
  await click('复制地址');
  expect(JSON.parse(copy.mock.calls[2]![0])).toEqual({ mcpServers: { mako: { url: endpoint } } });
  expect(copy.mock.calls[3]![0]).toBe(endpoint);
  await click('关闭本机 MCP');
  expect(hasAttachedAgent(store.state$.get())).toBe(false);
});

it('只读工程不能授予编辑，兼容令牌可复制、按需显隐，切出面板后不可找回', async () => {
  await watch();
  const copy = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
  const editor = session(true);
  await settings(editor);
  expect(document.querySelector<HTMLInputElement>('.app-settings input[role=switch]')?.disabled).toBe(true);
  await click('创建兼容令牌');
  expect(mcp.createGrant).toHaveBeenCalledWith('p', false, { local: false, allowLibrary: false, port: 27643 });
  expect(document.body.textContent).not.toContain(token);
  expect(JSON.stringify(store.state$.get())).not.toContain(token);
  await click('复制地址');
  await click('复制令牌');
  expect(copy.mock.calls).toEqual([[endpoint], [token]]);
  await click('显示令牌');
  expect(document.body.textContent).toContain(token);
  await act(async () => root.render(null));
  mcp.status.mockResolvedValue(status(grant()));
  await settings(editor);
  expect(document.body.textContent).not.toContain(token);
  expect(document.body.textContent).not.toContain('复制令牌');
  expect(document.body.textContent).not.toContain('暂停写入');
  await store.setPaused('grant-001', true);
  expect(mcp.setPaused).not.toHaveBeenCalled();
  await click('撤销');
  expect(mcp.revokeGrant).toHaveBeenCalledWith('grant-001');
});

it('使用已保存端口，端口冲突后只有用户选择并重新开启才尝试其他端口', async () => {
  mcp.status.mockResolvedValue({ ...status(), port: 27987 });
  await watch();
  await settings(session());
  mcp.createGrant.mockRejectedValueOnce(new BackendError(409, { protocolVersion: '1', code: 'sessionConflict', field: 'port', message: '端口被占用' }));
  await click('开启本机 MCP');
  expect(mcp.createGrant).toHaveBeenCalledWith('p', true, { local: true, allowLibrary: false, port: 27987 });
  expect(document.body.textContent).toContain('端口不可用');
  await click('使用其他端口');
  expect(mcp.createGrant).toHaveBeenCalledTimes(1);
  await click('开启本机 MCP');
  expect(mcp.createGrant).toHaveBeenLastCalledWith('p', true, { local: true, allowLibrary: false, port: 27988 });
});

it('用户可改成只读，恢复默认端口不触发授权', async () => {
  mcp.status.mockResolvedValue({ ...status(), port: 27987 });
  await watch();
  await settings(session());
  await click('恢复默认');
  expect(mcp.createGrant).not.toHaveBeenCalled();
  await act(async () => { document.querySelector<HTMLInputElement>('.app-settings input[role=switch]')!.click(); });
  await click('开启本机 MCP');
  expect(mcp.createGrant).toHaveBeenCalledWith('p', false, { local: true, allowLibrary: false, port: 27643 });
});

it('访问官方源需主动选择，关闭库权限后重新勾选会清空联网授权', async () => {
  await watch();
  await settings(session());
  const switches = () => document.querySelectorAll<HTMLInputElement>('.app-settings input[role=switch]');
  await act(async () => { switches()[1]!.click(); });
  expect(switches()[3]!.checked).toBe(false);
  await act(async () => { switches()[3]!.click(); });
  await act(async () => { switches()[1]!.click(); });
  await act(async () => { switches()[1]!.click(); });
  expect(switches()[3]!.checked).toBe(false);
  await act(async () => { switches()[3]!.click(); });
  await click('开启本机 MCP');
  expect(mcp.createGrant).toHaveBeenCalledWith('p', true, {
    local: true, allowLibrary: true, allowNetwork: true, port: 27643,
  });
});

it('未保存工程须主动选择保存目标，取消选择不会授权，句柄不显示在授权列表', async () => {
  await watch();
  const pickSaveProject = vi.fn().mockResolvedValueOnce(null)
    .mockResolvedValueOnce({ canWrite: true, handleId: 'private-handle', displayPath: 'test.mkgproj' });
  vi.stubGlobal('makoDesktopFiles', { pickSaveProject });
  await settings(session());
  const allow = document.querySelectorAll<HTMLInputElement>('.app-settings input[role=switch]')[2]!;
  expect(allow.checked).toBe(false);
  await act(async () => { allow.click(); });
  await click('选择保存位置');
  await click('开启本机 MCP');
  expect(mcp.createGrant).not.toHaveBeenCalled();
  await click('选择保存位置');
  expect(document.body.textContent).toContain('test.mkgproj');
  await click('开启本机 MCP');
  expect(mcp.createGrant).toHaveBeenCalledWith('p', true, {
    local: true, allowLibrary: false, allowSave: true, saveTargetHandleId: 'private-handle', port: 27643,
  });
  expect(document.body.textContent).not.toContain('private-handle');
});

it('浏览器默认使用临时投递目录，编辑关闭后不能委托读取本地目录', async () => {
  await watch();
  await settings(session());
  expect(document.body.textContent).toContain('临时投递目录');
  expect(document.body.textContent).not.toContain('选择导入目录');
  vi.stubGlobal('makoDesktopFiles', { pickMcpImportDirectory: vi.fn() });
  await settings(session(true));
  expect(document.body.textContent).not.toContain('临时投递目录');
  expect(document.body.textContent).not.toContain('选择导入目录');
  await store.create(false, { importDirectoryHandleId: 'folder' });
  expect(mcp.createGrant).not.toHaveBeenCalled();
});

it('额外目录由桌面选择，本次授权只传专用句柄，撤销后不会沿用目录', async () => {
  await watch();
  const selection = { handleId: 'folder-handle', displayPath: '/private/materials' };
  const pickMcpImportDirectory = vi.fn().mockResolvedValueOnce(null).mockResolvedValue(selection);
  vi.stubGlobal('makoDesktopFiles', { pickMcpImportDirectory });
  const local = grant({ allowEdit: true, local: true, allowImportDirectory: true, endpoint });
  mcp.createGrant.mockResolvedValueOnce({ ...receipt(true), grant: local, token: '' });
  await settings(session());
  await click('选择导入目录');
  expect(pickMcpImportDirectory).toHaveBeenCalledWith({ clientId: 'client' });
  expect(document.body.textContent).not.toContain('撤销选择');
  await click('选择导入目录');
  expect(document.body.textContent).toContain(selection.displayPath);
  expect(document.body.textContent).not.toContain(selection.handleId);
  await click('撤销选择');
  expect(document.body.textContent).not.toContain(selection.displayPath);
  await click('选择导入目录');
  await click('开启本机 MCP');
  expect(mcp.createGrant).toHaveBeenCalledWith('p', true, {
    local: true, allowLibrary: false, port: 27643, importDirectoryHandleId: selection.handleId,
  });
  expect(document.body.textContent).toContain('可读指定素材目录');
  expect(document.body.textContent).not.toContain(selection.displayPath);
  expect(JSON.stringify(store.state$.get())).not.toContain(selection.handleId);
  await click('关闭本机 MCP');
  expect(document.body.textContent).not.toContain(selection.displayPath);
  await click('开启本机 MCP');
  expect(mcp.createGrant).toHaveBeenLastCalledWith('p', true, { local: true, allowLibrary: false, port: 27643 });
});

it('关闭编辑或撤销现有授权会清空尚未签发的素材目录，目录失效时明确提示', async () => {
  const existing = grant();
  mcp.status.mockResolvedValue(status(existing));
  await watch();
  const selection = { handleId: 'folder-handle', displayPath: '/private/materials' };
  vi.stubGlobal('makoDesktopFiles', { pickMcpImportDirectory: vi.fn().mockResolvedValue(selection) });
  await settings(session());
  await click('选择导入目录');
  const toggle = document.querySelector<HTMLInputElement>('.app-settings input[role=switch]')!;
  await act(async () => { toggle.click(); });
  await act(async () => { toggle.click(); });
  expect(document.body.textContent).not.toContain(selection.displayPath);
  await click('选择导入目录');
  await click('撤销');
  expect(document.body.textContent).not.toContain(selection.displayPath);
  await click('选择导入目录');
  mcp.createGrant.mockRejectedValueOnce(new BackendError(403, {
    protocolVersion: '1', code: 'resourceUnauthorized', field: 'importDirectoryHandleId', message: 'expired',
  }));
  await click('开启本机 MCP');
  expect(document.body.textContent).toContain('请重新选择');
  expect(mcp.createGrant).toHaveBeenCalledTimes(1);
});

it('已关闭工程不接受晚到的专用目录选择结果', async () => {
  await watch();
  let finish!: (value: { handleId: string; displayPath: string }) => void;
  vi.stubGlobal('makoDesktopFiles', { pickMcpImportDirectory: () => new Promise(resolve => { finish = resolve; }) });
  const pending = store.pickImportDirectory();
  stop();
  finish({ handleId: 'expired', displayPath: '/former/project' });
  await expect(pending).resolves.toBeUndefined();
});

it('授权面板可暂停、恢复与断开，保留恢复点计数', async () => {
  mcp.status.mockResolvedValue(status(grant({ allowEdit: true, attached: true, checkpointCount: 2 })));
  await watch();
  await settings(session());
  expect(document.body.textContent).toContain('已创建 2 个恢复点');
  await click('暂停写入');
  expect(mcp.setPaused).toHaveBeenCalledWith('grant-001', true);
  expect(hasAttachedAgent(store.state$.get())).toBe(true);
  expect(document.body.textContent).toContain('写入已暂停');
  await click('恢复写入');
  expect(mcp.setPaused).toHaveBeenCalledWith('grant-001', false);
  await click('断开并撤销');
  expect(hasAttachedAgent(store.state$.get())).toBe(false);
});
