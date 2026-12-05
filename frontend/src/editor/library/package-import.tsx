import { useEffect, useRef, useState, type DragEvent } from 'react';
import type { EffectPackageInspectResponse } from '../../protocol';
import { shortRevision } from '../model/full-template';
import { errorText } from '../session/editor-session';
import { toast } from '../ui/feedback';
import { ProgressBar } from '../ui/indicators';
import { Note } from '../workspace/panel';
import { inspectPackageBatch, type PackageInspection } from './batch-mkfx-import';

type Pending =
  | { status: 'inspecting'; done: number; total: number }
  | { status: 'ready'; results: PackageInspection[] };

export function usePackageInspection(inspect: (file: File) => Promise<EffectPackageInspectResponse>, scope: object | null) {
  const [pending, setPending] = useState<Pending | null>(null);
  const seq = useRef(0);
  const inFlight = useRef<Promise<void>>(undefined);
  useEffect(() => {
    setPending(null);
    return () => { seq.current++; };
  }, [scope]);

  const close = () => {
    seq.current++;
    setPending(null);
  };
  const pick = (files: File[]) => {
    const packages = files.filter((file) => /\.mkfx$/i.test(file.name));
    const ignored = files.length - packages.length;
    if (ignored > 0) toast(`只支持 .mkfx，已跳过 ${ignored} 个文件`);
    const total = packages.length;
    if (total === 0) return;

    const mine = ++seq.current;
    const isCurrent = () => seq.current === mine;
    setPending({ status: 'inspecting', done: 0, total });
    const previous = inFlight.current;
    inFlight.current = (async () => {
      // 等上一批已发出的检查结束，关闭后重选也不超过单客户端上传并发上限。
      await previous;
      if (!isCurrent()) return;
      const results = await inspectPackageBatch(packages, inspect, (done) => setPending({ status: 'inspecting', done, total }), isCurrent);
      if (isCurrent()) setPending({ status: 'ready', results });
    })();
  };
  return { pending, pick, close };
}

export function packageDropHandlers(disabled: boolean, pick: (files: File[]) => void) {
  return {
    onDragOver(event: DragEvent<HTMLElement>) {
      if (!event.dataTransfer.types.includes('Files')) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = disabled ? 'none' : 'copy';
    },
    onDrop(event: DragEvent<HTMLElement>) {
      if (!event.dataTransfer.types.includes('Files')) return;
      event.preventDefault();
      if (!disabled) pick(Array.from(event.dataTransfer.files));
    },
  };
}

export function PackageInspectionProgress({ done, total }: { done: number; total: number }) {
  return <ProgressBar label={`正在检查 ${done} / ${total} 个效果包…`} value={done / total * 100} showLabel />;
}

export function PackageInspectionTitle({ pkg }: { pkg: EffectPackageInspectResponse }) {
  return (
    <div className="package-pending-title">
      <b>{pkg.name}</b> {pkg.version} · 修订 {shortRevision(pkg.packageRevision)} · {pkg.files.length} 个文件
    </div>
  );
}

export function PackageDiagnostics({ pkg }: { pkg: EffectPackageInspectResponse }) {
  if (pkg.diagnostics.length === 0) return null;
  return (
    <ul className="package-diagnostics">
      {pkg.diagnostics.map((d, i) => (
        <li key={i}>
          <code>{d.code}</code> {d.path && <span className="faint">{d.path}</span>} {d.message}
        </li>
      ))}
    </ul>
  );
}

export function PackageInspectionProblem({ result }: { result: PackageInspection }) {
  const message = result.status === 'failed' ? errorText(result.error) : '包的结构无效';
  return (
    <>
      <Note error>{result.fileName}：{message}（已跳过）</Note>
      {result.status === 'inspected' && <PackageDiagnostics pkg={result.pkg} />}
    </>
  );
}
