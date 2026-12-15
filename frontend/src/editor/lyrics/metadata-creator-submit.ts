import type { LineTarget, PresetApplicationCommand, ProjectEditCommand, PresetApplicationTarget } from '../../protocol';
import { parseMetadataLines, validateMetadataDraft, type MetadataBlockDraft, type MetadataTemplate, type ParsedMetadataLine } from '../model/metadata-creator';
import { toMicros } from '../model/time';
import { errorText, type EditorSession } from '../session/editor-session';

type Session = Pick<EditorSession, 'state' | 'command' | 'applyEdits' | 'refresh' | 'latestRevision' | 'selectBranch'>;
type ApplyTemplate = Extract<PresetApplicationCommand, { type: 'presetApplications.apply' }>;

export type MetadataSubmitResult =
  | { ok: true; branchId: string }
  | { ok: false; completed: string[]; failed: string; message: string };

async function apply(session: Session, edits: ProjectEditCommand[]) {
  const { applied } = await session.applyEdits(edits);
  if (applied !== edits.length) throw new Error(`本阶段已写入 ${applied}/${edits.length} 项。 ${session.state.notice?.message ?? '批量修改失败。'}`);
}

async function readCurrent(session: Session) {
  const revision = session.latestRevision;
  if (session.state.linesRevision !== revision) await session.refresh();
  if (session.state.linesRevision !== revision || session.latestRevision !== revision)
    throw new Error('工程修订已变化或歌词读取失败，请核对已写入的内容。');
}

function applyTemplate(template: MetadataTemplate, targets: PresetApplicationTarget[]): ApplyTemplate {
  return { type: 'presetApplications.apply', templateLibraryId: template.libraryId,
    templateId: template.templateId, templateRevision: template.libraryRevision, targets };
}

export async function submitMetadataDraft(session: Session, blocks: readonly MetadataBlockDraft[]): Promise<MetadataSubmitResult> {
  const completed: string[] = [];
  let stage = '校验草稿';
  try {
    const enabled = blocks.filter(block => block.enabled);
    const errors = validateMetadataDraft(blocks);
    if (Object.keys(errors).length) throw new Error(Object.values(errors).join(' '));
    const existing = enabled.flatMap(block => block.targetBranchId === null ? [] : [block.targetBranchId]);
    if (new Set(existing).size !== existing.length) throw new Error('同一分支只有一个布局位置，请将写入该分支的行放在同一区块。');

    stage = '创建分支';
    const destinations: { block: MetadataBlockDraft; branchId: string; lines: ParsedMetadataLine[]; offset: number }[] = [];
    for (const block of enabled) {
      let branchId = block.targetBranchId;
      if (branchId === null) {
        const receipt = await session.command({ type: 'lyrics.addTranslationBranch', name: block.name.trim(), language: null });
        const id = receipt?.branchResult?.selectedBranchId;
        if (!id) throw new Error(session.state.notice?.message ?? '未收到新建分支的 ID。');
        branchId = id;
        completed.push('已创建「' + block.name.trim() + '」');
      }
      destinations.push({ block, branchId, lines: parseMetadataLines(block.text), offset: 0 });
    }

    stage = '写入正文和布局';
    await readCurrent(session);
    const layout: ProjectEditCommand[] = [];
    for (const destination of destinations) {
      const { branchId, block } = destination;
      if (block.targetBranchId !== null && !session.state.branches?.some(b => b.id === branchId && b.role === 'custom'))
        throw new Error('追加目标已失效，请重新选择自定义分支。');
      const previous = session.state.linesByBranch[branchId];
      if (!previous) throw new Error('未读到目标分支的歌词。');
      destination.offset = previous.length;
      layout.push(
        { type: 'lyrics.configureBranch', branchId, name: block.name.trim(), language: null, role: 'custom', timingMode: 'independent' },
        { type: 'lyrics.applyTextDiff', branchId, lines: [
          ...previous.map(line => ({ sourceLineId: line.id, text: line.text })), ...destination.lines.map(line => ({ text: line.text })),
        ] },
        { type: 'orchestration.setLayoutDefaultPlacement', containerId: 'branch/' + encodeURIComponent(branchId) + '/display/regular', placement: block.placement },
      );
      if (block.template?.scope === 'branch') layout.push(applyTemplate(block.template, [{ kind: 'branch', branchId }]));
    }
    await apply(session, layout);
    completed.push(stage);

    stage = '写入行时间、分词和行模板';
    await readCurrent(session);
    const rows: ProjectEditCommand[] = [];
    for (const { branchId, block, lines, offset } of destinations) {
      const targets: PresetApplicationTarget[] = [];
      for (const [index, draft] of lines.entries()) {
        const line = session.state.linesByBranch[branchId]?.[offset + index];
        if (!line || line.text !== draft.text) throw new Error('新增行与草稿不一致。');
        const target = { branchId, lineId: line.id };
        rows.push({ type: 'lyrics.setTimeRange', target, startUs: toMicros(block.startUs), endUs: toMicros(block.endUs) });
        if (draft.segments.length > 1) rows.push({ type: 'lyrics.resplitLine', target, segments: draft.segments, estimateTimes: false });
        if (block.template?.scope === 'line') targets.push({ kind: 'line', ...target });
      }
      if (block.template?.scope === 'line') rows.push(applyTemplate(block.template, targets));
    }
    await apply(session, rows);
    const branchId = destinations[0]!.branchId;
    session.selectBranch(branchId);
    return { ok: true, branchId };
  } catch (error) {
    return { ok: false, completed, failed: stage, message: errorText(error) };
  }
}

export function syncFullDurationCustomLines(session: Session, targets: readonly LineTarget[], outputDurationUs: number) {
  return apply(session, targets.map(target => ({
    type: 'lyrics.setTimeRange', target, startUs: toMicros(0), endUs: toMicros(outputDurationUs),
  })));
}
