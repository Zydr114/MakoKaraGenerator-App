import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { EditorLine } from '../model/lyrics';
import type { SingingRules } from '../phonetics/mora-splitter';
import type { EditorSession } from '../session/editor-session';
import { Button } from '../ui/Button';
import { isImeKey } from '../ui/is-editing';
import { Switch } from '../ui/choices';
import { toast } from '../ui/feedback';
import { Tag } from '../ui/indicators';
import { computeFullTextDiff, serializeBranchText } from './full-text-diff';

/**
 * 「全文快编」（Phase 3 §5.2）：
 * - 带行号与实时变更指示的多行编辑器（默认纯文本，可选切换内联注音 `{二人|ふたり}`）；
 * - 实时执行行级 + 字素级 LCS Diff 预览，直观展示未变/修改/新增/删除行数与预计保留的时间戳词元数；
 * - 点击「应用并返回打轴」提交 `lyrics.applyTextDiff`（单条可撤销历史），无损保留未改动字符的时间轴、注音与样式覆写。
 */
export function FullTextQuickEdit(props: {
  session: EditorSession;
  branchId: string;
  lines: readonly EditorLine[];
  singing: SingingRules;
  onDirty?: (dirty: boolean) => void;
  onDone: () => void;
  onCancel: () => void;
}) {
  const { session, branchId, lines, singing, onDone, onCancel } = props;
  const [inlineRuby, setInlineRuby] = useState(false);
  const [draft, setDraft] = useState(() => serializeBranchText(lines, false));
  const [busy, setBusy] = useState(false);
  const [showDiffPanel, setShowDiffPanel] = useState(true);
  const gutterRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // Re-initialize draft when switching branches.
  useEffect(() => {
    setDraft(serializeBranchText(lines, inlineRuby));
  }, [branchId]);

  const dirty = draft !== serializeBranchText(lines, inlineRuby);
  const toggleInlineRuby = (next: boolean) => {
    if (dirty) return toast('请先应用或取消当前修改，再切换注音模式。');
    setInlineRuby(next);
    setDraft(serializeBranchText(lines, next));
  };

  const diff = useMemo(
    () =>
      computeFullTextDiff(lines, draft, {
        inlineRuby,
        moraOptions: { singing, isKanjiBase: true },
      }),
    [lines, draft, inlineRuby, singing],
  );

  useLayoutEffect(() => {
    props.onDirty?.(busy || dirty);
    return () => props.onDirty?.(false);
  }, [props.onDirty, busy, dirty]);

  const canApply = !busy && !diff.invalidLine && diff.stats.hasTextChanges && session.supportsCommand('lyrics.applyTextDiff');

  const apply = async () => {
    if (!canApply) return;
    setBusy(true);
    try {
      const res = await session.command({ type: 'lyrics.applyTextDiff', branchId, lines: diff.diffLines });
      if (!res) return;
      const preserved = res.feedback?.preservedTokenCount ?? 0;
      const reset = res.feedback?.resetTokenCount ?? 0;
      toast(`已应用修改，保留 ${preserved} 个词元，重置 ${reset} 个`);
      onDone();
    } finally {
      setBusy(false);
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (isImeKey(event.nativeEvent)) return;
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      void apply();
    }
  };

  const syncScroll = () => {
    if (gutterRef.current && textareaRef.current) {
      gutterRef.current.scrollTop = textareaRef.current.scrollTop;
    }
  };

  const changedRows = diff.rows.filter((r) => r.status !== 'unchanged');

  return (
    <section className="quick-edit" aria-label="全文快编">
      <header className="qe-bar">
        <div className="qe-stats">
          <Tag tone="neutral">{diff.stats.totalLines} 行</Tag>
          {diff.stats.modifiedLines > 0 && <Tag tone="warn">修改 {diff.stats.modifiedLines}</Tag>}
          {diff.stats.addedLines > 0 && <Tag tone="ok">新增 {diff.stats.addedLines}</Tag>}
          {diff.stats.removedLines > 0 && <Tag tone="error">删除 {diff.stats.removedLines}</Tag>}
          <span className="faint small">
            预计保留 {diff.stats.estimatedPreservedTokens} 个词元时间
          </span>
        </div>
        <span className="spacer" />
        <Switch label="内联注音 {二人|ふたり}" disabled={busy} checked={inlineRuby} onChange={toggleInlineRuby} />
        <Button variant="text" size="sm" onPress={() => setShowDiffPanel((v) => !v)}>
          {showDiffPanel ? '隐藏变更预览' : '变更预览'}
        </Button>
        <Button variant="text" size="sm" isDisabled={busy} onPress={onCancel}>
          取消
        </Button>
        <Button variant="filled" size="sm" icon="check" isDisabled={!canApply} isPending={busy} onPress={() => void apply()}>
          应用并返回打轴
        </Button>
      </header>

      {inlineRuby && (
        <div className="qe-ruby-help small" id="qe-ruby-help">
          {diff.invalidLine ? (
            <span role="alert">第 {diff.invalidLine} 行的注音格式有误，请补全「{'{正文|读音}'}」或只保留正文。</span>
          ) : (
            <span>春日向注音 · 用 {'{正文|读音}'} 添加或修改注音，去掉标记只留正文即可删除。读音自动分拍，也可用「・」手动分拍。</span>
          )}
        </div>
      )}

      <div className="qe-body">
        <div className="qe-editor-wrap">
          <div className="qe-gutter" ref={gutterRef} aria-hidden>
            {(diff.rows.length > 0 ? diff.rows : [{ newLineIndex: 0, status: 'unchanged' as const }]).map((row) => (
              <div key={row.newLineIndex} className={`qe-gline st-${row.status}`}>
                <span className="qe-gmark">
                  {row.status === 'added' ? '+' : row.status === 'modified' ? '~' : ''}
                </span>
                <span className="qe-gnum">{row.newLineIndex + 1}</span>
              </div>
            ))}
          </div>
          <textarea
            ref={textareaRef}
            className="qe-textarea"
            value={draft}
            disabled={busy}
            spellCheck={false}
            wrap="off"
            aria-label="全文歌词编辑器"
            aria-describedby={inlineRuby ? 'qe-ruby-help' : undefined}
            aria-invalid={!!diff.invalidLine}
            placeholder="每行一句歌词，未改动的部分会保留时间和注音"
            onChange={(e) => setDraft(e.target.value)}
            onScroll={syncScroll}
            onKeyDown={onKeyDown}
          />
        </div>

        {showDiffPanel && (
          <aside className="qe-diff-side" aria-label="变更预览">
            <div className="qe-diff-head">
              <strong>变更预览</strong>
              <span className="faint small">未改动的部分保留时间和注音</span>
            </div>
            <div className="qe-diff-list">
              {changedRows.length === 0 && diff.removedLines.length === 0 ? (
                <p className="faint small qe-diff-empty">还没有改动。编辑左侧文本后按 Ctrl+Enter 应用。</p>
              ) : (
                <>
                  {changedRows.map((row) => (
                    <div key={`${row.status}-${row.newLineIndex}`} className={`qe-diff-item st-${row.status}`}>
                      <span className="qe-diff-badge">
                        第 {row.newLineIndex + 1} 行 · {row.status === 'added' ? '新增' : '修改'}
                      </span>
                      {row.previousText !== undefined && (
                        <div className="qe-diff-old" lang="ja">
                          − {row.previousText || '（空行）'}
                        </div>
                      )}
                      <div className="qe-diff-new" lang="ja">
                        + {row.displayText || '（空行）'}
                      </div>
                    </div>
                  ))}
                  {diff.removedLines.map((rem) => (
                    <div key={rem.lineId} className="qe-diff-item st-removed">
                      <span className="qe-diff-badge">原第 {rem.lineIndex + 1} 行 · 删除</span>
                      <div className="qe-diff-old" lang="ja">
                        − {rem.text || '（空行）'}
                      </div>
                    </div>
                  ))}
                </>
              )}
            </div>
          </aside>
        )}
      </div>
    </section>
  );
}
