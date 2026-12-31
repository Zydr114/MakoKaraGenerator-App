import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MakoClient } from '../../src/client';
import { resolveStoredLibrarySection } from '../../src/editor/library/LibraryPage';
import { ComponentLibraryStore } from '../../src/editor/library/component-library-store';
import { MARKET_SDK_CAPABILITIES, marketPackageIncompatibility } from '../../src/editor/market/market-compatibility';
import { MarketInstallNotice } from '../../src/editor/market/MarketInstallNotice';
import { MarketCard } from '../../src/editor/market/MarketCard';
import { MarketDetailPreview, MarketDetailSpecs } from '../../src/editor/market/MarketDetailDialog';
import { MarketVideoCoordinator } from '../../src/editor/market/market-view-state';
import {
  downloadVerifiedArchive, fetchMarketCatalog, isSafeHttpUrl, normalizeMarketCatalog, openMarketExternalUrl,
} from '../../src/editor/market/market-client';
import { MarketFavoritesStore } from '../../src/editor/market/market-favorites';
import { findPackageInCatalog, installedPackagesMap, installMarketPackage, loadDeepLinkPackage } from '../../src/editor/market/market-installer';
import {
  isOfficialCatalogUrl, MarketSourcesStore, normalizeCatalogUrl, OFFICIAL_MARKET_CATALOG_URL, OFFICIAL_MARKET_SOURCE,
} from '../../src/editor/market/market-sources';
import { MarketStore } from '../../src/editor/market/market-store';
import type { MarketCatalogV1, MarketDeepLinkInstallRequest, MarketPackageDetailV1, MarketPackageSummary } from '../../src/editor/market/market-types';
import type { EffectPackageExport, EffectPackageInspectResponse, ScriptConfigurationSummary } from '../../src/protocol';

const SHA256_ABC = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';

function memoryStorage() {
  const values = new Map<string, string>();
  return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => void values.set(key, value) };
}

function samplePackage(slug = 'spark', site = 'https://mkfx.talium.site'): MarketPackageSummary {
  return {
    slug, packageId: `test.${slug}`, name: slug, summary: '效果简介', version: '1.0.0', revision: 'rev1',
    packageVersion: 3, sdkVersion: '2.10.0', shaderProfile: 'skia-ganesh-3.119.4-v2', category: 'controller', tags: [], author: { name: 'Test' },
    license: 'MIT', verified: true, transparentSafe: true, requires: [], exportKinds: ['controller'], parameterCount: 0,
    media: { coverUrl: null, previewVideoUrl: null, transparentPreviewVideoUrl: null },
    archive: { fileName: `${slug}.mkfx`, url: `${site}/archive/${slug}.mkfx`, sizeBytes: 3, sha256: SHA256_ABC },
    links: { detailPageUrl: `${site}/packages/${slug}`, detailApiUrl: `${site}/api/v1/packages/${slug}.json`, sourceUrl: site, installUri: 'makokara://market/install' },
  };
}

function catalog(...packages: MarketPackageSummary[]): MarketCatalogV1 {
  return {
    schemaVersion: 1, marketId: 'test', name: '测试市场', description: '', generatedAt: '2026-12-06T00:00:00Z',
    siteUrl: 'https://example.com', apiBaseUrl: 'https://example.com/api/v1', repositoryUrl: 'https://example.com/repo',
    sdkCompatibility: { packageVersion: 3, minSdkVersion: '2.0.0' },
    categories: [], totalCount: packages.length, packages,
  };
}

function detail(pkg: MarketPackageSummary): MarketPackageDetailV1 {
  return {
    ...pkg, schemaVersion: 1, description: '效果包详情', previewNotes: null,
    emitters: [], exports: [], parameters: [], files: [], readmeMarkdown: null,
  };
}

function proxyFetch(responses: Record<string, () => Response | Promise<Response>>) {
  return vi.fn<typeof fetch>(async (request) => {
    const url = new URL(String(request), 'http://localhost');
    expect(url.pathname).toBe('/__mako/market-proxy');
    const target = url.searchParams.get('url') ?? '';
    const respond = responses[target];
    if (!respond) throw new Error(`未知的市场请求 ${target}`);
    return respond();
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function componentLibrary(pkg: MarketPackageSummary) {
  const exp: EffectPackageExport = {
    id: 'spark', name: '闪光', kind: 'controller', parameterIds: [], bindingKinds: [], declaration: {},
  };
  const inspected: EffectPackageInspectResponse = {
    packageId: pkg.packageId, packageRevision: pkg.revision, name: pkg.name, version: pkg.version,
    reference: { kind: 'asset', packageId: pkg.packageId, packageRevision: pkg.revision, packageAssetId: 'uploaded' },
    manifest: {}, manifestJson: '{}', structureValid: true, parameters: [], exports: [exp],
    bindingKinds: [], inputs: [], files: [], diagnostics: [], protocolVersion: '1',
  };
  const components = new ComponentLibraryStore({} as MakoClient);
  const inspect = vi.spyOn(components, 'inspectPackageFile').mockResolvedValue(inspected);
  const importPackage = vi.spyOn(components, 'importPackage').mockImplementation(async () => {
    components.state$.update((state) => ({ ...state, selection: { kind: 'component', configurationId: 'new-component' } }));
    return 1;
  });
  return { components, inspect, inspected, importPackage, exp };
}

afterEach(() => vi.unstubAllGlobals());

describe('市场源', () => {
  it.each([
    [' mkfx.talium.site ', OFFICIAL_MARKET_CATALOG_URL],
    ['https://example.com/market/', 'https://example.com/market/api/v1/catalog.json'],
    ['https://example.com/custom.json?version=1', 'https://example.com/custom.json?version=1'],
    ['https://example.com/folder/catalog.json', 'https://example.com/folder/catalog.json'],
    ['example.com:8443', 'https://example.com:8443/api/v1/catalog.json'],
    ['localhost:4100', 'http://localhost:4100/api/v1/catalog.json'],
    ['http://127.0.0.1:4100/index.json', 'http://127.0.0.1:4100/index.json'],
    ['http://[::1]:4100', 'http://[::1]:4100/api/v1/catalog.json'],
  ])('规范化地址 %s', (input, expected) => {
    expect(normalizeCatalogUrl(input)).toBe(expected);
  });

  it.each(['http://example.com', 'ftp://example.com/catalog.json', 'file:///catalog.json', 'ftp:21'])('拒绝地址 %s', (input) => {
    expect(() => normalizeCatalogUrl(input)).toThrow(/HTTPS/);
  });

  it('按规范化地址识别官方源', () => {
    expect(isOfficialCatalogUrl(' MKFX.talium.site/ ')).toBe(true);
    expect(isOfficialCatalogUrl('https://mkfx.talium.site/custom.json')).toBe(false);
    expect(isOfficialCatalogUrl('')).toBe(false);
  });

  it('官方源常驻首位，自定义源去重并持久化添加和删除', () => {
    const storage = memoryStorage();
    const sources = new MarketSourcesStore(storage);
    const listener = vi.fn();
    sources.state$.subscribe(listener);
    expect(sources.state).toEqual([OFFICIAL_MARKET_SOURCE]);
    sources.remove('official');
    expect(listener).not.toHaveBeenCalled();

    const source = sources.add('example.com/market');
    const named = sources.add('localhost:4100', ' 测试源 ');
    expect(source).toMatchObject({ name: 'example.com', official: false });
    expect(named.name).toBe('测试源');
    expect(listener).toHaveBeenLastCalledWith([OFFICIAL_MARKET_SOURCE, source, named]);
    expect(() => sources.add('https://example.com/market/api/v1/catalog.json')).toThrow(/已存在/);
    expect(() => sources.add('mkfx.talium.site')).toThrow(/已存在/);
    expect(JSON.parse(storage.getItem('mako.market.sources.v1')!)).toEqual([source, named]);

    const restored = new MarketSourcesStore(storage);
    expect(restored.state).toEqual([OFFICIAL_MARKET_SOURCE, source, named]);
    restored.remove(source.id);
    expect(new MarketSourcesStore(storage).state).toEqual([OFFICIAL_MARKET_SOURCE, named]);
  });
});

describe('市场请求', () => {
  it.each([{ schemaVersion: 2, packages: [] }, { schemaVersion: 1, packages: {} }, null])('拒绝无效目录 %j', async (body) => {
    const fetchImpl = proxyFetch({ [OFFICIAL_MARKET_CATALOG_URL]: () => Response.json(body) });
    await expect(fetchMarketCatalog(OFFICIAL_MARKET_CATALOG_URL, { fetchImpl })).rejects.toThrow(/目录格式/);
  });

  it('按规范化目录与非法可选字段平滑归一化目录，拒绝畸形详情', async () => {
    const pkg = samplePackage();
    const normalized = normalizeMarketCatalog({
      ...catalog({ ...pkg, uses: ['cursor', 'cursor', ''], looks: ['spark', 123 as unknown as string] }),
      taxonomy: {
        uses: { cursor: { label: ' 扫字轨迹 ', aliases: ['扫字线', ''] }, bad: { label: '' } },
        looks: { spark: { label: '火花', aliases: [] } },
      },
      collections: [
        { id: 'c1', title: ' 选集一 ', summary: '描述', slugs: [pkg.slug, pkg.slug, 'missing'] },
        { id: 'empty', title: '空选集', summary: '', slugs: ['missing'] },
        { id: 'c1', title: '重复 ID', summary: '', slugs: [pkg.slug] },
      ],
    });
    expect(normalized.taxonomy).toEqual({
      uses: { cursor: { label: '扫字轨迹', aliases: ['扫字线'] } },
      looks: { spark: { label: '火花', aliases: [] } },
    });
    expect(normalized.collections).toEqual([{ id: 'c1', title: '选集一', summary: '描述', slugs: [pkg.slug] }]);
    expect(normalized.packages[0]?.uses).toEqual(['cursor']);
    expect(normalized.packages[0]?.looks).toEqual(['spark']);
    expect(isSafeHttpUrl('https://mkfx.talium.site')).toBe(true);
    expect(isSafeHttpUrl('javascript:alert(1)')).toBe(false);
  });

  it('通过代理下载并校验归档，保留字节和备用文件名', async () => {
    const pkg = samplePackage();
    pkg.archive = { ...pkg.archive, fileName: '', sha256: SHA256_ABC.toUpperCase() };
    const fetchImpl = proxyFetch({ [pkg.archive.url]: () => new Response('abc') });
    const { signal } = new AbortController();
    const file = await downloadVerifiedArchive(pkg, { fetchImpl, signal });
    expect(fetchImpl).toHaveBeenCalledWith(`/__mako/market-proxy?url=${encodeURIComponent(pkg.archive.url)}`, { signal });
    expect(file).toBeInstanceOf(File);
    expect(file).toMatchObject({ name: 'spark.mkfx', type: 'application/octet-stream', size: 3 });
    expect(await file.text()).toBe('abc');
  });

  it('报告 HTTP 状态并拒绝 SHA-256 不匹配的字节', async () => {
    const pkg = samplePackage();
    const fetchImpl = proxyFetch({ [pkg.archive.url]: () => new Response('abd') });
    await expect(downloadVerifiedArchive(pkg, { fetchImpl })).rejects.toThrow(/SHA-256 校验失败/);
    fetchImpl.mockResolvedValueOnce(new Response(null, { status: 404 }));
    await expect(downloadVerifiedArchive(pkg, { fetchImpl })).rejects.toThrow(/HTTP 404/);
  });

  it('桌面端通过桥接打开外链，浏览器用新标签页打开', () => {
    const open = vi.fn();
    const openExternal = vi.fn().mockResolvedValue(undefined);
    const url = 'https://example.com/details';
    vi.stubGlobal('window', { makoDesktopMarket: { openExternal }, open });
    openMarketExternalUrl(url);
    expect(openExternal).toHaveBeenCalledWith(url);
    expect(open).not.toHaveBeenCalled();
    vi.stubGlobal('window', { open });
    openMarketExternalUrl(url);
    expect(open).toHaveBeenCalledWith(url, '_blank', 'noopener,noreferrer');
  });
});

describe('市场安装', () => {
  it('预检能力与公开 SDK 原始及增量签名完全一致', () => {
    const snapshots = new URL('../../../backend/tests/MakoKaraGenerator.Scripting.Tests/Snapshots/', import.meta.url);
    const capabilities = ['sdk-v2-public-surface.txt', 'sdk-v2-public-surface.additions.txt'].flatMap(file => {
      const lines = readFileSync(new URL(file, snapshots), 'utf8').split(/\r?\n/);
      const start = lines.indexOf('type static class MakoKaraGenerator.Scripting.V2.CapabilityNames');
      expect(start).toBeGreaterThan(-1);
      const next = lines.findIndex((line, index) => index > start && line.startsWith('type '));
      return lines.slice(start + 1, next === -1 ? undefined : next)
        .flatMap(line => /^  field const System\.String \w+ = (.+)$/.exec(line)?.slice(1) ?? []);
    });
    expect(MARKET_SDK_CAPABILITIES).toEqual(new Set(capabilities));
  });

  it.each(['sdk.api.2.10.r2', 'cluster.future', 'SDK.API.2.10.R1'])('目录保留未知必需能力 %s，在下载前阻止安装', async missing => {
    const pkg = { ...samplePackage(), requires: ['token.affine', 'sdk.api.2.10.r1'] };
    expect(marketPackageIncompatibility(pkg)).toBeUndefined();
    const [future] = normalizeMarketCatalog(catalog({ ...pkg, requires: [...pkg.requires, missing] })).packages;
    const { components, inspect } = componentLibrary(pkg);
    const fetchImpl = proxyFetch({});
    await expect(installMarketPackage(future!, components, { fetchImpl })).rejects.toThrow(missing);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(inspect).not.toHaveBeenCalled();
  });

  it.each(['2.0.0', '2.1.0', '2.11.0', '2.10', '2.10.01', '2.10.2147483648'])('保留 SDK %s 的浏览信息，下载前明确阻止安装', async (sdkVersion) => {
    const pkg = { ...samplePackage(), sdkVersion };
    const { components, inspect } = componentLibrary(pkg);
    const fetchImpl = proxyFetch({});
    expect(normalizeMarketCatalog(catalog(pkg)).packages).toEqual([pkg]);
    await expect(installMarketPackage(pkg, components, { fetchImpl })).rejects.toThrow('仅支持 SDK 2.10.x');
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(inspect).not.toHaveBeenCalled();
  });

  it('按包身份检查格式和着色器，放行当前 SDK 补丁版本', () => {
    const pkg = samplePackage();
    expect(marketPackageIncompatibility({ ...pkg, sdkVersion: '2.10.42' })).toBeUndefined();
    expect(marketPackageIncompatibility({ ...pkg, packageVersion: 2 })).toContain('格式');
    expect(marketPackageIncompatibility({ ...pkg, shaderProfile: 'foreign' })).toContain('着色器');
  });

  it('组件库读取失败时显示具体原因和重试入口，恢复后可安装', async () => {
    const pkg = samplePackage();
    const { components } = componentLibrary(pkg);
    const fetchImpl = proxyFetch({ [pkg.archive.url]: () => new Response('abc') });
    const render = () => renderToStaticMarkup(createElement(MarketInstallNotice, {
      components, available: true, incompatibility: undefined, busy: false,
    }));
    components.state$.update((state) => ({ ...state, status: 'failed', notice: { level: 'error', message: '组件库索引无效' } }));
    expect(render()).toContain('组件库索引无效');
    expect(render()).toContain('重试');
    await expect(installMarketPackage(pkg, components, { fetchImpl })).rejects.toThrow('组件库索引无效');
    expect(fetchImpl).not.toHaveBeenCalled();
    components.state$.update((state) => ({ ...state, status: 'ready', revision: 'missing' }));
    expect(render()).toBe('');
    await expect(installMarketPackage(pkg, components, { fetchImpl })).resolves.toMatchObject({ createdCount: 1 });
  });

  it('优先按包 ID 查找，命中时核对 slug，ID 未命中时按 slug 查找', () => {
    const pkg = samplePackage();
    const market = catalog(pkg, samplePackage('mist'));
    expect(findPackageInCatalog(market, { packageId: pkg.packageId })).toBe(pkg);
    expect(findPackageInCatalog(market, { packageId: pkg.packageId, slug: pkg.slug })).toBe(pkg);
    expect(findPackageInCatalog(market, { packageId: pkg.packageId, slug: 'mist' })).toBeUndefined();
    expect(findPackageInCatalog(market, { packageId: 'missing', slug: pkg.slug })).toBe(pkg);
    expect(findPackageInCatalog(market, { packageId: 'missing' })).toBeUndefined();
  });

  it('按包 ID 汇总已安装的组件', () => {
    const first: ScriptConfigurationSummary = {
      configurationId: 'a', name: '闪光', kind: 'Effect', packageId: 'test.spark', packageRevision: 'rev1',
      sourceRevision: 'rev1', exportId: 'spark', bindingKinds: [],
    };
    const second = { ...first, configurationId: 'b', packageRevision: 'rev2' };
    const third = { ...first, configurationId: 'c', packageId: 'test.mist' };
    expect(installedPackagesMap([first, third, second])).toEqual(new Map([[first.packageId, [first, second]], [third.packageId, [third]]]));
    expect(installedPackagesMap(undefined).size).toBe(0);
  });

  it('深链目录请求失败后可重试，确认前只读取目录，确认后才下载归档', async () => {
    const pkg = samplePackage();
    const request: MarketDeepLinkInstallRequest = {
      kind: 'market-install', catalogUrl: OFFICIAL_MARKET_CATALOG_URL, packageId: pkg.packageId, slug: pkg.slug,
    };
    const fetchImpl = proxyFetch({
      [request.catalogUrl]: () => Response.json(catalog(pkg)),
      [pkg.archive.url]: () => new Response('abc'),
    }).mockResolvedValueOnce(new Response(null, { status: 503 }));
    const { components, inspect } = componentLibrary(pkg);
    await expect(loadDeepLinkPackage(request, { fetchImpl })).rejects.toThrow(/HTTP 503/);
    await expect(loadDeepLinkPackage({ ...request, slug: 'missing' }, { fetchImpl })).rejects.toThrow(/找不到效果包/);
    const { signal } = new AbortController();
    const selected = await loadDeepLinkPackage(request, { fetchImpl, signal });
    expect(selected).toEqual(pkg);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(fetchImpl).toHaveBeenLastCalledWith(`/__mako/market-proxy?url=${encodeURIComponent(request.catalogUrl)}`, { signal });
    expect(inspect).not.toHaveBeenCalled();
    await expect(installMarketPackage(selected, components, { fetchImpl })).resolves.toMatchObject({ firstConfigurationId: 'new-component' });
    expect(inspect).toHaveBeenCalledTimes(1);
  });

  it('文件校验和结构检查都通过后才导入，并返回选中的新组件', async () => {
    const pkg = samplePackage();
    const { components, inspect, inspected, importPackage, exp } = componentLibrary(pkg);
    const fetchImpl = proxyFetch({ [pkg.archive.url]: () => new Response('abc') });
    await expect(installMarketPackage(pkg, components, { fetchImpl })).resolves.toEqual({
      createdCount: 1, firstConfigurationId: 'new-component',
    });
    const file = inspect.mock.calls[0]![0];
    expect(file.name).toBe(pkg.archive.fileName);
    expect(await file.text()).toBe('abc');
    expect(importPackage).toHaveBeenCalledWith(inspected, [exp]);
  });

  it('篡改的归档、结构无效或没有导出的包均不进入导入流程', async () => {
    const pkg = samplePackage();
    const { components, inspect, inspected, importPackage } = componentLibrary(pkg);
    const fetchImpl = proxyFetch({ [pkg.archive.url]: () => new Response('abc') });
    fetchImpl.mockResolvedValueOnce(new Response('tampered'));
    await expect(installMarketPackage(pkg, components, { fetchImpl })).rejects.toThrow(/SHA-256/);
    expect(inspect).not.toHaveBeenCalled();
    inspect.mockResolvedValueOnce({
      ...inspected, structureValid: false, diagnostics: [{ code: 'invalid', path: 'manifest', message: '清单无效' }],
    });
    await expect(installMarketPackage(pkg, components, { fetchImpl })).rejects.toThrow(/清单无效/);
    inspect.mockResolvedValueOnce({ ...inspected, exports: [] });
    await expect(installMarketPackage(pkg, components, { fetchImpl })).rejects.toThrow(/没有可导入的导出项/);
    expect(importPackage).not.toHaveBeenCalled();
  });
});

describe('市场视图组件与兼容迁移', () => {
  it('样式库会话兼容旧 market 值并回退到模板页签', () => {
    expect(resolveStoredLibrarySection('market')).toBe('templates');
    expect(resolveStoredLibrarySection('components')).toBe('components');
    expect(resolveStoredLibrarySection('templates')).toBe('templates');
    expect(resolveStoredLibrarySection('unknown')).toBe('templates');
  });

  it('视频协调器确保同一时刻最多播放一段预览视频', () => {
    const coordinator = new MarketVideoCoordinator();
    const stopA = vi.fn();
    const stopB = vi.fn();
    coordinator.claim('a', stopA);
    coordinator.claim('b', stopB);
    expect(stopA).toHaveBeenCalledTimes(1);
    expect(stopB).not.toHaveBeenCalled();
    coordinator.stopAll();
    expect(stopB).toHaveBeenCalledTimes(1);
  });

  it('效果卡片分离封面、标题、标签与收藏控件并保留完整可访问名称', () => {
    const pkg = { ...samplePackage(), name: '花火余烬轨迹', uses: ['cursor'], looks: ['spark', 'particle', 'glow'] };
    const html = renderToStaticMarkup(createElement(MarketCard, {
      cardId: 'test-card',
      pkg,
      taxonomy: {
        uses: { cursor: { label: '扫字轨迹', aliases: [] } },
        looks: { spark: { label: '火花', aliases: [] }, particle: { label: '粒子', aliases: [] }, glow: { label: '辉光', aliases: [] } },
      },
      saved: true,
      installStatus: 'same',
      coordinator: new MarketVideoCoordinator(),
      onOpen: vi.fn(),
      onToggleSave: vi.fn(),
      onFilterUse: vi.fn(),
      onFilterLook: vi.fn(),
    }));
    expect(html).toContain('aria-label="查看详情：花火余烬轨迹"');
    expect(html).toContain('aria-label="取消收藏：花火余烬轨迹"');
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain('扫字轨迹');
    expect(html).toContain('火花');
    expect(html).toContain('粒子');
    expect(html).not.toContain('辉光');
    expect(html).toContain('已安装');
  });

  it('详情预览舞台使用原始媒体地址，支持透明通道切换和封面回退', () => {
    const pkg = samplePackage();
    const coverUrl = 'https://example.com/spark.webp';
    const previewVideoUrl = 'https://example.com/spark.mp4';
    const transparentPreviewVideoUrl = 'https://example.com/spark-alpha.webm';
    const render = (media: MarketPackageSummary['media']) => renderToStaticMarkup(createElement(MarketDetailPreview, { pkg: { ...pkg, media } }));
    const both = render({ coverUrl, previewVideoUrl, transparentPreviewVideoUrl });
    expect(both).toContain(`src="${previewVideoUrl}"`);
    expect(both).toContain(`poster="${coverUrl}"`);
    expect(both).toContain('透明通道');
    expect(both).not.toContain('/__mako/market-proxy');

    const transparent = render({ coverUrl, previewVideoUrl: null, transparentPreviewVideoUrl });
    expect(transparent).toContain(`src="${transparentPreviewVideoUrl}"`);
    expect(transparent).toContain('data-transparent="true"');
    expect(transparent).not.toContain('深色舞台');

    const cover = render({ coverUrl, previewVideoUrl: null, transparentPreviewVideoUrl: null });
    expect(cover).toContain(`<img src="${coverUrl}"`);
    expect(cover).not.toContain('<video');
  });

  it('详情参数与导出项默认收起，展开时才渲染参数明细', () => {
    const pkgDetail: MarketPackageDetailV1 = {
      ...detail(samplePackage()),
      exports: [{ id: 'ctrl', kind: 'controller', name: '主控制器' }],
      parameters: [{ id: 'speed', label: '动画速度', type: 'number', default: 1 }],
    };
    const collapsed = renderToStaticMarkup(createElement(MarketDetailSpecs, { detail: pkgDetail }));
    expect(collapsed).toContain('aria-expanded="false"');
    expect(collapsed).toContain('导出项 1 · 可调参数 1');
    expect(collapsed).not.toContain('动画速度');
    expect(collapsed).not.toContain('主控制器');

    const expanded = renderToStaticMarkup(createElement(MarketDetailSpecs, { detail: pkgDetail, defaultOpen: true }));
    expect(expanded).toContain('aria-expanded="true"');
    expect(expanded).toContain('动画速度');
    expect(expanded).toContain('主控制器');
  });
});

describe('MarketFavoritesStore', () => {
  it('按规范化目录 URL 与 packageId 持久化收藏，并容错处理异常存储', () => {
    const storage = memoryStorage();
    const favorites = new MarketFavoritesStore(storage);
    expect(favorites.toggle('https://mkfx.talium.site/', 'makokara.official.spark')).toBe(true);
    expect(favorites.isSaved(OFFICIAL_MARKET_CATALOG_URL, 'makokara.official.spark')).toBe(true);
    expect(favorites.isSaved('https://other.example/api/v1/catalog.json', 'makokara.official.spark')).toBe(false);

    const restored = new MarketFavoritesStore(storage);
    expect(restored.listForSource(OFFICIAL_MARKET_CATALOG_URL)).toEqual(['makokara.official.spark']);
    expect(restored.toggle(OFFICIAL_MARKET_CATALOG_URL, 'makokara.official.spark')).toBe(false);
    expect(restored.listForSource(OFFICIAL_MARKET_CATALOG_URL)).toEqual([]);

    const brokenStorage = {
      getItem: () => '{bad json',
      setItem: () => { throw new Error('quota exceeded'); },
    };
    const degraded = new MarketFavoritesStore(brokenStorage);
    expect(degraded.listForSource(OFFICIAL_MARKET_CATALOG_URL)).toEqual([]);
    expect(degraded.toggle(OFFICIAL_MARKET_CATALOG_URL, 'test.a')).toBe(true);
    expect(degraded.canPersist).toBe(false);
  });
});

describe('MarketStore', () => {
  it('加载目录不自动选首包，仅在打开详情时请求并按强制刷新失效缓存', async () => {
    const first = samplePackage();
    const second = samplePackage('mist');
    const fetchImpl = proxyFetch({
      [OFFICIAL_MARKET_CATALOG_URL]: () => Response.json(catalog(first, second)),
      [first.links.detailApiUrl]: () => Response.json(detail(first)),
      [second.links.detailApiUrl]: () => Response.json(detail(second)),
    });
    const market = new MarketStore(new MarketSourcesStore(), { fetchImpl });
    const loading = market.load();
    expect(market.state.status).toBe('loading');
    expect(market.load()).toBe(loading);
    await loading;
    expect(market.state).toMatchObject({ status: 'ready', selectedSlug: null, detail: undefined, detailLoading: false });
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    await market.selectPackage(second.slug);
    expect(market.state).toMatchObject({ selectedSlug: second.slug, detail: detail(second) });
    expect(fetchImpl).toHaveBeenCalledTimes(2);

    await market.selectPackage(first.slug);
    expect(market.state).toMatchObject({ selectedSlug: first.slug, detail: detail(first) });
    expect(fetchImpl).toHaveBeenCalledTimes(3);

    // 强刷后清空详情缓存并刷新当前已打开的详情。
    await market.load(true);
    expect(market.state).toMatchObject({ selectedSlug: first.slug, detail: detail(first) });
    expect(fetchImpl).toHaveBeenCalledTimes(5);

    await market.selectPackage(null);
    expect(market.state).toMatchObject({ selectedSlug: null, detail: undefined, detailLoading: false });
  });

  it('刷新失败保留上一份可浏览目录并标记 refreshError', async () => {
    const first = samplePackage();
    const fetchImpl = proxyFetch({
      [OFFICIAL_MARKET_CATALOG_URL]: () => Response.json(catalog(first)),
    });
    const market = new MarketStore(new MarketSourcesStore(), { fetchImpl });
    await market.load();
    fetchImpl.mockResolvedValueOnce(new Response(null, { status: 502 }));
    await market.load(true);
    expect(market.state.status).toBe('ready');
    expect(market.state.refreshing).toBe(false);
    expect(market.state.catalog?.packages).toEqual([first]);
    expect(market.state.refreshError).toMatch(/HTTP 502/);
    market.clearRefreshError();
    expect(market.state.refreshError).toBeUndefined();
  });

  it('切源忽略旧目录，恢复本会话的源，被删除时自动重读官方源', async () => {
    const sources = new MarketSourcesStore();
    const custom = sources.add('market.example');
    const storage = memoryStorage();
    const slow = deferred<Response>();
    const first = samplePackage();
    const sameSlug = samplePackage(first.slug, 'https://market.example');
    const fetchImpl = proxyFetch({
      [OFFICIAL_MARKET_CATALOG_URL]: () => Response.json(catalog(first)),
      [custom.catalogUrl]: () => Response.json(catalog(sameSlug)),
    }).mockReturnValueOnce(slow.promise);
    const market = new MarketStore(sources, { fetchImpl, storage });
    const oldLoad = market.load();
    await market.selectSource(custom.id);
    slow.resolve(Response.json(catalog(first)));
    await oldLoad;
    expect(market.state).toMatchObject({ sourceId: custom.id, catalogUrl: custom.catalogUrl, catalog: catalog(sameSlug), selectedSlug: null, detail: undefined });
    const restored = new MarketStore(sources, { fetchImpl, storage });
    expect(restored.state.sourceId).toBe(custom.id);
    restored.dispose();

    sources.remove(custom.id);
    expect(market.state).toMatchObject({ sourceId: 'official', status: 'loading', selectedSlug: null, detail: undefined });
    await market.load();
    expect(market.state).toMatchObject({ catalog: catalog(first), selectedSlug: null, detail: undefined });
  });

  it('第一次加载前删除会话记录的市场源，打开市场时回到官方源', async () => {
    const sources = new MarketSourcesStore();
    const custom = sources.add('market.example');
    const storage = memoryStorage();
    storage.setItem('mako.market.selected-source.v1', custom.id);
    const fetchImpl = proxyFetch({ [OFFICIAL_MARKET_CATALOG_URL]: () => Response.json(catalog()) });
    const market = new MarketStore(sources, { fetchImpl, storage });
    sources.remove(custom.id);
    expect(fetchImpl).not.toHaveBeenCalled();
    await market.load();
    expect(market.state).toMatchObject({ status: 'ready', sourceId: 'official' });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    market.dispose();
  });

  it('丢弃晚到的旧详情，详情请求失败后可重试', async () => {
    const first = samplePackage();
    const second = samplePackage('mist');
    const slow = deferred<Response>();
    const firstRequested = deferred<void>();
    const fetchImpl = proxyFetch({
      [OFFICIAL_MARKET_CATALOG_URL]: () => Response.json(catalog(first, second)),
      [first.links.detailApiUrl]: () => {
        firstRequested.resolve();
        return slow.promise;
      },
      [second.links.detailApiUrl]: vi.fn()
        .mockReturnValueOnce(new Response(null, { status: 503 }))
        .mockImplementation(() => Response.json(detail(second))),
    });
    const market = new MarketStore(new MarketSourcesStore(), { fetchImpl });
    await market.load();
    const selectingFirst = market.selectPackage(first.slug);
    await firstRequested.promise;
    expect(market.state.detailLoading).toBe(true);
    await market.selectPackage(second.slug);
    expect(market.state.detailError).toMatch(/HTTP 503/);
    await market.selectPackage(second.slug);
    slow.resolve(Response.json(detail(first)));
    await selectingFirst;
    expect(market.state).toMatchObject({ selectedSlug: second.slug, detail: detail(second), detailError: undefined });
  });

  it('目录中的包修订变更后刷新同一 URL 的详情', async () => {
    const first = samplePackage();
    let current = first;
    const fetchImpl = proxyFetch({
      [OFFICIAL_MARKET_CATALOG_URL]: () => Response.json(catalog(current)),
      [first.links.detailApiUrl]: () => Response.json(detail(current)),
    });
    const market = new MarketStore(new MarketSourcesStore(), { fetchImpl });
    await market.load();
    await market.selectPackage(first.slug);
    current = { ...first, revision: 'rev2' };
    await market.load(true);
    expect(market.state.detail).toEqual(detail(current));
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });

  it('切源时旧源安装完成不会把结果提示串入新源', async () => {
    const sources = new MarketSourcesStore();
    const custom = sources.add('market.example');
    const pkg = samplePackage();
    const archiveDeferred = deferred<Response>();
    const fetchImpl = proxyFetch({
      [OFFICIAL_MARKET_CATALOG_URL]: () => Response.json(catalog(pkg)),
      [custom.catalogUrl]: () => Response.json(catalog()),
      [pkg.archive.url]: () => archiveDeferred.promise,
    });
    const market = new MarketStore(sources, { fetchImpl });
    await market.load();
    const { components } = componentLibrary(pkg);
    const installing = market.install(pkg, components);
    await market.selectSource(custom.id);
    expect(market.state.installingSlugs.size).toBe(0);
    archiveDeferred.resolve(new Response('abc'));
    await expect(installing).resolves.toMatchObject({ createdCount: 1 });
    expect(market.state.notice).toBeUndefined();
    expect(market.state.sourceId).toBe(custom.id);
  });

  it('维护安装状态，合并同一包的重复点击并在校验失败时显示错误', async () => {
    const pkg = samplePackage();
    const fetchImpl = proxyFetch({ [pkg.archive.url]: () => new Response('abc') });
    const market = new MarketStore(new MarketSourcesStore(), { fetchImpl });
    const { components, inspect, importPackage } = componentLibrary(pkg);
    const installing = market.install(pkg, components);
    expect(market.state.installingSlugs.has(pkg.slug)).toBe(true);
    await expect(market.install(pkg, components)).resolves.toBeUndefined();
    await expect(installing).resolves.toEqual({ createdCount: 1, firstConfigurationId: 'new-component' });
    expect(market.state).toMatchObject({ installingSlugs: new Set(), notice: { level: 'info', message: expect.stringContaining('导入 1 个') } });

    fetchImpl.mockResolvedValueOnce(new Response('modified'));
    await expect(market.install(pkg, components)).resolves.toBeUndefined();
    expect(market.state).toMatchObject({ installingSlugs: new Set(), notice: { level: 'error', message: expect.stringContaining('SHA-256') } });
    expect(inspect).toHaveBeenCalledTimes(1);
    expect(importPackage).toHaveBeenCalledTimes(1);
  });

  it('不同包的安装依次导入组件库，前一项失败后继续', async () => {
    const first = samplePackage();
    const second = samplePackage('mist');
    const slow = deferred<Response>();
    const fetchImpl = proxyFetch({
      [first.archive.url]: () => slow.promise,
      [second.archive.url]: () => new Response('abc'),
    });
    const market = new MarketStore(new MarketSourcesStore(), { fetchImpl });
    const { components, importPackage } = componentLibrary(second);
    const installingFirst = market.install(first, components);
    const installingSecond = market.install(second, components);
    expect(market.state.installingSlugs).toEqual(new Set([first.slug, second.slug]));
    await Promise.resolve();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    slow.resolve(new Response('modified'));
    await expect(installingFirst).resolves.toBeUndefined();
    await expect(installingSecond).resolves.toMatchObject({ createdCount: 1 });
    expect(market.state.installingSlugs.size).toBe(0);
    expect(importPackage).toHaveBeenCalledTimes(1);
  });
});
