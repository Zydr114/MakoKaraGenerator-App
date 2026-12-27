import type { MarketPackageSummary } from './market-types';

// The frozen author inspection examples exercise this profile in contract.test.ts.
// This check only avoids incompatible downloads. The backend still validates the archive.
export const MARKET_SDK_MINOR = '2.10';

type PackageIdentity = Pick<MarketPackageSummary, 'sdkVersion' | 'packageVersion' | 'shaderProfile'>;

export function marketPackageIncompatibility(pkg: PackageIdentity): string | undefined {
  if (pkg.packageVersion !== 3) return '此效果包格式不兼容，当前版本仅支持格式 3。';
  const sdk = typeof pkg.sdkVersion === 'string' ? pkg.sdkVersion : '';
  const prefix = MARKET_SDK_MINOR + '.';
  const patch = sdk.slice(prefix.length);
  if (!sdk.startsWith(prefix) || !/^(0|[1-9][0-9]*)$/.test(patch) || Number(patch) > 2147483647) {
    return `此包声明的 SDK 版本为 ${sdk || '未知'}，当前应用仅支持 SDK ${MARKET_SDK_MINOR}.x。请安装匹配的版本。`;
  }
  if (pkg.shaderProfile !== 'skia-ganesh-3.119.4-v2') return '此效果包的着色器版本与当前应用不兼容。';
  return undefined;
}
