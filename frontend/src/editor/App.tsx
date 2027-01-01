import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ObservableValue } from '../client';
import type { EditCopyRequest, ReturnTrial } from './appearance/AppearancePanels';
import { AppearanceStore } from './appearance/appearance-store';
import { AudioController } from './audio/audio-controller';
import { hasAttachedAgent, McpGrantStore, NO_MCP } from './collaboration/mcp-grants';
import { client, renderDevice, useConnection } from './connection';
import { ExportStore } from './export/export-store';
import { EstimateReviewButton } from './export/EstimateReviewButton';
import { Home } from './home/Home';
import type { LyricsDraftGuard } from './lyrics/FullTextQuickEdit';
import type { LibrarySection, LibrarySectionRequest } from './library/LibraryPage';
import { AuthorDraftStore } from './library/author-draft-store';
import { COMPONENT_LIBRARY_FEATURE, ComponentLibraryStore, selectedComponent } from './library/component-library-store';
import { confirmDiscardTemplate } from './library/confirm-discard-template';
import { TemplateLibraryStore } from './library/template-library-store';
import { TemplateThumbnails } from './library/template-thumbnails';
import { MarketStore } from './market/market-store';
import type { MarketDeepLinkInstallRequest } from './market/market-types';
import { PictureSelection } from './picture/picture-selection';
import { OrchestrationStore } from './orchestration/orchestration-store';
import { EditorSession, errorText, type EditorState } from './session/editor-session';
import { AppBar, type EditPage, type Page } from './shell/AppBar';
import type { AppSettingsTab } from './shell/AppSettings';
import { isLegacyPage, useLegacyInterface } from './shell/useLegacyInterface';
import { LazyDialogBoundary, LazyPageBoundary, retryableLazy } from './shell/LazyBoundary';
import { sameTimingSpot, type CheckFix, type SettingsGroup, type TimingSpot } from './model/export-readiness';
import { closeProject, currentClientId, saveProjectByHandle } from './session/project-files';
import { flushDesktopPreviewOperations, suspendProjectPreviewForClose } from './preview/gpu-preview-controller';
import { ProjectColorSources } from './session/ProjectColorSources';
import { SharedPreviewProvider } from './preview/PreviewPanel';
import { askCloseUnsaved, DialogHost } from './ui/dialogs';
import { toast, ToastHost } from './ui/feedback';
import { followBandOnTab } from './timeline/track-navigation';
import { useObservableSelector } from './ui/hooks';

const LazyWorkspace = retryableLazy(() => import('./workspace/Workspace').then((m) => ({ default: m.Workspace })));
const LazyOrchestrationPage = retryableLazy(() => import('./orchestration/OrchestrationPage').then((m) => ({ default: m.OrchestrationPage })));
const LazyPicturePage = retryableLazy(() => import('./picture/PicturePage').then((m) => ({ default: m.PicturePage })));
const LazyAppearancePage = retryableLazy(() => import('./appearance/AppearancePage').then((m) => ({ default: m.AppearancePage })));
const LazyExportPage = retryableLazy(() => import('./export/ExportPage').then((m) => ({ default: m.ExportPage })));
const LazyCollaborationPage = retryableLazy(() => import('./collaboration/CollaborationPage').then((m) => ({ default: m.CollaborationPage })));
const LazyLibraryPage = retryableLazy(() => import('./library/LibraryPage').then((m) => ({ default: m.LibraryPage })));
const LazyMarketPage = retryableLazy(() => import('./market/MarketPage').then((m) => ({ default: m.MarketPage })));

const LazyProjectSettingsDialog = retryableLazy(() => import('./settings/ProjectSettingsDialog').then((m) => ({ default: m.ProjectSettingsDialog })));
const LazyAppSettings = retryableLazy(() => import('./shell/AppSettings').then((m) => ({ default: m.AppSettings })));
const LazyAboutDialog = retryableLazy(() => import('./shell/AboutDialog').then((m) => ({ default: m.AboutDialog })));
const LazyDeepLinkInstallDialog = retryableLazy(() => import('./market/DeepLinkInstallDialog').then((m) => ({ default: m.DeepLinkInstallDialog })));

/**
 * 应用外壳（界面改版 §2.5）：顶栏与当前页面。
 * 播放器属于工程而不是某个页面（共享底部区，§3.2）：切换页面时播放头和播放状态保持。
 * 样式库是应用级资源（W3 设计 §2.1）：没有工程也能进，关闭工程或连接重置时留在原页。
 */
export function App() {
  const snapshot = useConnection();
  const [session, setSession] = useState<EditorSession | null>(null);
  const legacy = useLegacyInterface();
  const [requestedPage, setPage] = useState<Page>('home');
  const [editPage, setEditPage] = useState<EditPage>('lyrics');
  const connectionReady = snapshot.state === 'ready';
  const mcp = useMemo(() => connectionReady && session?.supports('mcp.grants')
    ? new McpGrantStore(client, session.projectSessionId) : null, [connectionReady, session]);
  useEffect(() => mcp?.watch(), [mcp]);
  const attached = useObservableSelector(mcp?.state$ ?? NO_MCP, hasAttachedAgent);
  // 仍在屏幕上的提示、延迟执行的草稿确认等，可能持有关闭旧版前的跳转回调。
  const target = requestedPage === 'collaboration' && !attached ? editPage : requestedPage;
  const page = !legacy.enabled && isLegacyPage(target) ? 'picture' : target;
  useEffect(() => {
    if (requestedPage === 'collaboration' && !attached) setPage(page);
  }, [attached, requestedPage, page]);
  const lyricsGuard = useRef<LyricsDraftGuard | null>(null);
  const leaveLyrics = (run: () => void) => {
    if (lyricsGuard.current) lyricsGuard.current.requestSwitch(run);
    else run();
  };
  const saveCurrent = async (saveAs = false) => {
    if (!session) return false;
    const saveDraft = lyricsGuard.current?.saveDraft;
    if (saveDraft && !(await saveDraft())) return false;
    return !session.isDisposed && save(session, saveAs);
  };
  const [homeMessage, setHomeMessage] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsFocus, setSettingsFocus] = useState<SettingsGroup>();
  const settingsTrigger = useRef<HTMLElement | null>(null);
  const [appSettingsOpen, setAppSettingsOpen] = useState(false);
  const [appSettingsTab, setAppSettingsTab] = useState<AppSettingsTab>();
  const [aboutOpen, setAboutOpen] = useState(false);
  const audio = useProjectAudio(session);
  const orchestration = useProjectStore(session, createOrchestration);
  const exporter = useProjectStore(session, createExport);
  const [repair, setRepair] = useState<{ store: ExportStore; initial?: TimingSpot; fromLyrics?: boolean }>();
  const startLyricsRepair = useCallback((initial: TimingSpot) => {
    if (exporter) setRepair({ store: exporter, initial, fromLyrics: true });
  }, [exporter]);
  useEffect(() => {
    if (page !== 'lyrics' || repair?.store !== exporter) setRepair(undefined);
  }, [page, exporter, repair]);
  const [library] = useState(() => new TemplateLibraryStore(client));
  const appearance = useProjectStore(session, createAppearance);
  const pictureSelection = useMemo(() => session && appearance && orchestration
    ? new PictureSelection(session, appearance, orchestration) : null, [session, appearance, orchestration]);
  const StylePage = page === 'picture' ? LazyPicturePage : LazyAppearancePage;
  const [components] = useState(() => new ComponentLibraryStore(client));
  const [drafts] = useState(() => new AuthorDraftStore(client, components, renderDevice));
  const [market] = useState(() => new MarketStore());
  const marketInstalling = useObservableSelector(market.state$, (state) => state.installingSlugs.size > 0);
  const [deepLinks, setDeepLinks] = useState<{ seq: number; request: MarketDeepLinkInstallRequest }[]>([]);
  const pendingDeepLink = deepLinks[0];
  const deepLinkSeq = useRef(0);
  const startupDeepLink = useRef<Promise<MarketDeepLinkInstallRequest | null>>(undefined);
  const [componentsSupported, setComponentsSupported] = useState<boolean>();
  const componentsAvailable = connectionReady ? componentsSupported : undefined;
  const needsComponents = page === 'library' || page === 'market' || !!pendingDeepLink;
  /** 进入独立效果市场前的页面与工程会话 ID，返回时检查原会话是否仍然有效。 */
  const [marketReturn, setMarketReturn] = useState<{ page: Page; projectSessionId: string | null } | null>(null);
  const [requestedSection, setRequestedSection] = useState<LibrarySectionRequest>();
  const librarySectionSeq = useRef(0);
  /** 从画面或旧版外观页进样式库编辑副本时的返回栏（只是界面状态，W7 设计 §2.7）；离开样式库或换工程时清掉。 */
  const [libraryReturn, setLibraryReturn] = useState<(EditCopyRequest & { projectSessionId: string; page: 'picture' | 'appearance' }) | null>(null);
  const [returnTrial, setReturnTrial] = useState<ReturnTrial | null>(null);
  const endReturnTrial = useCallback(() => setReturnTrial(null), []);
  const [thumbnails] = useState(() => new TemplateThumbnails(client, renderDevice));

  useEffect(() => () => market.dispose(), [market]);

  useEffect(() => {
    const bridge = window.makoDesktopMarket;
    if (!bridge) return;
    let active = true;
    const enqueue = (request: MarketDeepLinkInstallRequest) => {
      const item = { seq: ++deepLinkSeq.current, request };
      setDeepLinks((current) => [...current, item]);
    };
    const unsubscribe = bridge.onDeepLink(enqueue);
    // 冷启动链接只能消费一次，StrictMode 重挂载时继续等同一个 IPC 回执。
    startupDeepLink.current ??= bridge.consumePendingDeepLink();
    startupDeepLink.current.then(
      (request) => { if (active && request) enqueue(request); },
      (error: unknown) => { if (active) toast(`读取市场安装链接失败：${errorText(error)}`); },
    );
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (!connectionReady) {
      setComponentsSupported(undefined);
      return;
    }
    if (!needsComponents || componentsSupported !== undefined) return;
    let active = true;
    client.capabilities().then(
      ({ features }) => { if (active) setComponentsSupported(features.includes(COMPONENT_LIBRARY_FEATURE)); },
      () => { if (active) setComponentsSupported(false); },
    );
    return () => { active = false; };
  }, [connectionReady, needsComponents, componentsSupported]);

  useEffect(() => {
    if (pendingDeepLink && componentsAvailable && components.state.status === 'idle') void components.load();
  }, [components, componentsAvailable, pendingDeepLink]);

  useEffect(() => {
    if (page !== 'market' || !componentsAvailable) return;
    if (components.state.status === 'idle') void components.load();
    const refresh = () => { void components.load(); };
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, [page, components, componentsAvailable]);

  // 连接身份作废（Server 重启等）：所有工程 ID 失效，回到首页。
  useEffect(
    () =>
      client.on('reset', ({ reason }) => {
        setSession((current) => {
          current?.dispose();
          return null;
        });
        setPage((p) => (p === 'library' || p === 'market' ? p : 'home'));
        setMarketReturn((r) => (r?.projectSessionId ? { page: 'home', projectSessionId: null } : r));
        setLibraryReturn(null);
        setReturnTrial(null);
        setHomeMessage(`连接已重置（${reason}），请重新打开工程。`);
        components.reset();
        drafts.reset(reason);
      }),
    [components, drafts],
  );

  // 作者草稿（W8 设计 §2.4）：连接就绪后读一次本标签页的草稿（刷新后续接）；有草稿没保存到组件库时，关闭或刷新标签页前提示。
  useEffect(() => {
    const loadDrafts = () => {
      if (client.state$.get().state === 'ready' && drafts.state.status === 'idle') void drafts.load();
    };
    loadDrafts();
    const unsubscribe = client.state$.subscribe(loadDrafts);
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (drafts.hasUnsaved) event.preventDefault();
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      unsubscribe();
      window.removeEventListener('beforeunload', onBeforeUnload);
    };
  }, [drafts]);

  // 桌面版关窗会连后端一起停掉（浏览器关标签页不会），所以工程有未保存的修改时也要拦下：桌面主进程关窗前派发 beforeunload 来问。
  useEffect(() => {
    if (!session || !window.makoDesktopPreview) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      const { summary } = session.state;
      if (summary.isDirty && !summary.isReadOnly) event.preventDefault();
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [session]);

  const enter = useCallback((next: EditorSession, start: 'lyrics' | 'picture' = 'lyrics') => {
    setHomeMessage(null);
    setSession((current) => {
      if (current && current !== next) current.dispose();
      return next;
    });
    setPage(start);
    setEditPage(start);
    setLibraryReturn(null);
    setReturnTrial(null);
  }, []);

  const leave = useCallback(() => {
    setSession((current) => {
      current?.dispose();
      return null;
    });
    setPage((p) => (p === 'library' || p === 'market' ? p : 'home'));
    setMarketReturn((r) => (r?.projectSessionId ? { page: 'home', projectSessionId: null } : r));
    setSettingsOpen(false);
    setLibraryReturn(null);
    setReturnTrial(null);
  }, []);

  /** 切换页面；离开有未保存草稿的样式库先确认。返回是否切换了。 */
  const goto = async (next: Page): Promise<boolean> => {
    if (next === page) return true;
    if (page === 'library' && !(await confirmDiscardTemplate(library))) return false;
    if (page === 'library') {
      library.discardDraft();
      setLibraryReturn(null);
    }
    if ((next === 'export' || next === 'collaboration') &&
      (page === 'lyrics' || page === 'picture' || page === 'orchestration' || page === 'appearance')) setEditPage(page);
    if (next === 'market' && page !== 'market') {
      setMarketReturn({ page, projectSessionId: session?.projectSessionId ?? null });
    }
    setPage(next);
    return true;
  };

  const leaveMarket = () => {
    const target = marketReturn;
    if (!target) {
      void goto('home');
      return;
    }
    const isProjectPage = target.page === 'lyrics' || target.page === 'picture' || target.page === 'orchestration' ||
      target.page === 'appearance' || target.page === 'export' || target.page === 'collaboration';
    if (isProjectPage && (!session || session.projectSessionId !== target.projectSessionId)) {
      void goto('home');
      return;
    }
    void goto(target.page);
  };

  /** 返回栏已保存指定的副本。路由再检查工程、选中模板和读回的副本，不能改用其他草稿。 */
  const returnToAppearance = async () => {
    const pending = libraryReturn;
    const { selection, detail } = library.state;
    if (!pending || pending.projectSessionId !== session?.projectSessionId || library.isDirty ||
        selection?.libraryId !== 'personal' || selection.templateId !== pending.templateId ||
        detail?.summary.templateId !== pending.templateId) return;
    setReturnTrial({
      targets: pending.targets, projectSessionId: pending.projectSessionId, templateId: pending.templateId,
      templateRevision: detail.summary.templateRevision,
    });
    if (!(await goto(pending.page))) setReturnTrial(null);
  };

  const openSettings = (focus?: SettingsGroup) => {
    settingsTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setSettingsFocus(focus);
    setSettingsOpen(true);
  };

  // 首次打开会从加载占位弹窗切到设置弹窗，关闭时 React Aria 可能已找不到原入口。
  useEffect(() => {
    if (settingsOpen) return;
    if (document.activeElement === document.body) settingsTrigger.current?.focus({ preventScroll: true });
    settingsTrigger.current = null;
  }, [settingsOpen]);

  const openAppSettings = (tab?: AppSettingsTab) => {
    setAppSettingsTab(tab);
    setAppSettingsOpen(true);
  };

  const showLibrarySection = (section: LibrarySection) => {
    setRequestedSection({ section, seq: ++librarySectionSeq.current });
    setPage('library');
  };

  const sectionRequestHandled = useCallback((seq: number) => {
    setRequestedSection((current) => current?.seq === seq ? undefined : current);
  }, []);

  /** 关闭工程：有未保存的修改先问（保存后关闭、不保存、取消）。 */
  const close = async () => {
    if (!session) return;
    const revision = session.state.summary.projectRevision;
    let policy: 'requireClean' | 'discard' = 'requireClean';
    if (session.state.summary.isDirty) {
      const choice = await askCloseUnsaved();
      if (choice === 'cancel') return;
      if (session.isDisposed || session.latestRevision !== revision) {
        session.notify({ level: 'error', message: '等待确认期间工程已变化，请检查后重新关闭。' });
        return;
      }
      if (choice === 'save' && !(await save(session))) return;
      if (choice === 'discard') policy = 'discard';
    }
    let resumePreview: (() => void) | undefined;
    try {
      resumePreview = await suspendProjectPreviewForClose(session.projectSessionId);
      if (session.isDisposed || session.latestRevision !== revision) throw new Error('工程已变化，请检查后重新关闭。');
      await closeProject(client, session.projectSessionId, policy);
      leave();
      await flushDesktopPreviewOperations();
    } catch (error) {
      resumePreview?.();
      session.notify({ level: 'error', message: `关闭失败：${errorText(error)}` });
    }
  };

  /** 导出页的修复入口：工程设置弹窗的某一组，或歌词页的某一句（离开导出页，任务不停）。 */
  const fix = (target: CheckFix) => {
    if (!session) return;
    if (target.kind === 'settings') {
      openSettings(target.group);
      return;
    }
    if (!exporter) return;
    const review = exporter.timingReview();
    if (target.kind === 'estimates') {
      const recent = session.state.estimates;
      const next = exporter.estimateCursor?.target;
      if (!next || recent?.revision !== target.revision || review.status !== 'ready' ||
          review.revision !== target.revision || review.spots.length ||
          !session.linesOf(next.branchId).find(line => line.id === next.lineId)?.tokens.some(t => t.id === next.tokenId)) {
        toast('歌词已变化，请按最新检查结果核对。');
        return;
      }
      audio?.pause();
      session.selectBranch(next.branchId);
      session.select({ lineId: next.lineId, tokenId: next.tokenId });
      setRepair({ store: exporter, fromLyrics: page === 'lyrics' });
      setPage('lyrics');
      return;
    }
    const spot = review.spots.find(s => sameTimingSpot(s, target));
    if (!spot) {
      toast('歌词问题已变化，请按最新检查结果选择。');
      return;
    }
    audio?.pause();
    session.selectBranch(spot.branchId);
    session.select({ lineId: spot.lineId, ...(spot.tokenId ? { tokenId: spot.tokenId } : {}) });
    setRepair({ store: exporter, initial: spot });
    setPage('lyrics');
  };

  return (
    <div className="app">
      <AppBar
        page={page}
        collaborationConnected={attached}
        legacyEnabled={legacy.enabled}
        session={session}
        connection={snapshot.state}
        renderDevice={renderDevice}
        onPage={next => {
          if (page === next) return;
          leaveLyrics(() => {
            if (audio && orchestration && appearance && pictureSelection) {
              followBandOnTab(audio, next, orchestration, appearance, pictureSelection);
            }
            void goto(next);
          });
        }}
        onBack={() => void goto(editPage)}
        onSave={saveCurrent}
        onClose={async () => { if (lyricsGuard.current) lyricsGuard.current.requestSwitch(() => void close()); else await close(); }}
        onProjectSettings={() => openSettings()}
        onAppSettings={() => openAppSettings()}
        onAbout={() => setAboutOpen(true)}
      />
      <ProjectColorSources client={client} session={session} audio={audio}>
      <main className="app-main">
        <SharedPreviewProvider key={session?.projectSessionId ?? 'no-project'} active={page === 'picture' || page === 'appearance' || page === 'orchestration'}>
        {page === 'lyrics' && session ? (
          <LazyPageBoundary resetKey="lyrics" label="歌词工作区" onRetry={LazyWorkspace.reload}>
            <LazyWorkspace.Component
              lyricsGuard={lyricsGuard}
              session={session}
              audio={audio}
              appearance={appearance}
              onStartRepair={exporter ? startLyricsRepair : undefined}
              estimateReview={exporter && <EstimateReviewButton store={exporter} session={session} audio={audio} onFix={fix} />}
              repair={repair && repair.store === exporter ? {
                ...repair, dismiss: () => setRepair(undefined), back: () => void goto('export'),
              } : undefined}
              orchestration={orchestration}
              onOpenLegacy={legacy.enabled ? (next, leadIn) => leaveLyrics(() => {
                if (leadIn) orchestration?.requestLineLeadIn(leadIn);
                void goto(next);
              }) : undefined}
              onOpenPicture={entry => leaveLyrics(() => {
                pictureSelection?.request(entry);
                void goto('picture');
              })}
              onUndo={() => void session.undo()}
              onRedo={() => void session.redo()}
              onSave={() => void saveCurrent()}
            />
          </LazyPageBoundary>
        ) : page === 'orchestration' && session && orchestration && appearance ? (
          <LazyPageBoundary resetKey="orchestration" label="编排页" onRetry={LazyOrchestrationPage.reload}>
            <LazyOrchestrationPage.Component
              session={session}
              store={orchestration}
              onOpenBlockAppearance={nodeId => {
                // 编排页中新建的字幕可能晚于上次打开外观页时的结构。
                appearance.setOrchestration(orchestration.state.model);
                appearance.setTargets([{ kind: 'node', nodeId, includeDescendants: false }]);
                void goto('appearance');
              }}
              audio={audio}
              onUndo={() => void session.undo()}
              onRedo={() => void session.redo()}
              onSave={() => void save(session)}
            />
          </LazyPageBoundary>
        ) : (page === 'picture' || page === 'appearance') && session && appearance && orchestration && pictureSelection ? (
          <LazyPageBoundary resetKey={page} label={page === 'picture' ? '画面页' : '外观页'} onRetry={StylePage.reload}>
            <StylePage.Component
              selection={pictureSelection}
              onOpenOrchestration={() => void goto('orchestration')}
              session={session}
              store={appearance}
              orchestration={orchestration}
              library={library}
              thumbnails={thumbnails}
              audio={audio}
              onUndo={() => void session.undo()}
              onRedo={() => void session.redo()}
              onSave={() => void save(session)}
              onEditCopy={(request) => {
                setLibraryReturn({ ...request, page, projectSessionId: session.projectSessionId });
                showLibrarySection('templates');
              }}
              returnTrial={returnTrial}
              onReturnTrialDone={endReturnTrial}
            />
          </LazyPageBoundary>
        ) : page === 'collaboration' && session && mcp ? (
          <LazyPageBoundary resetKey={session.projectSessionId} label="Agent 协作" onRetry={LazyCollaborationPage.reload}>
            <LazyCollaborationPage.Component session={session} store={mcp}
              onSettings={() => openAppSettings('agent')} onBack={() => void goto(editPage)} />
          </LazyPageBoundary>
        ) : page === 'export' && session && exporter ? (
          <LazyPageBoundary resetKey="export" label="导出页" onRetry={LazyExportPage.reload}>
            <LazyExportPage.Component session={session} store={exporter} onFix={fix} />
          </LazyPageBoundary>
        ) : page === 'library' ? (
          <LazyPageBoundary resetKey="library" label="样式库" onRetry={LazyLibraryPage.reload}>
            <LazyLibraryPage.Component
              store={library}
              components={components}
              componentsAvailable={componentsAvailable === true}
              drafts={drafts}
              thumbnails={thumbnails}
              requestedSection={requestedSection}
              onSectionRequestHandled={sectionRequestHandled}
              onOpenMarket={() => void goto('market')}
              returnBar={
                libraryReturn && session?.projectSessionId === libraryReturn.projectSessionId
                  ? { templateId: libraryReturn.templateId, text: `来自 ${libraryReturn.page === 'picture' ? '画面' : '外观'} · ${libraryReturn.targetText}`, onReturn: returnToAppearance, onDismiss: () => setLibraryReturn(null) }
                  : undefined
              }
            />
          </LazyPageBoundary>
        ) : page === 'market' ? (
          <LazyPageBoundary resetKey="market" label="效果市场" onRetry={LazyMarketPage.reload}>
            <LazyMarketPage.Component
              market={market}
              components={components}
              componentsAvailable={componentsAvailable}
              onManageSources={() => openAppSettings('market')}
              onViewInstalled={(id) => {
                void components.select(id);
                showLibrarySection('components');
              }}
              {...(marketReturn ? { onBack: leaveMarket } : {})}
            />
          </LazyPageBoundary>
        ) : (
          <Home ready={snapshot.state === 'ready'} current={session} notice={homeMessage} onEnter={enter} onResume={() => setPage('lyrics')} />
        )}
        </SharedPreviewProvider>
      </main>
      {session && settingsOpen && (
        <LazyDialogBoundary label="工程设置" onClose={() => setSettingsOpen(false)} onRetry={LazyProjectSettingsDialog.reload}>
          <LazyProjectSettingsDialog.Component key={session.projectSessionId} session={session} open={settingsOpen} focus={settingsFocus} onClose={() => setSettingsOpen(false)} />
        </LazyDialogBoundary>
      )}
      {appSettingsOpen && (
        <LazyDialogBoundary label="应用设置" onClose={() => setAppSettingsOpen(false)} onRetry={LazyAppSettings.reload}>
          <LazyAppSettings.Component open={appSettingsOpen} initialTab={appSettingsTab} session={session} mcp={mcp}
            legacyEnabled={legacy.enabled} onLegacyChange={enabled => {
              legacy.change(enabled);
              if (enabled) return;
              if (isLegacyPage(page)) {
                pictureSelection?.requestFromLegacy(page);
                void goto('picture');
              }
              setEditPage(current => isLegacyPage(current) ? 'picture' : current);
              setLibraryReturn(current => current?.page === 'appearance' ? { ...current, page: 'picture' } : current);
              setMarketReturn(current => current && isLegacyPage(current.page) ? { ...current, page: 'picture' } : current);
            }}
            onClose={() => setAppSettingsOpen(false)} onAbout={() => setAboutOpen(true)} />
        </LazyDialogBoundary>
      )}
      </ProjectColorSources>
      {aboutOpen && (
        <LazyDialogBoundary label="关于" onClose={() => setAboutOpen(false)} onRetry={LazyAboutDialog.reload}>
          <LazyAboutDialog.Component open={aboutOpen} onClose={() => setAboutOpen(false)} />
        </LazyDialogBoundary>
      )}
      {pendingDeepLink && (
        <LazyDialogBoundary label="安装市场效果包" onClose={() => setDeepLinks((current) => current.slice(1))} onRetry={LazyDeepLinkInstallDialog.reload}>
          <LazyDeepLinkInstallDialog.Component key={pendingDeepLink.seq} request={pendingDeepLink.request}
            components={components} componentsAvailable={componentsAvailable} marketInstalling={marketInstalling}
            onClose={() => setDeepLinks((current) => current.slice(1))}
            onInstalled={({ firstConfigurationId }) => {
              if (firstConfigurationId && selectedComponent(components.state) !== firstConfigurationId) void components.select(firstConfigurationId);
              showLibrarySection('components');
            }} />
        </LazyDialogBoundary>
      )}
      <DialogHost />
      <ToastHost page={page} session={session} />
    </div>
  );
}

const NO_SESSION = new ObservableValue<EditorState | undefined>(undefined);

/** 每个工程一个播放控制器，换音频时重建；StrictMode 的双重挂载下旧实例会被释放。 */
function useProjectAudio(session: EditorSession | null): AudioController | null {
  const assetId = useObservableSelector<EditorState | undefined, string | undefined>(session?.state$ ?? NO_SESSION, (s) => s?.summary.audioAssetId);
  const [audio, setAudio] = useState<AudioController | null>(null);
  useEffect(() => {
    if (!session || !assetId) {
      setAudio(null);
      return;
    }
    const controller = new AudioController();
    setAudio(controller);
    const backendWaveform = session.supports('project-sessions.waveform.read') && session.supports('project-sessions.waveform.peaks.read');
    void controller.load(client, { assetId, projectSessionId: session.projectSessionId, backendWaveform });
    return () => controller.dispose();
  }, [session, assetId]);
  return audio;
}

/** 每个工程一个页面状态（编排、外观、导出）：切换页面时选择和任务保留。 */
function useProjectStore<T extends { dispose(): void }>(session: EditorSession | null, create: (s: EditorSession) => T): T | null {
  const [store, setStore] = useState<T | null>(null);
  useEffect(() => {
    if (!session) {
      setStore(null);
      return;
    }
    const next = create(session);
    setStore(next);
    return () => next.dispose();
  }, [session, create]);
  return store;
}

const createAppearance = (s: EditorSession) => new AppearanceStore(client, s, renderDevice);
const createOrchestration = (s: EditorSession) => new OrchestrationStore(client, s);
// 外观、导出要按渲染设备偏好渲染（渲染设备设计 §2.2）。
const createExport = (s: EditorSession) => new ExportStore(client, s, renderDevice);

async function save(session: EditorSession, saveAs = false): Promise<boolean> {
  const desktopFiles = window.makoDesktopFiles;
  if (!desktopFiles) {
    session.notify({ level: 'error', message: '请在桌面应用中保存工程。' });
    return false;
  }
  const summary = session.state.summary;
  try {
    let targetHandleId: string | undefined;
    if (!summary.hasPath || saveAs) {
      const grant = await desktopFiles.pickSaveProject({
        clientId: currentClientId(client),
        defaultName: summary.name,
        ...(summary.displayPath ? { currentPath: summary.displayPath } : {}),
        title: saveAs ? '工程另存为' : '保存工程',
      });
      if (!grant) return false;
      targetHandleId = grant.handleId;
    }
    if (session.isDisposed || session.latestRevision !== summary.projectRevision) {
      throw new Error('工程已变化，请检查后重新保存。');
    }
    await saveProjectByHandle(client, session.projectSessionId, targetHandleId);
    await session.refresh();
    return true;
  } catch (error) {
    session.notify({ level: 'error', message: `保存失败：${errorText(error)}` });
    return false;
  }
}
