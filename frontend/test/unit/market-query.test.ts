import { describe, expect, it } from 'vitest';
import type { ScriptConfigurationSummary } from '../../src/protocol';
import {
  buildCatalogQueryIndex,
  formatRequireFacetLabel,
  getSimilarPackages,
  runMarketQuery,
  type MarketFilterSelection,
} from '../../src/editor/market/market-query';
import type { MarketCatalogV1, MarketPackageSummary } from '../../src/editor/market/market-types';
import queryCases from './fixtures/query-cases.json';
import officialSample from './fixtures/official-catalog-v1-sample.json';

interface QueryCase {
  id: string;
  query?: string;
  filters?: Partial<MarketFilterSelection>;
  expectedCount: number;
  expectedSlugs?: string[];
  expectedSlugsUnordered?: string[];
  mustIncludeSlugs?: string[];
}

const sampleCatalog = officialSample as unknown as Pick<MarketCatalogV1, 'packages' | 'taxonomy'>;

describe('市场统一检索与分面引擎', () => {
  it('最低 API 在筛选和详情中使用市场显示名，未知要求保留原文', () => {
    expect(formatRequireFacetLabel('sdk.api.2.10.r1')).toBe('SDK 2.10 API r1');
    expect(formatRequireFacetLabel('sdk.api.2.10.r2')).toBe('sdk.api.2.10.r2');
    expect(formatRequireFacetLabel('constructor')).toBe('constructor');
    const pkg = { ...sampleCatalog.packages[0]!, requires: ['sdk.api.2.10.r1'] };
    const index = buildCatalogQueryIndex({ packages: [pkg] });
    expect(index.facetLabels.req.get('sdk.api.2.10.r1')).toBe('SDK 2.10 API r1');
    expect(runMarketQuery(index, { filters: { req: ['sdk.api.2.10.r1'] } }).items).toHaveLength(1);
  });

  it('完整通过上游共享 query-cases.json 回归样本', () => {
    const index = buildCatalogQueryIndex(sampleCatalog);
    for (const c of queryCases.cases as QueryCase[]) {
      const result = runMarketQuery(index, {
        ...(c.query !== undefined ? { query: c.query } : {}),
        ...(c.filters !== undefined ? { filters: c.filters } : {}),
      });
      const slugs = result.items.map((item) => item.pkg.slug);
      expect(slugs, `case ${c.id} count`).toHaveLength(c.expectedCount);
      if (c.expectedSlugs) {
        expect(slugs, `case ${c.id} exact slugs`).toEqual(c.expectedSlugs);
      }
      if (c.expectedSlugsUnordered) {
        expect([...slugs].sort(), `case ${c.id} unordered slugs`).toEqual([...c.expectedSlugsUnordered].sort());
      }
      if (c.mustIncludeSlugs) {
        for (const required of c.mustIncludeSlugs) {
          expect(slugs, `case ${c.id} must include ${required}`).toContain(required);
        }
      }
    }
  });

  it('无区分度的 transparentSafe 全部相同时默认隐藏，已选中时保留以供撤销', () => {
    const index = buildCatalogQueryIndex(sampleCatalog);
    const defaultResult = runMarketQuery(index);
    expect(defaultResult.facets.transparentSafe).toEqual([]);

    const selectedZero = runMarketQuery(index, { filters: { transparentSafe: ['no'] } });
    expect(selectedZero.items).toHaveLength(0);
    expect(selectedZero.facets.transparentSafe).toEqual([
      { id: 'no', label: '仅不透明背景', count: 0, selected: true },
    ]);
  });

  it('支持按 packageId + packageRevision 划分安装状态分面，组件库不可用时隐藏', () => {
    const first = sampleCatalog.packages[0]!;
    const second = sampleCatalog.packages[1]!;
    const installed = new Map<string, ScriptConfigurationSummary[]>([
      [first.packageId, [{
        configurationId: 'cfg-1', name: 'A', kind: 'Effect', packageId: first.packageId,
        packageRevision: first.revision, sourceRevision: first.revision, exportId: 'e1', bindingKinds: [],
      }]],
      [second.packageId, [{
        configurationId: 'cfg-2', name: 'B', kind: 'Effect', packageId: second.packageId,
        packageRevision: 'other-rev', sourceRevision: 'other-rev', exportId: 'e2', bindingKinds: [],
      }]],
    ]);

    const index = buildCatalogQueryIndex(sampleCatalog, { installed, installedAvailable: true });
    const result = runMarketQuery(index, { filters: { installed: ['same', 'other'] } });
    expect(result.items.map((entry) => entry.pkg.slug)).toEqual([first.slug, second.slug]);
    expect(result.facets.installed).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'same', count: 1, selected: true }),
      expect.objectContaining({ id: 'other', count: 1, selected: true }),
      expect.objectContaining({ id: 'none', count: sampleCatalog.packages.length - 2, selected: false }),
    ]));

    const unavailable = buildCatalogQueryIndex(sampleCatalog, { installed, installedAvailable: false });
    const ignored = runMarketQuery(unavailable, { filters: { installed: ['same'] } });
    expect(ignored.facets.installed).toEqual([]);
    expect(ignored.items).toHaveLength(sampleCatalog.packages.length);
  });

  it('兼容缺 taxonomy / uses / looks 的旧第三方源，保留自由标签与导出类型筛选', () => {
    const legacyPkg: MarketPackageSummary = {
      slug: 'legacy-glow',
      packageId: 'third.legacy-glow',
      name: '旧版辉光',
      summary: '老市场包',
      version: '1.0.0',
      revision: 'r1',
      packageVersion: 2,
      sdkVersion: '2.0.0',
      shaderProfile: 'none',
      category: 'graph',
      tags: ['辉光', 'Bloom'],
      author: { name: 'Indie' },
      license: 'MIT',
      verified: false,
      transparentSafe: false,
      requires: ['backdrop.below'],
      exportKinds: ['graph'],
      parameterCount: 0,
      media: { coverUrl: null, previewVideoUrl: null, transparentPreviewVideoUrl: null },
      archive: { fileName: 'legacy-glow.mkfx', url: 'https://third.example/legacy.mkfx', sizeBytes: 10, sha256: 'abc' },
      links: { detailPageUrl: '', detailApiUrl: '', sourceUrl: '', installUri: '' },
    };
    const index = buildCatalogQueryIndex({ packages: [legacyPkg] });
    const res = runMarketQuery(index, { query: 'bloom', filters: { exp: ['graph'] } });
    expect(res.items).toHaveLength(1);
    expect(res.facets.uses).toEqual([]);
    expect(res.facets.exp).toEqual([{ id: 'graph', label: '后处理图', count: 1, selected: true }]);
  });

  it('相似效果推荐排除自身，优先共同用途数再按共同视觉特征数排序', () => {
    const target = sampleCatalog.packages.find((p) => p.slug === 'raindrop-ripple-cursor')!;
    const similar = getSimilarPackages(target, sampleCatalog.packages, 3);
    expect(similar).toHaveLength(3);
    expect(similar.map((p) => p.slug)).not.toContain(target.slug);
    for (const pkg of similar) {
      expect(pkg.uses?.some((u) => target.uses?.includes(u)) || pkg.looks?.some((l) => target.looks?.includes(l))).toBe(true);
    }
  });
});
