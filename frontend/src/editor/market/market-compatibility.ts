import type { MarketPackageSummary } from './market-types';

// The frozen author inspection examples exercise this profile in contract.test.ts.
// This check only avoids incompatible downloads. The backend still validates the archive.
export const MARKET_SDK_MINOR = '2.10';

// 与 SDK 已冻结的 CapabilityNames 同步，market.test.ts 校验全部名称。仅预检必需能力，
// optionalRequires 的回退与归档的实际授权仍由宿主处理。
export const MARKET_SDK_CAPABILITIES: ReadonlySet<string> = new Set([
  'audio.gpuTexture', 'audio.rhythm', 'audio.spectrum', 'cluster.affine', 'cluster.font', 'cluster.glyph',
  'cluster.glyphLayers', 'cluster.opacity', 'cluster.style', 'cluster.warp', 'geometry.deformer',
  'geometry.history', 'geometry.outline', 'graph.nodes.v2', 'graph.params.dynamic', 'graph.space.local',
  'graph.surface.float', 'group.affine', 'group.opacity', 'image.graph', 'image.graph.group',
  'image.graph.weight', 'line.affine', 'line.exit', 'line.opacity', 'mark.affine', 'mark.warp',
  'material.glyphSdf', 'material.layer.transient', 'material.localUV', 'material.uniform',
  'media.features', 'particles.attachment', 'particles.burst', 'particles.continuous',
  'particles.sources.v2', 'resources.fontHandle', 'resources.glyphSet', 'resources.svg.atlas',
  'resources.svg.vector', 'sdk.api.2.10.r1', 'shader.stdlib.v1', 'style.fill', 'style.glow',
  'style.glow.transient', 'style.shadow', 'style.shadow.transient', 'style.stroke', 'style.wipe',
  'sweep.ink', 'sweep.mask', 'timeline.events.v2', 'timeline.index', 'token.affine', 'token.opacity',
  'token.typography', 'token.warp', 'transform.25d', 'typography.read', 'visuals.afterimages',
  'visuals.attachment', 'visuals.dots', 'visuals.dynamicPath', 'visuals.instances',
  'visuals.layers.extended', 'visuals.mesh2d', 'visuals.paths', 'visuals.polyline', 'visuals.replacement',
  'visuals.ribbon', 'visuals.segments', 'visuals.sprites', 'visuals.textSurface', 'visuals.trails',
]);

type PackageIdentity = Pick<MarketPackageSummary, 'sdkVersion' | 'packageVersion' | 'shaderProfile' | 'requires'>;

export function marketPackageIncompatibility(pkg: PackageIdentity): string | undefined {
  if (pkg.packageVersion !== 3) return '此效果包格式不兼容，当前版本仅支持格式 3。';
  const sdk = typeof pkg.sdkVersion === 'string' ? pkg.sdkVersion : '';
  const prefix = MARKET_SDK_MINOR + '.';
  const patch = sdk.slice(prefix.length);
  if (!sdk.startsWith(prefix) || !/^(0|[1-9][0-9]*)$/.test(patch) || Number(patch) > 2147483647) {
    return `此包声明的 SDK 版本为 ${sdk || '未知'}，当前应用仅支持 SDK ${MARKET_SDK_MINOR}.x。请安装匹配的版本。`;
  }
  if (pkg.shaderProfile !== 'skia-ganesh-3.119.4-v2') return '此效果包的着色器版本与当前应用不兼容。';
  const missing = pkg.requires?.filter(name => !MARKET_SDK_CAPABILITIES.has(name));
  if (missing?.length) return `当前应用不支持此包所需的 SDK 能力（${missing.join('、')}）。请更新应用后再安装。`;
  return undefined;
}
