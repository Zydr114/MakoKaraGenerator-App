import type { MotionBlurSettings } from '../../protocol';

/** 与 PreparedShutterExposure 一致。零角度或单次采样只渲染当前时刻。 */
export function motionBlurText(value: MotionBlurSettings | undefined): string {
  if (!value) return '未记录';
  if (!value.enabled) return '关闭';
  const settings = `${value.shutterAngle}° · ${value.sampleCount} 次采样`;
  return value.shutterAngle === 0 || value.sampleCount === 1 ? `${settings}（无模糊）` : settings;
}
