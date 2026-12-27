// 仅供按需加载的两个 CodeMirror 编辑器使用。颜色和字号跟随主题令牌，切换明暗时保留编辑状态。
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { EditorView } from '@codemirror/view';
import { tags } from '@lezer/highlight';

const sourceView = EditorView.theme({
  '&': {
    height: '100%',
    fontSize: 'var(--fs)',
    color: 'var(--on-surface)',
    backgroundColor: 'var(--field)',
  },
  '.cm-scroller': { fontFamily: 'var(--font-mono)', lineHeight: '1.5' },
  '.cm-content': { caretColor: 'var(--primary)' },
  '&.cm-focused': { outline: 'none' },
  '&.cm-focused .cm-cursor': { borderLeftColor: 'var(--primary)' },
  '.cm-gutters': {
    backgroundColor: 'var(--field)',
    color: 'var(--on-surface-variant)',
    borderRight: '1px solid var(--line)',
  },
  '.cm-activeLine': { backgroundColor: 'color-mix(in srgb, var(--primary) 6%, transparent)' },
  '.cm-activeLineGutter': { backgroundColor: 'color-mix(in srgb, var(--primary) 10%, transparent)' },
  '.cm-selectionBackground, &.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground': {
    backgroundColor: 'color-mix(in srgb, var(--primary) 22%, transparent)',
  },
  '.cm-matchingBracket, &.cm-focused .cm-matchingBracket': { backgroundColor: 'color-mix(in srgb, var(--tertiary) 25%, transparent)', outline: 'none' },
  '.cm-nonmatchingBracket, &.cm-focused .cm-nonmatchingBracket': { backgroundColor: 'color-mix(in srgb, var(--error) 25%, transparent)' },
});

const sourceHighlight = HighlightStyle.define([
  { tag: [tags.keyword, tags.controlKeyword, tags.modifier], color: 'var(--mk-code-keyword)' },
  { tag: [tags.string, tags.special(tags.string), tags.character], color: 'var(--mk-code-string)' },
  { tag: [tags.comment, tags.lineComment, tags.blockComment], color: 'var(--mk-code-comment)', fontStyle: 'italic' },
  { tag: [tags.number, tags.bool, tags.null, tags.atom], color: 'var(--mk-code-number)' },
  { tag: [tags.typeName, tags.className, tags.namespace], color: 'var(--mk-code-type)' },
  { tag: [tags.definition(tags.variableName), tags.function(tags.variableName)], color: 'var(--mk-code-definition)' },
  { tag: [tags.meta, tags.annotation, tags.processingInstruction], color: 'var(--mk-code-meta)' },
  { tag: tags.standard(tags.variableName), color: 'var(--mk-code-builtin)' },
]);

const expressionHighlight = HighlightStyle.define([
  { tag: tags.string, color: 'var(--mk-code-string)' },
  { tag: [tags.number, tags.bool], color: 'var(--mk-code-number)' },
  { tag: tags.propertyName, color: 'var(--mk-code-type)' },
  { tag: tags.function(tags.variableName), color: 'var(--mk-code-definition)' },
  { tag: tags.operator, color: 'var(--mk-code-keyword)' },
]);

export const sourceEditorTheme = [syntaxHighlighting(sourceHighlight), sourceView];
export const expressionEditorTheme = syntaxHighlighting(expressionHighlight);
