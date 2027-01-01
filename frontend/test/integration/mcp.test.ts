// 用发布版 Server 和 GUI 实际使用的 EditorSession 验证跨来源编辑与事件刷新。
import { expect, it, vi } from 'vitest';
import { MakoClient, MemoryIdentityStore } from '../../src/client';
import { EditorSession } from '../../src/editor/session/editor-session';
import type { McpCreateGrantResponse } from '../../src/protocol';
import { startTestBackend } from '../support/backend';
import { makeWav } from '../support/fixtures';

// 无状态 Streamable HTTP 兼容握手。密钥只出现在请求头中，不进入测试断言或日志。
function agent({ endpoint, token }: McpCreateGrantResponse) {
  let id = 0;
  async function rpc(method: string, params: object) {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + token, 'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2025-11-25',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }),
      signal: AbortSignal.timeout(15_000),
    });
    expect(response.status).toBe(200);
    const text = await response.text();
    const data = text.split(/\r?\n/).find(line => line.startsWith('data:') && line.slice(5).trim());
    const message = JSON.parse(data ? data.slice(5) : text);
    expect(message.error).toBeUndefined();
    expect(message.id).toBe(id);
    return message.result;
  }
  return {
    initialize: () => rpc('initialize', {
      protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'integration', version: '1' },
    }),
    async invoke(name: string, args: object = {}) {
      const result = await rpc('tools/call', { name, arguments: args });
      if (result.isError) throw new Error(name + ' failed: ' + result.structuredContent?.code);
      return result.structuredContent;
    },
  };
}

it('同机 Agent 读未保存的歌词并移动单句，GUI 自动刷新、一次撤销并保留轮前恢复点', async () => {
  const backend = await startTestBackend('mcp');
  let client: MakoClient | undefined;
  let session: EditorSession | undefined;
  try {
    client = await MakoClient.connect(backend.provider, { identityStore: new MemoryIdentityStore(), environment: null });
    const audio = await client.assets.upload(new Blob([makeWav(5)]), { fileName: 'clip.wav' });
    const lyrics = await client.assets.upload(new Blob(['[00:00.50]hello\n']), { fileName: 'clip.lrc' });
    const { projectSessionId: id } = await client.projects.create({
      name: 'MCP test', audioAssetId: audio.assetId, lyricsAssetId: lyrics.assetId,
      composition: { frameRateNumerator: 30, frameRateDenominator: 1 }, splitRule: 1,
    });
    session = await EditorSession.attach(client, id);
    const branchId = (await client.projects.branches(id, session.latestRevision)).primaryBranchId;
    const lineId = (await client.projects.allLines(id, branchId, session.latestRevision))[0]!.id;
    const first = await session.command({ type: 'lyrics.setLineText', target: { branchId, lineId }, text: 'unsaved' });
    expect(first?.changed).toBe(true);
    const grant = await client.mcp.createGrant(id, true);
    const remote = agent(grant);
    await remote.initialize();
    expect((await client.mcp.status()).grants[0]?.attached).toBe(false);
    const { bindingId, project } = await remote.invoke('mako_attach');
    const base = { bindingId, expectedRevision: first!.projectRevision };
    expect(project.projectRevision).toBe(base.expectedRevision);
    const window = await remote.invoke('mako_project_read', { ...base, view: 'lyrics', branchId });
    expect(window.lines[0].text).toBe('unsaved');
    const { roundId, checkpointId } = await remote.invoke('mako_round_begin', { ...base, operationId: 'begin' });
    const transform = { offsetXRatio: 0, offsetYRatio: -0.04, rotationDegrees: 0, scale: 1 };
    const changed = await remote.invoke('mako_edit', {
      ...base, roundId, operationId: 'move',
      edits: [{ type: 'orchestration.setLineLocalTransform', branchId, lineId, transform }],
    });
    await vi.waitFor(() => expect(session!.state.summary.projectRevision).toBe(changed.projectRevision), { timeout: 10_000 });
    const read = () => client!.projects.lineLocalTransform(id, session!.latestRevision, branchId, lineId);
    expect((await read()).transform).toEqual(transform);
    const stopped = await client.mcp.setPaused(grant.grant.grantId, true);
    expect(stopped.grants[0]).toMatchObject({ attached: true, paused: true, lastEditRevision: changed.projectRevision });
    expect((await session.undo())?.changed).toBe(true);
    expect((await read()).transform).toBeNull();
    expect((await client.mcp.revokeGrant(grant.grant.grantId)).grants).toEqual([]);
    expect((await client.recoveryCandidates()).candidates.some(c => c.recoveryId === checkpointId)).toBe(true);
  } finally {
    session?.dispose();
    client?.dispose();
    await backend.stop();
  }
});
