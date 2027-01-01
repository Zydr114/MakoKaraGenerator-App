import { useEffect, useEffectEvent } from 'react';
import type { AppearancePageProps } from '../appearance/AppearancePanels';
import { isPlaybackSpace, watchPlaybackShortcut } from '../audio/playback-shortcut';
import { lineTarget, tokenTarget } from '../model/appearance-targets';
import { stepToken } from '../model/lyrics';
import { isEditing } from '../ui/is-editing';
import type { PictureSelection } from './picture-selection';

/** 方向键优先交给集合和输入控件。只有结构树和可命中的画布可以发出删除节点命令。 */
export function usePictureKeys(props: AppearancePageProps, selection: PictureSelection, onDelete: () => void, annotating = false, history = false) {
  const toggle = useEffectEvent(() => { if (!history) props.audio?.toggle(); });
  const handle = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.altKey || isEditing(event)) return;
    const { session, store, orchestration } = props;
    const mod = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();
    const target = event.target instanceof Element ? event.target : undefined;
    const [only] = selection.targets.length === 1 ? selection.targets : [];
    if (mod) {
      if (!['z', 's', 'y'].includes(key)) return;
      event.preventDefault();
      if (key === 's') props.onSave();
      else if (key === 'y' || event.shiftKey) props.onRedo();
      else props.onUndo();
      return;
    }
    if (key === 'escape' && store.state.trial) {
      event.preventDefault();
      store.endTrial();
      return;
    }
    if (!annotating && key === 'delete' && !event.repeat && only?.kind === 'node' && only.nodeId === orchestration.state.selectedId &&
        target?.closest('.structure-tree, .canvas-overlay')) {
      event.preventDefault();
      onDelete();
      return;
    }
    if (target?.closest('[role="treegrid"], [role="grid"], [role="tablist"], [role="slider"], [role="switch"], input, summary, button:focus-visible')) return;
    if (!only || (only.kind !== 'line' && only.kind !== 'token')) return;
    const lines = session.linesOf(only.branchId);
    const index = lines.findIndex(l => l.id === only.lineId);
    const current = lines[index];
    if (!current) return;
    if (key === 'arrowup' || key === 'arrowdown') {
      event.preventDefault();
      const line = lines[index + (key === 'arrowdown' ? 1 : -1)];
      if (line) selection.pick(lineTarget(line), { additive: false, extend: event.shiftKey });
    } else if (key === 'arrowleft' || key === 'arrowright') {
      event.preventDefault();
      const token = only.kind === 'token' ? stepToken(lines, only.tokenId, key === 'arrowright' ? 1 : -1) : current.tokens[0];
      const line = token && lines.find(l => l.id === token.lineId);
      if (token && line) selection.pick(tokenTarget(line, token.id));
    }
  });
  useEffect(() => {
    // 检查器的展开按钮同时支持空格和 Enter，不能在捕获阶段把它们交给播放控制器。
    const playback = watchPlaybackShortcut(toggle, event => isPlaybackSpace(event) &&
      !(event.target instanceof Element && event.target.closest('.picture-inspector summary, .picture-inspector button[aria-expanded], .picture-browser button, .picture-browser [role=treeitem], .review-feedback button, .annotation-bar button, .annotation-frame-tools button, .annotation-marker')));
    const onKey = (event: KeyboardEvent) => { if (!playback.overlayActive()) handle(event); };
    window.addEventListener('keydown', onKey);
    return () => { window.removeEventListener('keydown', onKey); playback.dispose(); };
  }, []);
}
