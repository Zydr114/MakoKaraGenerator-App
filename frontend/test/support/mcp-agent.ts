import { createServer } from 'node:net';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { expect } from 'vitest';
import type { McpCreateGrantResponse } from '../../src/protocol';

// 用临时回环端口隔离测试实例，避免撞上正在工作的用户实例。
export async function testMcpPort() {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const info = server.address();
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  if (!info || typeof info === 'string') throw new Error('未取得本机端口');
  return info.port;
}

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
  async function call(name: string, args: object) {
    const result = await rpc('tools/call', { name, arguments: args });
    if (result.isError) {
      const { code, failureCode, field } = result.structuredContent ?? {};
      throw new Error([name, code ?? 'failed', failureCode, field].filter(Boolean).join(' '));
    }
    return result;
  }
  return {
    initialize: () => rpc('initialize', {
      protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'integration', version: '1' },
    }),
    async invoke(name: string, args: object = {}) {
      return (await call(name, args)).structuredContent;
    },
    async frame(name: 'mako_frame' | 'mako_template_preview' | 'mako_review_frame' | 'mako_draft_sample' | 'mako_template_sample', args: object) {
      const result = await call(name, args);
      const block = result.content.find((part: { type: string }) => part.type === 'image');
      expect(block?.mimeType).toBe('image/png');
      const png = Buffer.from(block.data, 'base64');
      expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
      const pngSha256 = createHash('sha256').update(png).digest('hex');
      const pngWidth = png.readUInt32BE(16);
      const pngHeight = png.readUInt32BE(20);
      // 批注帧的 sourceSha256 属于工程输入。独立计算实际 PNG 指纹以对比画面。
      if (name !== 'mako_review_frame') {
        expect(result.structuredContent).toMatchObject({ sha256: pngSha256, width: pngWidth, height: pngHeight });
      }
      return { ...result.structuredContent, pngSha256, pngWidth, pngHeight };
    },
  };
}
