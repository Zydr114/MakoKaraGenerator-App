// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Viewport } from '../../src/editor/model/timeline';
import { md3Palette } from '../../src/editor/theme/skins/md3/scheme';
import { MINIMAP_HEIGHT, TimelineMinimap } from '../../src/editor/timeline/TimelineMinimap';
import { buildTimelinePalette } from '../../src/editor/theme/timeline';

const dispose: (() => void)[] = [];
afterEach(() => {
  dispose.splice(0).forEach((fn) => fn());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function mountMinimap(viewport: Viewport, durationUs = 100_000_000, onSelect?: () => void) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  dispose.push(() => {
    act(() => root.unmount());
    host.remove();
  });

  const onViewportChange = vi.fn<(next: Viewport) => void>();
  const roles = md3Palette.buildScheme({ seed: '#2a63b8', dark: false, vivid: false });
  const vars = new Map<string, string>([['--font', 'sans-serif']]);
  for (const [role, hex] of Object.entries(roles)) {
    const n = Number.parseInt(hex.slice(1), 16);
    vars.set(`--${role}`, hex);
    vars.set(`--${role}-rgb`, `${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}`);
  }
  const palette = buildTimelinePalette((name) => vars.get(name) ?? '', { spectrogramBackdrop: false });

  act(() => {
    root.render(
      <TimelineMinimap
        annotationMarkers={onSelect && [{ id: 'n', label: '定位批注 1', timeUs: 6_000_000, endTimeUs: 15_000_000, selected: true, onSelect }]}
        durationUs={durationUs}
        viewport={viewport}
        playheadUs={0}
        playing={false}
        readPlayheadUs={() => 0}
        analysisVersion={0}
        palette={palette}
        onViewportChange={onViewportChange}
      />,
    );
  });

  const canvas = host.querySelector<HTMLCanvasElement>('.timeline-minimap-canvas');
  expect(canvas).not.toBeNull();
  Object.defineProperty(canvas!, 'clientWidth', { configurable: true, value: 400 });
  canvas!.getBoundingClientRect = () =>
    ({ left: 0, top: 0, width: 400, height: MINIMAP_HEIGHT, right: 400, bottom: MINIMAP_HEIGHT, x: 0, y: 0, toJSON() {} }) as DOMRect;
  canvas!.setPointerCapture = vi.fn();
  canvas!.releasePointerCapture = vi.fn();
  canvas!.hasPointerCapture = vi.fn(() => true);

  return { canvas: canvas!, onViewportChange };
}

function pointerEvent(type: string, clientX: number, pointerId = 1) {
  return new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    button: 0,
    pointerId,
    clientX,
    clientY: 12,
  });
}

describe('TimelineMinimap 24px target size and handle separation', () => {
  it('批注在全曲时基定位，点击时不会拖动总览窗口', () => {
    const onSelect = vi.fn();
    const { canvas, onViewportChange } = mountMinimap({ startUs: 9_000_000, usPerPx: 20_000, widthPx: 200 }, 12_000_000, onSelect);
    const button = canvas.parentElement!.querySelector<HTMLButtonElement>('.annotation-marker')!;
    expect(button.style.left).toBe('50%');
    const range = canvas.parentElement!.querySelector<HTMLElement>('.annotation-range')!;
    expect(range.style.left).toBe('50%');
    expect(range.style.width).toBe('50%');
    act(() => button.click());
    expect(onSelect).toHaveBeenCalledOnce();
    expect(onViewportChange).not.toHaveBeenCalled();
  });
  it('renders at 24px height', () => {
    const viewport: Viewport = { startUs: 20_000_000, usPerPx: 100_000, widthPx: 200 };
    const { canvas } = mountMinimap(viewport);
    expect(MINIMAP_HEIGHT).toBe(24);
    expect(canvas.style.height).toBe('24px');
  });

  it('keeps left resize, center pan, and right resize zones separable at minimum window width', () => {
    // 100s total duration; viewport covers [49s, 51s] -> 2% of 400px = 8px, clamped to MIN_WINDOW_PX (36px) centered at x=200 -> [182, 218].
    const durationUs = 100_000_000;
    const viewport: Viewport = { startUs: 49_000_000, usPerPx: 10_000, widthPx: 200 };
    const { canvas, onViewportChange } = mountMinimap(viewport, durationUs);

    // Hover checks: left edge (182) -> ew-resize, center (200) -> grab, right edge (218) -> ew-resize
    act(() => {
      canvas.dispatchEvent(pointerEvent('pointermove', 182));
    });
    expect(canvas.style.cursor).toBe('ew-resize');

    act(() => {
      canvas.dispatchEvent(pointerEvent('pointermove', 200));
    });
    expect(canvas.style.cursor).toBe('grab');

    act(() => {
      canvas.dispatchEvent(pointerEvent('pointermove', 218));
    });
    expect(canvas.style.cursor).toBe('ew-resize');

    // Drag left handle left by 20px: startUs decreases while endUs stays at 51s
    act(() => {
      canvas.dispatchEvent(pointerEvent('pointerdown', 182, 1));
      canvas.dispatchEvent(pointerEvent('pointermove', 162, 1));
      canvas.dispatchEvent(pointerEvent('pointerup', 162, 1));
    });
    const afterLeft = onViewportChange.mock.calls.at(-1)?.[0];
    expect(afterLeft).toBeDefined();
    expect(afterLeft!.startUs).toBeLessThan(viewport.startUs);
    expect(afterLeft!.startUs + afterLeft!.usPerPx * afterLeft!.widthPx).toBeCloseTo(51_000_000, -3);

    // Drag center pan right by 20px: startUs shifts right while span stays 2s
    onViewportChange.mockClear();
    act(() => {
      canvas.dispatchEvent(pointerEvent('pointerdown', 200, 2));
      canvas.dispatchEvent(pointerEvent('pointermove', 220, 2));
      canvas.dispatchEvent(pointerEvent('pointerup', 220, 2));
    });
    const afterPan = onViewportChange.mock.calls.at(-1)?.[0];
    expect(afterPan).toBeDefined();
    expect(afterPan!.startUs).toBeGreaterThan(viewport.startUs);
    expect(afterPan!.usPerPx * afterPan!.widthPx).toBeCloseTo(2_000_000, -3);

    // Drag right handle right by 20px: endUs increases while startUs stays at 49s
    onViewportChange.mockClear();
    act(() => {
      canvas.dispatchEvent(pointerEvent('pointerdown', 218, 3));
      canvas.dispatchEvent(pointerEvent('pointermove', 238, 3));
      canvas.dispatchEvent(pointerEvent('pointerup', 238, 3));
    });
    const afterRight = onViewportChange.mock.calls.at(-1)?.[0];
    expect(afterRight).toBeDefined();
    expect(afterRight!.startUs).toBeCloseTo(49_000_000, -3);
    expect(afterRight!.startUs + afterRight!.usPerPx * afterRight!.widthPx).toBeGreaterThan(51_000_000);
  });
});
