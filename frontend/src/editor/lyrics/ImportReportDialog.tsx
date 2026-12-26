import { useEffect, useMemo, useRef, useState } from 'react';
import type { LyricsImportIssue, LyricsImportIssueSeverity } from '../../protocol';
import {
  ISSUE_KIND_TEXT,
  SEVERITY_TEXT,
  decoderLabel,
  filterIssues,
  issueCounts,
  reportFacts,
  skippedLinesText,
  sourceWindow,
  splitSourceLines,
  worstSeverity,
} from '../model/lyrics-import';
import { Button } from '../ui/Button';
import { Segmented } from '../ui/choices';
import { cls } from '../ui/cls';
import { Dialog } from '../ui/Dialog';
import { Icon, type IconName } from '../ui/Icon';
import type { ImportedReport } from './AddLyricsDialogs';

/** 问题清单一次最多显示的条数；“显示更多”每次再加这么多。 */
const ISSUE_PAGE = 300;
/** 源文件超过这么多行时只显示焦点行附近的一段。 */
const SOURCE_WINDOW = 1000;

const NEW_LINE_SHORT: Record<string, string> = {
  none: '无换行',
  lineFeed: 'LF',
  carriageReturnLineFeed: 'CRLF',
  carriageReturn: 'CR',
  mixed: '混合换行',
};

/** 已经提升为顶部指标卡的字段，不再在底部附加说明里重复显示。 */
const PRIMARY_FACT_LABELS = new Set(['格式', '编码', '行数', '文本单元']);

type Filter = LyricsImportIssueSeverity | 'all';

/**
 * 导入报告（整体设计 §5.2）：顶部指标摘要 + 左栏诊断明细 + 右栏源文件对照（支持粘性行号与自动换行）。
 * 点一条带行号的问题可在右侧源文件里定位到对应行；源文件按报告里的实际编码在浏览器本地解码。
 */
export function ImportReportDialog(props: { imported: ImportedReport | null; open: boolean; onClose: () => void }) {
  const { imported } = props;
  const counts = useMemo(() => (imported ? issueCounts(imported.report.issues) : { error: 0, warning: 0, info: 0 }), [imported]);

  const statusBadge = imported ? (
    counts.error > 0 ? (
      <span className="report-badge report-badge-error">
        <Icon name="error" filled />
        {counts.error} 条错误
      </span>
    ) : counts.warning > 0 ? (
      <span className="report-badge report-badge-warn">
        <Icon name="warning" filled />
        {counts.warning} 条警告
      </span>
    ) : (
      <span className="report-badge report-badge-ok">
        <Icon name="check_circle" filled />
        导入完成
      </span>
    )
  ) : undefined;

  return (
    <Dialog
      open={props.open && !!imported}
      onClose={props.onClose}
      title="导入报告"
      description={imported ? `${imported.file.name} · ${imported.outcome}` : undefined}
      headerExtra={statusBadge}
      className="report-dialog"
      actions={
        <Button variant="filled" onPress={props.onClose}>
          完成
        </Button>
      }
    >
      {props.open && imported && <ReportBody imported={imported} counts={counts} />}
    </Dialog>
  );
}

function ReportBody({ imported, counts }: { imported: ImportedReport; counts: Record<LyricsImportIssueSeverity, number> }) {
  const { report } = imported;
  const [filter, setFilter] = useState<Filter>('all');
  const [limit, setLimit] = useState(ISSUE_PAGE);
  const [wrap, setWrap] = useState(false);
  const [focus, setFocus] = useState<number | undefined>(() => report.issues.find((i) => i.sourceLineNumber > 0)?.sourceLineNumber);
  const issues = useMemo(() => filterIssues(report.issues, filter), [report, filter]);
  const source = useSourceText(imported);
  const secondaryFacts = useMemo(() => reportFacts(report).filter((f) => !PRIMARY_FACT_LABELS.has(f.label)), [report]);

  const filterOptions = useMemo(() => {
    const all: { value: Filter; label: string; count: number }[] = [
      { value: 'all', label: '全部', count: report.issues.length },
      { value: 'error', label: SEVERITY_TEXT.error, count: counts.error },
      { value: 'warning', label: SEVERITY_TEXT.warning, count: counts.warning },
      { value: 'info', label: SEVERITY_TEXT.info, count: counts.info },
    ];
    return all.filter((f) => f.value === 'all' || f.count > 0);
  }, [report.issues.length, counts]);

  const untimed =
    report.tokenCount === 0
      ? '无文本单元'
      : report.missingTokenCount === 0
        ? '全部已计时'
        : `${report.missingTokenCount} 个未计时`;
  const tokenSub = report.estimatedTokenCount ? `${untimed} · 估算 ${report.estimatedTokenCount} 个` : untimed;

  const lineSub = `源文件 ${report.sourceLineCount} 行${report.skippedLineCount > 0 ? ` · ${skippedLinesText(report)}` : ''}`;
  const encodingSub = `${NEW_LINE_SHORT[report.newLineKind] ?? report.newLineKind}${report.hadByteOrderMark ? ' · 含 BOM' : ''}`;
  const sourceLineCount = source && 'lines' in source ? source.lines.length : undefined;

  return (
    <div className="report-body">
      <div className="report-metrics">
        <div className="report-metric">
          <span className="report-metric-label">识别格式</span>
          <strong className="report-metric-value" title={report.importerName}>
            {report.importerName}
          </strong>
          <span className="report-metric-sub">{report.isFormatAmbiguous ? '存在多候选，已按优先级匹配' : '格式唯一匹配'}</span>
        </div>
        <div className="report-metric">
          <span className="report-metric-label">歌词行数</span>
          <strong className="report-metric-value">{report.lineCount} 行</strong>
          <span className="report-metric-sub">{lineSub}</span>
        </div>
        <div className="report-metric">
          <span className="report-metric-label">有时间的文本单元</span>
          <strong className="report-metric-value">
            {report.timedTokenCount} / {report.tokenCount}
          </strong>
          <span className="report-metric-sub">{tokenSub}</span>
        </div>
        <div className="report-metric">
          <span className="report-metric-label">文件编码</span>
          <strong className="report-metric-value">{report.encodingName.toUpperCase()}</strong>
          <span className="report-metric-sub">{encodingSub}</span>
        </div>
      </div>

      {secondaryFacts.length > 0 && (
        <dl className="report-meta">
          {secondaryFacts.map((fact) => (
            <div key={fact.label} className="report-meta-row">
              <dt>{fact.label}</dt>
              <dd>{fact.value}</dd>
            </div>
          ))}
        </dl>
      )}

      {report.issues.length === 0 ? (
        <div className="report-clean">
          <Icon name="check_circle" filled />
          <span>本次导入没有报告错误或警告。</span>
        </div>
      ) : (
        <>
          <div className="report-columns">
            <section className="report-pane report-issues-pane" aria-label="诊断与提示">
              <header className="report-pane-head">
                <div className="report-pane-title">
                  <span>诊断明细</span>
                  <span className="report-count">{report.issues.length}</span>
                </div>
                {filterOptions.length > 2 && (
                  <Segmented
                    label="按严重程度筛选"
                    size="sm"
                    value={filter}
                    options={filterOptions.map((f) => ({ value: f.value, label: `${f.label} ${f.count}` }))}
                    onChange={(value) => {
                      setFilter(value);
                      setLimit(ISSUE_PAGE);
                    }}
                  />
                )}
              </header>
              <IssueList issues={issues.slice(0, limit)} focus={focus} onFocus={setFocus} />
            </section>

            <section className="report-pane report-source-pane" aria-label="源文件对照">
              <header className="report-pane-head">
                <div className="report-pane-title">
                  <Icon name="code" />
                  <span>源文件对照</span>
                  {sourceLineCount !== undefined && <span className="report-count">{sourceLineCount} 行</span>}
                </div>
                <button
                  type="button"
                  className={cls('report-wrap-btn', wrap && 'active')}
                  aria-pressed={wrap}
                  onClick={() => setWrap((current) => !current)}
                >
                  自动换行
                </button>
              </header>
              <SourceView source={source} issues={report.issues} focus={focus} wrap={wrap} />
            </section>
          </div>
          {issues.length > limit && (
            <div className="btnrow">
              <Button variant="text" size="sm" onPress={() => setLimit(limit + ISSUE_PAGE)}>
                还有 {issues.length - limit} 条，再显示 {Math.min(ISSUE_PAGE, issues.length - limit)} 条
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function IssueList(props: { issues: LyricsImportIssue[]; focus: number | undefined; onFocus: (line: number) => void }) {
  return (
    <ol className="issue-list" aria-label="问题清单">
      {props.issues.map((issue, index) => {
        const located = issue.sourceLineNumber > 0;
        const focused = located && issue.sourceLineNumber === props.focus;
        return (
          <li
            key={index}
            className={cls('issue-item', `issue-${issue.severity}`, focused && 'focused', located && 'located')}
            tabIndex={located ? 0 : -1}
            onClick={() => located && props.onFocus(issue.sourceLineNumber)}
            onKeyDown={(event) => {
              if (located && (event.key === 'Enter' || event.key === ' ')) {
                event.preventDefault();
                props.onFocus(issue.sourceLineNumber);
              }
            }}
          >
            <SeverityIcon severity={issue.severity} />
            <div className="issue-text">
              <div className="issue-head">
                <span className="issue-line">{located ? `第 ${issue.sourceLineNumber} 行` : '整个文件'}</span>
                <span className="issue-kind">{ISSUE_KIND_TEXT[issue.kind] ?? issue.kind}</span>
              </div>
              <div className="issue-message">{issue.message}</div>
              {!located && issue.rawText && <code className="issue-raw">{issue.rawText}</code>}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

const SEVERITY_ICON: Record<LyricsImportIssueSeverity, IconName> = { error: 'error', warning: 'warning', info: 'info' };

function SeverityIcon({ severity }: { severity: LyricsImportIssueSeverity }) {
  return <Icon name={SEVERITY_ICON[severity]} filled={severity === 'error'} className="severity-icon" label={SEVERITY_TEXT[severity]} />;
}

type SourceText = { lines: string[] } | { error: string } | undefined;

/** 按报告里的实际编码在本地解码源文件；浏览器不支持该编码时说明原因。 */
function useSourceText(imported: ImportedReport): SourceText {
  const [source, setSource] = useState<SourceText>();
  useEffect(() => {
    let active = true;
    const label = decoderLabel(imported.report.encodingName);
    if (!label) {
      setSource({ error: `浏览器不能按 ${imported.report.encodingName} 显示源文件。` });
      return;
    }
    imported.file
      .arrayBuffer()
      .then((buffer) => active && setSource({ lines: splitSourceLines(new TextDecoder(label).decode(buffer)) }))
      .catch(() => active && setSource({ error: '读不到源文件。' }));
    return () => {
      active = false;
    };
  }, [imported]);
  return source;
}

function SourceView(props: { source: SourceText; issues: readonly LyricsImportIssue[]; focus: number | undefined; wrap: boolean }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const focusedRef = useRef<HTMLDivElement>(null);
  const marks = useMemo(() => {
    const map = new Map<number, LyricsImportIssueSeverity>();
    for (const issue of props.issues) {
      if (issue.sourceLineNumber > 0) map.set(issue.sourceLineNumber, worstSeverity(map.get(issue.sourceLineNumber), issue.severity));
    }
    return map;
  }, [props.issues]);
  const lines = props.source && 'lines' in props.source ? props.source.lines : undefined;
  const [start, end] = sourceWindow(lines?.length ?? 0, props.focus, SOURCE_WINDOW);

  // 只滚动源文件框（scrollIntoView 会连对话框一起滚）。.source-view 是 position: relative，offsetTop 相对它。
  useEffect(() => {
    const container = containerRef.current;
    const line = focusedRef.current;
    if (container && line) container.scrollTop = line.offsetTop - (container.clientHeight - line.offsetHeight) / 2;
  }, [props.focus, lines]);

  return (
    <div ref={containerRef} className={cls('source-view', props.wrap && 'wrapped')} aria-label="源文件">
      {!props.source && <p className="muted">正在读取源文件……</p>}
      {props.source && 'error' in props.source && <p className="muted">{props.source.error}</p>}
      {lines && (
        <div className="source-code">
          {start > 0 && <div className="source-gap">第 1–{start} 行未显示</div>}
          {lines.slice(start, end).map((text, i) => {
            const number = start + i + 1;
            const mark = marks.get(number);
            const focused = number === props.focus;
            return (
              <div
                key={number}
                ref={focused ? focusedRef : undefined}
                className={cls('source-line', mark && `mark-${mark}`, focused && 'focused')}
                data-line={number}
              >
                <span className="source-number">{number}</span>
                <span className="source-text">{text || ' '}</span>
              </div>
            );
          })}
          {end < lines.length && <div className="source-gap">第 {end + 1}–{lines.length} 行未显示</div>}
        </div>
      )}
    </div>
  );
}
