import { rememberColor } from '../model/color-palette';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { RadioButton, RadioField, RadioGroup, ToggleButton, ToggleButtonGroup } from 'react-aria-components';
import { LOCALES, LOCALE_LABELS, useI18n, type Locale, type MessageKey, type MessageParams } from '../i18n';
import { timingKeyLabels } from '../lyrics/timing-keymap';
import { loadTimingPreferences, type TimingActionId } from '../phonetics/timing-preferences';
import { marketSourcesStore } from '../market/market-sources';
import { AgentSettings } from '../collaboration/AgentSettings';
import type { McpGrantStore } from '../collaboration/mcp-grants';
import { errorText, type EditorSession } from '../session/editor-session';
import { normalizeSeed, type ColorRole } from '../theme/colors';
import { schemeSwatches, skinPreview } from '../theme/scheme';
import { SKIN_IDS, SKINS, isSkinId } from '../theme/skin';
import { logoIcon } from '../theme/logo/logo';
import { themeStore, type ThemeMode } from '../theme/theme-store';
import { Button, IconButton } from '../ui/Button';
import { Segmented, Switch } from '../ui/choices';
import { Sheet } from '../ui/Dialog';
import { toast } from '../ui/feedback';
import { ColorPickerPopover, CommitField, TextField } from '../ui/fields';
import { useObservable } from '../ui/hooks';
import { Icon } from '../ui/Icon';
import { ProgressBar, Tag } from '../ui/indicators';
import { Tabs } from '../ui/Tabs';
import { cls } from '../ui/cls';
import { Note } from '../workspace/panel';

const LOCALE_OPTIONS = LOCALES.map((value) => ({ value, label: LOCALE_LABELS[value] }));

function currentShortcuts(legacyEnabled: boolean, t: (key: MessageKey, params?: MessageParams) => string) {
  const prefs = loadTimingPreferences();
  const keys = (...actions: TimingActionId[]) => actions.flatMap(action =>
    timingKeyLabels(action, prefs.keymapOverrides).map(binding => binding.split('+')));
  return [
    { keys: [['Ctrl', 'Z']], action: t('shell.shortcuts.undo'), scope: t('shell.shortcuts.scopeProjectOrDraft') },
    { keys: [['Ctrl', 'Shift', 'Z'], ['Ctrl', 'Y']], action: t('shell.shortcuts.redo'), scope: t('shell.shortcuts.scopeProjectOrDraft') },
    { keys: [['Ctrl', 'S']], action: t('shell.shortcuts.save'), scope: t('shell.shortcuts.scopeSave') },
    { keys: keys('togglePlay'), action: t('shell.shortcuts.playPause'), scope: t('shell.shortcuts.scopeLyrics') },
    { keys: keys('strikeBeat'), action: t('shell.shortcuts.strikeBeat'), scope: prefs.holdToClose
      ? t('shell.shortcuts.scopeHoldOn', { ms: prefs.holdThresholdMs }) : t('shell.shortcuts.scopeHoldOff') },
    { keys: keys('closeBeat'), action: t('shell.shortcuts.closeBeat'), scope: t('shell.shortcuts.scopeTiming') },
    { keys: keys('undoBeat'), action: t('shell.shortcuts.undoBeat'), scope: t('shell.shortcuts.scopeTiming') },
    { keys: keys('clearLineTiming'), action: t('shell.shortcuts.clearLineTiming'), scope: t('shell.shortcuts.scopeTiming') },
    { keys: keys('prevBeat', 'nextBeat'), action: t('shell.shortcuts.prevNextBeat'), scope: t('shell.shortcuts.scopeTiming') },
    { keys: keys('prevLine', 'nextLine'), action: t('shell.shortcuts.prevNextLine'), scope: t('shell.shortcuts.scopeTimingEdit') },
    { keys: keys('openRubyPopover'), action: t('shell.shortcuts.editRuby'), scope: t('shell.shortcuts.scopeTimingEdit') },
    { keys: keys('speedDown', 'speedUp'), action: t('shell.shortcuts.speed'), scope: t('shell.shortcuts.scopeSpeed') },
    { keys: keys('seekBack', 'seekForward'), action: t('shell.shortcuts.seek'), scope: t('shell.shortcuts.scopeTimingEdit') },
    { keys: keys('prevToken', 'nextToken'), action: t('shell.shortcuts.prevNextToken'), scope: t('shell.shortcuts.scopeLyricsEdit') },
    { keys: keys('closeBeat'), action: t('shell.shortcuts.togglePause'), scope: t('shell.shortcuts.scopeLyricsEdit') },
    { keys: [['Alt', '←'], ['Alt', '→']], action: t('shell.shortcuts.nudgeToken'), scope: t('shell.shortcuts.scopeLyricsEdit') },
    { keys: [['Backspace'], ['Delete']], action: t('shell.shortcuts.clearSelectedTime'), scope: t('shell.shortcuts.scopeLyricsEdit') },
    { keys: [[t('shell.shortcuts.keySpace')]], action: t('shell.shortcuts.playPause'), scope: legacyEnabled ? t('shell.shortcuts.scopePlayWithLegacy') : t('shell.shortcuts.scopePicture') },
    { keys: [['←'], ['→'], ['↑'], ['↓']], action: t('shell.shortcuts.selectTokenOrLine'), scope: legacyEnabled ? t('shell.shortcuts.scopeSelectWithLegacy') : t('shell.shortcuts.scopePicture') },
    { keys: [['Delete']], action: t('shell.shortcuts.deletePictureNode'), scope: t('shell.shortcuts.scopePicture') },
    ...(legacyEnabled ? [
      { keys: [['Delete']], action: t('shell.shortcuts.deleteObject'), scope: t('shell.shortcuts.scopeOrchestration') },
      { keys: [[t('shell.shortcuts.keyArrows')], ['Shift', t('shell.shortcuts.keyArrows')]], action: t('shell.shortcuts.moveContainer'), scope: t('shell.shortcuts.scopeOrchestration') },
    ] : []),
    { keys: [['Esc']], action: t('shell.shortcuts.escapeAction'), scope: t('shell.shortcuts.scopeGlobal') },
  ];
}

export type AppSettingsTab = 'appearance' | 'market' | 'agent' | 'shortcuts';

/**
 * 应用设置（界面改版 §2.5）：右侧面板，另有“关于”。改动立即生效，记在本机，不需要工程。
 * 外观：界面风格、主题模式、主题色（色板、自定义）、色彩强度，以及各颜色用在哪里。
 */
export function AppSettings(props: {
  open: boolean;
  session?: EditorSession | null;
  mcp?: McpGrantStore | null;
  initialTab?: AppSettingsTab | undefined;
  legacyEnabled: boolean;
  onLegacyChange: (enabled: boolean) => void;
  onClose: () => void;
  onAbout: () => void;
}) {
  const { t } = useI18n();
  const { open, initialTab } = props;
  const [tab, setTab] = useState<AppSettingsTab>(initialTab ?? 'appearance');
  useEffect(() => {
    if (open && initialTab) setTab(initialTab);
  }, [open, initialTab]);
  return (
    <Sheet
      open={open}
      onClose={props.onClose}
      title={t('shell.settings.title')}
      className="app-settings"
      toolbar={
        <div className="stabs">
          <Tabs
            label={t('shell.settings.categoryAria')}
            variant="pill"
            value={tab}
            onChange={setTab}
            options={[
              { value: 'appearance', label: t('shell.settings.tab.appearance'), icon: 'palette' },
              { value: 'market', label: t('shell.settings.tab.market'), icon: 'deployed_code' },
              { value: 'agent', label: t('shell.settings.tab.agent'), icon: 'link' },
              { value: 'shortcuts', label: t('shell.settings.tab.shortcuts'), icon: 'keyboard' },
            ]}
          />
          <Button variant="ghost" icon="info" onPress={props.onAbout}>
            {t('shell.settings.about')}
          </Button>
        </div>
      }
    >
      {tab === 'appearance' ? <>
        <AppearanceSettings />
        <section className="sset">
          <h4>{t('shell.settings.editWorkspace')}</h4>
          <Switch label={t('shell.settings.enableLegacy')} checked={props.legacyEnabled} onChange={props.onLegacyChange}
            description={t('shell.settings.enableLegacyDesc')} />
        </section>
      </> : tab === 'market' ? <MarketSettings /> : tab === 'agent' ? (
        props.session && props.mcp
          ? <AgentSettings key={props.session.projectSessionId} store={props.mcp} session={props.session} />
          : <section className="sset">
              <h4>{t('shell.settings.agent.title')}</h4>
              <p>{!props.session ? t('shell.settings.agent.openProjectFirst')
                : props.session.supports('mcp.grants') ? t('shell.settings.agent.waitingReconnect') : t('shell.settings.agent.unsupported')}</p>
            </section>
      ) : <Shortcuts legacyEnabled={props.legacyEnabled} />}
    </Sheet>
  );
}

function MarketSettings() {
  const { t } = useI18n();
  const store = marketSourcesStore();
  const sources = useObservable(store.state$);
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [error, setError] = useState<string>();
  const bridge = window.makoDesktopMarket;
  return (
    <>
      <section className="sset">
        <h4>{t('shell.settings.marketSources')}</h4>
        <ul className="market-source-settings">
          {sources.map((source) => (
            <li key={source.id}>
              <div className="market-source-info">
                <div>
                  <b>{source.name}</b>
                  {source.official && <Tag tone="accent">{t('shell.settings.official')}</Tag>}
                </div>
                <span className="faint">{source.catalogUrl}</span>
              </div>
              {!source.official && <IconButton icon="delete" size="sm" label={t('shell.settings.deleteMarketSource', { name: source.name })} onPress={() => store.remove(source.id)} />}
            </li>
          ))}
        </ul>
        <form className="market-source-form" onSubmit={(event) => {
          event.preventDefault();
          try {
            store.add(url, name);
            setName('');
            setUrl('');
            setError(undefined);
          } catch (error) {
            setError(errorText(error));
          }
        }}>
          <TextField label={t('shell.settings.nameOptional')} size="sm" value={name} onChange={setName} />
          <TextField label={t('shell.settings.marketUrl')} size="sm" value={url} placeholder="https://…" onChange={(value) => { setUrl(value); setError(undefined); }} />
          {error && <Note error>{error}</Note>}
          <Button type="submit" size="sm" variant="tonal" icon="add" isDisabled={!url.trim()}>{t('shell.settings.add')}</Button>
        </form>
      </section>
      {bridge && <MarketProtocolSettings bridge={bridge} />}
    </>
  );
}

type MarketBridge = NonNullable<Window['makoDesktopMarket']>;
type ProtocolStatus = Awaited<ReturnType<MarketBridge['getProtocolStatus']>>;

function MarketProtocolSettings({ bridge }: { bridge: MarketBridge }) {
  const { t } = useI18n();
  const [status, setStatus] = useState<ProtocolStatus>();
  const [operation, setOperation] = useState<'detect' | 'register' | null>(null);
  const [error, setError] = useState<string>();
  const updateStatus = useCallback(async (operation: 'detect' | 'register') => {
    setOperation(operation);
    setError(undefined);
    try {
      const next = await (operation === 'register' ? bridge.registerProtocol() : bridge.getProtocolStatus());
      setStatus(next);
      if (operation === 'register') toast(next.registered ? t('shell.settings.protocolRegisteredToast') : next.detail);
    } catch (error) {
      const message = operation === 'register'
        ? t('shell.settings.protocolRegisterFailed', { error: errorText(error) })
        : t('shell.settings.protocolDetectFailed', { error: errorText(error) });
      setError(message);
      if (operation === 'register') toast(message);
    } finally {
      setOperation(null);
    }
  }, [bridge, t]);

  useEffect(() => { void updateStatus('detect'); }, [updateStatus]);

  return (
    <section className="sset">
      <h4>{t('shell.settings.protocolTitle')}</h4>
      {status ? (
        <div className="market-protocol-status">
          <Tag tone={status.registered ? 'ok' : 'warn'}>{status.registered ? t('shell.settings.protocolRegistered') : t('shell.settings.protocolUnregistered')}</Tag>
          <Note>{status.detail}</Note>
          {status.targetPath && <Note>{t('shell.settings.protocolTargetPath')} <code>{status.targetPath}</code></Note>}
        </div>
      ) : operation === 'detect' && <ProgressBar label={t('shell.settings.protocolDetecting')} showLabel />}
      {error && <Note error>{error}</Note>}
      <div className="market-protocol-actions">
        <Button variant="tonal" size="sm" icon="link" isDisabled={!status?.canRegister || operation === 'detect'} isPending={operation === 'register'}
          onPress={() => void updateStatus('register')}>
          {status?.registered ? t('shell.settings.protocolReregister') : t('shell.settings.protocolRegister')}
        </Button>
        <Button variant="ghost" size="sm" icon="refresh" isDisabled={operation === 'register'} isPending={operation === 'detect'}
          onPress={() => void updateStatus('detect')}>
          {t('shell.settings.protocolRedetect')}
        </Button>
      </div>
    </section>
  );
}

function AppearanceSettings() {
  const { t, locale, setLocale } = useI18n();
  const theme = themeStore();
  const state = useObservable(theme.state$);
  const { skin, seed, seeds, dark, vivid } = state;
  const [previewSeed, setPreviewSeed] = useState<string>();
  const previews = useMemo(() => SKIN_IDS.map(id => ({
    id,
    name: SKINS[id].name,
    style: skinPreview(id, seeds[id], dark, vivid),
  })), [seeds, dark, vivid]);
  const { palette, logoSeed } = SKINS[skin];
  const preset = palette.presets.some(([hex]) => hex === seed);
  const dots = useMemo(() => schemeSwatches({ skin, seed, dark, vivid }), [skin, seed, dark, vivid]);

  const modes = [
    { value: 'auto', label: t('shell.settings.mode.auto'), icon: 'brightness_auto' },
    { value: 'light', label: t('shell.settings.mode.light'), icon: 'light_mode' },
    { value: 'dark', label: t('shell.settings.mode.dark'), icon: 'dark_mode' },
  ] as const;

  const strengths = [
    { value: 'soft', label: t('shell.settings.strength.soft') },
    { value: 'vivid', label: t('shell.settings.strength.vivid') },
  ] as const;

  return (
    <>
      <section className="sset">
        <h4>{t('shell.settings.language')}</h4>
        <Segmented label={t('shell.settings.language')} value={locale} options={LOCALE_OPTIONS} onChange={(next: Locale) => setLocale(next)} />
      </section>
      <section className="sset">
        <h4>{t('shell.settings.skin')}</h4>
        <RadioGroup
          className="skin-picker"
          aria-label={t('shell.settings.skin')}
          value={skin}
          onChange={(value) => { if (isSkinId(value)) theme.set({ skin: value }); }}
        >
          {previews.map(({ id, name, style }) => (
            <RadioField key={id} value={id} className="skin-option">
              <RadioButton className="skin-choice">
                <span aria-hidden className="skin-sample" data-preview={id} style={style}>
                  <span className="sample-pane" />
                  <span className="sample-body" />
                </span>
                {name}
                {id === skin && <Icon name="check" />}
              </RadioButton>
            </RadioField>
          ))}
        </RadioGroup>
      </section>
      <section className="sset">
        <h4>{t('shell.settings.themeMode')}</h4>
        <Segmented label={t('shell.settings.themeMode')} value={state.mode} options={modes} onChange={(mode: ThemeMode) => theme.set({ mode })} />
      </section>
      <section className="sset">
        <h4>{t('shell.settings.themeColor')}</h4>
        <p>{t('shell.settings.themeColorDesc', { name: palette.presets[0]?.[1] ?? '' })}</p>
        <ToggleButtonGroup
          aria-label={t('shell.settings.themeColor')}
          selectionMode="single"
          selectedKeys={preset ? [seed] : []}
          onSelectionChange={(keys) => {
            const [key] = [...keys];
            if (typeof key === 'string') theme.set({ seed: key });
          }}
          className="swatches"
        >
          {palette.presets.map(([hex, name]) => (
            <ToggleButton key={hex} id={hex} aria-label={hex === palette.defaultSeed ? t('shell.settings.defaultColorAria', { name }) : name} className={cls('sw', logoSeed && hex === palette.defaultSeed && 'logo')}>
              {logoSeed && hex === palette.defaultSeed && <img src={logoIcon} alt="" />}
              <span className="swatch-dot" style={dots.get(hex)} />
              {hex === seed && <Icon name="check" className="sw-tick" />}
            </ToggleButton>
          ))}
          <ColorPickerPopover
            label={t('shell.settings.customThemeColor')}
            value={seed}
            outputFormat="hex"
            className={cls('sw', 'custom', !preset && 'on')}
            identity={skin}
            onChange={value => { setPreviewSeed(value?.toUpperCase()); theme.preview(value); }}
            onCommit={value => { theme.set({ seed: value }); rememberColor(value); }}
          >
            <span className="swatch-dot" style={dots.get(seed)} />
            <Icon name="colorize" />
            {!preset && <Icon name="check" className="sw-tick" />}
          </ColorPickerPopover>
        </ToggleButtonGroup>
        <CommitField
          key={skin}
          label={t('shell.settings.current')}
          labelPlacement="side"
          size="sm"
          className="seedline"
          previewText={previewSeed}
          value={seed}
          validate={(text) => (normalizeSeed(text) ? undefined : t('shell.settings.hexFormatError'))}
          onCommit={(text) => theme.set({ seed: text })}
        />
      </section>
      <section className="sset">
        <h4>{t('shell.settings.colorStrength')}</h4>
        <Segmented label={t('shell.settings.colorStrength')} value={vivid ? 'vivid' : 'soft'} options={strengths} onChange={(value) => theme.set({ vivid: value === 'vivid' })} />
      </section>
      <section className="sset">
        <h4>{t('shell.settings.colorUsage')}</h4>
        <div className="roles">
          <Role role="primary" name={t('shell.settings.role.primary')} use={t('shell.settings.role.primaryUse')} />
          <Role role="secondary-container" name={t('shell.settings.role.secondary')} use={t('shell.settings.role.secondaryUse')} />
          <Role role="tertiary" name={t('shell.settings.role.tertiary')} use={t('shell.settings.role.tertiaryUse')} />
          <Role role="stage" name={t('shell.settings.role.stage')} use={t('shell.settings.role.stageUse')} />
        </div>
        <p>{t('shell.settings.colorUsageNote')}</p>
      </section>
    </>
  );
}

function Role(props: { role: ColorRole; name: string; use: string }) {
  return (
    <div>
      <i data-role={props.role} />
      <b>{props.name}</b>
      <span>{props.use}</span>
    </div>
  );
}

function Shortcuts({ legacyEnabled }: { legacyEnabled: boolean }) {
  const { t } = useI18n();
  const shortcuts = currentShortcuts(legacyEnabled, t);
  return (
    <section className="sset">
      <p>{t('shell.settings.shortcutsNote')}</p>
      <table className="shortcuts">
        <tbody>
          {shortcuts.map((s) => (
            <tr key={s.scope + s.action}>
              <th scope="row">
                {s.keys.map((combo, i) => (
                  <span key={i} className="combo">
                    {i > 0 && <span className="or">/</span>}
                    {combo.map((k) => (
                      <kbd key={k}>{k}</kbd>
                    ))}
                  </span>
                ))}
              </th>
              <td>
                {s.action}
                <span className="faint">{s.scope}</span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
