// 输出格式的界面文案和旧任务元数据。容器、透明输出和编码器选择相互独立。
import { EXPORT_FORMATS, type ExportFormat } from '../../protocol';

const CONTAINERS = {
  MP4: { extension: '.mp4', contentType: 'video/mp4' },
  MOV: { extension: '.mov', contentType: 'video/quicktime' },
};

interface FormatInfo {
  container: keyof typeof CONTAINERS;
  label: string;
  purpose: string;
  detail: string;
  hasAlpha: boolean;
  requiresEvenDimensions: boolean;
  selectableEncoder: boolean;
}

const FORMATS: Record<ExportFormat, FormatInfo> = {
  opaqueMp4: {
    container: 'MP4', label: 'MP4（H.264）', purpose: '播放或上传', detail: '不透明，使用工程背景',
    hasAlpha: false, requiresEvenDimensions: true, selectableEncoder: true,
  },
  transparentProRes4444: {
    container: 'MOV', label: 'MOV 透明（ProRes 4444）', purpose: '叠加到其他视频', detail: '透明背景，文件较大',
    hasAlpha: true, requiresEvenDimensions: false, selectableEncoder: false,
  },
};

export function exportFormat(format: ExportFormat) {
  const info = FORMATS[format];
  return { ...info, ...CONTAINERS[info.container] };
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
