import { useEffect, useState } from 'react';
import { useI18n } from '../i18n';
import { openMarketExternalUrl } from '../market/market-client';
import { MARKET_SDK_MINOR } from '../market/market-compatibility';
import { Button, IconButton } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { Icon } from '../ui/Icon';

type DesktopFiles = NonNullable<Window['makoDesktopFiles']>;
type DesktopDataDirectories = Awaited<ReturnType<NonNullable<DesktopFiles['dataDirectories']>>>;

const NOTICE_KEY = 'mako.upgrade.0.127.dismissed';
const PREVIOUS_RELEASE = 'https://github.com/Zydr114/MakoKaraGenerator-App/releases/tag/v0.126.0';

export function useUpgradeNotice() {
  const [dismissed, setDismissed] = useState(() => {
    try { return localStorage.getItem(NOTICE_KEY) === 'true'; } catch { return false; }
  });
  function dismiss() {
    setDismissed(true);
    try { localStorage.setItem(NOTICE_KEY, 'true'); } catch { /* 本页仍可关闭提示。 */ }
  }
  return { dismissed, dismiss };
}

export function UpgradeNotice({ onOpen, onDismiss }: { onOpen: () => void; onDismiss: () => void }) {
  const { t } = useI18n();
  return (
    <div className="home-banners">
      <div className="banner warn" role="status">
        <Icon name="info" />
        <span><strong>{t('home.upgrade.bannerLead')}</strong>{t('home.upgrade.bannerBody')}</span>
        <Button size="sm" variant="tonal" onPress={onOpen}>{t('home.upgrade.viewOldLocations')}</Button>
        <IconButton size="sm" icon="close" label={t('home.upgrade.dismissBanner')} onPress={onDismiss} />
      </div>
    </div>
  );
}

export function UpgradeGuide({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  const [locations, setLocations] = useState<DesktopDataDirectories | null>();
  const [message, setMessage] = useState('');
  useEffect(() => {
    let active = true;
    const request = window.makoDesktopFiles?.dataDirectories?.();
    if (!request) setLocations(null);
    else request.then(result => active && setLocations(result), () => active && setLocations(null));
    return () => { active = false; };
  }, []);

  async function reveal(displayPath: string) {
    setMessage('');
    try {
      if (await window.makoDesktopFiles?.revealInFolder({ displayPath })) return;
      setMessage(t('home.upgrade.dirNotFound'));
    } catch {
      setMessage(t('home.upgrade.dirRevealFailed'));
    }
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title={t('home.upgrade.title')}
      className="upgrade-guide"
      actions={
        <>
          <Button variant="ghost" icon="open_in_new" onPress={() => openMarketExternalUrl(PREVIOUS_RELEASE)}>{t('home.upgrade.downloadPrev')}</Button>
          <Button variant="filled" onPress={onClose}>{t('home.compat.gotIt')}</Button>
        </>
      }
    >
      <section className="sset">
        <h4>{t('home.upgrade.desktopDataTitle')}</h4>
        <p>{t('home.upgrade.desktopDataDesc')}</p>
        {locations === undefined && <p role="status">{t('home.upgrade.readingLocations')}</p>}
        {locations && (
          <>
            <dl className="dl">
              <div><dt>{t('home.upgrade.previousLocation')}</dt><dd>{locations.previous}</dd></div>
              <div><dt>{t('home.upgrade.currentLocation')}</dt><dd>{locations.current}</dd></div>
            </dl>
            <div className="btnrow">
              <Button size="sm" icon="folder_open" onPress={() => void reveal(locations.previous)}>{t('home.upgrade.revealPrevious')}</Button>
              <Button size="sm" icon="folder_open" onPress={() => void reveal(locations.current)}>{t('home.upgrade.revealCurrent')}</Button>
            </div>
            {message && <p role="status">{message}</p>}
          </>
        )}
        <details open={locations === null}>
          <summary>{t('home.upgrade.defaultPathsSummary')}</summary>
          <dl className="dl">
            <div><dt>Windows</dt><dd>%LOCALAPPDATA%\makokara-generator</dd></div>
            <div><dt>Linux</dt><dd>~/.local/share/makokara-generator</dd></div>
            <div><dt>{t('home.upgrade.linuxCustom')}</dt><dd>{t('home.upgrade.linuxCustomDesc')}</dd></div>
            <div><dt>{t('home.upgrade.windowsCustom')}</dt><dd>{t('home.upgrade.windowsCustomDesc')}</dd></div>
          </dl>
        </details>
      </section>
      <section className="sset">
        <h4>{t('home.upgrade.saveOldTitle')}</h4>
        <p>{t('home.upgrade.saveOldP1')}</p>
        <p>{t('home.upgrade.saveOldP2')}</p>
      </section>
      <section className="sset">
        <h4>{t('home.upgrade.reinstallTitle')}</h4>
        <p>{t('home.upgrade.reinstallBody', { sdk: MARKET_SDK_MINOR })}</p>
      </section>
      {locations?.overlap ? (
        <div className="banner warn"><Icon name="info" /><span>{t('home.upgrade.overlapWarn')}</span></div>
      ) : locations && (
        <div className="banner warn"><Icon name="info" /><span>{t('home.upgrade.cleanupLead')}<strong>makokara-generator</strong>{t('home.upgrade.cleanupTail')}</span></div>
      )}
    </Dialog>
  );
}
