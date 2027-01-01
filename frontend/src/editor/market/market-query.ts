import { compareStrings } from '../../i18n';
import type { ScriptConfigurationSummary } from '../../protocol';
import type { MarketCatalogV1, MarketPackageSummary, MarketTaxonomy } from './market-types';

export type MarketSortMode = 'auto' | 'recommended' | 'name';

export type FilterGroupKey = 'uses' | 'looks' | 'format' | 'transparentSafe' | 'exp' | 'req' | 'installed';

export type InstalledFacetId = 'same' | 'other' | 'none';

export interface QueryablePackage {
  slug: string;
  packageId: string;
  name: string;
  subtitle?: string | null;
  summary: string;
  revision?: string;
  category: string;
  tags: string[];
  uses: string[];
  looks: string[];
  authorName: string;
  transparentSafe: boolean;
  requires: string[];
  exportKinds: string[];
  recommendedFor: string[];
  hasTransparentPreview: boolean;
  hasPreviewVideo: boolean;
}

export interface MarketFilterSelection {
  uses: string[];
  looks: string[];
  format: string[];
  transparentSafe: string[];
  exp: string[];
  req: string[];
  installed: string[];
}

export interface FacetOption {
  id: string;
  label: string;
  count: number;
  selected: boolean;
}

export interface IndexedPackage<T extends QueryablePackage = QueryablePackage> {
  pkg: T;
  order: number;
  /** 0: 标识与名称, 1: 规范词与别名, 2: 标签/作者/技术字段, 3: 简介与场景 */
  layers: string[][];
  facets: Record<FilterGroupKey, string[]>;
}

export interface MarketQueryIndex<T extends QueryablePackage = QueryablePackage> {
  taxonomy: MarketTaxonomy;
  items: IndexedPackage<T>[];
  dictTerms: string[];
  explicitMap: Map<string, { group: 'uses' | 'looks'; id: string }>;
  facetLabels: Record<FilterGroupKey, Map<string, string>>;
  distinctValues: Record<FilterGroupKey, Set<string>>;
  installedAvailable: boolean;
}

export interface MarketQueryInput {
  query?: string;
  sort?: MarketSortMode;
  filters?: Partial<MarketFilterSelection>;
  /** 限定候选 packageId 集合（如收藏页签） */
  allowedPackageIds?: ReadonlySet<string> | null;
}

export interface MarketQueryResult<T extends QueryablePackage = QueryablePackage> {
  base: IndexedPackage<T>[];
  items: IndexedPackage<T>[];
  facets: Record<FilterGroupKey, FacetOption[]>;
  activeFilters: MarketFilterSelection;
}

const EMPTY_TAXONOMY: MarketTaxonomy = { uses: {}, looks: {} };

const EXPORT_KIND_LABELS: Record<string, string> = {
  controller: '控制器',
  material: '材质',
  graph: '后处理图',
};

const REQUIRE_LABELS: Record<string, string> = {
  'sdk.api.2.10.r1': 'SDK 2.10 API r1',
  'audio.features': '音频特征',
  'media.features': '画面特征',
  'backdrop.media': '底层背景采样',
  'backdrop.below': '下层合成采样',
  'line.exit': '行退场续播',
};

const FORMAT_LABELS: Record<string, string> = {
  alpha: '有透明预览',
};

const TRANSPARENT_SAFE_LABELS: Record<string, string> = {
  yes: '支持透明导出',
  no: '仅不透明背景',
};

const INSTALLED_LABELS: Record<InstalledFacetId, string> = {
  same: '已安装（同修订）',
  other: '已安装（其他修订）',
  none: '未安装',
};

const CJK_TERM_RE = /^[\u4e00-\u9fff]{2,}$/;
const CJK_RUN_RE = /^[\u4e00-\u9fff]{4,}$/;

const EXTRA_DICT_TERMS = ['扫字', '起唱', '材质', '逐字', '轨迹', '强调', '玻璃', '淡入', '淡出'];

export const QUERY_FILTER_KEYS: readonly FilterGroupKey[] = [
  'uses',
  'looks',
  'format',
  'transparentSafe',
  'exp',
  'req',
  'installed',
];

export function normalizeQueryText(value: string): string {
  return value.normalize('NFKC').toLowerCase().trim().replace(/\s+/g, ' ');
}

function normalizeList(values: readonly (string | null | undefined)[]): string[] {
  const out: string[] = [];
  for (const raw of values) {
    if (!raw) continue;
    const norm = normalizeQueryText(raw);
    if (norm) out.push(norm);
  }
  return out;
}

export function createEmptyFilters(): MarketFilterSelection {
  return {
    uses: [],
    looks: [],
    format: [],
    transparentSafe: [],
    exp: [],
    req: [],
    installed: [],
  };
}

export function sanitizeFilters(raw?: Partial<MarketFilterSelection>): MarketFilterSelection {
  const empty = createEmptyFilters();
  if (!raw) return empty;
  for (const key of QUERY_FILTER_KEYS) {
    const arr = raw[key];
    if (Array.isArray(arr)) {
      empty[key] = Array.from(new Set(arr.filter((v): v is string => typeof v === 'string' && v.length > 0)));
    }
  }
  return empty;
}

export function hasActiveFilters(filters: MarketFilterSelection): boolean {
  return QUERY_FILTER_KEYS.some((key) => filters[key].length > 0);
}

export function activeFilterCount(filters: MarketFilterSelection): number {
  return QUERY_FILTER_KEYS.reduce((sum, key) => sum + filters[key].length, 0);
}

export function formatExportKindLabel(kind: string): string {
  return EXPORT_KIND_LABELS[kind] ?? kind;
}

export function formatRequireFacetLabel(req: string): string {
  return Object.hasOwn(REQUIRE_LABELS, req) ? REQUIRE_LABELS[req]! : req;
}

export function getTermLabel(taxonomy: MarketTaxonomy | undefined, group: 'uses' | 'looks', id: string): string {
  return taxonomy?.[group]?.[id]?.label ?? id;
}

export function packageInstallStatus(
  pkg: Pick<MarketPackageSummary, 'packageId' | 'revision'>,
  installed: ReadonlyMap<string, readonly ScriptConfigurationSummary[]>,
): InstalledFacetId {
  const list = installed.get(pkg.packageId);
  if (!list || list.length === 0) return 'none';
  return list.some((item) => item.packageRevision === pkg.revision) ? 'same' : 'other';
}

export function toQueryablePackage(pkg: MarketPackageSummary): QueryablePackage & { source: MarketPackageSummary } {
  return {
    slug: pkg.slug,
    packageId: pkg.packageId,
    name: pkg.name,
    subtitle: pkg.subtitle ?? null,
    summary: pkg.summary,
    revision: pkg.revision,
    category: pkg.category,
    tags: pkg.tags ?? [],
    uses: pkg.uses ?? [],
    looks: pkg.looks ?? [],
    authorName: pkg.author?.name ?? '',
    transparentSafe: Boolean(pkg.transparentSafe),
    requires: pkg.requires ?? [],
    exportKinds: pkg.exportKinds ?? [],
    recommendedFor: pkg.recommendedFor ?? [],
    hasTransparentPreview: Boolean(pkg.media?.transparentPreviewVideoUrl),
    hasPreviewVideo: Boolean(pkg.media?.previewVideoUrl),
    source: pkg,
  };
}

export function buildCatalogQueryIndex(
  catalog: Pick<MarketCatalogV1, 'packages' | 'taxonomy'>,
  options: {
    installed?: ReadonlyMap<string, readonly ScriptConfigurationSummary[]> | undefined;
    installedAvailable?: boolean;
  } = {},
): MarketQueryIndex<QueryablePackage & { source: MarketPackageSummary }> {
  const queryable = catalog.packages.map(toQueryablePackage);
  return buildQueryIndex(queryable, catalog.taxonomy ?? EMPTY_TAXONOMY, options);
}

export function buildQueryIndex<T extends QueryablePackage>(
  packages: readonly T[],
  taxonomy: MarketTaxonomy = EMPTY_TAXONOMY,
  options: {
    installed?: ReadonlyMap<string, readonly ScriptConfigurationSummary[]> | undefined;
    installedAvailable?: boolean;
  } = {},
): MarketQueryIndex<T> {
  const installedAvailable = Boolean(options.installedAvailable && options.installed);
  const dictSet = new Set<string>(EXTRA_DICT_TERMS);
  const explicitMap = new Map<string, { group: 'uses' | 'looks'; id: string }>();

  for (const group of ['uses', 'looks'] as const) {
    const map = taxonomy[group] ?? {};
    for (const [id, term] of Object.entries(map)) {
      for (const word of [term.label, ...term.aliases]) {
        const norm = normalizeQueryText(word);
        if (CJK_TERM_RE.test(norm)) {
          dictSet.add(norm);
          if (!explicitMap.has(norm)) {
            explicitMap.set(norm, { group, id });
          }
        }
      }
    }
  }
  if (taxonomy.uses?.cursor && !explicitMap.has('扫字')) {
    explicitMap.set('扫字', { group: 'uses', id: 'cursor' });
  }
  if (taxonomy.uses?.material && !explicitMap.has('材质')) {
    explicitMap.set('材质', { group: 'uses', id: 'material' });
  }

  const dictTerms = Array.from(dictSet).sort((a, b) => b.length - a.length);

  const facetLabels: Record<FilterGroupKey, Map<string, string>> = {
    uses: new Map(Object.entries(taxonomy.uses ?? {}).map(([id, t]) => [id, t.label])),
    looks: new Map(Object.entries(taxonomy.looks ?? {}).map(([id, t]) => [id, t.label])),
    format: new Map(Object.entries(FORMAT_LABELS)),
    transparentSafe: new Map(Object.entries(TRANSPARENT_SAFE_LABELS)),
    exp: new Map(Object.entries(EXPORT_KIND_LABELS)),
    req: new Map(Object.entries(REQUIRE_LABELS)),
    installed: new Map(Object.entries(INSTALLED_LABELS)),
  };

  const distinctValues: Record<FilterGroupKey, Set<string>> = {
    uses: new Set(),
    looks: new Set(),
    format: new Set(),
    transparentSafe: new Set(),
    exp: new Set(),
    req: new Set(),
    installed: new Set(),
  };

  const items: IndexedPackage<T>[] = packages.map((pkg, order) => {
    const uses = pkg.uses.filter((id) => Boolean(taxonomy.uses?.[id]));
    const looks = pkg.looks.filter((id) => Boolean(taxonomy.looks?.[id]));
    const format = pkg.hasTransparentPreview ? ['alpha'] : [];
    const transparentSafe = [pkg.transparentSafe ? 'yes' : 'no'];
    const exp = Array.from(new Set(pkg.exportKinds));
    const req = Array.from(new Set(pkg.requires));
    const installed: string[] = installedAvailable && pkg.revision !== undefined
      ? [packageInstallStatus({ packageId: pkg.packageId, revision: pkg.revision }, options.installed!)]
      : [];

    const facets: Record<FilterGroupKey, string[]> = {
      uses,
      looks,
      format,
      transparentSafe,
      exp,
      req,
      installed,
    };

    for (const key of QUERY_FILTER_KEYS) {
      for (const val of facets[key]) {
        distinctValues[key].add(val);
        if (key === 'exp' && !facetLabels.exp.has(val)) {
          facetLabels.exp.set(val, formatExportKindLabel(val));
        }
        if (key === 'req' && !facetLabels.req.has(val)) {
          facetLabels.req.set(val, formatRequireFacetLabel(val));
        }
      }
    }

    const termTokens: string[] = [];
    for (const id of uses) {
      const term = taxonomy.uses[id];
      if (term) termTokens.push(term.label, ...term.aliases);
    }
    for (const id of looks) {
      const term = taxonomy.looks[id];
      if (term) termTokens.push(term.label, ...term.aliases);
    }

    const layers: string[][] = [
      normalizeList([pkg.name, pkg.subtitle, pkg.packageId, pkg.slug]),
      normalizeList(termTokens),
      normalizeList([
        ...pkg.tags,
        pkg.authorName,
        pkg.category,
        ...exp,
        ...exp.map(formatExportKindLabel),
        ...req,
        ...req.map(formatRequireFacetLabel),
        pkg.hasTransparentPreview ? FORMAT_LABELS.alpha : '',
        pkg.transparentSafe ? '透明安全' : '',
      ]),
      normalizeList([pkg.summary, ...pkg.recommendedFor]),
    ];

    return { pkg, order, layers, facets };
  });

  return {
    taxonomy,
    items,
    dictTerms,
    explicitMap,
    facetLabels,
    distinctValues,
    installedAvailable,
  };
}

export function segmentChineseWord(word: string, dictTerms: readonly string[]): string[] {
  if (!CJK_RUN_RE.test(word) || word.length > 24 || dictTerms.includes(word)) {
    return [word];
  }
  const dp = new Map<number, string[]>([[word.length, []]]);
  for (let i = word.length - 2; i >= 0; i--) {
    for (const term of dictTerms) {
      if (word.startsWith(term, i) && dp.has(i + term.length)) {
        dp.set(i, [term, ...dp.get(i + term.length)!]);
        break;
      }
    }
  }
  return dp.get(0) ?? [word];
}

export function scoreIndexedPackage<T extends QueryablePackage>(
  item: IndexedPackage<T>,
  rawQuery: string,
  index: MarketQueryIndex<T>,
): number {
  const query = normalizeQueryText(rawQuery);
  if (!query) return 0;

  if (item.layers[0]!.includes(query)) return 1000;

  const tokens = query.split(' ').flatMap((part) => segmentChineseWord(part, index.dictTerms));
  const weights = [24, 16, 9, 3] as const;
  let total = 0;

  for (const token of tokens) {
    const explicit = index.explicitMap.get(token);
    if (explicit) {
      const hasTerm = item.facets[explicit.group].includes(explicit.id);
      const inPrimary = item.layers[0]!.some((field) => field.includes(token));
      if (!hasTerm && !inPrimary) return -1;
    }
    const layerIdx = item.layers.findIndex((fields) => fields.some((f) => f.includes(token)));
    if (layerIdx < 0) return -1;
    total += weights[layerIdx]! + (item.layers[layerIdx]!.includes(token) ? 5 : 0);
  }

  return total;
}

function matchesFilters<T extends QueryablePackage>(
  item: IndexedPackage<T>,
  filters: MarketFilterSelection,
  exceptGroup?: FilterGroupKey,
  ignoreInstalled = false,
): boolean {
  for (const key of QUERY_FILTER_KEYS) {
    if (key === exceptGroup) continue;
    if (key === 'installed' && ignoreInstalled) continue;
    const selected = filters[key];
    if (selected.length === 0) continue;
    if (!item.facets[key].some((v) => selected.includes(v))) return false;
  }
  return true;
}

export function runMarketQuery<T extends QueryablePackage>(
  index: MarketQueryIndex<T>,
  input: MarketQueryInput = {},
): MarketQueryResult<T> {
  const query = normalizeQueryText(input.query ?? '');
  const sort: MarketSortMode = input.sort ?? 'auto';
  const activeFilters = sanitizeFilters(input.filters);
  const allowedIds = input.allowedPackageIds ?? null;
  const ignoreInstalled = !index.installedAvailable;

  const scored: { item: IndexedPackage<T>; score: number }[] = [];
  for (const item of index.items) {
    if (allowedIds && !allowedIds.has(item.pkg.packageId)) continue;
    const score = scoreIndexedPackage(item, query, index);
    if (score >= 0) scored.push({ item, score });
  }

  const base = scored.map((entry) => entry.item);
  const filtered = scored.filter(({ item }) => matchesFilters(item, activeFilters, undefined, ignoreInstalled));

  filtered.sort((a, b) => {
    if (sort === 'name') {
      return compareStrings(a.item.pkg.name, b.item.pkg.name);
    }
    if (sort === 'auto' && query) {
      if (b.score !== a.score) return b.score - a.score;
    }
    return a.item.order - b.item.order;
  });

  const facets = {} as Record<FilterGroupKey, FacetOption[]>;

  for (const key of QUERY_FILTER_KEYS) {
    if (key === 'installed' && !index.installedAvailable) {
      facets.installed = [];
      continue;
    }

    const candidateSet = base.filter((item) => matchesFilters(item, activeFilters, key, ignoreInstalled));
    const selectedSet = new Set(activeFilters[key]);
    const knownIds = Array.from(index.facetLabels[key].keys());
    const options: FacetOption[] = [];

    for (const id of knownIds) {
      const count = candidateSet.filter((item) => item.facets[key].includes(id)).length;
      const selected = selectedSet.has(id);
      const allSameAndUnused =
        key === 'transparentSafe' &&
        index.distinctValues.transparentSafe.size <= 1 &&
        !selected;
      if (allSameAndUnused) continue;
      if (key === 'req' && index.distinctValues.req.size === 0 && !selected) continue;
      if (count === 0 && !selected) continue;

      options.push({
        id,
        label: index.facetLabels[key].get(id) ?? id,
        count,
        selected,
      });
    }

    // 若已选 ID 不在当前已知词表中，仍保留以支持撤销。
    for (const id of selectedSet) {
      if (!options.some((o) => o.id === id)) {
        options.push({
          id,
          label: index.facetLabels[key].get(id) ?? id,
          count: candidateSet.filter((item) => item.facets[key].includes(id)).length,
          selected: true,
        });
      }
    }

    facets[key] = options;
  }

  return {
    base,
    items: filtered.map((entry) => entry.item),
    facets,
    activeFilters,
  };
}

/** 相似效果推荐：排除自身，优先同用途数量，再按共同视觉特征数排序，同分保留原序。 */
export function getSimilarPackages<T extends { slug: string; uses?: string[]; looks?: string[] }>(
  target: T,
  all: readonly T[],
  limit = 3,
): T[] {
  const useSet = new Set(target.uses ?? []);
  const lookSet = new Set(target.looks ?? []);

  return all
    .map((pkg, order) => {
      if (pkg.slug === target.slug) return null;
      const sharedUses = (pkg.uses ?? []).filter((id) => useSet.has(id)).length;
      const sharedLooks = (pkg.looks ?? []).filter((id) => lookSet.has(id)).length;
      if (sharedUses === 0 && sharedLooks === 0) return null;
      return { pkg, sharedUses, sharedLooks, order };
    })
    .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
    .sort(
      (a, b) =>
        b.sharedUses - a.sharedUses ||
        b.sharedLooks - a.sharedLooks ||
        a.order - b.order,
    )
    .slice(0, limit)
    .map((entry) => entry.pkg);
}
