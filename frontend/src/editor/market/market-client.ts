import type { MarketCatalogV1, MarketPackageDetailV1, MarketPackageSummary } from './market-types';

export interface MarketRequestOptions {
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}

async function fetchMarketResource(url: string, options?: MarketRequestOptions): Promise<Response> {
  const fetchImpl = options?.fetchImpl ?? fetch;
  const response = await fetchImpl(`/__mako/market-proxy?url=${encodeURIComponent(url)}`, { signal: options?.signal ?? null });
  if (!response.ok) throw new Error(`市场资源请求失败（HTTP ${response.status}）。`);
  return response;
}

export async function fetchMarketCatalog(catalogUrl: string, options?: MarketRequestOptions): Promise<MarketCatalogV1> {
  const response = await fetchMarketResource(catalogUrl, options);
  const catalog = await response.json() as MarketCatalogV1 | null;
  if (catalog?.schemaVersion !== 1 || !Array.isArray(catalog.packages)) throw new Error('不支持的市场目录格式。');
  return catalog;
}

export async function fetchMarketPackageDetail(detailApiUrl: string, options?: MarketRequestOptions): Promise<MarketPackageDetailV1> {
  const response = await fetchMarketResource(detailApiUrl, options);
  return await response.json() as MarketPackageDetailV1;
}

export async function sha256Hex(buffer: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function downloadVerifiedArchive(pkg: MarketPackageSummary, options?: MarketRequestOptions): Promise<File> {
  const response = await fetchMarketResource(pkg.archive.url, options);
  const bytes = await response.arrayBuffer();
  if (await sha256Hex(bytes) !== pkg.archive.sha256.toLowerCase()) {
    throw new Error(`“${pkg.name}”的 SHA-256 校验失败，已停止安装。`);
  }
  return new File([bytes], pkg.archive.fileName || `${pkg.slug}.mkfx`, { type: 'application/octet-stream' });
}

export function openMarketExternalUrl(url: string): void {
  if (window.makoDesktopMarket) {
    void window.makoDesktopMarket.openExternal(url);
    return;
  }
  const { protocol } = new URL(url);
  if (protocol !== 'https:' && protocol !== 'http:') throw new Error('只允许打开 HTTP 或 HTTPS 链接。');
  window.open(url, '_blank', 'noopener,noreferrer');
}
