import { createHash } from 'node:crypto';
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
    async frame(name: 'mako_frame' | 'mako_template_preview' | 'mako_review_frame', args: object) {
      const result = await call(name, args);
      const block = result.content.find((part: { type: string }) => part.type === 'image');
      expect(block?.mimeType).toBe('image/png');
      const png = Buffer.from(block.data, 'base64');
      expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
      const pngSha256 = createHash('sha256').update(png).digest('hex');
      const pngWidth = png.readUInt32BE(16);
      const pngHeight = png.readUInt32BE(20);
      // 审片的 sha256 属于固定视频。独立计算解码后 PNG 的指纹，避免拿容器差异当成画面变化。
      if (name !== 'mako_review_frame') {
        expect(result.structuredContent).toMatchObject({ sha256: pngSha256, width: pngWidth, height: pngHeight });
      }
      return { ...result.structuredContent, pngSha256, pngWidth, pngHeight };
    },
  };
}
