// 输出格式的界面文案和旧任务元数据。运行时约束优先使用当前部署的逐格式能力。
import { EXPORT_FORMATS, EXPORT_VIDEO_ENCODERS, type ExportCapabilities, type ExportFormat, type ExportVideoEncoder } from '../../protocol';

const CONTAINERS = {
  MP4: { extension: '.mp4', contentType: 'video/mp4' },
  MOV: { extension: '.mov', contentType: 'video/quicktime' },
  WebM: { extension: '.webm', contentType: 'video/webm' },
};

interface FormatInfo {
  container: keyof typeof CONTAINERS;
  label: string;
  detail: string;
  hasAlpha: boolean;
  requiresEvenDimensions: boolean;
  supportsQuality: boolean;
}

const FORMATS: Record<ExportFormat, FormatInfo> = {
  opaqueMp4: {
    container: 'MP4', label: 'MP4（H.264）', detail: '通用播放与投稿，兼容大多数设备。',
    hasAlpha: false, requiresEvenDimensions: true, supportsQuality: true,
  },
  opaqueMp4Hevc: {
    container: 'MP4', label: 'MP4（H.265 / HEVC）', detail: '适合压缩高清成片，播放设备需支持 HEVC。',
    hasAlpha: false, requiresEvenDimensions: true, supportsQuality: true,
  },
  opaqueWebmVp9: {
    container: 'WebM', label: 'WebM（VP9）', detail: '适合网页播放，音轨采用 Opus。',
    hasAlpha: false, requiresEvenDimensions: false, supportsQuality: true,
  },
  transparentWebmVp9: {
    container: 'WebM', label: 'WebM 透明（VP9）', detail: '文件较小。请确认播放器或剪辑软件支持 VP9 透明通道。',
    hasAlpha: true, requiresEvenDimensions: false, supportsQuality: true,
  },
  transparentMovAnimation: {
    container: 'MOV', label: 'MOV 透明（Animation）', detail: '无损保留字幕边缘，适合固定位置的扫色歌词。',
    hasAlpha: true, requiresEvenDimensions: false, supportsQuality: false,
  },
  transparentProRes4444: {
    container: 'MOV', label: 'MOV 透明（ProRes 4444）', detail: '适合高质量合成与后期剪辑，文件较大。',
    hasAlpha: true, requiresEvenDimensions: false, supportsQuality: false,
  },
};

/** 界面按用途分组，透明素材首选体积较小的 WebM。 */
export const FORMAT_ORDER = Object.keys(FORMATS) as ExportFormat[];

export function exportFormat(format: ExportFormat, caps?: ExportCapabilities | null) {
  const info = FORMATS[format];
  const available = caps?.formatCapabilities?.find(item => item.format === format);
  // 1.82 及更早的全局编码器仅用于 H.264，不能据此推断 HEVC 等预设的硬件支持。
  const encoders = available?.videoEncoders
    ?? (format === 'opaqueMp4' ? ['auto', 'software', ...(caps?.videoEncoders ?? [])] : ['software']);
  const videoEncoders = EXPORT_VIDEO_ENCODERS.filter(encoder => encoders.includes(encoder));
  return {
    ...info, ...CONTAINERS[info.container], supportsAudio: true, minWidth: 1, minHeight: 1, ...available,
    format, videoEncoders, selectableEncoder: videoEncoders.length > 1,
    enabled: !caps || caps.formats?.includes(format),
  };
}

export function selectedEncoder(format: ReturnType<typeof exportFormat>, preferred?: ExportVideoEncoder) {
  return preferred && format.videoEncoders.includes(preferred) ? preferred : format.videoEncoders[0] ?? 'auto';
}

/** 已完成任务可来自其他版本。无法识别时保留原始格式名。 */
export function recordedFormat(format: string | undefined) {
  const known = EXPORT_FORMATS.find(value => value === format);
  return known && exportFormat(known);
}

export function formatLabel(format: string): string {
  return recordedFormat(format)?.label ?? format;
}

const DOWNLOAD_TYPES = [...Object.values(CONTAINERS), { extension: '.zip', contentType: 'application/zip' }];

export function downloadExtension(headerName: string | null, contentType: string): string {
  return (DOWNLOAD_TYPES.find(type => headerName?.toLowerCase().endsWith(type.extension))
    ?? DOWNLOAD_TYPES.find(type => type.contentType === contentType))?.extension ?? '.bin';
}
