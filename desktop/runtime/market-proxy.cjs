'use strict';

const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { nodeRequestOnce } = require('./dict-proxy.cjs');

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 8;
const TIMEOUT_MS = 30_000;
const MAX_BYTES = 64 * 1024 * 1024;
const USER_AGENT = 'MakoKaraGenerator-MarketDownloader/1.0';

function validateMarketProxyUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return { ok: false, status: 400, error: '缺少 url 参数。' };
  }
  const url = URL.parse(rawUrl);
  if (!url) return { ok: false, status: 400, error: '无效的市场 URL。' };
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname))) {
    return { ok: false, status: 403, error: '仅允许通过 HTTPS（或本机回环 HTTP）访问市场。' };
  }
  if (url.username || url.password || url.hostname === '0.0.0.0' || url.hostname.startsWith('169.254.') ||
      url.hostname === '[::ffff:0:0]' || url.hostname.startsWith('[::ffff:a9fe:')) {
    return { ok: false, status: 403, error: '目标地址不在允许范围内。' };
  }
  return { ok: true, url };
}

async function fetchMarketWithElectron(net, url, init) {
  try {
    return await net.fetch(url, init);
  } catch (error) {
    // Electron 45 net.fetch cancels manual redirects without exposing Location.
    if (error.message !== 'Redirect was cancelled') throw error;
  }

  const { signal, ...options } = init;
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const request = net.request({ url, ...options });
    const abort = () => {
      request.abort();
      reject(signal.reason);
    };
    signal.addEventListener('abort', abort, { once: true });
    request.once('close', () => signal.removeEventListener('abort', abort));
    request.once('error', reject);
    request.once('redirect', (status, _method, location) => {
      resolve(new Response(null, { status, headers: { Location: location } }));
      request.abort();
    });
    request.once('response', response => {
      const { statusCode: status, headers } = response;
      const bodyless = options.method === 'HEAD' || [204, 205, 304].includes(status);
      if (bodyless) response.resume();
      resolve(new Response(bodyless ? null : Readable.toWeb(response), {
        status,
        headers: Object.entries(headers).map(([name, value]) => [name, Array.isArray(value) ? value.join(', ') : value]),
      }));
    });
    request.end();
  });
}

async function requestUpstream(url, method, signal, fetchImpl) {
  if (fetchImpl) {
    const response = await fetchImpl(url.href, {
      method, signal, redirect: 'manual', credentials: 'omit', headers: { 'User-Agent': USER_AGENT },
    });
    return {
      status: response.status,
      header: name => response.headers.get(name),
      body: response.body && Readable.fromWeb(response.body),
      decoded: true,
    };
  }
  const response = await nodeRequestOnce(url, signal, { method, userAgent: USER_AGENT });
  return {
    status: response.statusCode,
    header: name => response.headers[name],
    body: response,
    decoded: false,
  };
}

async function fetchMarket(url, method, signal, fetchImpl) {
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const upstream = await requestUpstream(url, method, signal, fetchImpl);
    const location = upstream.header('location');
    if (!REDIRECT_STATUSES.has(upstream.status) || !location) return upstream;
    upstream.body?.destroy();
    const next = URL.parse(location, url);
    const check = validateMarketProxyUrl(next?.href);
    if (!check.ok) throw new Error('上游重定向目标不安全或无效。');
    url = check.url;
  }
  throw new Error('下载重定向次数过多。');
}

function sendError(res, status, error) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify({ error }));
}

async function* limitBody(chunks) {
  let bytes = 0;
  for await (const chunk of chunks) {
    bytes += chunk.byteLength;
    if (bytes > MAX_BYTES) throw new Error('市场代理响应超过 64 MiB。');
    yield chunk;
  }
}

async function handleMarketProxyRequest(req, res, { fetchImpl } = {}) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'");
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD');
    return sendError(res, 405, '只允许 GET 和 HEAD 请求。');
  }
  const requestUrl = URL.parse(req.url, 'http://127.0.0.1');
  if (!requestUrl) return sendError(res, 400, '请求路径无效。');
  const check = validateMarketProxyUrl(requestUrl.searchParams.get('url'));
  if (!check.ok) return sendError(res, check.status, check.error);

  const abort = new AbortController();
  const deadline = AbortSignal.timeout(TIMEOUT_MS);
  const signal = AbortSignal.any([abort.signal, deadline]);
  const onClose = () => abort.abort();
  res.once('close', onClose);
  try {
    const upstream = await fetchMarket(check.url, req.method, signal, fetchImpl);
    const encoding = upstream.header('content-encoding');
    const length = upstream.decoded && req.method !== 'HEAD' && encoding && encoding !== 'identity'
      ? null
      : upstream.header('content-length');
    if (req.method === 'GET' && Number(length) > MAX_BYTES) {
      upstream.body?.destroy();
      return sendError(res, 413, '市场代理响应超过 64 MiB。');
    }
    const headers = { 'Content-Type': upstream.header('content-type') || 'application/octet-stream' };
    if (length) headers['Content-Length'] = length;
    if (!upstream.decoded && encoding) headers['Content-Encoding'] = encoding;
    res.writeHead(upstream.status, headers);
    if (req.method === 'HEAD' || !upstream.body) {
      upstream.body?.destroy();
      res.end();
      return;
    }
    await pipeline(upstream.body, limitBody, res, { signal });
  } catch (error) {
    if (res.destroyed) return;
    if (res.headersSent) res.destroy();
    else if (deadline.aborted) sendError(res, 504, '市场代理请求超时。');
    else sendError(res, 502, `代理拉取市场资源失败：${error.message}`);
  } finally {
    res.off('close', onClose);
  }
}

module.exports = { validateMarketProxyUrl, handleMarketProxyRequest, fetchMarketWithElectron };
