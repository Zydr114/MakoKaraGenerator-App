import type { EditorSession } from '../session/editor-session';
import { createBranch, defaultBranchDraft } from './branch-presets';

export function createVoice(session: EditorSession, name: string): Promise<string | undefined> {
  return createBranch(session, { ...defaultBranchDraft('voice', []), name });
}
