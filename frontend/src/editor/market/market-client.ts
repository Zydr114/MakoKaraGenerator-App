import type {
  MarketCatalogV1,
  MarketCollection,
  MarketPackageDetailV1,
  MarketPackageSummary,
  MarketTaxonomy,
  MarketTaxonomyTerm,
} from './market-types';

export interface MarketRequestOptions {
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}

export function isSafeHttpUrl(url: string | null | undefined): url is string {
  if (!url) return false;
  try {
    const { protocol } = new URL(url);
    return protocol === 'https:' || protocol === 'http:';
  } catch {
    return false;
  }
}

function sanitizeStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return Array.from(new Set(value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)));
}

function sanitizeTaxonomyGroup(value: unknown): Record<string, MarketTaxonomyTerm> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const result: Record<string, MarketTaxonomyTerm> = {};
  for (const [id, entry] of Object.entries(value as Record<string, unknown>)) {
    if (!id || !entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const raw = entry as { label?: unknown; aliases?: unknown };
    if (typeof raw.label !== 'string' || !raw.label.trim()) continue;
    const aliases = Array.isArray(raw.aliases)
      ? raw.aliases.filter((alias): alias is string => typeof alias === 'string' && alias.trim().length > 0)
      : [];
    result[id] = { label: raw.label.trim(), aliases };
  }
  return result;
}

function sanitizeTaxonomy(value: unknown): MarketTaxonomy | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const raw = value as { uses?: unknown; looks?: unknown };
  const uses = sanitizeTaxonomyGroup(raw.uses);
  const looks = sanitizeTaxonomyGroup(raw.looks);
  if (Object.keys(uses).length === 0 && Object.keys(looks).length === 0) return undefined;
  return { uses, looks };
}

function sanitizeCollections(value: unknown, validSlugs: Set<string>): MarketCollection[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const seenIds = new Set<string>();
  const collections: MarketCollection[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const raw = entry as { id?: unknown; title?: unknown; summary?: unknown; slugs?: unknown };
    if (typeof raw.id !== 'string' || !raw.id.trim() || seenIds.has(raw.id)) continue;
    if (typeof raw.title !== 'string' || !raw.title.trim()) continue;
    const slugs = (sanitizeStringArray(raw.slugs) ?? []).filter((slug) => validSlugs.has(slug));
    if (slugs.length === 0) continue;
    seenIds.add(raw.id);
    collections.push({
      id: raw.id,
      title: raw.title.trim(),
      summary: typeof raw.summary === 'string' ? raw.summary : '',
      slugs,
    });
  }
  return collections.length > 0 ? collections : undefined;
}

function normalizePackageSummary(raw: MarketPackageSummary): MarketPackageSummary {
  const uses = sanitizeStringArray(raw.uses);
  const looks = sanitizeStringArray(raw.looks);
  const tags = sanitizeStringArray(raw.tags) ?? [];
  const requires = sanitizeStringArray(raw.requires) ?? [];
  const exportKinds = sanitizeStringArray(raw.exportKinds) ?? [];
  const recommendedFor = sanitizeStringArray(raw.recommendedFor);
  return {
    ...raw,
    tags,
    requires,
    exportKinds,
    ...(uses ? { uses } : {}),
    ...(looks ? { looks } : {}),
    ...(recommendedFor ? { recommendedFor } : {}),
  };
}

export function normalizeMarketCatalog(raw: unknown): MarketCatalogV1 {
  const catalog = raw as MarketCatalogV1 | null;
  if (catalog?.schemaVersion !== 1 || !Array.isArray(catalog.packages)) {
    throw new Error('不支持的市场目录格式。');
  }
  const packages = catalog.packages.map((pkg) => normalizePackageSummary(pkg));
  const validSlugs = new Set(packages.map((pkg) => pkg.slug));
  const taxonomy = sanitizeTaxonomy(catalog.taxonomy);
  const collections = sanitizeCollections(catalog.collections, validSlugs);
  const { taxonomy: _t, collections: _c, ...rest } = catalog;
  return {
    ...rest,
    packages,
    ...(taxonomy ? { taxonomy } : {}),
    ...(collections ? { collections } : {}),
  };
}

async function fetchMarketResource(url: string, options?: MarketRequestOptions): Promise<Response> {
  const fetchImpl = options?.fetchImpl ?? fetch;
  const response = await fetchImpl(`/__mako/market-proxy?url=${encodeURIComponent(url)}`, { signal: options?.signal ?? null });
  if (!response.ok) throw new Error(`市场资源请求失败（HTTP ${response.status}）。`);
  return response;
}

export async function fetchMarketCatalog(catalogUrl: string, options?: MarketRequestOptions): Promise<MarketCatalogV1> {
  const response = await fetchMarketResource(catalogUrl, options);
  const raw = await response.json();
  return normalizeMarketCatalog(raw);
}

export async function fetchMarketPackageDetail(detailApiUrl: string, options?: MarketRequestOptions): Promise<MarketPackageDetailV1> {
  const response = await fetchMarketResource(detailApiUrl, options);
  const raw = await response.json() as MarketPackageDetailV1 | null;
  if (!raw || typeof raw !== 'object') throw new Error('无效的效果包详情格式。');
  const uses = sanitizeStringArray(raw.uses);
  const looks = sanitizeStringArray(raw.looks);
  return {
    ...raw,
    tags: sanitizeStringArray(raw.tags) ?? [],
    requires: sanitizeStringArray(raw.requires) ?? [],
    exportKinds: sanitizeStringArray(raw.exportKinds) ?? [],
    ...(uses ? { uses } : {}),
    ...(looks ? { looks } : {}),
  };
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
  if (!isSafeHttpUrl(url)) throw new Error('只允许打开 HTTP 或 HTTPS 链接。');
  if (window.makoDesktopMarket) {
    void window.makoDesktopMarket.openExternal(url);
    return;
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}
