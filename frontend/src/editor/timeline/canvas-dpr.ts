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

const devicePixelSizes = new WeakMap<HTMLCanvasElement, { width: number; height: number }>();

/**
 * 监听 Canvas 的精确物理像素尺寸（支持 device-pixel-content-box 与普通 ResizeObserver 回退）。
 * 尺寸变化时自动记录最新物理像素并触发回调重绘。
 */
export function observeCanvasDevicePixels(
  canvas: HTMLCanvasElement,
  onResize: (cssWidth: number, cssHeight: number) => void,
): () => void {
  if (typeof ResizeObserver === 'undefined') return () => {};

  const observer = new ResizeObserver((entries) => {
    const entry = entries[entries.length - 1];
    if (!entry) return;
    const dpBox = entry.devicePixelContentBoxSize?.[0];
    if (dpBox && dpBox.inlineSize > 0 && dpBox.blockSize > 0) {
      devicePixelSizes.set(canvas, {
        width: Math.round(dpBox.inlineSize),
        height: Math.round(dpBox.blockSize),
      });
    } else {
      devicePixelSizes.delete(canvas);
    }
    const rect = canvas.getBoundingClientRect();
    onResize(rect.width || entry.contentRect.width, rect.height || entry.contentRect.height);
  });

  try {
    observer.observe(canvas, { box: 'device-pixel-content-box' });
  } catch {
    observer.observe(canvas);
  }

  return () => {
    observer.disconnect();
    devicePixelSizes.delete(canvas);
  };
}

/**
 * 同步 Canvas backing store 与其实际屏幕物理像素，并用 setTransform 精确映射 CSS 像素坐标系。
 */
export function syncCanvasResolution(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  fallbackWidth: number,
  fallbackHeight: number,
): CanvasMetrics {
  const rect = canvas.getBoundingClientRect();
  const cssWidth = rect.width > 1 ? rect.width : Math.max(1, fallbackWidth);
  const cssHeight = rect.height > 1 ? rect.height : Math.max(1, fallbackHeight);
  const dpr = Math.max(1, window.devicePixelRatio || 1);

  const exact = devicePixelSizes.get(canvas);
  const backingWidth = Math.max(1, exact ? exact.width : Math.round(cssWidth * dpr));
  const backingHeight = Math.max(1, exact ? exact.height : Math.round(cssHeight * dpr));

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
