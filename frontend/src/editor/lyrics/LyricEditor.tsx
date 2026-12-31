import { defaultKeymap, history, historyKeymap, isolateHistory } from '@codemirror/commands';
import { openSearchPanel, search, searchKeymap } from '@codemirror/search';
import { Compartment, EditorState, Facet, type Extension, type Text } from '@codemirror/state';
import { EditorView, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers, placeholder } from '@codemirror/view';
import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { AudioController } from '../audio/audio-controller';
import { graphemes } from '../model/token-segments';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { toast } from '../ui/feedback';
import { TextField } from '../ui/fields';
import { isImeKey } from '../ui/is-editing';
import { escapeInline, inspectInlineRubyLine, parseInlineRubyLine, type FullTextDiffResult } from './full-text-diff';
import { lyricDiff, lyricGutter, lyricMarkup, playbackMark, showPlayingLine, showTimestamps, timestampMarks, type LyricIssue } from './lyric-editor-marks';
import { quickPlaybackTarget, type QuickTimingRow } from './quick-edit-timing';
import '../theme/lyric-editor.css';

export type { EditorView };
export type { LyricIssue } from './lyric-editor-marks';

export interface LyricEditorCache {
  state?: EditorState;
  scrollTop?: number;
  scrollLeft?: number;
}

export interface LyricEditorProps {
  text: string;
  readOnly: boolean;
  plain: boolean;
  label: string;
  lang?: string | undefined;
  diff: FullTextDiffResult;
  timings?: readonly QuickTimingRow[];
  timestamps?: boolean;
  audio?: AudioController | null | undefined;
  cache: LyricEditorCache;
  editorRef: (view: EditorView | null) => void;
  onChange: (text: string) => void;
  onFocus: () => void;
  onScroll: (view: EditorView) => void;
  onCursor: (line: number, column: number) => void;
  onSave: () => void;
  onSaveProject: () => void;
  onDiagnostics?: ((issues: readonly LyricIssue[]) => void) | undefined;
}

interface RubyTarget {
  doc: Text;
  from: number;
  to: number;
  base: string;
  reading?: string;
}

const showRuby = Facet.define<(target: RubyTarget) => void>();
const handlers = new Compartment();
const settings = new Compartment();
const differences = new Compartment();

export function editInlineRuby(view: EditorView): boolean {
  const { state } = view;
  const open = state.facet(showRuby)[0];
  if (state.readOnly || !open || view.composing) return false;
  const { from, to } = state.selection.main;
  const { doc } = state;
  const line = doc.lineAt(from);
  const start = from - line.from;
  const end = to - line.from;
  const parsed = inspectInlineRubyLine(line.text);
  const block = parsed.blocks.find(b => start >= b.from && start < b.to && end <= b.to)
    ?? parsed.blocks.find(b => start === end && start === b.to);
  if (block) {
    open({ doc, from: line.from + block.from, to: line.from + block.to, base: block.span.baseText, reading: block.span.reading });
    return true;
  }
  const a = parsed.rawOffsets.indexOf(start);
  const b = parsed.rawOffsets.indexOf(end);
  const overlaps = [...parsed.blocks, ...parsed.errors].some(m => m.from < end && start < m.to);
  const base = parsed.plainText.slice(a, b);
  const boundaries = new Set([0]);
  let offset = 0;
  for (const unit of graphemes(parsed.plainText)) boundaries.add(offset += unit.length);
  if (!boundaries.has(a) || !boundaries.has(b) || !base.trim() || overlaps) {
    toast('请在同一行选中未注音的正文，或把光标移入已有注音。');
    return true;
  }
  open({ doc, from, to, base });
  return true;
}

function RubyDialog({ target, view, close }: { target: RubyTarget; view: EditorView; close: () => void }) {
  const [reading, setReading] = useState(target.reading ?? '');
  const base = escapeInline(target.base);
  const markup = '{' + base + '|' + escapeInline(reading.trim()) + '}';
  const invalid = parseInlineRubyLine(markup).invalid;
  const apply = (remove = false) => {
    if (invalid && !remove) return;
    if (!view.dom.isConnected || view.state.doc !== target.doc || view.state.readOnly) {
      toast('歌词已更改，请重新选中需要注音的文字。');
    } else {
      const insert = remove ? base : markup;
      view.dispatch({
        changes: { from: target.from, to: target.to, insert },
        selection: { anchor: target.from + insert.length },
        scrollIntoView: true, annotations: isolateHistory.of('full'),
      });
    }
    close();
  };
  return (
    <Dialog open title={target.reading ? '编辑注音' : '添加注音'} className="qe-ruby-dialog" onClose={close}
      description={target.base}
      actions={<>
        {target.reading && <Button variant="text" danger onPress={() => apply(true)}>移除注音</Button>}
        <Button variant="text" onPress={close}>取消</Button>
        <Button variant="filled" onPress={() => apply()} isDisabled={!!invalid}>应用</Button>
      </>}>
      <TextField label="读音" value={reading} onChange={setReading} onEnter={() => apply()} autoFocus
        error={invalid && reading ? '请填写有效读音' : undefined} helper="按演唱规则自动分拍，也可以用「・」手动分拍。" />
    </Dialog>
  );
}

export async function pastePlainText(view: EditorView): Promise<void> {
  const { doc, selection } = view.state;
  if (view.state.readOnly || view.composing) return;
  let text: string;
  try {
    text = await navigator.clipboard.readText();
  } catch {
    toast('无法读取剪贴板，请检查剪贴板权限。');
    return;
  }
  if (!text || !view.dom.isConnected || view.state.readOnly || view.composing) return;
  if (view.state.doc !== doc || !selection.eq(view.state.selection)) {
    toast('插入位置已更改，请重新粘贴。');
    return;
  }
  view.dispatch(view.state.replaceSelection(escapeInline(text.replace(/\r\n?/gu, '\n'))),
    { scrollIntoView: true, userEvent: 'input.paste' });
  view.focus();
}

export function focusLyricLine(view: EditorView, target: number | LyricIssue) {
  const line = typeof target === 'number' ? target : target.line;
  const row = view.state.doc.line(Math.max(1, Math.min(line, view.state.doc.lines)));
  const issue = view.state.field(lyricMarkup, false)?.issues.find(error =>
    error.line === row.number && (typeof target === 'number' || target.from === error.from));
  const selection = issue ? { anchor: issue.from, head: issue.to } : { anchor: row.from };
  view.dispatch({ selection, effects: EditorView.scrollIntoView(selection.anchor, { y: 'center' }) });
  view.focus();
}

export function locatePlayback(view: EditorView, rows: readonly QuickTimingRow[], timeUs: number) {
  const target = quickPlaybackTarget(rows, timeUs, false);
  if (!target || target.row.newLineIndex >= view.state.doc.lines) return;
  const line = view.state.doc.line(target.row.newLineIndex + 1);
  if (line.text !== target.row.displayText) return;
  const anchor = line.from + target.offset;
  view.dispatch({ selection: { anchor }, effects: EditorView.scrollIntoView(anchor, { y: 'center' }) });
  if (!document.querySelector('[role="dialog"], [role="alertdialog"]')) view.focus();
}

/** 仅在播放时逐帧采样，跨行才向编辑器发送变化。拖动时间轴和循环回绕单独通知。 */
function watchPlayback(view: EditorView, audio: AudioController | null | undefined, rows: readonly QuickTimingRow[], plain: boolean) {
  let frame: number | undefined;
  let active: number | null | undefined;
  const tick = () => {
    frame = undefined;
    const target = audio && quickPlaybackTarget(rows, audio.playheadUs(), plain);
    const n = target && target.row.newLineIndex < view.state.doc.lines ? target.row.newLineIndex + 1 : null;
    if (n !== active) {
      active = n;
      view.dispatch({ effects: showPlayingLine.of(n) });
    }
    if (audio?.playing && rows.length) frame = requestAnimationFrame(tick);
  };
  const refresh = () => {
    if (frame !== undefined) cancelAnimationFrame(frame);
    tick();
  };
  refresh();
  if (!audio || !rows.length) return;
  const unsubscribe = audio.state$.subscribe(refresh);
  const reset = audio.timelineReset$.subscribe(refresh);
  return () => {
    unsubscribe();
    reset();
    if (frame !== undefined) cancelAnimationFrame(frame);
  };
}

const baseExtensions: Extension = [
  timestampMarks, playbackMark,
  lyricGutter, lineNumbers(), highlightActiveLineGutter(), highlightActiveLine(), EditorView.lineWrapping,
  placeholder('每行一句歌词，未修改的部分保留原有时间和注音'),
  history(), search({ top: true }),
  EditorState.phrases.of({
    Find: '查找', Replace: '替换', next: '下一个', previous: '上一个', all: '全选', 'match case': '区分大小写',
    regexp: '正则表达式', 'by word': '全词', replace: '替换', 'replace all': '全部替换', close: '关闭',
    'Go to line': '跳转到行', go: '跳转', 'current match': '当前匹配', 'on line': '行号',
    'replaced match on line $': '已替换第 $ 行的匹配项', 'replaced $ matches': '已替换 $ 处匹配',
  }),
  keymap.of([{ key: 'F2', run: editInlineRuby }, { key: 'Mod-h', run: openSearchPanel },
    ...searchKeymap, ...historyKeymap, ...defaultKeymap]),
];

function options(props: LyricEditorProps) {
  const locked = props.plain || props.readOnly;
  return [EditorState.readOnly.of(locked), EditorView.editable.of(!locked), EditorView.contentAttributes.of({
    'aria-label': props.label, 'aria-readonly': String(locked), 'aria-multiline': 'true',
    spellcheck: 'false', autocorrect: 'off', autocapitalize: 'off', tabindex: '0',
    ...(props.lang ? { lang: props.lang } : {}),
  })];
}

function reportCursor(state: EditorState, props: LyricEditorProps) {
  const pos = state.selection.main.head;
  const line = state.doc.lineAt(pos);
  props.onCursor(line.number, graphemes(line.text.slice(0, pos - line.from)).length + 1);
}

function restoreScroll(view: EditorView, cache: LyricEditorCache) {
  view.scrollDOM.scrollTop = cache.scrollTop ?? 0;
  view.scrollDOM.scrollLeft = cache.scrollLeft ?? 0;
}

/** 同一分支的视图可以被反复卸载。只看正文使用临时只读状态，不覆盖原文选区、撤销和滚动。 */
export function LyricEditor(props: LyricEditorProps) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<EditorView | null>(null);
  const latest = useRef(props);
  latest.current = props;
  const [target, setTarget] = useState<RubyTarget>();
  const composing = useRef(false);
  const { cache, plain } = props;
  const text = useMemo(() => plain ? props.text.split('\n').map(line => parseInlineRubyLine(line).plainText).join('\n') : props.text,
    [plain, props.text]);

  const callbacks = (): Extension => [
    showRuby.of(setTarget),
    EditorView.domEventObservers({
      focus() { latest.current.onFocus(); },
      scroll(event, view) { if (event.target === view.scrollDOM) latest.current.onScroll(view); },
      compositionstart(_event, view) {
        composing.current = true;
        view.dom.classList.add('qe-composing');
      },
      compositionend(_event, view) {
        composing.current = false;
        view.dom.classList.remove('qe-composing');
        const markup = view.state.field(lyricMarkup, false);
        if (markup) latest.current.onDiagnostics?.(markup.issues);
      },
    }),
    EditorView.updateListener.of(update => {
      const p = latest.current;
      if (!p.plain) p.cache.state = update.state;
      if (update.docChanged && !p.plain) {
        p.onChange(update.state.doc.toString());
        if (!composing.current) p.onDiagnostics?.(update.state.field(lyricMarkup).issues);
      }
      if (update.docChanged || update.selectionSet || update.focusChanged) reportCursor(update.state, p);
    }),
  ];

  const stateFor = (value: string, previous?: EditorState) => {
    const p = latest.current;
    const events = callbacks();
    const config = options(p);
    const diff = lyricDiff.of(p.diff);
    const kept = p.cache.state;
    if (!p.plain && kept?.doc.toString() === value) {
      return kept.update({ effects: [handlers.reconfigure(events), settings.reconfigure(config), differences.reconfigure(diff)] }).state;
    }
    // 工程重新加载后隔离旧历史，保留仍然有效的选区。
    const old = previous ?? kept;
    const range = old?.selection.main;
    const selection = range && !p.plain ? { anchor: Math.min(value.length, range.anchor), head: Math.min(value.length, range.head) } : undefined;
    return EditorState.create({
      doc: value, ...(selection && { selection }),
      extensions: [baseExtensions, p.plain ? [] : lyricMarkup, handlers.of(events), settings.of(config), differences.of(diff)],
    });
  };

  function report(state: EditorState) {
    const p = latest.current;
    if (!p.plain) {
      p.cache.state = state;
      p.onDiagnostics?.(state.field(lyricMarkup).issues);
    }
    reportCursor(state, p);
  }

  useLayoutEffect(() => {
    const view = new EditorView({ parent: host.current!, state: stateFor(text) });
    editor.current = view;
    restoreScroll(view, cache);
    props.editorRef(view);
    report(view.state);
    return () => {
      if (!plain) {
        // 不让跨页缓存持有已卸载组件的回调。
        cache.state = view.state.update({ effects: handlers.reconfigure([]) }).state;
        cache.scrollTop = view.scrollDOM.scrollTop;
        cache.scrollLeft = view.scrollDOM.scrollLeft;
      }
      composing.current = false;
      props.editorRef(null);
      view.destroy();
      editor.current = null;
    };
  }, [cache, plain]);

  useLayoutEffect(() => {
    const view = editor.current;
    if (!view || view.state.doc.toString() === text) return;
    const { scrollTop, scrollLeft } = view.scrollDOM;
    view.setState(stateFor(text, view.state));
    restoreScroll(view, { scrollTop, scrollLeft });
    report(view.state);
  }, [text]);

  useLayoutEffect(() => {
    editor.current?.dispatch({ effects: settings.reconfigure(options(props)) });
  }, [props.readOnly, props.label, props.lang]);

  useLayoutEffect(() => {
    editor.current?.dispatch({ effects: differences.reconfigure(lyricDiff.of(props.diff)) });
  }, [props.diff]);

  useLayoutEffect(() => {
    editor.current?.dispatch({ effects: showTimestamps.of(props.timestamps && !plain ? props.timings ?? [] : []) });
  }, [cache, plain, props.timings, props.timestamps]);

  useLayoutEffect(() => {
    const view = editor.current;
    if (view) return watchPlayback(view, props.audio, props.timings ?? [], plain);
  }, [cache, plain, props.audio, props.timings]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const view = editor.current;
    if (!view || !view.contentDOM.contains(event.target as Node)) return;
    // 输入法候选确认必须交还浏览器，不能落到 CodeMirror 的换行命令。
    if (composing.current || view.composing || isImeKey(event.nativeEvent)) {
      event.stopPropagation();
      return;
    }
    if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
    const key = event.key.toLowerCase();
    if (event.shiftKey ? key !== 'v' : key !== 'enter' && key !== 's') return;
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat) return;
    if (key === 'enter') props.onSave();
    else if (key === 's') props.onSaveProject();
    else void pastePlainText(view);
  };

  return (
    <>
      <div ref={host} className="qe-cm" data-plain={plain || undefined} onKeyDownCapture={onKeyDown} />
      {target && editor.current && <RubyDialog target={target} view={editor.current} close={() => {
        setTarget(undefined);
        editor.current?.focus();
      }} />}
    </>
  );
}
