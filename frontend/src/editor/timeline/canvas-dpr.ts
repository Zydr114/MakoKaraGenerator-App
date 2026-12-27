// Canvas 高清物理像素同步工具：
// 优先使用 Chromium/Electron 原生 ResizeObserver({ box: 'device-pixel-content-box' }) 获取精确物理像素尺寸，
// 回退至 getBoundingClientRect() * devicePixelRatio，彻底消除 Wayland/HiDPI 分数缩放与滚动条宽度差导致的整幅模糊。

import { useEffect, useState } from 'react';

export interface CanvasMetrics {
  cssWidth: number;
  cssHeight: number;
  backingWidth: number;
  backingHeight: number;
  scaleX: number;
  scaleY: number;
}

interface CachedCanvasSize {
  cssWidth: number;
  cssHeight: number;
  backingWidth?: number | undefined;
  backingHeight?: number | undefined;
}

const cachedCanvasSizes = new WeakMap<HTMLCanvasElement, CachedCanvasSize>();
const observedCanvases = new WeakSet<HTMLCanvasElement>();

/**
 * 监听 Canvas 的精确物理像素尺寸（支持 device-pixel-content-box 与普通 ResizeObserver 回退）。
 * 尺寸变化时自动记录最新 CSS 与物理像素并触发回调重绘，避免每帧 syncCanvasResolution 调用 getBoundingClientRect() 触发强制回流。
 */
export function observeCanvasDevicePixels(
  canvas: HTMLCanvasElement,
  onResize: (cssWidth: number, cssHeight: number) => void,
): () => void {
  if (typeof ResizeObserver === 'undefined') return () => {};
  observedCanvases.add(canvas);

  const initialRect = canvas.getBoundingClientRect();
  if (initialRect.width > 1 && initialRect.height > 1) {
    cachedCanvasSizes.set(canvas, { cssWidth: initialRect.width, cssHeight: initialRect.height });
  }

  const observer = new ResizeObserver((entries) => {
    const entry = entries[entries.length - 1];
    if (!entry) return;
    const dpBox = entry.devicePixelContentBoxSize?.[0];
    const cssBox = entry.contentBoxSize?.[0];
    const cssWidth =
      (cssBox && cssBox.inlineSize > 1 ? cssBox.inlineSize : entry.contentRect.width) ||
      canvas.getBoundingClientRect().width;
    const cssHeight =
      (cssBox && cssBox.blockSize > 1 ? cssBox.blockSize : entry.contentRect.height) ||
      canvas.getBoundingClientRect().height;
    const backingWidth = dpBox && dpBox.inlineSize > 0 ? Math.round(dpBox.inlineSize) : undefined;
    const backingHeight = dpBox && dpBox.blockSize > 0 ? Math.round(dpBox.blockSize) : undefined;

    if (cssWidth > 1 && cssHeight > 1) {
      cachedCanvasSizes.set(canvas, { cssWidth, cssHeight, backingWidth, backingHeight });
    } else if (backingWidth && backingHeight) {
      cachedCanvasSizes.set(canvas, { cssWidth, cssHeight, backingWidth, backingHeight });
    } else {
      cachedCanvasSizes.delete(canvas);
    }
    onResize(cssWidth, cssHeight);
  });

  try {
    observer.observe(canvas, { box: 'device-pixel-content-box' });
  } catch {
    observer.observe(canvas);
  }

  return () => {
    observer.disconnect();
    observedCanvases.delete(canvas);
    cachedCanvasSizes.delete(canvas);
  };
}

/**
 * 同步 Canvas backing store 与其实际屏幕物理像素，并用 setTransform 精确映射 CSS 像素坐标系。
 * 已接入 observeCanvasDevicePixels 的画布直接命中缓存，零强制布局回流。
 */
export function syncCanvasResolution(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  fallbackWidth: number,
  fallbackHeight: number,
): CanvasMetrics {
  let cached = cachedCanvasSizes.get(canvas);
  if (!cached || cached.cssWidth <= 1 || cached.cssHeight <= 1) {
    const rect = canvas.getBoundingClientRect();
    const measuredW = rect.width > 1 ? rect.width : Math.max(1, fallbackWidth);
    const measuredH = rect.height > 1 ? rect.height : Math.max(1, fallbackHeight);
    if (observedCanvases.has(canvas) && rect.width > 1 && rect.height > 1) {
      cached = {
        cssWidth: measuredW,
        cssHeight: measuredH,
        backingWidth: cached?.backingWidth,
        backingHeight: cached?.backingHeight,
      };
      cachedCanvasSizes.set(canvas, cached);
    } else {
      cached = {
        cssWidth: measuredW,
        cssHeight: measuredH,
        backingWidth: cached?.backingWidth,
        backingHeight: cached?.backingHeight,
      };
    }
  }

  const cssWidth = cached.cssWidth > 1 ? cached.cssWidth : Math.max(1, fallbackWidth);
  const cssHeight = cached.cssHeight > 1 ? cached.cssHeight : Math.max(1, fallbackHeight);
  const dpr = Math.max(1, window.devicePixelRatio || 1);

  const backingWidth = Math.max(1, cached.backingWidth ?? Math.round(cssWidth * dpr));
  const backingHeight = Math.max(1, cached.backingHeight ?? Math.round(cssHeight * dpr));

  if (canvas.width !== backingWidth || canvas.height !== backingHeight) {
    canvas.width = backingWidth;
    canvas.height = backingHeight;
  }

  const scaleX = backingWidth / cssWidth;
  const scaleY = backingHeight / cssHeight;
  ctx.setTransform(scaleX, 0, 0, scaleY, 0, 0);

  return { cssWidth, cssHeight, backingWidth, backingHeight, scaleX, scaleY };
}

/** 监听 devicePixelRatio 变化（浏览器缩放、跨显示器拖拽、Wayland 分数缩放），变化时触发组件重绘。 */
export function useDevicePixelRatio(): number {
  const [dpr, setDpr] = useState(() => (typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1));

  useEffect(() => {
    if (typeof window === 'undefined') return;
    let cleanupMedia: (() => void) | undefined;

    const update = () => {
      const next = window.devicePixelRatio || 1;
      setDpr((prev) => (prev === next ? prev : next));
      bindMedia(next);
    };

    const bindMedia = (current: number) => {
      cleanupMedia?.();
      if (typeof window.matchMedia !== 'function') return;
      const mq = window.matchMedia(`(resolution: ${current}dppx)`);
      const onChange = () => update();
      mq.addEventListener?.('change', onChange);
      cleanupMedia = () => mq.removeEventListener?.('change', onChange);
    };

    bindMedia(window.devicePixelRatio || 1);
    window.addEventListener('resize', update);
    return () => {
      cleanupMedia?.();
      window.removeEventListener('resize', update);
    };
  }, []);

  return dpr;
}
