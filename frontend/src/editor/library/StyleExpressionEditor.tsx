import { autocompletion, type CompletionContext } from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { HighlightStyle, StreamLanguage, syntaxHighlighting } from '@codemirror/language';
import { setDiagnostics } from '@codemirror/lint';
import { Compartment, EditorState } from '@codemirror/state';
import { Decoration, EditorView, keymap, MatchDecorator, ViewPlugin, WidgetType, type ViewUpdate } from '@codemirror/view';
import { tags } from '@lezer/highlight';
import { useEffect, useRef, useState } from 'react';
import type { MakoClient } from '../../client';
import type { StyleExpressionEvaluateResponse } from '../../protocol';
import { DEFAULT_EXPRESSION_SCENARIOS, MSE_SYMBOLS, type ExpressionPreviewScenario } from '../model/style-expressions';
import { Button } from '../ui/Button';
import { ExpressionPreview, useExpressionPreview } from './ExpressionPreview';
import './style-expression-editor.css';

const language = StreamLanguage.define({
  token(stream) {
    if (stream.eatSpace()) return null;
    if (stream.match(/^#[\da-f]+/i)) return 'string';
    if (stream.match(/^(?:\d+(?:\.\d*)?|\.\d+)%?/)) return 'number';
    if (stream.match(/^(true|false)\b/)) return 'bool';
    if (stream.match(/^performer\.(colors|color|count)\b/)) return 'propertyName';
    if (stream.match(/^[a-zA-Z]\w*(?=\s*\()/)) return 'variableName.function';
    if (stream.match(/^(?:\?\?|\|>|&&|\|\||[?:+*/!<>=-])/)) return 'operator';
    stream.next();
    return null;
  },
});
const highlighting = HighlightStyle.define([
  { tag: tags.string, color: 'var(--mk-code-string)' },
  { tag: [tags.number, tags.bool], color: 'var(--mk-code-number)' },
  { tag: tags.propertyName, color: 'var(--mk-code-type)' },
  { tag: tags.function(tags.variableName), color: 'var(--mk-code-definition)' },
  { tag: tags.operator, color: 'var(--mk-code-keyword)' },
]);

class ColorWidget extends WidgetType {
  constructor(private readonly hex: string) { super(); }
  override eq(other: ColorWidget) { return this.hex === other.hex; }
  override toDOM() {
    const dot = document.createElement('i');
    dot.className = 'expression-literal';
    dot.style.backgroundColor = this.hex;
    dot.setAttribute('aria-hidden', 'true');
    return dot;
  }
}
const colorWidgets = new MatchDecorator({
  regexp: /#(?:[\da-f]{8}|[\da-f]{6}|[\da-f]{4}|[\da-f]{3})(?!\w)/gi,
  decorate(add, from, _to, match) { add(from, from, Decoration.widget({ widget: new ColorWidget(match[0]), side: -1 })); },
});
const swatches = ViewPlugin.fromClass(class {
  decorations;
  constructor(view: EditorView) { this.decorations = colorWidgets.createDeco(view); }
  update(update: ViewUpdate) { this.decorations = colorWidgets.updateDeco(update, this.decorations); }
}, { decorations: v => v.decorations });

const completions = MSE_SYMBOLS.map(({ name, signature, description }) => ({
  label: name, type: name.startsWith('performer.') ? 'property' : 'function', detail: signature, info: description,
}));

function complete(context: CompletionContext) {
  const word = context.matchBefore(/[a-zA-Z][\w.]*/);
  if (!word && !context.explicit) return null;
  return { from: word?.from ?? context.pos, validFor: /^[\w.]*$/, options: completions };
}
const writable = new Compartment();
const permissions = (disabled?: boolean) => [EditorState.readOnly.of(!!disabled), EditorView.editable.of(!disabled)];
interface Props {
  client: MakoClient;
  expectedResult: 'color' | 'stops';
  value: string;
  onCommit: (expression: string) => void;
  disabled?: boolean;
  scenarios?: readonly ExpressionPreviewScenario[];
  onPreview?: (source: string, response: StyleExpressionEvaluateResponse) => void;
  expanded?: boolean | undefined;
  autoCommitOnBlur?: boolean | undefined;
  applyLabel?: string | undefined;
}

export default function StyleExpressionEditor({ scenarios = DEFAULT_EXPRESSION_SCENARIOS, autoCommitOnBlur = true, applyLabel = '应用', ...props }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const [draft, setDraft] = useState(props.value);
  const evaluation = useExpressionPreview(props.client, draft, props.expectedResult, scenarios);
  const response = evaluation?.response;
  const pending = useRef<string | undefined>(undefined);
  const submitted = useRef<string | undefined>(undefined);
  const latest = useRef({ ...props, draft, evaluation });
  latest.current = { ...props, draft, evaluation };

  function commit() {
    const { value, disabled, onCommit, draft: source, evaluation: current } = latest.current;
    if (disabled || source === value || source !== view.current?.state.doc.toString() || submitted.current === source) return;
    if (!current) { pending.current = source; return; }
    pending.current = undefined;
    if (current.response?.valid) {
      submitted.current = source;
      onCommit(source);
    }
  }
  function replace(text: string) {
    const editor = view.current;
    pending.current = undefined;
    if (editor && text !== editor.state.doc.toString()) editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: text } });
  }

  useEffect(() => {
    const editor = new EditorView({ parent: host.current!, doc: latest.current.value, extensions: [
      language, syntaxHighlighting(highlighting), swatches, history(), EditorView.lineWrapping,
      EditorView.contentAttributes.of({ 'aria-label': '样式表达式' }),
      writable.of(permissions(latest.current.disabled)),
      keymap.of([{ key: 'Mod-Enter', run: () => { commit(); return true; } }, ...defaultKeymap, ...historyKeymap]),
      autocompletion({ override: [complete] }),
      EditorView.updateListener.of(update => {
        if (update.docChanged) {
          pending.current = undefined;
          submitted.current = undefined;
          setDraft(update.state.doc.toString());
        }
      }),
    ] });
    view.current = editor;
    return () => { editor.destroy(); view.current = null; };
  }, []);
  useEffect(() => replace(props.value), [props.value]);
  useEffect(() => { view.current?.dispatch({ effects: writable.reconfigure(permissions(props.disabled)) }); }, [props.disabled]);
  const diagnostics = [...(response?.diagnostics ?? []), ...(response?.results.flatMap(r => r.diagnostics) ?? [])];
  useEffect(() => {
    const editor = view.current;
    if (!editor || editor.state.doc.toString() !== draft) return;
    editor.dispatch(setDiagnostics(editor.state, diagnostics.map(d => {
      const from = Math.min(draft.length, Math.max(0, d.offset));
      return { from, to: Math.min(draft.length, from + Math.max(0, d.length)), severity: 'error', message: d.message };
    })));
    if (response) latest.current.onPreview?.(draft, response);
    if (evaluation && pending.current === draft) commit();
  }, [draft, evaluation]);

  const error = evaluation?.error ?? [...new Set(diagnostics.map(d => d.message))].join(' · ');
  return <div className={`style-expression-editor${props.expanded ? ' expanded' : ''}`} onBlur={e => {
    if (autoCommitOnBlur && !e.currentTarget.contains(e.relatedTarget)) commit();
  }}>
    <div ref={host} className="expression-cm" />
    <div className="expression-diagnostic" role="status" aria-live="polite">{error && <span>{error}</span>}</div>
    <ExpressionPreview scenarios={scenarios} response={response} />
    <div className="expression-actions">
      <Button variant="text" size="sm" isDisabled={props.disabled || draft === props.value} onPress={() => replace(props.value)}>还原</Button>
      <Button variant="tonal" size="sm" isDisabled={props.disabled || !response?.valid || draft === props.value} onPress={commit}>{applyLabel}</Button>
    </div>
  </div>;
}
