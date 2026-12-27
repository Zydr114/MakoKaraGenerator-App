import type { ScriptConfigurationSummary } from '../../protocol';
import { selectedComponent, type ComponentLibraryStore } from '../library/component-library-store';
import { importableExports } from '../model/script-components';
import { marketPackageIncompatibility } from './market-compatibility';
import { downloadVerifiedArchive, fetchMarketCatalog, type MarketRequestOptions } from './market-client';
import type { MarketCatalogV1, MarketDeepLinkInstallRequest, MarketPackageSummary } from './market-types';

export interface MarketInstallResult {
  createdCount: number;
  firstConfigurationId?: string;
}

export function findPackageInCatalog(
  catalog: MarketCatalogV1,
  target: { packageId: string; slug?: string },
): MarketPackageSummary | undefined {
  const pkg = catalog.packages.find((entry) => entry.packageId === target.packageId);
  if (pkg) return target.slug === undefined || pkg.slug === target.slug ? pkg : undefined;
  return target.slug === undefined ? undefined : catalog.packages.find((entry) => entry.slug === target.slug);
}

export async function loadDeepLinkPackage(request: MarketDeepLinkInstallRequest, options?: MarketRequestOptions): Promise<MarketPackageSummary> {
  const catalog = await fetchMarketCatalog(request.catalogUrl, options);
  const pkg = findPackageInCatalog(catalog, request);
  if (!pkg) throw new Error(`市场目录中找不到效果包“${request.packageId}”（${request.slug}）。`);
  return pkg;
}

export async function installMarketPackage(
  pkg: MarketPackageSummary,
  components: ComponentLibraryStore,
  options?: MarketRequestOptions,
): Promise<MarketInstallResult> {
  const incompatibility = marketPackageIncompatibility(pkg);
  if (incompatibility) throw new Error(incompatibility);
  if (components.state.status === 'failed') throw new Error(components.state.notice?.message ?? '读取效果组件库失败。');
  const file = await downloadVerifiedArchive(pkg, options);
  options?.signal?.throwIfAborted();
  const inspected = await components.inspectPackageFile(file);
  const exports = inspected.structureValid ? importableExports(inspected) : [];
  if (exports.length === 0) {
    const reason = inspected.diagnostics.map((diagnostic) => diagnostic.message).join('；')
      || (inspected.structureValid ? '包中没有可导入的导出项。' : '效果包结构无效。');
    throw new Error(`无法安装“${pkg.name}”：${reason}`);
  }
  options?.signal?.throwIfAborted();
  const createdCount = await components.importPackage(inspected, exports);
  const firstConfigurationId = createdCount > 0 ? selectedComponent(components.state) : undefined;
  return firstConfigurationId === undefined ? { createdCount } : { createdCount, firstConfigurationId };
}

export function installedPackagesMap(configurations: readonly ScriptConfigurationSummary[] | undefined): Map<string, ScriptConfigurationSummary[]> {
  const packages = new Map<string, ScriptConfigurationSummary[]>();
  for (const configuration of configurations ?? []) {
    const installed = packages.get(configuration.packageId);
    if (installed) installed.push(configuration);
    else packages.set(configuration.packageId, [configuration]);
  }
  return packages;
}
