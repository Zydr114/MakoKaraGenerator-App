import type { EffectPackageInspectResponse, EffectPackageReference } from '../../protocol';
import { packageKey, referenceKey } from '../model/full-template';

export type PackageInspection =
  | { status: 'inspected'; fileName: string; pkg: EffectPackageInspectResponse }
  | { status: 'failed'; fileName: string; error: unknown };

/** 保留选择顺序，检查失败的文件也各自留一条结果。 */
export async function inspectPackageBatch(
  files: readonly File[],
  inspect: (file: File) => Promise<EffectPackageInspectResponse>,
  onProgress: (done: number) => void,
  isCurrent: () => boolean = () => true,
): Promise<PackageInspection[]> {
  const results: PackageInspection[] = [];
  let next = 0;
  let done = 0;
  const worker = async () => {
    while (next < files.length && isCurrent()) {
      const index = next++;
      const file = files[index]!;
      try {
        results[index] = { status: 'inspected', fileName: file.name, pkg: await inspect(file) };
      } catch (error) {
        results[index] = { status: 'failed', fileName: file.name, error };
      }
      if (isCurrent()) onProgress(++done);
    }
  };
  await Promise.all(Array.from({ length: Math.min(3, files.length) }, worker));
  const seen = new Set<string>();
  return results.filter((result) => {
    if (result.status === 'failed') return true;
    const key = packageKey(result.pkg.packageId, result.pkg.packageRevision);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function classifyTemplatePackage(
  result: PackageInspection,
  references: readonly EffectPackageReference[],
  used: ReadonlySet<string>,
): 'invalid' | 'present' | 'replace' | 'add' {
  if (result.status === 'failed' || !result.pkg.structureValid) return 'invalid';
  const { packageId, packageRevision } = result.pkg;
  const key = packageKey(packageId, packageRevision);
  if (references.some((r) => referenceKey(r) === key)) return 'present';
  if (references.some((r) => r.packageId === packageId && used.has(referenceKey(r)))) return 'replace';
  return 'add';
}
