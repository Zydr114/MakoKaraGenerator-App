import { createContext, memo, useContext } from 'react';
import type { EditorSession, EditorState } from '../session/editor-session';
import { useObservableShallow } from '../ui/hooks';

/** 短窗可把预览说明放在状态栏中间，通知和同步状态仍保留各自的位置。 */
export const PreviewHintSlot = createContext<{
  target: HTMLSpanElement | null;
  setTarget: (element: HTMLSpanElement | null) => void;
} | null>(null);

type StatusSnapshot = {
  notice: EditorState['notice'];
  syncing: boolean;
  pendingCommands: number;
  projectRevision: EditorState['summary']['projectRevision'];
  readModel: EditorState['readModel'];
};

function StatusBarView(props: StatusSnapshot) {
  const slot = useContext(PreviewHintSlot);
  return (
    <footer className="status-bar">
      <span className={`notice notice-${props.notice?.level ?? 'none'}`} title={props.notice?.message}>
        {props.notice?.message ?? '就绪'}
      </span>
      {slot && <span className="status-preview" ref={slot.setTarget} />}
      <span className="status-facts">
        {props.syncing ? '同步中 · ' : ''}
        {props.pendingCommands > 0 ? `${props.pendingCommands} 条命令进行中 · ` : ''}修订 {props.projectRevision}
        {props.readModel === 'minimal' ? ' · 读模型：最小投影' : ''}
      </span>
    </footer>
  );
}

const SessionStatusBar = memo(function SessionStatusBar(props: { session: EditorSession }) {
  const status = useObservableShallow(props.session.state$, (s) => ({
    notice: s.notice,
    syncing: s.syncing,
    pendingCommands: s.pendingCommands,
    projectRevision: s.summary.projectRevision,
    readModel: s.readModel,
  }));
  return <StatusBarView {...status} />;
});

/**
 * 状态栏（界面改版 §2.5，2026-11-02 用户决定保留）：窗口最下面一条 24px。
 * 左边是最近的提示（没有时写“就绪”），右边是同步、进行中的命令、工程修订和读模型。
 */
export function StatusBar(props: { state: EditorState } | { session: EditorSession }) {
  if ('session' in props) {
    return <SessionStatusBar session={props.session} />;
  }
  const { state } = props;
  return (
    <StatusBarView
      notice={state.notice}
      syncing={state.syncing}
      pendingCommands={state.pendingCommands}
      projectRevision={state.summary.projectRevision}
      readModel={state.readModel}
    />
  );
}
