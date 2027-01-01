// @vitest-environment happy-dom
import { undo } from '@codemirror/commands';
import { EditorState } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  LyricEditor, editInlineRuby, focusLyricLine, pastePlainText, type LyricEditorCache, type LyricEditorProps,
} from '../../src/editor/lyrics/LyricEditor';
import { computeFullTextDiff } from '../../src/editor/lyrics/full-text-diff';
import { lyricMarkup } from '../../src/editor/lyrics/lyric-editor-marks';

let container: HTMLDivElement;
let root: Root;
let view: EditorView;
let props: LyricEditorProps;

// happy-dom 同步派发 selectionchange，浏览器实际在 CodeMirror 更新完成后异步通知。
const ignoreSelection = (event: Event) => event.stopImmediatePropagation();

beforeEach(() => {
  document.addEventListener('selectionchange', ignoreSelection, true);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
  props = {
    cache: {}, text: '', readOnly: false, plain: false, label: '编辑器', lang: 'ja',
    diff: computeFullTextDiff([], ''), onCursor: vi.fn(), onFocus: vi.fn(), onScroll: vi.fn(),
    onSave: vi.fn(), onSaveProject: vi.fn(), onChange: vi.fn(), onDiagnostics: vi.fn(),
    editorRef: editor => { if (editor) view = editor; },
  };
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  document.removeEventListener('selectionchange', ignoreSelection, true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function render(changes: Partial<LyricEditorProps>) {
  props = { ...props, ...changes };
  props.diff = computeFullTextDiff([], props.text, { inlineRuby: true });
  await act(async () => root.render(<LyricEditor {...props} />));
}

function key(key: string, init: KeyboardEventInit = {}) {
  view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key, ...init }));
}

function markup(state: EditorState) {
  const { issues, marks } = state.field(lyricMarkup);
  const ranges: unknown[] = [];
  marks.between(0, state.doc.length, (from, to, mark) => { ranges.push([from, to, mark.spec.class]); });
  return { issues, ranges };
}

it('插入、拆行、合并和查找替换的增量高亮与重新解析一致', () => {
  const create = (doc: string) => EditorState.create({ doc, extensions: [lyricMarkup] });
  let state = create('{木|き}\n{耳|み・み}\n{歌|}\n{空|そら}');
  for (const changes of [
    { from: 1, insert: '大' },
    { from: 5, to: 6 },
    { from: 2, insert: '空\n' },
    [{ from: 0, to: 2, insert: '{朝|あさ}' }, { from: 9, insert: '}' }],
    { from: 0, to: 10, insert: '' },
    { from: 0, insert: '\n\n' },
    { from: 3, to: 4, insert: '\n' },
    { from: 2, to: 9, insert: '日' },
  ]) {
    state = state.update({ changes }).state;
    expect(markup(state)).toEqual(markup(create(state.doc.toString())));
  }
});

it('着色、行号标记、错误定位及输入法期间推迟错误通知', async () => {
  await render({ text: '{歌|う・た}\n{光|}と}' });
  expect(container.querySelector('.qe-ruby-base')?.textContent).toBe('歌');
  expect(container.querySelector('.qe-ruby-separator')?.textContent).toBe('・');
  expect(container.querySelector('.qe-ruby-reading')?.textContent).toBe('う');
  expect(container.querySelectorAll('.qe-ruby-error')).toHaveLength(2);
  expect(container.querySelector('.qe-invalid')?.textContent).toBe('!');
  expect(view.contentDOM.getAttribute('aria-invalid')).toBe('true');
  await act(async () => focusLyricLine(view, view.state.field(lyricMarkup).issues[1]!));
  expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe('}');
  await act(async () => focusLyricLine(view, 2));
  const selection = view.state.selection.main;
  expect(view.state.sliceDoc(selection.from, selection.to)).toBe('{光|}');
  await act(async () => {
    view.contentDOM.dispatchEvent(new Event('compositionstart'));
    view.dispatch({ changes: { from: selection.from, to: view.state.doc.length, insert: '{光|ひかり}' } });
    key('Enter', { ctrlKey: true });
  });
  expect(props.onSave).not.toHaveBeenCalled();
  expect(props.onDiagnostics).toHaveBeenCalledTimes(1);
  await act(async () => { view.contentDOM.dispatchEvent(new Event('compositionend')); });
  expect(props.onDiagnostics).toHaveBeenLastCalledWith([]);
  expect(container.querySelector('.qe-invalid')).toBeNull();
});

it('临时只读正文保留原始选区、滚动、撤销和转义，旧组件不再收到更新', async () => {
  await render({ text: '{光|ひかり}\\{' });
  const old = props.onChange;
  await act(async () => {
    view.dispatch({ changes: { from: 0, insert: '空' }, selection: { anchor: 1, head: 3 } });
    view.scrollDOM.scrollTop = 11;
  });
  const raw = view.state.doc.toString();
  await render({ text: raw, plain: true });
  expect(view.state.doc.toString()).toBe('空光{');
  expect(view.state.readOnly).toBe(true);
  expect(editInlineRuby(view)).toBe(false);
  await render({ plain: false, onChange: vi.fn() });
  expect(view.state.doc.toString()).toBe(raw);
  expect(view.state.selection.main.head).toBe(3);
  expect(view.scrollDOM.scrollTop).toBe(11);
  await act(async () => { undo(view); });
  expect(old).toHaveBeenCalledTimes(1);
  expect(props.onChange).toHaveBeenCalledExactlyOnceWith('{光|ひかり}\\{');
});

it('外部调动不能单侧撤销，恢复旧快照后继续使用旧历史', async () => {
  const cache: LyricEditorCache = {};
  await render({ text: '日', cache });
  await act(async () => { view.dispatch({ changes: { from: 1, insert: '月' } }); });
  const before = view.state;
  await render({ text: '日月' });
  await render({ text: '月' });
  expect(undo(view)).toBe(false);
  cache.state = before;
  await render({ text: '日月' });
  await act(async () => { undo(view); });
  expect(view.state.doc.toString()).toBe('日');
});

it('F2 编辑已有读音，删除后可直接为选区注音', async () => {
  await render({ text: '{木|き}は' });
  await act(async () => key('F2'));
  const field = () => document.querySelector<HTMLInputElement>('.qe-ruby-dialog input')!;
  expect(field().value).toBe('き');
  const click = async (name: string) => act(async () => {
    [...document.querySelectorAll('button')].find(b => b.textContent === name)!.click();
  });
  await click('移除注音');
  expect(view.state.doc.toString()).toBe('木は');
  await act(async () => {
    view.dispatch({ selection: { anchor: 0, head: 1 } });
    editInlineRuby(view);
  });
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field(), 'ぼ・く');
    field().dispatchEvent(new Event('input', { bubbles: true }));
  });
  await click('应用');
  expect(view.state.doc.toString()).toBe('{木|ぼ・く}は');
});

it('按纯文本粘贴转义标记，查找替换面板支持键盘打开', async () => {
  await render({});
  vi.spyOn(navigator.clipboard, 'readText').mockResolvedValue('{星|ほし}\r\n\\');
  await act(async () => { await pastePlainText(view); });
  expect(view.state.doc.toString()).toBe('\\{星\\|ほし\\}\n\\\\');
  await act(async () => key('f', { ctrlKey: true }));
  expect(container.querySelector('input[aria-label="查找"]')).not.toBeNull();
  expect(container.querySelector('input[aria-label="替换"]')).not.toBeNull();
});
