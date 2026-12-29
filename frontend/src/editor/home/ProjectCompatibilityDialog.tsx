import type { ProjectContainerPeekDto as ProjectContainerPeek } from '../../protocol';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';

export interface ProjectCompatibilityInfo {
  displayPath?: string;
  name?: string;
  peek: ProjectContainerPeek;
  currentApplicationVersion?: string;
}

function explanation(peek: ProjectContainerPeek): string {
  switch (peek.compatibility) {
    case 'tooOld':
      return `这个工程是用较早版本格式保存的，当前程序只支持 Schema ${peek.requiredProjectSchemaVersion}。原文件没有改动。请用保存它的旧版打开。要转移歌词和计时，可从旧版导出「TTML（整个工程）」，画面编排和特效需重新设置。`;
    case 'tooNew':
      return '这个工程是用更新版本的程序保存的，请先更新软件再打开。';
    case 'missingVersion':
      return '这个文件没有标明格式版本，无法确认是否兼容。';
    default:
      return peek.message || '这不是有效的工程文件，或文件已损坏。';
  }
}

export function ProjectCompatibilityDialog({ info, onClose, onUpgrade }: { info: ProjectCompatibilityInfo | null; onClose: () => void; onUpgrade: () => void }) {
  if (!info) return null;
  const { displayPath, peek, currentApplicationVersion } = info;
  return (
    <Dialog
      open
      onClose={onClose}
      title="无法打开这个工程"
      description={explanation(peek)}
      actions={
        <>
          {peek.compatibility === 'tooOld' && <Button variant="ghost" onPress={onUpgrade}>升级说明</Button>}
          <Button variant="filled" onPress={onClose}>知道了</Button>
        </>
      }
    >
      <dl className="dl">
        {displayPath && (
          <div>
            <dt>文件位置</dt>
            <dd>{displayPath}</dd>
          </div>
        )}
        <div>
          <dt>工程格式</dt>
          <dd>{peek.projectSchemaVersion != null ? `Schema ${peek.projectSchemaVersion}` : '未标明格式版本'}</dd>
        </div>
        {(peek.applicationVersion || currentApplicationVersion) && (
          <div>
            <dt>保存程序</dt>
            <dd>{peek.applicationVersion ?? '未知'}</dd>
          </div>
        )}
        <div>
          <dt>当前要求</dt>
          <dd>Schema {peek.requiredProjectSchemaVersion}</dd>
        </div>
      </dl>
    </Dialog>
  );
}
