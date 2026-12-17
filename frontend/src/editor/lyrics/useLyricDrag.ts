import { useEffect, useRef, type MouseEvent, type PointerEvent } from 'react';

/** Both lyric views share edge scrolling. Keep ordinary clicks and touch scrolling native. */
export function useLyricDrag(source: unknown, enabled: boolean, onDrag?: (dragging: boolean) => void) {
  const stop = useRef<() => void>(() => {});
  const consumed = useRef(false);
  const active = useRef(false);
  useEffect(() => () => stop.current(), [source, enabled]);

  function start(event: PointerEvent, viewport: HTMLElement, extend: (hit: Element, x: number, y: number) => void) {
    if (!enabled || event.button !== 0 || event.pointerType === 'touch') return;
    stop.current();
    const { pointerId, clientX, clientY } = event;
    let frame = 0;
    let x = clientX;
    let y = clientY;
    const sample = () => {
      frame = 0;
      const rect = viewport.getBoundingClientRect();
      const top = viewport.scrollTop;
      const speed = Math.min(18, Math.max(0, 30 - Math.min(y - rect.top, rect.bottom - y)) * .5);
      if (speed) viewport.scrollTop += y < rect.top + 30 ? -speed : speed;
      const px = Math.min(rect.right - 10, Math.max(rect.left + 4, x));
      const py = Math.min(rect.bottom - 8, Math.max(rect.top + 8, y));
      // Clamp to the content rather than the padded area beyond the first or last row.
      let hit = document.elementFromPoint(px, py);
      if (hit === viewport || hit?.classList.contains('stage-track')) {
        const track = viewport.querySelector('.stage-track');
        if (track) hit = y < rect.top + 30 ? track.firstElementChild : y > rect.bottom - 30 ? track.lastElementChild : null;
      }
      if (hit && viewport.contains(hit)) extend(hit, px, py);
      if (viewport.scrollTop !== top) frame = requestAnimationFrame(sample);
    };
    const move = (e: globalThis.PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      x = e.clientX;
      y = e.clientY;
      if (!active.current && Math.hypot(x - clientX, y - clientY) < 5) return;
      if (!active.current) onDrag?.(true);
      active.current = consumed.current = true;
      if (!frame) sample();
    };
    const finish = (e: globalThis.PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      if (active.current && e.type === 'pointerup') {
        cancelAnimationFrame(frame);
        frame = 0;
        move(e);
      }
      stop.current();
    };
    const cancel = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      window.removeEventListener('blur', cancel);
      cancelAnimationFrame(frame);
      if (active.current) onDrag?.(false);
      active.current = false;
    };
    stop.current = cancel;
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
    window.addEventListener('blur', cancel);
  }
  return {
    start, active, consumed,
    onPointerDownCapture: () => { consumed.current = false; },
    onClickCapture: (e: MouseEvent) => {
      if (consumed.current && e.detail) {
        e.stopPropagation();
        e.preventDefault();
      }
      consumed.current = false;
    },
  };
}
