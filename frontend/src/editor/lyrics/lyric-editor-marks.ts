import { Facet, StateField, type Range, type Text } from '@codemirror/state';
import { Decoration, EditorView, gutter, GutterMarker, type DecorationSet } from '@codemirror/view';
import { hasExplicitRubySeparator } from '../phonetics/mora-splitter';
import { inspectInlineRubyLine, type FullTextDiffResult, type InlineRubyError } from './full-text-diff';

export interface LyricIssue extends InlineRubyError {
  line: number;
}

interface Markup {
  marks: DecorationSet;
  issues: LyricIssue[];
  errorLines: ReadonlySet<number>;
}

const delimiter = Decoration.mark({ class: 'qe-ruby-delimiter' });
const base = Decoration.mark({ class: 'qe-ruby-base' });
const reading = Decoration.mark({ class: 'qe-ruby-reading' });
const separator = Decoration.mark({ class: 'qe-ruby-separator' });

function markLine(raw: string, offset: number, line: number, ranges: Range<Decoration>[], issues: LyricIssue[]) {
  if (!/[{}]/.test(raw)) return;
  const parsed = inspectInlineRubyLine(raw);
  for (const block of parsed.blocks) {
    const from = offset + block.from;
    const pipe = offset + block.separator;
    const end = offset + block.to - 1;
    ranges.push(delimiter.range(from, from + 1), base.range(from + 1, pipe), delimiter.range(pipe, pipe + 1));
    let start = pipe + 1;
    for (let pos = start; pos < end; pos++) {
      if (!hasExplicitRubySeparator(raw[pos - offset]!)) continue;
      if (pos > start) ranges.push(reading.range(start, pos));
      ranges.push(separator.range(pos, pos + 1));
      start = pos + 1;
    }
    if (start < end) ranges.push(reading.range(start, end));
    ranges.push(delimiter.range(end, end + 1));
  }
  for (const error of parsed.errors) {
    const issue = { line, from: offset + error.from, to: offset + error.to, message: error.message };
    issues.push(issue);
    ranges.push(Decoration.mark({ class: 'qe-ruby-error', attributes: { title: error.message } }).range(issue.from, issue.to));
  }
}

function markLines(doc: Text, first: number, last: number, marks: DecorationSet, issues: LyricIssue[]) {
  const add: Range<Decoration>[] = [];
  for (let n = first; n <= last; n++) {
    const line = doc.line(n);
    markLine(line.text, line.from, n, add, issues);
  }
  return marks.update({ add, sort: true, filter: () => false, filterFrom: doc.line(first).from, filterTo: doc.line(last).to });
}

function markup(marks: DecorationSet, issues: LyricIssue[]): Markup {
  issues.sort((a, b) => a.from - b.from);
  return { marks, issues, errorLines: new Set(issues.map(issue => issue.line)) };
}

/** 每次输入只解析受影响的整行，其余高亮和诊断位置随 ChangeSet 平移。 */
export const lyricMarkup = StateField.define<Markup>({
  create(state) {
    const issues: LyricIssue[] = [];
    return markup(markLines(state.doc, 1, state.doc.lines, Decoration.none, issues), issues);
  },
  update(previous, tr) {
    if (!tr.docChanged) return previous;
    const doc = tr.newDoc;
    let marks = previous.marks.map(tr.changes);
    const changed: { first: number; last: number }[] = [];
    tr.changes.iterChangedRanges((_a, _b, from, to) => {
      const first = doc.lineAt(from).number;
      const last = doc.lineAt(to).number;
      const prev = changed.at(-1);
      if (prev && prev.last + 1 >= first) prev.last = last;
      else changed.push({ first, last });
    });
    const issues: LyricIssue[] = [];
    let range = 0;
    for (const issue of previous.issues) {
      const from = tr.changes.mapPos(issue.from, 1);
      const line = doc.lineAt(from).number;
      while (range < changed.length && changed[range]!.last < line) range++;
      if (range === changed.length || line < changed[range]!.first) {
        issues.push({ ...issue, from, line, to: tr.changes.mapPos(issue.to, -1) });
      }
    }
    for (const { first, last } of changed) marks = markLines(doc, first, last, marks, issues);
    return markup(marks, issues);
  },
  provide: field => [
    EditorView.decorations.from(field, m => m.marks),
    EditorView.contentAttributes.from(field, m => ({ 'aria-invalid': String(m.issues.length > 0) })),
  ],
});

class LineStatus extends GutterMarker {
  constructor(override readonly elementClass: string, readonly symbol: string) { super(); }
  override toDOM() { return document.createTextNode(this.symbol); }
}
const added = new LineStatus('qe-added', '+');
const modified = new LineStatus('qe-modified', '~');
const invalid = new LineStatus('qe-invalid', '!');

export const lyricDiff = Facet.define<FullTextDiffResult, FullTextDiffResult | undefined>({ combine: values => values[0] });

export const lyricGutter = gutter({
  class: 'qe-status-gutter',
  lineMarker(view, line) {
    const n = view.state.doc.lineAt(line.from).number;
    if (view.state.field(lyricMarkup, false)?.errorLines.has(n)) return invalid;
    const status = view.state.facet(lyricDiff)?.rows[n - 1]?.status;
    return status === 'added' ? added : status === 'modified' ? modified : null;
  },
  lineMarkerChange: update => update.docChanged ||
    update.startState.facet(lyricDiff) !== update.state.facet(lyricDiff),
});
