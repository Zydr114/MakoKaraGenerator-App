import type { ProjectCommand } from '../../protocol';
import type { EditorSession } from '../session/editor-session';
import { undoAction } from '../session/undo-action';
import { toast } from '../ui/feedback';

type ClearTime = Extract<ProjectCommand, { type: 'lyrics.clearTokenTime' | 'lyrics.clearRubySegmentTime' }>;

/** 画布底栏和编辑态删除键共用同一个可恢复动作。 */
export async function clearTiming(session: EditorSession, command: ClearTime, text: string) {
  const result = await session.command(command);
  if (!result?.changed) return;
  const unit = command.type === 'lyrics.clearRubySegmentTime' ? '注音拍' : '';
  toast(`已清除${unit}「${text}」的时间`, undoAction(session, result.projectRevision, '恢复时间'));
}
