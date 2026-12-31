import { useEffect, useState } from 'react';
import { Button } from '../ui/Button';
import { missingReading, type DraftRubyTarget } from './draft-ruby';
import type { DiffPreviewRow } from './full-text-diff';

/** 语言识别分批让出主线程，新版本到达就取消旧检查。 */
export function ReadingGaps({ rows, cursor, onJump, branchId, language, languages }: {
  rows: readonly DiffPreviewRow[];
  cursor: number;
  onJump: (line: number) => void;
} & Pick<DraftRubyTarget, 'languages' | 'branchId' | 'language'>) {
  const [result, setResult] = useState<{ rows: readonly DiffPreviewRow[]; lines: number[] }>();
  useEffect(() => {
    let index = 0;
    const lines: number[] = [];
    function scan() {
      const deadline = performance.now() + 6;
      while (index < rows.length && performance.now() < deadline) {
        if (missingReading(rows, index, { branchId, language, languages })) lines.push(index + 1);
        index++;
      }
      if (index === rows.length) setResult({ rows, lines });
      else timer = setTimeout(scan, 0);
    }
    let timer = setTimeout(scan, 200);
    return () => clearTimeout(timer);
  }, [rows, branchId, language, languages]);
  if (result?.rows !== rows || !result.lines.length) return null;
  return <Button size="sm" variant="text" onPress={() => onJump(result.lines.find(n => n > cursor) ?? result.lines[0]!)}>
    {result.lines.length} 行待注音
  </Button>;
}
