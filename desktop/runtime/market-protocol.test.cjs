'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { createDesktopMarketController, findMarketDeepLinkInArgv, parseMarketDeepLink } = require('./market-protocol.cjs');

const catalog = 'https://example.com/catalog.json?channel=nightly&format=1';
const install = (params = {}) => new URLSearchParams({ catalog, packageId: 'test.sparkle', slug: 'sparkle 夜', ...params });
const link = `makokara://market/install?${install()}`;
const expected = { kind: 'market-install', catalogUrl: catalog, packageId: 'test.sparkle', slug: 'sparkle 夜' };

test('market deep links decode parameters and accept both install paths', () => {
  assert.deepEqual(parseMarketDeepLink(link), expected);
  assert.deepEqual(parseMarketDeepLink(`MAKOKARA:///market/install?${install()}`), expected);
  for (const host of ['127.0.0.1', 'localhost', '[::1]']) {
    const catalogUrl = `http://${host}:1234/catalog.json`;
    assert.deepEqual(parseMarketDeepLink(`makokara://market/install?${install({ catalog: catalogUrl })}`), {
      ...expected, catalogUrl,
    });
  }
  for (const url of [
    undefined, 'bad-url', 'makokara://market/install', link.replace('makokara:', 'https:'),
    link.replace('/install', '/open'), link.replace('://market', '://other'),
    ...[{ catalog: 'http://example.com/catalog.json' }, { catalog: 'file:///catalog.json' }, { packageId: '' }, { slug: ' ' }]
      .map(params => `makokara://market/install?${install(params)}`),
  ]) {
    assert.equal(parseMarketDeepLink(url), null, String(url));
  }
});

test('market argv search returns the first valid deep link', () => {
  const later = `makokara://market/install?${install({ slug: 'later' })}`;
  assert.deepEqual(findMarketDeepLinkInArgv(['electron', 'makokara://market/install', link, later]), expected);
  assert.equal(findMarketDeepLinkInArgv(['electron', '--launch-config']), null);
});

test('market controller delivers the latest pending link then pushes hot links to a ready renderer', () => {
  const sends = [];
  let win;
  const controller = createDesktopMarketController({ app: {}, getWindow: () => win });
  controller.handleArgv(['electron', link]);
  win = { isDestroyed: () => false, webContents: { send: (...args) => sends.push(args) } };
  controller.handleUrl(`makokara://market/install?${install({ slug: 'pending' })}`);
  controller.handleUrl('invalid');
  assert.deepEqual(sends, []);
  assert.deepEqual(controller.consumePendingDeepLink(), { ...expected, slug: 'pending' });
  assert.equal(controller.consumePendingDeepLink(), null);

  controller.handleArgv([link]);
  assert.deepEqual(sends, [['mako-market:deep-link', expected]]);
  controller.resetRendererReady();
  controller.handleUrl(link);
  assert.equal(sends.length, 1);
  assert.deepEqual(controller.consumePendingDeepLink(), expected);
  win.isDestroyed = () => true;
  controller.handleUrl(link);
  assert.equal(sends.length, 1);
  assert.deepEqual(controller.consumePendingDeepLink(), expected);
});

test('Linux market registration writes a launcher and checks the xdg-mime default', t => {
  const home = fs.mkdtempSync(path.join(tmpdir(), 'mako-market-protocol-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const targetPath = path.join(home, 'MakoKara Generator.AppImage');
  fs.writeFileSync(targetPath, '', { mode: 0o755 });
  const applications = path.join(home, '.local/share/applications');
  const launcher = path.join(applications, 'makokara-generator.desktop');
  const mime = 'x-scheme-handler/makokara';
  let defaultApp = 'other.desktop';
  const calls = [];
  const controller = createDesktopMarketController({
    app: {}, platform: 'linux', env: { HOME: home, APPIMAGE: targetPath },
    execFileSync(command, args) {
      calls.push([command, args]);
      if (args[0] === 'default') defaultApp = args[1];
      if (args[0] === 'query') return `${defaultApp}\n`;
    },
  });
  const before = controller.getProtocolStatus();
  assert.equal(before.canRegister, true);
  assert.equal(before.registered, false);
  assert.deepEqual(calls, []);
  const { detail, ...after } = controller.registerProtocol();
  assert.equal(typeof detail, 'string');
  assert.deepEqual(after, { scheme: 'makokara', platform: 'linux', registered: true, canRegister: true, targetPath });
  const content = fs.readFileSync(launcher, 'utf8');
  const expectedExec = targetPath.replace(/\\/g, '\\\\\\\\');
  assert.ok(content.includes(`Exec="${expectedExec}" %U\n`));
  assert.ok(content.includes(`MimeType=${mime};\n`));
  assert.ok(content.includes('NoDisplay=false\n'));
  assert.deepEqual(calls, [
    ['xdg-mime', ['default', 'makokara-generator.desktop', mime]],
    ['update-desktop-database', [applications]],
    ['xdg-mime', ['query', 'default', mime]],
  ]);
  defaultApp = 'other.desktop';
  assert.equal(controller.getProtocolStatus().registered, false);
});

test('Windows registration and status use the same packaged or development arguments', () => {
  for (const isPackaged of [true, false]) {
    const args = isPackaged ? ['makokara'] : ['makokara', process.execPath, [path.resolve(process.argv[1])]];
    let registered = false;
    const controller = createDesktopMarketController({
      platform: 'win32', app: {
        isPackaged,
        setAsDefaultProtocolClient(...actual) { assert.deepEqual(actual, args); registered = true; },
        isDefaultProtocolClient(...actual) { assert.deepEqual(actual, args); return registered; },
      },
    });
    assert.equal(controller.getProtocolStatus().registered, false);
    controller.registerStartupProtocol();
    assert.equal(controller.getProtocolStatus().registered, true);
    registered = false;
    assert.equal(controller.registerProtocol().registered, true);
  }
});

test('market external links are limited to HTTP and HTTPS', async () => {
  const urls = [];
  const controller = createDesktopMarketController({
    app: {}, shell: { async openExternal(url) { urls.push(url); } },
  });
  assert.throws(() => controller.openExternal('file:///catalog.json'), /HTTP/);
  assert.throws(() => controller.openExternal('makokara://market/install'), /HTTP/);
  await controller.openExternal('https://example.com');
  await controller.openExternal('http://localhost:1234');
  assert.deepEqual(urls, ['https://example.com/', 'http://localhost:1234/']);
});
