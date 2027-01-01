import type { ProjectContainerPeekDto as ProjectContainerPeek } from '../../protocol';
import { useI18n, type MessageKey, type MessageParams } from '../i18n';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';

export interface ProjectCompatibilityInfo {
  displayPath?: string;
  name?: string;
  peek: ProjectContainerPeek;
  currentApplicationVersion?: string;
}

function explanation(peek: ProjectContainerPeek, t: (key: MessageKey, params?: MessageParams) => string): string {
  switch (peek.compatibility) {
    case 'tooOld':
      return t('home.compat.tooOld', { required: peek.requiredProjectSchemaVersion });
    case 'tooNew':
      return t('home.compat.tooNew');
    case 'missingVersion':
      return t('home.compat.missingVersion');
    default:
      return peek.message || t('home.compat.invalid');
  }
}

export function ProjectCompatibilityDialog({ info, onClose, onUpgrade }: { info: ProjectCompatibilityInfo | null; onClose: () => void; onUpgrade: () => void }) {
  const { t } = useI18n();
  if (!info) return null;
  const { displayPath, peek, currentApplicationVersion } = info;
  return (
    <Dialog
      open
      onClose={onClose}
      title={t('home.compat.title')}
      description={explanation(peek, t)}
      actions={
        <>
          {peek.compatibility === 'tooOld' && <Button variant="ghost" onPress={onUpgrade}>{t('home.upgradeGuide')}</Button>}
          <Button variant="filled" onPress={onClose}>{t('home.compat.gotIt')}</Button>
        </>
      }
    >
      <dl className="dl">
        {displayPath && (
          <div>
            <dt>{t('home.compat.fileLocation')}</dt>
            <dd>{displayPath}</dd>
          </div>
        )}
        <div>
          <dt>{t('home.compat.projectFormat')}</dt>
          <dd>{peek.projectSchemaVersion != null ? `Schema ${peek.projectSchemaVersion}` : t('home.compat.missingFormatVersion')}</dd>
        </div>
        {(peek.applicationVersion || currentApplicationVersion) && (
          <div>
            <dt>{t('home.compat.savedBy')}</dt>
            <dd>{peek.applicationVersion ?? t('home.unknown')}</dd>
          </div>
        )}
        <div>
          <dt>{t('home.compat.currentRequirement')}</dt>
          <dd>Schema {peek.requiredProjectSchemaVersion}</dd>
        </div>
      </dl>
    </Dialog>
  );
}
