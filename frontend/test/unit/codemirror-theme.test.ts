import { highlightingFor } from '@codemirror/language';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { tags, type Tag } from '@lezer/highlight';
import { describe, expect, it } from 'vitest';
import { expressionEditorTheme, sourceEditorTheme } from '../../src/editor/theme/codemirror';

function rules(state: EditorState): string {
  return state.facet(EditorView.styleModule).map(module => module.getRules()).join('\n');
}

function expectToken(state: EditorState, tag: Tag, role: string) {
  const name = highlightingFor(state, [tag]);
  expect(name).toBeTruthy();
  const rule = rules(state).split('\n').find(line => line.startsWith('.' + name + ' '));
  expect(rule).toContain('var(--mk-code-' + role + ')');
}

describe('CodeMirror 主题适配', () => {
  it('源码编辑器从全局令牌读取字号、等宽字体和语法颜色', () => {
    const state = EditorState.create({ extensions: sourceEditorTheme });
    expect(rules(state)).toContain('var(--fs)');
    expect(rules(state)).toContain('var(--font-mono)');
    expectToken(state, tags.keyword, 'keyword');
    expectToken(state, tags.comment, 'comment');
    expectToken(state, tags.string, 'string');
  });

  it('表达式使用各自的词法映射，保留独立的紧凑布局', () => {
    const state = EditorState.create({ extensions: expressionEditorTheme });
    expectToken(state, tags.operator, 'keyword');
    expectToken(state, tags.propertyName, 'type');
    expectToken(state, tags.function(tags.variableName), 'definition');
    expect(rules(state)).not.toContain('.cm-scroller');
  });
});
