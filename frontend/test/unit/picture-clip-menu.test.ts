import { expect, it, vi } from 'vitest';
import { revision, type OrchestrationClip } from '../../src/protocol';
import { buildOrchestration } from '../../src/editor/model/orchestration';
import { runClipMemberAction, type ClipMemberMenuProps } from '../../src/editor/orchestration/ClipMemberViews';
import { LINES } from '../support/appearance';
import { emptySong } from '../support/empty-song';

function menu(): ClipMemberMenuProps {
  const clip: OrchestrationClip = { id: 'a', name: '副歌', lineIds: ['l1', 'l2'], containerId: 'regular' };
  const next: OrchestrationClip = { id: 'b', name: '尾声', lineIds: ['l3'], containerId: 'regular' };
  const program = { id: 'p', branchId: 'main', rootContainerId: 'root', defaultContainerId: 'regular', paragraphs: null, clips: [clip, next] };
  const model = buildOrchestration({ ...emptySong(), projectSessionId: 's', projectRevision: revision('0'), protocolVersion: '1', nodes: [], programs: [program] });
  return {
    model, program, lines: LINES, clip, label: '副歌',
    actions: { block: undefined, busy: false, onNew: vi.fn(), onRename: vi.fn(), onMove: vi.fn(), onDelete: vi.fn() },
    members: { block: undefined, busy: false, onAdjust: vi.fn(), onSplit: vi.fn(), onMerge: vi.fn() },
    onSelectLines: vi.fn(),
  };
}

it('片段操作指向打开菜单的片段，仅允许与实际相邻片段合并', () => {
  const props = menu();
  for (const id of ['adjust', 'selectLines', 'split', 'previous', 'next', 'delete']) runClipMemberAction(props, id);
  expect(props.members.onAdjust).toHaveBeenCalledWith(props.clip);
  expect(props.onSelectLines).toHaveBeenCalledWith(props.clip);
  expect(props.members.onSplit).toHaveBeenCalledWith(props.clip);
  expect(props.members.onMerge).toHaveBeenCalledExactlyOnceWith(props.clip, props.label, props.program.clips![1], '尾声');
  expect(props.actions.onDelete).toHaveBeenCalledWith(props.clip, props.label);
});

it('只读时允许查看成员，禁用项与未知动作均不执行', () => {
  const props = menu();
  props.members.block = props.actions.block = '工程只读';
  for (const id of ['adjust', 'selectLines', 'split', 'next', 'delete', 'unknown']) runClipMemberAction(props, id);
  expect(props.onSelectLines).toHaveBeenCalledWith(props.clip);
  expect(props.members.onSplit).not.toHaveBeenCalled();
  expect(props.members.onAdjust).not.toHaveBeenCalled();
  expect(props.members.onMerge).not.toHaveBeenCalled();
  expect(props.actions.onDelete).not.toHaveBeenCalled();
});
