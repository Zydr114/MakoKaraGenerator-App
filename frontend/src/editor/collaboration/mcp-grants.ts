import { BackendError, ObservableValue, type MakoClient } from '../../client';
import type { McpCreateGrantResponse, McpGrantDto, McpStatusResponse } from '../../protocol';

export interface McpState {
  grants: McpGrantDto[];
  port?: number;
  portConflict?: boolean;
  status: 'loading' | 'ready' | 'unavailable';
  busy: boolean;
  error?: string;
}

export const DEFAULT_MCP_PORT = 27643;
const initialState: McpState = { grants: [], status: 'loading', busy: false };
export const NO_MCP = new ObservableValue(initialState);
export const hasAttachedAgent = (state: McpState) =>
  state.status === 'ready' && state.grants.some(grant => grant.attached);

type GrantOptions = Parameters<MakoClient['mcp']['createGrant']>[2];

/** 每个打开的工程独立观察授权。凭证仅随创建结果交给设置面板，不进入可订阅状态。 */
export class McpGrantStore {
  readonly state$ = new ObservableValue(initialState);
  private timer?: ReturnType<typeof setTimeout>;
  private request: AbortController | undefined;
  private generation = 0;
  private watching = false;

  constructor(private readonly client: MakoClient, readonly projectSessionId: string) {}

  get collaboration() { return this.client.collaboration; }

  watch() {
    this.watching = true;
    void this.refresh();
    window.addEventListener('focus', this.refresh);
    return () => {
      window.removeEventListener('focus', this.refresh);
      this.watching = false;
      this.cancelRead();
      this.state$.set(initialState);
    };
  }

  private cancelRead() {
    this.generation++;
    clearTimeout(this.timer);
    this.request?.abort();
    this.request = undefined;
  }

  private update(state: McpState) {
    const now = Date.now() + this.client.state$.get().serverOffsetMs;
    const grants = state.grants.filter(g => g.projectSessionId === this.projectSessionId && (g.local || Date.parse(g.expiresAtUtc) > now));
    this.state$.set({ ...state, grants });
    // 未授权时不在后台轮询。仅真实附着状态可以打开画面批注。
    if (grants.length || state.status === 'unavailable') {
      const expiry = Math.min(...grants.filter(g => !g.local).map(g => Date.parse(g.expiresAtUtc) - now));
      this.timer = setTimeout(this.refresh, Math.min(expiry, state.status === 'unavailable' ? 5000 : 2000));
    }
  }

  refresh = async () => {
    if (!this.watching || this.state$.get().busy || this.request) return;
    this.cancelRead();
    const generation = this.generation;
    this.request = new AbortController();
    try {
      const { grants, port } = await this.client.mcp.status(this.request.signal);
      if (generation === this.generation) this.update({ ...this.state$.get(), grants, port, status: 'ready' });
    } catch {
      // 状态未知时保留撤销入口，但不能继续显示已连接。
      if (generation === this.generation) this.update({ ...this.state$.get(), status: 'unavailable' });
    } finally {
      if (generation === this.generation) this.request = undefined;
    }
  };

  async pickSaveTarget(name: string, currentPath?: string) {
    const { clientId } = this.client.state$.get();
    if (!clientId || !window.makoDesktopFiles) return;
    return window.makoDesktopFiles.pickSaveProject({
      clientId, defaultName: name, ...(currentPath ? { currentPath } : {}), title: '选择 Agent 可保存的工程位置',
    });
  }

  async pickImportDirectory() {
    const { clientId } = this.client.state$.get();
    if (!this.watching || !clientId || !window.makoDesktopFiles?.pickMcpImportDirectory) return;
    const directory = await window.makoDesktopFiles.pickMcpImportDirectory({ clientId });
    const { status, busy, grants } = this.state$.get();
    if (this.watching && this.client.state$.get().clientId === clientId && status === 'ready' &&
        !busy && !grants.some(g => g.allowEdit)) return directory;
  }

  async create(allowEdit: boolean, options?: GrantOptions): Promise<McpCreateGrantResponse | undefined> {
    const { grants, busy, status } = this.state$.get();
    if (!this.watching || busy || status !== 'ready' || (allowEdit && grants.some(g => g.allowEdit))) return;
    const { local, allowLibrary, allowNetwork, allowSave, saveTargetHandleId, importDirectoryHandleId } = options ?? {};
    if ((allowNetwork && !allowLibrary) || (local && grants.some(g => g.local)) ||
        (saveTargetHandleId != null && !allowSave) || (!allowEdit && (allowLibrary || allowSave || importDirectoryHandleId != null))) return;
    this.cancelRead();
    const generation = this.generation;
    this.state$.set({ grants, status, busy: true, port: this.state$.get().port ?? DEFAULT_MCP_PORT });
    try {
      const result = options
        ? await this.client.mcp.createGrant(this.projectSessionId, allowEdit, options)
        : await this.client.mcp.createGrant(this.projectSessionId, allowEdit);
      if (generation !== this.generation) return;
      this.update({ grants: [...grants, result.grant], busy: false, status: 'ready', port: Number(new URL(result.endpoint).port) });
      if (result.grant.projectSessionId === this.projectSessionId) return result;
    } catch (error) {
      if (generation === this.generation && error instanceof BackendError && error.field === 'importDirectoryHandleId') {
        this.update({ ...this.state$.get(), busy: false, error: '无法使用所选的导入目录。请重新选择，或撤销选择后使用临时投递目录。' });
        return;
      }
      if (generation === this.generation && error instanceof BackendError && error.field === 'port') {
        this.update({ ...this.state$.get(), busy: false, portConflict: true,
          error: '此端口不可用。请改用其他端口，或先关闭正在使用该端口的授权。' });
        return;
      }
      if (generation === this.generation) this.reconcile(
        error instanceof BackendError && error.code === 'sessionConflict' ? '已有工程正在使用本机 MCP 或已授权编辑，请关闭原授权后重试。'
          : '无法确认授权结果。请检查已有授权，撤销多余的授权后重试。');
    }
  }

  revoke(grantId: string) {
    return this.changeGrant(grantId, () => this.client.mcp.revokeGrant(grantId), '无法确认是否已撤销，请检查授权状态。');
  }

  setPaused(grantId: string, paused: boolean) {
    const { grants, status } = this.state$.get();
    const grant = grants.find(g => g.grantId === grantId);
    if (status !== 'ready' || !grant?.allowEdit || grant.paused === paused) return;
    return this.changeGrant(grantId, () => this.client.mcp.setPaused(grantId, paused),
      '无法确认写入权限是否已更改，请检查授权状态。');
  }

  async respond(grantId: string, pendingRequestId: string, accept: boolean, draft?: {
    draftId: string; expectedDraftRevision: string;
  }): Promise<boolean> {
    const { grants, status } = this.state$.get();
    const pending = grants.find(g => g.grantId === grantId && g.attached)?.pendingRequest;
    if (status !== 'ready' || !pending || pending.requestId !== pendingRequestId) return false;
    const result = await this.changeGrant(grantId,
      () => this.client.mcp.respond(grantId, { pendingRequestId, accept, ...draft }),
      '无法确认处理结果，请核对工程和授权状态。');
    const current = result?.grants.find(g => g.grantId === grantId && g.projectSessionId === this.projectSessionId);
    return !!current?.attached && !current.pendingRequest && (!accept || pending.action === 'shareDraft' || current.paused);
  }

  private async changeGrant(grantId: string, change: () => Promise<McpStatusResponse>, error: string) {
    const { grants, busy, status } = this.state$.get();
    if (!this.watching || busy || !grants.some(g => g.grantId === grantId)) return;
    this.cancelRead();
    const generation = this.generation;
    this.state$.set({ grants, status, busy: true, port: this.state$.get().port ?? DEFAULT_MCP_PORT });
    try {
      const result = await change();
      if (generation !== this.generation) return;
      this.update({ grants: result.grants, port: result.port, busy: false, status: 'ready' });
      return result;
    } catch {
      if (generation === this.generation) this.reconcile(error);
    }
  }

  private reconcile(error: string) {
    this.state$.set({ ...this.state$.get(), busy: false, status: 'unavailable', error });
    void this.refresh();
  }
}
