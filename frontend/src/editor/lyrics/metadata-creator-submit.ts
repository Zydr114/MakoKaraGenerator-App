import type { LineTarget, PresetApplicationCommand, ProjectEditCommand, StyleTarget } from '../../protocol';
import { resolveLineText, validateMetadataDraft, type MetadataBlockDraft, type MetadataLineDraft, type MetadataStyleChoice } from '../model/metadata-creator';
import { toMicros } from '../model/time';
import { errorText, type EditorSession } from '../session/editor-session';

type Session = Pick<EditorSession, 'state' | 'command' | 'applyEdits' | 'refresh' | 'latestRevision' | 'supportsCommand' | 'selectBranch'>;
type Template = Extract<MetadataStyleChoice, { kind: 'template' }>;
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

function groupTemplate(groups: ApplyTemplate[], template: Template, target: StyleTarget) {
  const group = groups.find(item => item.templateLibraryId === template.libraryId
    && item.templateId === template.templateId && item.templateRevision === template.templateRevision);
  if (group) group.targets.push(target);
  else groups.push({ type: 'presetApplications.apply', templateLibraryId: template.libraryId,
    templateId: template.templateId, templateRevision: template.templateRevision, targets: [target] });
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
    const destinations: { block: MetadataBlockDraft; branchId: string; offset: number }[] = [];
    for (const block of enabled) {
      let branchId = block.targetBranchId;
      if (branchId === null) {
        const receipt = await session.command({ type: 'lyrics.addTranslationBranch', name: block.name.trim(), language: null });
        const id = receipt?.branchResult?.selectedBranchId;
        if (!id) throw new Error(session.state.notice?.message ?? '未收到新建分支的 ID。');
        branchId = id;
        completed.push('已创建「' + block.name.trim() + '」');
      }
      destinations.push({ block, branchId, offset: 0 });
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
          ...previous.map(line => ({ sourceLineId: line.id, text: line.text })), ...block.lines.map(line => ({ text: resolveLineText(line) })),
        ] },
        { type: 'orchestration.setLayoutDefaultPlacement', containerId: 'branch/' + encodeURIComponent(branchId) + '/display/regular', placement: block.placement },
      );
    }
    await apply(session, layout);
    completed.push(stage);

    stage = '写入行时间、分词和外观';
    await readCurrent(session);
    const rows: ProjectEditCommand[] = [];
    const rowTemplates: ApplyTemplate[] = [];
    const colored: { target: LineTarget; segments: MetadataLineDraft['segments'] }[] = [];
    for (const { branchId, block, offset } of destinations) {
      for (const [index, draft] of block.lines.entries()) {
        const line = session.state.linesByBranch[branchId]?.[offset + index];
        if (!line || line.text !== resolveLineText(draft)) throw new Error('新增行与草稿不一致。');
        const target = { branchId, lineId: line.id };
        rows.push({ type: 'lyrics.setTimeRange', target, startUs: toMicros(block.startUs), endUs: toMicros(block.endUs) });
        if (draft.mode === 'segmented') {
          rows.push({ type: 'lyrics.resplitLine', target, segments: draft.segments.map(s => s.text), estimateTimes: false });
          if (draft.segments.some(s => s.style.kind !== 'inherit')) colored.push({ target, segments: draft.segments });
        }
        if (draft.lineTemplate.kind === 'template') groupTemplate(rowTemplates, draft.lineTemplate, { kind: 'line', ...target });
        else if (draft.fontSizePx !== null && session.supportsCommand('styles.patch'))
          rows.push({ type: 'styles.patch', targets: [{ kind: 'line', ...target }], changes: [{ property: 'typography.fontSizePx', value: draft.fontSizePx }] });
      }
    }
    await apply(session, [...rows, ...rowTemplates]);
    completed.push(stage);

    if (colored.length) {
      stage = '写入词元颜色和模板';
      await readCurrent(session);
      const edits: ProjectEditCommand[] = [];
      const templates: ApplyTemplate[] = [];
      for (const { target, segments } of colored) {
        const tokens = session.state.linesByBranch[target.branchId]?.find(line => line.id === target.lineId)?.tokens;
        if (tokens?.length !== segments.length || !segments.every((s, i) => tokens[i]?.text === s.text))
          throw new Error('切分后的词元与草稿不一致。');
        segments.forEach(({ style }, i) => {
          const token = { kind: 'token' as const, ...target, tokenId: tokens[i]!.id };
          if (style.kind === 'template') groupTemplate(templates, style, token);
          if (style.kind === 'solidColor') edits.push({ type: 'styles.patch', targets: [token],
            changes: [{ property: 'unsung.fill', value: { kind: 'solid', color: style.color } }] });
        });
      }
      await apply(session, [...edits, ...templates]);
    }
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
