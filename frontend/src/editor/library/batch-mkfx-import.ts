import { BackendError } from '../../client';
import type { EffectPackageInspectResponse, EffectPackageReference } from '../../protocol';
import { packageKey, referenceKey } from '../model/full-template';

/** 后端 UploadPreparationLimits 单客户端并发上传上限为 2，批量检查不超过该并发度。 */
const MAX_CONCURRENT_INSPECTIONS = 2;
const QUOTA_RETRY_DELAYS_MS = [120, 240] as const;

export type PackageInspection =
  | { status: 'inspected'; fileName: string; pkg: EffectPackageInspectResponse }
  | { status: 'failed'; fileName: string; error: unknown };

async function inspectWithQuotaRetry(
  file: File,
  inspect: (file: File) => Promise<EffectPackageInspectResponse>,
  isCurrent: () => boolean,
  sleep: (ms: number) => Promise<void>,
): Promise<EffectPackageInspectResponse> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await inspect(file);
    } catch (error) {
      const delay = QUOTA_RETRY_DELAYS_MS[attempt];
      const retryable = error instanceof BackendError && error.code === 'requestQuotaExceeded';
      if (!retryable || delay === undefined || !isCurrent()) throw error;
      await sleep(delay);
      if (!isCurrent()) throw error;
    }
  }
}

/** 保留选择顺序，检查失败的文件也各自留一条结果。 */
export async function inspectPackageBatch(
  files: readonly File[],
  inspect: (file: File) => Promise<EffectPackageInspectResponse>,
  onProgress: (done: number) => void,
  isCurrent: () => boolean = () => true,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
): Promise<PackageInspection[]> {
  const results: PackageInspection[] = [];
  let next = 0;
  let done = 0;
  const worker = async () => {
    while (next < files.length && isCurrent()) {
      const index = next++;
      const file = files[index]!;
      try {
        results[index] = {
          status: 'inspected',
          fileName: file.name,
          pkg: await inspectWithQuotaRetry(file, inspect, isCurrent, sleep),
        };
      } catch (error) {
        results[index] = { status: 'failed', fileName: file.name, error };
      }
      if (isCurrent()) onProgress(++done);
    }
  };
  await Promise.all(Array.from({ length: Math.min(MAX_CONCURRENT_INSPECTIONS, files.length) }, worker));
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
