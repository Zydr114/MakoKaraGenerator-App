// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ObservableValue, type MakoClient } from '../../src/client';
import { revision, type McpGrantDto, type McpStatusResponse } from '../../src/protocol';
import { CollaborationPage } from '../../src/editor/collaboration/CollaborationPage';
import { hasAttachedAgent, McpGrantStore } from '../../src/editor/collaboration/mcp-grants';
import type { EditorSession } from '../../src/editor/session/editor-session';
import { AppBar, type AppBarProps } from '../../src/editor/shell/AppBar';
import { AppSettings } from '../../src/editor/shell/AppSettings';
import { installTheme } from '../../src/editor/theme/theme-store';

vi.mock('../../src/editor/shell/StatusChip', () => ({ StatusChip: () => null }));

const status = (...grants: McpGrantDto[]): McpStatusResponse => ({ protocolVersion: '1', grants });
const grant = (overrides: Partial<McpGrantDto> = {}): McpGrantDto => ({
  projectSessionId: 'p', grantId: 'grant-001', allowEdit: false, attached: false, checkpointCount: 0, paused: false,
  local: false, allowLibrary: false,
  expiresAtUtc: new Date(Date.now() + 60_000).toISOString(), ...overrides,
});
const token = 'mcp-secret-credential';
const endpoint = 'http://127.0.0.1:5180/mcp';
const receipt = (allowEdit: boolean) => ({ grant: grant({ allowEdit }), token, endpoint, protocolVersion: '1' as const });
const mcp = {
  status: vi.fn<MakoClient['mcp']['status']>(),
  createGrant: vi.fn<MakoClient['mcp']['createGrant']>(),
  setPaused: vi.fn<MakoClient['mcp']['setPaused']>(),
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
  mcp.createGrant.mockReset().mockImplementation(async (_, edit) => receipt(edit));
  mcp.setPaused.mockReset().mockImplementation(async (_, paused) => status(grant({
    attached: true, allowEdit: true, checkpointCount: 2, paused, lastEditRevision: revision('4'),
  })));
  mcp.revokeGrant.mockReset().mockResolvedValue(status());
  const client = { mcp, state$: new ObservableValue({ serverOffsetMs: 3000 }) } as unknown as MakoClient;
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

it('顶栏仅在 Agent 实际附着后才展示协作入口，断开后移除', async () => {
  const onPage = vi.fn();
  const props: AppBarProps = {
    page: 'picture', connection: 'ready', legacyEnabled: false, session: session(),
    renderDevice: {} as AppBarProps['renderDevice'], onPage, onBack: vi.fn(), onSave: vi.fn(), onClose: vi.fn(),
    onProjectSettings: vi.fn(), onAppSettings: vi.fn(), onAbout: vi.fn(),
  };
  const show = async () => act(async () => root.render(
    <AppBar {...props} collaborationConnected={hasAttachedAgent(store.state$.get())} />
  ));
  mcp.status.mockResolvedValueOnce(status(grant()));
  await watch();
  await show();
  expect(container.querySelector('[data-page=collaboration]')).toBeNull();
  mcp.status.mockResolvedValueOnce(status(grant({ attached: true })));
  await store.refresh();
  await show();
  await click('协作');
  expect(onPage).toHaveBeenCalledWith('collaboration');
  await store.refresh();
  await show();
  expect(container.querySelector('[data-page=collaboration]')).toBeNull();
});

it('免令牌授权从等待连接到协作都能复制 Pi 提示词，授权范围独立选择，关闭后移除入口', async () => {
  await watch();
  const copy = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
  const local = grant({ allowEdit: true, local: true, allowLibrary: true, endpoint, expiresAtUtc: new Date(0).toISOString() });
  mcp.createGrant.mockResolvedValueOnce({ ...receipt(true), grant: local, token: '' });
  const editor = session();
  await settings(editor);
  const switches = document.querySelectorAll<HTMLInputElement>('.app-settings input[role=switch]');
  expect(switches[1]!.disabled).toBe(true);
  await act(async () => { switches[0]!.click(); });
  await act(async () => { switches[1]!.click(); });
  await click('开启本机 MCP');
  expect(mcp.createGrant).toHaveBeenCalledWith('p', true, { local: true, allowLibrary: true });
  expect(document.body.textContent).not.toContain('有效至');
  expect(document.body.textContent).not.toContain('复制令牌');
  expect(document.body.textContent).toContain('等待连接');
  await click('复制 Pi 连接提示词');
  const prompt = copy.mock.calls[0]![0];
  for (const term of [endpoint, 'Streamable HTTP', '无需令牌', 'mako_attach', 'mako_status', 'mako_describe', '等待']) {
    expect(prompt).toContain(term);
  }
  expect(prompt).not.toContain(local.grantId);
  expect(prompt).not.toContain(token);
  mcp.status.mockResolvedValue(status({ ...local, attached: true }));
  await act(async () => { await store.refresh(); });
  await act(async () => root.render(<CollaborationPage session={editor} store={store} onBack={vi.fn()} onSettings={vi.fn()} />));
  await click('复制 Pi 连接提示词');
  expect(copy.mock.calls[1]![0]).toBe(prompt);
  await click('关闭本机 MCP');
  expect(hasAttachedAgent(store.state$.get())).toBe(false);
});

it('设置默认只读，令牌可复制、按需显隐，切出面板后不可找回', async () => {
  await watch();
  const copy = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
  const editor = session(true);
  await settings(editor);
  expect(document.querySelector<HTMLInputElement>('.app-settings input[role=switch]')?.disabled).toBe(true);
  await click('创建兼容令牌');
  expect(mcp.createGrant).toHaveBeenCalledWith('p', false);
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

it('显式允许编辑后才能签发可写授权，独立协作页显示修订、恢复点与断开操作', async () => {
  await watch();
  const editor = session();
  await settings(editor);
  await act(async () => { document.querySelector<HTMLInputElement>('.app-settings input[role=switch]')!.click(); });
  await click('创建兼容令牌');
  expect(mcp.createGrant).toHaveBeenCalledWith('p', true);
  expect(hasAttachedAgent(store.state$.get())).toBe(false);
  mcp.status.mockResolvedValue(status(grant({ allowEdit: true, attached: true, checkpointCount: 2 })));
  await act(async () => { await store.refresh(); });
  await act(async () => root.render(
    <CollaborationPage session={editor} store={store} onBack={vi.fn()} onSettings={vi.fn()} />
  ));
  expect(container.textContent).toContain('修订 5');
  expect(container.textContent).toContain('已创建 2 个恢复点');
  expect(container.textContent).toContain('从备份恢复');
  await click('暂停写入');
  expect(mcp.setPaused).toHaveBeenCalledWith('grant-001', true);
  expect(hasAttachedAgent(store.state$.get())).toBe(true);
  expect(container.textContent).toContain('写入已暂停');
  expect(container.textContent).toContain('Agent 可以继续读取工程');
  expect(container.textContent).toContain('Agent 最近修改 · 修订 4');
  await click('恢复写入');
  expect(mcp.setPaused).toHaveBeenCalledWith('grant-001', false);
  expect(container.textContent).not.toContain('写入已暂停');
  await click('断开并撤销');
  expect(hasAttachedAgent(store.state$.get())).toBe(false);
});
