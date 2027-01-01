import { expect } from 'vitest';
import type { McpCreateGrantResponse } from '../../src/protocol';

// 无状态 Streamable HTTP 兼容握手。密钥只出现在请求头中，不进入测试断言或日志。
export function agent({ endpoint, token }: McpCreateGrantResponse, timeoutMs = 15_000) {
  let id = 0;
  async function rpc(method: string, params: object) {
    const requestId = ++id;
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2025-11-25',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: requestId, method, params }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    expect(response.status).toBe(200);
    const text = await response.text();
    const data = text.split(/\r?\n/).find(line => line.startsWith('data:') && line.slice(5).trim());
    const message = JSON.parse(data ? data.slice(5) : text);
    expect(message.error).toBeUndefined();
    expect(message.id).toBe(requestId);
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
