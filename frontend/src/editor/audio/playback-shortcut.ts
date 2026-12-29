import { isEditing, watchShortcutOverlays } from '../ui/is-editing';

export function isPlaybackSpace(event: KeyboardEvent): boolean {
  return (event.key === ' ' || event.code === 'Space') &&
    !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
}

/** 在控件之前处理播放键。空格按下和松开都由工作区接管，避免按钮在松开时触发点击。 */
export function watchPlaybackShortcut(toggle: () => void, matches = isPlaybackSpace) {
  const overlays = watchShortcutOverlays(document);
  let spaceHeld = false;
  const down = (event: KeyboardEvent) => {
    if (event.defaultPrevented || !matches(event) || isEditing(event) || overlays.active()) return;
    event.preventDefault();
    event.stopPropagation();
    if (isPlaybackSpace(event)) spaceHeld = true;
    if (!event.repeat) toggle();
  };
  const up = (event: KeyboardEvent) => {
    if (!spaceHeld || (event.key !== ' ' && event.code !== 'Space')) return;
    spaceHeld = false;
    event.preventDefault();
    event.stopPropagation();
  };
  const blur = () => { spaceHeld = false; };
  window.addEventListener('keydown', down, true);
  window.addEventListener('keyup', up, true);
  window.addEventListener('blur', blur);
  return {
    overlayActive: overlays.active,
    dispose() {
      window.removeEventListener('keydown', down, true);
      window.removeEventListener('keyup', up, true);
      window.removeEventListener('blur', blur);
      overlays.dispose();
    },
  };
}
