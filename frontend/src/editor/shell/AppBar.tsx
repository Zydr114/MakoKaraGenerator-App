import { useState } from 'react';
import { Button as AriaButton, type Key } from 'react-aria-components';
import type { ConnectionState } from '../../client';
import { LYRICS_EXPORT_FEATURE, LyricsExportDialog } from '../export/LyricsExportDialog';
import { useI18n, type MessageKey } from '../i18n';
import type { RenderDeviceStore } from '../preview/render-device';
import type { EditorSession } from '../session/editor-session';
import { logoIcon } from '../theme/logo/logo';
import { Button, IconButton } from '../ui/Button';
import { cls } from '../ui/cls';
import { useObservableShallow } from '../ui/hooks';
import { Icon, type IconName } from '../ui/Icon';
import { Tag } from '../ui/indicators';
import { Menu, MenuItem, MenuSeparator, MenuTrigger } from '../ui/Menu';
import { Tooltip } from '../ui/Tooltip';
import { StatusChip } from './StatusChip';

export type Page = 'home' | EditPage | 'library' | 'market' | 'export';
export type EditPage = 'lyrics' | 'picture' | 'orchestration' | 'appearance';

const EDIT_PAGES: readonly { value: EditPage; labelKey: MessageKey; icon: IconName }[] = [
  { value: 'lyrics', labelKey: 'shell.bar.page.lyrics', icon: 'lyrics' },
  { value: 'picture', labelKey: 'shell.bar.page.picture', icon: 'image' },
  { value: 'orchestration', labelKey: 'shell.bar.page.orchestration', icon: 'dashboard' },
  { value: 'appearance', labelKey: 'shell.bar.page.appearance', icon: 'palette' },
];

export interface AppBarProps {
  page: Page;
  pictureEnabled: boolean;
  session: EditorSession | null;
  connection: ConnectionState;
  renderDevice: RenderDeviceStore;
  /** 切换页面；离开样式库时可能要先确认，所以不保证切过去。 */
  onPage: (page: Page) => void;
  /** 导出页的“返回编辑”。 */
  onBack: () => void;
  /** 保存工程；saveAs 时总是打开“保存到…”。返回是否保存成功。 */
  onSave: (saveAs?: boolean) => Promise<boolean>;
  onClose: () => Promise<void>;
  onProjectSettings: () => void;
  onAppSettings: () => void;
  onAbout: () => void;
}

/**
 * 顶栏（界面改版 §2.5）：取代原来的顶栏加导航栏。
 * 有工程时：标志（回首页）、工程名菜单、工程设置、保存状态、页面（歌词、画面、编排、外观）、样式库；右侧状态胶囊、撤销重做、
 * 应用设置、保存、导出视频。没有工程时：标志加应用名、样式库、状态胶囊、应用设置、关于。导出页：返回编辑加标题。
 */
export function AppBar(props: AppBarProps) {
  const { t } = useI18n();
  const { session } = props;
  if (!session) {
    return (
      <header className="app-bar">
        <Brand onHome={() => props.onPage('home')} />
        <b className="app-name">MakoKara Generator</b>
        <span className="spacer" />
        <LibraryButton page={props.page} onPage={props.onPage} />
        <MarketButton page={props.page} onPage={props.onPage} />
        <span className="vsep" />
        <StatusChip store={props.renderDevice} connection={props.connection} />
        <IconButton icon="settings" label={t('shell.bar.appSettings')} onPress={props.onAppSettings} />
        <IconButton icon="info" label={t('shell.bar.about')} onPress={props.onAbout} />
      </header>
    );
  }
  return props.page === 'export' ? <ExportBar {...props} session={session} /> : <ProjectBar {...props} session={session} />;
}

function Brand(props: { onHome: () => void }) {
  const { t } = useI18n();
  const home = t('shell.bar.home');
  return (
    <Tooltip label={home}>
      <AriaButton className="brand" aria-label={home} onPress={props.onHome}>
        <img src={logoIcon} alt="" />
      </AriaButton>
    </Tooltip>
  );
}

function LibraryButton(props: { page: Page; onPage: (page: Page) => void }) {
  const { t } = useI18n();
  const on = props.page === 'library';
  const label = t('shell.bar.library');
  return (
    <Tooltip label={label}>
      <Button variant="ghost" icon="style" className={cls('resource-btn', on && 'on')} aria-label={label} aria-current={on ? 'page' : false} onPress={() => props.onPage('library')}>
        <span className="page-label">{label}</span>
      </Button>
    </Tooltip>
  );
}

function MarketButton(props: { page: Page; onPage: (page: Page) => void }) {
  const { t } = useI18n();
  const on = props.page === 'market';
  const label = t('shell.bar.market');
  return (
    <Tooltip label={label}>
      <Button variant="ghost" icon="storefront" className={cls('resource-btn', on && 'on')} aria-label={label} aria-current={on ? 'page' : false} onPress={() => props.onPage('market')}>
        <span className="page-label">{label}</span>
      </Button>
    </Tooltip>
  );
}

/** 保存、关闭进行中时停用会改工程的按钮。 */
function useBusy() {
  const [busy, setBusy] = useState(false);
  const run = async (task: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await task();
    } finally {
      setBusy(false);
    }
  };
  return [busy, run] as const;
}

function ProjectBar(props: AppBarProps & { session: EditorSession }) {
  const { t } = useI18n();
  const { session } = props;
  const summary = useObservableShallow(session.state$, (s) => ({
    name: s.summary.name,
    isReadOnly: s.summary.isReadOnly,
    isDirty: s.summary.isDirty,
    canUndo: s.summary.canUndo,
    canRedo: s.summary.canRedo,
  }));
  const [busy, run] = useBusy();
  const [lyricsExportOpen, setLyricsExportOpen] = useState(false);

  const onMenu = (id: Key) => {
    if (id === 'saveAs') void run(() => props.onSave(true));
    else if (id === 'exportLyrics') setLyricsExportOpen(true);
    else if (id === 'close') void run(props.onClose);
    else if (id === 'console') window.open('/console.html', '_blank', 'noopener');
  };

  return (
    <header className="app-bar">
      <Brand onHome={() => props.onPage('home')} />
      <MenuTrigger>
        <AriaButton className="pname" aria-label={t('shell.bar.projectMenuAria', { name: summary.name })}>
          <span className="project-name">{summary.name}</span>
          <Icon name="keyboard_arrow_down" />
        </AriaButton>
        <Menu label={t('shell.bar.projectMenu')} onAction={onMenu}>
          <MenuItem id="saveAs" icon="save" disabled={busy || summary.isReadOnly}>
            {t('shell.bar.saveAs')}
          </MenuItem>
          <MenuItem id="exportLyrics" icon="description" disabled={busy || !session.supports(LYRICS_EXPORT_FEATURE)}>
            {t('shell.bar.exportLyrics')}
          </MenuItem>
          <MenuItem id="close" icon="close" disabled={busy}>
            {t('shell.bar.closeProject')}
          </MenuItem>
          <MenuSeparator />
          <MenuItem id="console" icon="open_in_new">
            {t('shell.bar.protocolConsole')}
          </MenuItem>
        </Menu>
      </MenuTrigger>
      <IconButton icon="tune" label={t('shell.bar.projectSettings')} aria-haspopup="dialog" onPress={props.onProjectSettings} />
      <SaveState readOnly={summary.isReadOnly} dirty={summary.isDirty} />
      <nav className="pages" aria-label={t('shell.bar.pagesAria')}>
        {EDIT_PAGES.map((p) => {
          if (p.value === 'picture' && !props.pictureEnabled) return null;
          const on = props.page === p.value;
          const experimental = p.value === 'picture';
          const pageLabel = t(p.labelKey);
          const label = experimental ? t('shell.bar.experimentalSuffix', { label: pageLabel }) : pageLabel;
          return (
            <AriaButton key={p.value} className={cls('page-tab', on && 'on')} data-page={p.value}
              aria-label={label}
              aria-current={on ? 'page' : false} onPress={() => {
                if (on && p.value === 'lyrics') document.getElementById('lyrics-stage')?.focus({ preventScroll: true });
                props.onPage(p.value);
              }}>
              <Icon name={p.icon} filled={on} />
              <span className="page-label">{pageLabel}</span>
              {experimental && <Tag tone="warn" title={label}>{t('shell.bar.experimentalTag')}</Tag>}
            </AriaButton>
          );
        })}
      </nav>
      <span className="vsep" />
      <LibraryButton page={props.page} onPage={props.onPage} />
      <MarketButton page={props.page} onPage={props.onPage} />
      <span className="spacer" />
      <StatusChip store={props.renderDevice} connection={props.connection} />
      <IconButton icon="undo" label={t('shell.bar.undo')} isDisabled={!summary.canUndo || busy} onPress={() => void session.undo()} />
      <IconButton icon="redo" label={t('shell.bar.redo')} isDisabled={!summary.canRedo || busy} onPress={() => void session.redo()} />
      <IconButton icon="settings" label={t('shell.bar.appSettings')} onPress={props.onAppSettings} />
      <span className="vsep" />
      <Button aria-label={t('shell.bar.saveProjectAria')} isDisabled={busy || summary.isReadOnly} onPress={() => void run(() => props.onSave())}>
        {t('shell.bar.save')}
      </Button>
      <Tooltip label={t('shell.bar.exportTooltip')}>
        <Button variant="filled" icon="movie" onPress={() => props.onPage('export')}>
          {t('shell.bar.exportVideo')}
        </Button>
      </Tooltip>
      <LyricsExportDialog session={session} open={lyricsExportOpen} onClose={() => setLyricsExportOpen(false)} />
    </header>
  );
}

/** 导出页的顶栏：返回编辑、标题与工程名，右侧状态胶囊和保存。 */
function ExportBar(props: AppBarProps & { session: EditorSession }) {
  const { t } = useI18n();
  const { session } = props;
  const summary = useObservableShallow(session.state$, (s) => ({
    name: s.summary.name,
    isReadOnly: s.summary.isReadOnly,
    isDirty: s.summary.isDirty,
  }));
  const [busy, run] = useBusy();
  return (
    <header className="app-bar">
      <Button variant="ghost" icon="arrow_back" onPress={props.onBack}>
        {t('shell.bar.backToEdit')}
      </Button>
      <span className="vsep" />
      <h1 className="bar-title">{t('shell.bar.exportVideo')}</h1>
      <span className="project-name muted">{summary.name}</span>
      <SaveState readOnly={summary.isReadOnly} dirty={summary.isDirty} />
      <span className="spacer" />
      <StatusChip store={props.renderDevice} connection={props.connection} />
      <Button aria-label={t('shell.bar.saveProjectAria')} isDisabled={busy || summary.isReadOnly} onPress={() => void run(() => props.onSave())}>
        {t('shell.bar.save')}
      </Button>
    </header>
  );
}

function SaveState(props: { readOnly: boolean; dirty: boolean }) {
  const { t } = useI18n();
  const state = props.readOnly ? 'readOnly' : props.dirty ? 'dirty' : 'saved';
  return (
    <span className="project-state" data-state={state}>
      {props.readOnly ? t('shell.bar.state.readOnly') : props.dirty ? t('shell.bar.state.dirty') : t('shell.bar.state.saved')}
    </span>
  );
}
