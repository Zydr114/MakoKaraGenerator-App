import { useState } from 'react';
import type { LinePhoneticsPlan } from '../phonetics/planner';
import { cls } from '../ui/cls';
import { Tag } from '../ui/indicators';

const MAX_PREVIEW_CHIPS = 18;

/** 小节里的统计只描述当前示例。整轨其余句子在明确提交后才会分析。 */
export function PhoneticsPlanPreview(props: {
  plan: LinePhoneticsPlan;
  heading: string;
  missingDictLabel: string | undefined;
}) {
  const { plan: previewPlan, heading, missingDictLabel } = props;
  const [expandedPreview, setExpandedPreview] = useState(false);
  const [inspectedTokenKey, setInspectedTokenKey] = useState<string | null>(null);
  const visibleTokens = expandedPreview ? previewPlan.tokens : previewPlan.tokens.slice(0, MAX_PREVIEW_CHIPS);
  const hiddenCount = previewPlan.tokens.length - visibleTokens.length;
  const inspectedToken = inspectedTokenKey
    ? previewPlan.tokens.find((t, idx) => `${t.start}-${t.end}-${idx}` === inspectedTokenKey)
    : undefined;
  const protectedCount = previewPlan.tokens.filter((t) => t.protected && t.text.trim()).length;
  const boundaryChange = previewPlan.action === 'furigana' && previewPlan.stats.changedBoundaries;
  const { stats, conflicts, englishConflicts, ambiguousReadings } = previewPlan;
  const conflictNotes = [
    ...conflicts.map(({ surface, existing, proposed, reason }) =>
      `「${surface}」${reason === 'timed-ruby' ? '已有注音时间，' : ''}保留「${existing.join('・')}」，建议「${proposed.join('・')}」`,
    ),
    ...englishConflicts.map(({ word, existingParts, proposedParts }) =>
      `「${word}」保留「${existingParts.join(' / ')}」，建议「${proposedParts.join(' / ')}」`,
    ),
  ];
  const primaryWarning = previewPlan.snapshot.lineIndex < 0 ? undefined
    : missingDictLabel ?? previewPlan.skipReason ??
      (previewPlan.languageAnalysis.hasAmbiguousHan || !conflictNotes.length ? previewPlan.pendingConfirmations[0] : undefined);

  return (
    <section className="pp-preview" aria-label="切分与注音预览">
      <div className="pp-preview-head">
        <strong>{heading}</strong>
        {previewPlan.estimated && <Tag tone="warn">估算</Tag>}
      </div>
      <div className="pp-preview-sub" aria-live="polite">
        {previewPlan.languageAnalysis.summary.effectiveReason} · 正文 {stats.contentTokenCount} 段 · 注音 {stats.rubyBeatCount} 拍
        {protectedCount > 0 ? ` · 保护 ${protectedCount} 段` : ''}
        {stats.english.splitWords > 0 ? ` · 英文切分 ${stats.english.splitWords} 词` : ''}
        {stats.english.pendingWords > 0 ? ` · 英文待确认 ${stats.english.pendingWords} 词` : ''}
        {conflicts.length + englishConflicts.length > 0 ? ` · 冲突保留 ${conflicts.length + englishConflicts.length} 处` : ''}
        {ambiguousReadings.length > 0 ? ` · 待核对读音 ${ambiguousReadings.length} 处` : ''}
      </div>
      <div className="pp-preview-chips" lang="ja">
        {visibleTokens.map((tok, i) => {
          const tokKey = `${tok.start}-${tok.end}-${i}`;
          const isWs = !tok.text.trim();
          const hasRuby = !!tok.rubySegments?.length;
          const candDetails = tok.readingCandidateDetails;
          const hasAltReadings = !!candDetails && candDetails.length > 1;
          const boundaryBadge =
            previewPlan.action === 'furigana' && tok.boundaryChange !== 'unchanged'
              ? tok.boundaryChange === 'merged'
                ? '合'
                : '拆'
              : undefined;
          const engConflict = tok.englishResult?.conflict && tok.englishResult.proposedParts;
          const altSummary = hasAltReadings
            ? candDetails
                .slice(1)
                .map((c) => `${c.segments.join('・')}${c.surface ? `（${c.surface}）` : ''}`)
                .join(' / ')
            : undefined;
          const chipTitle = tok.conflict
            ? `冲突保留：现有「${tok.conflict.existing.join('・')}」/ 建议「${tok.conflict.proposed.join('・')}」`
            : engConflict
              ? `英文切点冲突：保留「${tok.englishResult!.parts.join(' / ')}」/ 建议「${tok.englishResult!.proposedParts!.join(' / ')}」`
              : hasAltReadings
                ? `${tok.confirmationReason ? `${tok.confirmationReason}｜` : ''}首选「${candDetails[0]!.segments.join('・')}」｜备选「${altSummary}」（点击查看候选）`
                : boundaryBadge
                  ? tok.boundaryChange === 'merged'
                    ? '为挂载注音将合并词元边界'
                    : '为挂载注音将拆分词元边界'
                  : tok.skipReason;
          const isInspected = inspectedTokenKey === tokKey;
          const chipClass = cls(
            'pp-chip',
            isWs && 'is-ws',
            hasRuby && 'has-ruby',
            (tok.conflict || engConflict) && 'is-conflict',
            tok.needsConfirmation && 'is-ambiguous-reading',
            hasAltReadings && 'has-candidates',
            isInspected && 'is-inspected',
            boundaryBadge && 'has-boundary-change',
          );
          const chipContent = (
            <>
              {hasRuby && (
                <span className="pp-chip-ruby" aria-label={`注音 ${tok.rubySegments!.join(' ')}`}>
                  {tok.rubySegments!.map((beat, bi) => (
                    <span key={bi} className="pp-ruby-beat">
                      {beat}
                    </span>
                  ))}
                </span>
              )}
              <span className="pp-chip-base">
                {isWs ? '␣' : tok.text}
                {boundaryBadge && <span className="pp-boundary-badge">{boundaryBadge}</span>}
                {(tok.conflict || engConflict) && <span className="pp-conflict-badge">保留</span>}
                {hasAltReadings && (
                  <span
                    className={cls('pp-cand-dot', tok.needsConfirmation && 'is-confirm')}
                    aria-hidden
                  >
                    {tok.needsConfirmation ? '?' : '·'}
                  </span>
                )}
              </span>
            </>
          );
          return hasAltReadings ? (
            <button
              key={tokKey}
              type="button"
              className={chipClass}
              title={chipTitle}
              aria-pressed={isInspected}
              onClick={() => setInspectedTokenKey((cur) => (cur === tokKey ? null : tokKey))}
            >
              {chipContent}
            </button>
          ) : (
            <span key={tokKey} className={chipClass} title={chipTitle}>
              {chipContent}
            </span>
          );
        })}
        {hiddenCount > 0 && (
          <button
            type="button"
            className="pp-chip is-more"
            onClick={() => setExpandedPreview(true)}
            aria-label={`展开其余 ${hiddenCount} 段`}
          >
            +{hiddenCount} 展开
          </button>
        )}
        {expandedPreview && previewPlan.tokens.length > MAX_PREVIEW_CHIPS && (
          <button
            type="button"
            className="pp-chip is-more"
            onClick={() => setExpandedPreview(false)}
          >
            收起
          </button>
        )}
      </div>

      {(!!inspectedToken?.readingCandidateDetails?.length || previewPlan.ambiguousReadings.length > 0) && (
        <div className="pp-preview-candidates" aria-label="日语候选读音核对">
          {inspectedToken?.readingCandidateDetails && inspectedToken.readingCandidateDetails.length > 1 ? (
            <span className="pp-cand-line">
              <strong className="pp-cand-surface" lang="ja">
                {inspectedToken.text}
              </strong>
              <span>
                首选 {inspectedToken.readingCandidateDetails[0]!.segments.join('・')}
                {inspectedToken.readingCandidateDetails[0]!.note
                  ? `（${inspectedToken.readingCandidateDetails[0]!.note}）`
                  : ''}
                {' · 备选：'}
                {inspectedToken.readingCandidateDetails
                  .slice(1)
                  .map(
                    (c) =>
                      `${c.segments.join('・')}${c.surface ? `[${c.surface}]` : ''}${c.note ? `（${c.note}）` : ''}`,
                  )
                  .join(' / ')}
              </span>
            </span>
          ) : (
            <span className="pp-cand-line">
              <span>
                待核对读音：
                {previewPlan.ambiguousReadings
                  .slice(0, 3)
                  .map(
                    (amb) =>
                      `${amb.surface}（首选 ${amb.preferred.join('・')} / 备选 ${amb.candidates
                        .slice(1)
                        .map((c) => `${c.segments.join('・')}${c.surface ? `[${c.surface}]` : ''}`)
                        .join('・')}）`,
                  )
                  .join('；')}
              </span>
            </span>
          )}
        </div>
      )}
      {conflictNotes.length > 0 && (
        <div className="pp-preview-conflicts" role="group" aria-label="保留的读音与切点">
          <div>{conflictNotes[0]}</div>
          {conflictNotes.length > 1 && (
            <details>
              <summary>其余 {conflictNotes.length - 1} 处冲突</summary>
              {conflictNotes.slice(1).map((note, i) => <div key={i}>{note}</div>)}
            </details>
          )}
        </div>
      )}
      {boundaryChange && <span className="pp-helper">只在标有「合」或「拆」的地方调整切点，以便放入读音。</span>}
      {previewPlan.snapshot.isTimed && previewPlan.action !== 'split' && (
        <span className="pp-helper">这句已有逐字或注音时间，保留切点和时间，只给能对上的字补注。</span>
      )}
      {primaryWarning && <span className="pp-preview-warn">{primaryWarning}</span>}
    </section>
  );
}
