import { createContext, lazy, Suspense, useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import type { MakoClient } from '../../client';
import type { PerformerDto, StyleColor, StyleGradient, StyleGradientStop } from '../../protocol';
import { buildExpressionPreviewScenarios, buildPerformerColorExpression, buildPerformerStopsExpression, DEFAULT_EXPRESSION_SCENARIOS,
  detectColorPreset, detectStopsPreset, type ExpressionPreviewScenario } from '../model/style-expressions';
import { formatColor } from '../model/settings';
import { gradientFrom } from '../model/template-groups';
import { useI18n } from '../i18n';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { ColorField, Select } from '../ui/fields';
import { ExpressionPreview, useExpressionPreview } from './ExpressionPreview';

const StyleExpressionEditor = lazy(() => import('./StyleExpressionEditor'));
interface ExpressionEditorRequest {
  id: string;
  label: string;
  expectedResult: 'color' | 'stops';
  value: string;
  onCommit: (expression: string) => void;
  onPreview?: (source: string, response: import('../../protocol').StyleExpressionEvaluateResponse) => void;
  disabled: boolean;
}

interface ExpressionContextValue {
  client?: MakoClient | undefined;
  scenarios: readonly ExpressionPreviewScenario[];
  activeEditorId?: string | undefined;
  openEditor?: (request: ExpressionEditorRequest) => void;
}

const ExpressionContext = createContext<ExpressionContextValue>({ scenarios: DEFAULT_EXPRESSION_SCENARIOS });

export function ExpressionFieldsProvider({ client, performers, children }: { client: MakoClient | undefined; performers?: readonly PerformerDto[] | undefined; children: ReactNode }) {
  const [request, setRequest] = useState<ExpressionEditorRequest | null>(null);
  const scenarios = useMemo(() => performers ? buildExpressionPreviewScenarios(performers) : DEFAULT_EXPRESSION_SCENARIOS, [performers]);
  const context = useMemo(() => ({ client, scenarios, activeEditorId: request?.id, openEditor: setRequest }), [client, scenarios, request?.id]);
  return <ExpressionContext.Provider value={context}>
    {children}
    {client && request && <Dialog open title="编辑样式表达式" onClose={() => setRequest(null)}
      description={<><strong>{request.label}</strong> · {request.expectedResult === 'color' ? '颜色' : '渐变色标'} · MSE<br />Ctrl/⌘ + Enter 应用</>}
      actions={<Button variant="text" size="sm" onPress={() => setRequest(null)}>取消</Button>}
      className="style-expression-dialog">
      <Suspense fallback={<div className="expression-loading">载入编辑器…</div>}>
        <StyleExpressionEditor client={client} expectedResult={request.expectedResult} value={request.value}
          scenarios={scenarios} disabled={request.disabled} expanded autoCommitOnBlur={false} applyLabel="应用并关闭"
          onCommit={value => { request.onCommit(value); setRequest(null); }} {...(request.onPreview ? { onPreview: request.onPreview } : {})} />
      </Suspense>
    </Dialog>}
  </ExpressionContext.Provider>;
}

function FxButton({ open, onPress, disabled, label }: { open: boolean; onPress: () => void; disabled: boolean; label: string }) {
  const { t } = useI18n();
  return <Button variant={open ? 'tonal' : 'ghost'} size="sm" className="expression-toggle"
    data-label={t('common.expression')}
    aria-label={label + '表达式编辑器'} aria-haspopup="dialog" aria-expanded={open} isDisabled={disabled} onPress={onPress}>fx</Button>;
}

export function ExpressionColorField({ label, color, expression, onColor, onExpression, disabled, compact }: {
  label: string; color: StyleColor; expression?: string | null | undefined; disabled: boolean; compact?: boolean | undefined;
  onColor: (color: StyleColor) => void; onExpression: (expression: string) => void;
}) {
  const { client, scenarios, openEditor, activeEditorId } = useContext(ExpressionContext);
  const editorId = useId();
  const previous = useRef(color);
  useEffect(() => { if (!expression) previous.current = color; }, [color, expression]);
  const preset = expression ? detectColorPreset(expression) : undefined;
  const mode = preset?.kind ?? 'fixed';
  const fallback = preset?.kind === 'performer' ? preset.fallback : expression ? previous.current : color;
  const open = () => openEditor?.({ id: editorId, label, expectedResult: 'color', value: expression ?? formatColor(color), onCommit: onExpression, disabled });
  if (!client) return <ColorField label={label} size="sm" labelPlacement={compact ? 'none' : 'side'} value={color} onCommit={onColor} disabled={disabled} />;
  return <div className="expression-field expression-color">
    <div className="expression-mode">
      <Select label={label + '模式'} size="sm" labelPlacement="none" value={mode} disabled={disabled}
        options={[{ value: 'fixed', label: '固定颜色' }, { value: 'performer', label: '跟随演唱者' },
          { value: 'custom', label: '表达式' }]}
        onChange={next => {
          if (next === 'fixed') onColor(fallback);
          else if (next === 'performer') onExpression(buildPerformerColorExpression(fallback));
          else open();
        }} />
      <FxButton label={label} open={activeEditorId === editorId} onPress={open} disabled={disabled} />
    </div>
    {mode !== 'custom' && <ColorField label={mode === 'performer' ? '默认回退色' : label} size="sm"
      labelPlacement={mode === 'performer' ? 'inside' : compact ? 'none' : 'side'} value={fallback} disabled={disabled}
      onCommit={next => mode === 'performer' ? onExpression(buildPerformerColorExpression(next)) : onColor(next)} />}
    {mode === 'custom' && <div className="expression-custom-summary">
      <code>{expression}</code>
    </div>}
  </div>;
}

export function ExpressionStopsField({ gradient, onChange, disabled, children }: {
  gradient: StyleGradient; onChange: (gradient: StyleGradient) => void; disabled: boolean; children: ReactNode;
}) {
  const { client, scenarios, openEditor, activeEditorId } = useContext(ExpressionContext);
  const editorId = useId();
  const source = gradient.stopsExpression;
  const preset = source ? detectStopsPreset(source) : undefined;
  const mode = preset?.kind ?? 'manual';
  const fallback = preset && preset.kind !== 'custom' ? preset.fallback : gradient.stops?.[0]?.color ?? { red: 255, green: 255, blue: 255, alpha: 255 };
  const preview = useExpressionPreview(client, source ?? undefined, 'stops', scenarios);
  const editorStops = useRef<{ source: string; scenarios: readonly ExpressionPreviewScenario[]; stops: StyleGradientStop[] } | undefined>(undefined);
  const setSource = (stopsExpression: string) => onChange({ ...gradient, stops: [], stopsExpression });
  const open = () => openEditor?.({ id: editorId, label: '渐变色标', expectedResult: 'stops',
    value: source ?? 'stops(' + gradient.stops?.map(s => s.offset + ', ' + formatColor(s.color)).join(', ') + ')',
    onCommit: setSource, disabled, onPreview: (text, response) => {
      const stops = response.results.at(-1)?.stops;
      if (response.valid && stops) editorStops.current = { source: text, scenarios, stops };
    } });
  if (!client) return children;
  return <div className="expression-field">
    <div className="expression-mode">
      <Select label="色标模式" size="sm" labelPlacement="none" value={mode} disabled={disabled}
        options={[{ value: 'manual', label: '手动色标' }, { value: 'hard', label: '演唱者硬边' }, { value: 'soft', label: '演唱者柔和' },
          { value: 'custom', label: '表达式' }]}
        onChange={next => {
          if (next === 'manual') {
            // 三人情境可保留合唱色带；尚未取得有效色标时沿用标准双标。
            const cached = editorStops.current;
            const stops = preview?.response?.results.at(-1)?.stops ?? (cached?.source === source && cached?.scenarios === scenarios ? cached.stops : undefined);
            onChange({ ...gradient, stopsExpression: null, stops: stops ?? gradientFrom(fallback).gradient.stops });
          } else if (next === 'hard' || next === 'soft') setSource(buildPerformerStopsExpression(next, fallback));
          else if (next === 'custom') open();
        }} />
      <FxButton label="渐变色标" open={activeEditorId === editorId} onPress={open} disabled={disabled} />
    </div>
    {mode === 'manual' && children}
    {(mode === 'hard' || mode === 'soft') && <ColorField label="默认回退色" size="sm" labelPlacement="inside" value={fallback}
      onCommit={color => setSource(buildPerformerStopsExpression(mode, color))} disabled={disabled} />}
    {source && <>
      <ExpressionPreview scenarios={scenarios} response={preview?.response} />
      {preview?.error && <span className="expression-error" role="status">{preview.error}</span>}
    </>}
    {mode === 'custom' && <div className="expression-custom-summary">
      <code>{source}</code>
    </div>}
  </div>;
}
