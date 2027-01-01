import { useState } from 'react';
import { CONTRACT_VERSION } from '../../protocol';
import { client, renderDevice } from '../connection';
import { useI18n, type MessageKey } from '../i18n';
import { useSkin } from '../theme/SkinProvider';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { toast } from '../ui/feedback';
import { useObservable } from '../ui/hooks';
import { usePopLive } from './PopLive';
import { connectionText, renderDeviceText } from './StatusChip';

/** 主要第三方组件及其许可（静态清单，界面改版 §2.5 + 歌词重构 Phase 4 补齐）。 */
const THIRD_PARTY: readonly (readonly [name: string | { key: MessageKey }, license: string | { key: MessageKey }])[] = [
  ['React', 'MIT'],
  ['React Aria Components', 'Apache-2.0'],
  ['Material Color Utilities', 'Apache-2.0'],
  ['Material Symbols', 'Apache-2.0'],
  ['Roboto Flex', 'OFL-1.1'],
  ['CodeMirror', 'MIT'],
  ['wanakana', 'MIT'],
  [{ key: 'shell.about.thirdParty.kuromojiName' }, { key: 'shell.about.thirdParty.kuromojiLicense' }],
  [{ key: 'shell.about.thirdParty.naistName' }, 'BSD-3-Clause'],
];

/** 桌面外壳里运行时是 Electron 的版本。 */
function runtimeText(browserLabel: string): string {
  const electron = /Electron\/([\d.]+)/.exec(navigator.userAgent)?.[1];
  return electron ? `Electron ${electron}` : browserLabel;
}

/**
 * 关于（界面改版 §2.5）：横版标志、产品版本（后端能力信息的 productVersion）、前端消费的合同版本、渲染设备、运行环境，
 * 以及主要第三方组件的许可。仓库加入许可证、公开源代码之后再加“许可证”一行和“源代码”链接。
 */
export function AboutDialog(props: { open: boolean; onClose: () => void }) {
  const { t } = useI18n();
  const skin = useSkin();
  const live = usePopLive(skin.id === 'pop' && props.open);
  const snapshot = useObservable(client.state$);
  const device = useObservable(renderDevice.state$);
  const [licenses, setLicenses] = useState(false);
  const product = snapshot.productVersion ?? t('shell.about.unknown');
  const deviceText = `${renderDeviceText(renderDevice) ?? t('shell.about.notChecked')}${device.preference === 'default' ? t('shell.about.followDefaultSuffix') : t('shell.about.preferenceSuffix')}`;
  const facts: readonly (readonly [string, string])[] = [
    [t('shell.about.fact.backend'), t('shell.about.fact.backendValue', { product, status: connectionText(snapshot.state) })],
    [t('shell.about.fact.contract'), CONTRACT_VERSION],
    [t('shell.about.fact.renderDevice'), deviceText],
    [t('shell.about.fact.runtime'), runtimeText(t('shell.about.runtimeBrowser'))],
  ];

  const copy = async () => {
    const text = [
      'MakoKara Generator',
      ...facts.map(([k, v]) => t('shell.about.factLine', { key: k, value: v })),
      t('shell.about.userAgent', { ua: navigator.userAgent }),
    ].join('\n');
    try {
      await navigator.clipboard.writeText(text);
      toast(t('shell.about.copied'));
    } catch {
      toast(t('shell.about.copyFailed'));
    }
  };

  return (
    <Dialog
      open={props.open}
      onClose={props.onClose}
      title={live.stage ? 'Mako POP! LIVE' : t('shell.about.title')}
      className={live.stage ? 'about live-show' : 'about'}
      actions={live.actions ||
        <Button variant="tonal" onPress={props.onClose}>
          {t('shell.about.close')}
        </Button>
      }
    >
      {live.stage || <>
        {live.logo}
        <p className="ver">{t('shell.about.version', { version: product })}</p>
        <p className="muted">{t('shell.about.tagline')}</p>
        <dl className="about-facts">
          {facts.map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
        {licenses && (
          <dl className="about-facts licenses" aria-label={t('shell.about.thirdPartyAria')}>
            {THIRD_PARTY.map(([name, license]) => {
              const nameText = typeof name === 'string' ? name : t(name.key);
              const licenseText = typeof license === 'string' ? license : t(license.key);
              return (
                <div key={nameText}>
                  <dt>{nameText}</dt>
                  <dd>{licenseText}</dd>
                </div>
              );
            })}
          </dl>
        )}
        <div className="about-links">
          <Button variant="ghost" size="sm" icon="license" aria-expanded={licenses} onPress={() => setLicenses((v) => !v)}>
            {t('shell.about.thirdParty')}
          </Button>
          <Button variant="ghost" size="sm" icon="content_copy" onPress={() => void copy()}>
            {t('shell.about.copyVersion')}
          </Button>
        </div>
      </>}
    </Dialog>
  );
}
