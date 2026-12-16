import { useEffect, useRef, useState } from 'react';
import type { MakoClient } from '../../client';
import type { StyleExpressionEvaluateResponse } from '../../protocol';
import type { ExpressionPreviewScenario } from '../model/style-expressions';
import { formatColor } from '../model/settings';

export function useExpressionPreview(client: MakoClient | undefined, source: string | undefined, expectedResult: 'color' | 'stops', scenarios: readonly ExpressionPreviewScenario[]) {
  const sequence = useRef(0);
  const [state, setState] = useState<{
    client: MakoClient; source: string; expectedResult: string; scenarios: readonly ExpressionPreviewScenario[];
    response?: StyleExpressionEvaluateResponse; error?: string;
  }>();
  useEffect(() => {
    const id = ++sequence.current;
    if (!client || source === undefined) return;
    const abort = new AbortController();
    const query = { client, source, expectedResult, scenarios };
    const timer = setTimeout(async () => {
      try {
        const response = await client.styleExpressions.evaluate({ source, expectedResult, scenarios: scenarios.map(s => s.colors) }, abort.signal);
        if (!abort.signal.aborted && id === sequence.current) setState({ ...query, response });
      } catch (error) {
        if (!abort.signal.aborted && id === sequence.current) setState({ ...query, error: error instanceof Error ? error.message : String(error) });
      }
    }, 60);
    return () => { clearTimeout(timer); abort.abort(); };
  }, [client, source, expectedResult, scenarios]);
  return state?.source === source && state?.client === client && state?.expectedResult === expectedResult && state?.scenarios === scenarios ? state : undefined;
}

export function ExpressionPreview({ scenarios, response }: { scenarios: readonly ExpressionPreviewScenario[]; response: StyleExpressionEvaluateResponse | undefined }) {
  return <div className="expression-preview" aria-label="演唱者情境预览">
    {scenarios.map(({ label }, i) => {
      const result = response?.results[i];
      const paint = result?.color ? formatColor(result.color) : result?.stops?.length
        ? 'linear-gradient(90deg, ' + result.stops.map(s => formatColor(s.color) + ' ' + s.offset * 100 + '%').join(', ') + ')' : undefined;
      return <div key={i} title={result?.foldedToSolid ? label + ' · 单色已折叠纯色' : label}>
        <span className="expression-chip"><i style={{ background: paint }} /></span><small>{label}</small>
      </div>;
    })}
  </div>;
}
