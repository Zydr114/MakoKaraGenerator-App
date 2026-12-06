import type { ScriptConfigurationSummary } from '../../protocol';
import { selectedComponent, type ComponentLibraryStore } from '../library/component-library-store';
import { importableExports } from '../model/script-components';
import { downloadVerifiedArchive, type MarketRequestOptions } from './market-client';
import type { MarketCatalogV1, MarketPackageSummary } from './market-types';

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

export async function installMarketPackage(
  pkg: MarketPackageSummary,
  components: ComponentLibraryStore,
  options?: MarketRequestOptions,
): Promise<MarketInstallResult> {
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
