'use strict';

const assert = require('node:assert/strict');
const { EventEmitter, once } = require('node:events');
const fs = require('node:fs');
const { createServer } = require('node:http');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { Writable } = require('node:stream');
const { test } = require('node:test');
const { fetchMarketWithElectron, handleMarketProxyRequest, validateMarketProxyUrl } = require('./market-proxy.cjs');
const { startStaticWebServer } = require('./web-server.cjs');

async function listen(t, handler) {
  const server = createServer(handler).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  return `http://127.0.0.1:${server.address().port}`;
}

function marketRequest(baseUrl, url) {
  return `${baseUrl}/__mako/market-proxy?${new URLSearchParams({ url })}`;
}

async function proxyWithFetch(method, url, fetchImpl) {
  let status;
  const chunks = [];
  const headers = new Headers();
  const res = new Writable({ write(chunk, _encoding, done) { chunks.push(chunk); done(); } });
  res.setHeader = (name, value) => headers.set(name, value);
  res.writeHead = (code, values) => {
    status = code;
    res.headersSent = true;
    for (const [name, value] of Object.entries(values)) headers.set(name, value);
  };
  await handleMarketProxyRequest({ method, url: marketRequest('', url) }, res, { fetchImpl });
  return { status, headers, body: Buffer.concat(chunks), finished: res.writableFinished };
}

test('market proxy accepts HTTPS and loopback HTTP and rejects blocked hosts and protocols', () => {
  for (const url of [
    'https://example.com/catalog.json', 'https://example.com/packages/sparkle.json',
    'https://cdn.example.com/sparkle.mkfx?signature=123', 'http://127.0.0.1:1234/catalog.json',
    'http://localhost:1234/catalog.json', 'http://[::1]:1234/catalog.json',
  ]) {
    assert.equal(validateMarketProxyUrl(url).url.href, url);
  }
  for (const url of [
    'http://example.com/catalog.json', 'file:///tmp/catalog.json', 'ftp://localhost/catalog.json',
    'https://0.0.0.0/catalog.json', 'https://169.254.1.2/catalog.json', 'https://[::ffff:169.254.1.2]/catalog.json',
    'https://user:password@example.com/catalog.json',
  ]) {
    assert.equal(validateMarketProxyUrl(url).status, 403, url);
  }
  assert.equal(validateMarketProxyUrl(null).status, 400);
  assert.equal(validateMarketProxyUrl('not a URL').status, 400);
});

test('market proxy streams local HTTP and preserves HEAD through redirects', async t => {
  const methods = [];
  const body = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
  const upstream = await listen(t, (req, res) => {
    methods.push(req.method);
    if (req.url === '/download') {
      res.writeHead(302, { Location: '/sparkle.mkfx' }).end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': body.length }).end(body);
  });
  const proxy = await listen(t, handleMarketProxyRequest);
  const url = marketRequest(proxy, `${upstream}/download`);

  const get = await fetch(url);
  assert.equal(get.status, 200);
  assert.equal(get.headers.get('content-type'), 'application/zip');
  assert.equal(get.headers.get('content-length'), String(body.length));
  assert.deepEqual(Buffer.from(await get.arrayBuffer()), body);

  const head = await fetch(url, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('content-length'), String(body.length));
  assert.equal(await head.text(), '');
  assert.deepEqual(methods, ['GET', 'GET', 'HEAD', 'HEAD']);
});

test('market proxy rejects unsafe URLs and redirect destinations before issuing the request', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push(url);
    assert.equal(init.redirect, 'manual');
    return Response.redirect('https://169.254.1.2/catalog.json');
  };
  const invalid = await proxyWithFetch('GET', 'file:///tmp/catalog.json', fetchImpl);
  assert.equal(invalid.status, 403);
  const valid = 'https://example.com/catalog.json';
  assert.equal((await proxyWithFetch('POST', valid, fetchImpl)).status, 405);
  assert.deepEqual(calls, []);
  const redirect = await proxyWithFetch('GET', valid, fetchImpl);
  assert.equal(redirect.status, 502);
  assert.deepEqual(calls, [valid]);
});

test('market proxy enforces the size limit on declared and streamed response bodies', async () => {
  const maxBytes = 64 * 1024 * 1024;
  const fetchImpl = async url => url.endsWith('/declared')
    ? new Response(null, { headers: { 'Content-Length': String(maxBytes + 1) } })
    : new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(maxBytes + 1));
        controller.close();
      },
    }));
  assert.equal((await proxyWithFetch('GET', 'https://example.com/declared', fetchImpl)).status, 413);
  const streamed = await proxyWithFetch('GET', 'https://example.com/stream', fetchImpl);
  assert.equal(streamed.finished, false);
  assert.equal(streamed.body.length, 0);
});

test('Electron market proxy inspects redirects with net.request and fetches the validated target', async () => {
  const original = 'https://example.com/catalog.json';
  const redirected = 'https://cdn.example.com/catalog.json';
  const calls = [];
  const net = {
    async fetch(url, init) {
      calls.push(['fetch', url, init.method, init.redirect]);
      if (url === original) throw new Error('Redirect was cancelled');
      return new Response('{}', { headers: { 'Content-Type': 'application/json', 'Content-Length': '2' } });
    },
    request({ url, method, redirect }) {
      calls.push(['request', url, method, redirect]);
      const request = new EventEmitter();
      request.end = () => request.emit('redirect', 302, method, redirected);
      request.abort = () => request.emit('close');
      return request;
    },
  };
  const response = await proxyWithFetch('GET', original, (url, init) => fetchMarketWithElectron(net, url, init));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'application/json');
  assert.equal(response.headers.get('content-length'), '2');
  assert.equal(response.body.toString(), '{}');
  assert.deepEqual(calls, [
    ['fetch', original, 'GET', 'manual'],
    ['request', original, 'GET', 'manual'],
    ['fetch', redirected, 'GET', 'manual'],
  ]);
});

test('static web server requires same-origin market requests and supports the dict fetch fallback', async t => {
  const distRoot = fs.mkdtempSync(path.join(tmpdir(), 'mako-market-web-'));
  t.after(() => fs.rmSync(distRoot, { recursive: true, force: true }));
  const calls = [];
  const web = await startStaticWebServer({
    distRoot, port: 0,
    async dictFetch(url, { method }) {
      calls.push([url, method]);
      return new Response(null, { headers: { 'Content-Type': 'application/json', 'Content-Length': '2' } });
    },
  });
  t.after(web.close);
  const base = web.origins[0];
  const target = 'https://example.com/catalog.json';
  const url = marketRequest(base, target);
  assert.equal((await fetch(url)).status, 403);
  const headers = { 'Sec-Fetch-Site': 'same-origin', Origin: base };
  assert.equal((await fetch(url, { method: 'POST', headers })).status, 403);
  assert.equal((await fetch(url, { headers: { ...headers, Origin: 'http://other.example' } })).status, 403);
  assert.deepEqual(calls, []);
  const response = await fetch(url, { method: 'HEAD', headers });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'application/json');
  assert.equal(response.headers.get('content-length'), '2');
  assert.equal(await response.text(), '');
  assert.deepEqual(calls, [[target, 'HEAD']]);
});
