import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ComponentLibraryStore } from '../library/component-library-store';
import { Button, IconButton } from '../ui/Button';
import { Select, TextField } from '../ui/fields';
import { useObservable } from '../ui/hooks';
import { Icon } from '../ui/Icon';
import { ProgressBar } from '../ui/indicators';
import { Tabs } from '../ui/Tabs';
import { ReadError } from '../workspace/panel';
import { MarketBrowseView } from './MarketBrowseView';
import { openMarketExternalUrl } from './market-client';
import { marketPackageIncompatibility, MARKET_SDK_MINOR } from './market-compatibility';
import { MarketDetailDialog } from './MarketDetailDialog';
import { MarketDiscoverView } from './MarketDiscoverView';
import { marketFavoritesStore } from './market-favorites';
import { installedPackagesMap } from './market-installer';
import {
  buildCatalogQueryIndex,
  createEmptyFilters,
  runMarketQuery,
  type FilterGroupKey,
  type MarketFilterSelection,
  type MarketSortMode,
} from './market-query';
import { marketSourcesStore } from './market-sources';
import type { MarketStore } from './market-store';
import type { MarketPackageSummary } from './market-types';
import { MarketVideoCoordinator, MarketViewStateStore, type MarketTab } from './market-view-state';
import '../theme/market.css';

export interface MarketPageProps {
  market: MarketStore;
  components: ComponentLibraryStore;
  componentsAvailable: boolean | undefined;
  onManageSources: () => void;
  onViewInstalled: (configurationId: string) => void;
  onBack?: () => void;
}

const NARROW_WIDTH_PX = 980;

export function MarketPage(props: MarketPageProps) {
  const { market, components, componentsAvailable, onManageSources, onViewInstalled, onBack } = props;
  const marketState = useObservable(market.state$);
  const sources = useObservable(marketSourcesStore().state$);
  const componentState = useObservable(components.state$);
  const favoritesMap = useObservable(marketFavoritesStore().state$);
  const [viewStore] = useState(() => new MarketViewStateStore());
  const [coordinator] = useState(() => new MarketVideoCoordinator());
  const [, bumpView] = useState(0);
  const [isNarrow, setIsNarrow] = useState(false);
  const [detailStack, setDetailStack] = useState<MarketPackageSummary[]>([]);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const pageRef = useRef<HTMLElement | null>(null);
  const lastTriggerRef = useRef<HTMLElement | null>(null);
  const activeDetailPkg = detailStack[detailStack.length - 1] ?? null;

  const catalogUrl = marketState.catalogUrl;
  const viewState = viewStore.get(catalogUrl);
  const updateView = useCallback((patch: Parameters<MarketViewStateStore['patch']>[1]) => {
    viewStore.patch(catalogUrl, patch);
    bumpView((n) => n + 1);
  }, [viewStore, catalogUrl]);

  useEffect(() => {
    if (market.state.status === 'idle') void market.load();
  }, [market]);

  useEffect(() => {
    coordinator.stopAll();
    setDetailStack([]);
  }, [catalogUrl, coordinator]);

  useEffect(() => () => coordinator.stopAll(), [coordinator]);

  useEffect(() => {
    const el = pageRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width ?? window.innerWidth;
      setIsNarrow(width < NARROW_WIDTH_PX);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTop = viewStore.get(catalogUrl).scrollTop;
  }, [catalogUrl, viewState.tab, viewStore]);

  const installedReady = componentsAvailable === true && componentState.status === 'ready';
  const installedMap = useMemo(() => installedPackagesMap(componentState.configurations), [componentState.configurations]);

  const savedIds = useMemo(() => {
    void favoritesMap;
    return marketFavoritesStore().setForSource(catalogUrl);
  }, [favoritesMap, catalogUrl]);

  const catalog = marketState.catalog;
  const queryIndex = useMemo(
    () => buildCatalogQueryIndex(catalog ?? { packages: [] }, { installed: installedMap, installedAvailable: installedReady }),
    [catalog, installedMap, installedReady],
  );

  const allQueryResult = useMemo(
    () => runMarketQuery(queryIndex, {
      query: viewState.query,
      sort: viewState.sort,
      filters: viewState.filters,
    }),
    [queryIndex, viewState.query, viewState.sort, viewState.filters],
  );

  const savedQueryResult = useMemo(
    () => runMarketQuery(queryIndex, {
      query: viewState.query,
      sort: viewState.sort,
      filters: viewState.filters,
      allowedPackageIds: savedIds,
    }),
    [queryIndex, viewState.query, viewState.sort, viewState.filters, savedIds],
  );

  const delistedSavedCount = useMemo(() => {
    if (!catalog || savedIds.size === 0) return 0;
    const presentIds = new Set(catalog.packages.map((pkg) => pkg.packageId));
    let count = 0;
    for (const id of savedIds) {
      if (!presentIds.has(id)) count++;
    }
    return count;
  }, [catalog, savedIds]);

  const discoverUseFacets = useMemo(
    () => runMarketQuery(queryIndex).facets.uses,
    [queryIndex],
  );

  const tabs = useMemo(() => ([
    { value: 'discover' as MarketTab, label: '发现', icon: 'explore' as const },
    { value: 'all' as MarketTab, label: '全部效果', icon: 'grid_view' as const, ...(catalog ? { badge: catalog.packages.length } : {}) },
    { value: 'saved' as MarketTab, label: '收藏', icon: 'bookmark' as const, ...(savedIds.size > 0 ? { badge: savedIds.size } : {}) },
  ]), [catalog, savedIds.size]);

  const saveScroll = () => {
    if (scrollRef.current) viewStore.patch(catalogUrl, { scrollTop: scrollRef.current.scrollTop });
  };

  const switchTab = (next: MarketTab) => {
    saveScroll();
    coordinator.stopAll();
    updateView({ tab: next });
  };

  const handleSearchChange = (value: string) => {
    const nextTab: MarketTab = viewState.tab === 'discover' && value.trim().length > 0 ? 'all' : viewState.tab;
    if (nextTab !== viewState.tab) coordinator.stopAll();
    updateView({ query: value, tab: nextTab, scrollTop: nextTab !== viewState.tab ? 0 : viewState.scrollTop });
  };

  const browseWithFilter = (patch: Partial<MarketFilterSelection>) => {
    saveScroll();
    coordinator.stopAll();
    updateView({
      tab: 'all',
      query: '',
      filters: { ...createEmptyFilters(), ...patch },
      scrollTop: 0,
    });
  };

  const toggleFilter = (group: FilterGroupKey, id: string) => {
    const current = viewState.filters[group];
    const nextGroup = current.includes(id) ? current.filter((v) => v !== id) : [...current, id];
    const nextFilters = { ...viewState.filters, [group]: nextGroup };
    const nextTab: MarketTab = viewState.tab === 'discover' ? 'all' : viewState.tab;
    updateView({ filters: nextFilters, tab: nextTab });
  };

  const toggleSave = (pkg: MarketPackageSummary) => {
    marketFavoritesStore().toggle(catalogUrl, pkg.packageId);
  };

  const openDetail = (pkg: MarketPackageSummary, triggerEl: HTMLElement | null) => {
    saveScroll();
    coordinator.stopAll();
    lastTriggerRef.current = triggerEl;
    setDetailStack([pkg]);
    void market.selectPackage(pkg.slug);
  };

  const openSimilarDetail = (pkg: MarketPackageSummary) => {
    coordinator.stopAll();
    setDetailStack((stack) => [...stack, pkg]);
    void market.selectPackage(pkg.slug);
  };

  const popDetail = () => {
    setDetailStack((stack) => {
      if (stack.length <= 1) return stack;
      const next = stack.slice(0, -1);
      const prev = next[next.length - 1];
      if (prev) void market.selectPackage(prev.slug);
      return next;
    });
  };

  const closeDetail = () => {
    setDetailStack([]);
    void market.selectPackage(null);
    const trigger = lastTriggerRef.current;
    lastTriggerRef.current = null;
    if (trigger && trigger.isConnected) {
      window.requestAnimationFrame(() => trigger.focus());
    }
  };

  const noCompatiblePackages = useMemo(() => !!catalog?.packages.length &&
    catalog.packages.every((pkg) => marketPackageIncompatibility(pkg) !== undefined), [catalog]);

  const refresh = () => void market.load(true);
  const currentSource = sources.find((s) => s.id === marketState.sourceId);
  const busy = marketState.status === 'loading' || marketState.refreshing;

  return (
    <section ref={pageRef} className="market-page" aria-label="效果市场" data-detail-open={activeDetailPkg ? 'true' : undefined}>
      <header className="market-toolbar">
        <div className="market-toolbar-left">
          {onBack && (
            <IconButton icon="arrow_back" size="sm" label="返回上一页" onPress={onBack} />
          )}
          <Tabs<MarketTab>
            label="效果市场视图"
            value={viewState.tab}
            options={tabs}
            onChange={switchTab}
            variant="pill"
            className="market-tabs"
          />
        </div>

        <TextField
          label="搜索效果"
          labelPlacement="none"
          size="sm"
          icon="search"
          placeholder="搜索效果、标签、作者或包 ID"
          value={viewState.query}
          onChange={handleSearchChange}
          className="market-search"
        />

        <div className="market-toolbar-right">
          <Select
            label="市场源"
            labelPlacement="none"
            size="sm"
            value={marketState.sourceId}
            options={sources.map((s) => ({ value: s.id, label: s.name }))}
            onChange={(id) => {
              coordinator.stopAll();
              void market.selectSource(id);
            }}
            className="market-source-select"
          />
          <IconButton icon="refresh" size="sm" label="刷新目录" isDisabled={busy} onPress={refresh} />
          <IconButton icon="settings" size="sm" label="管理市场源" onPress={onManageSources} />
          {catalog?.siteUrl && (
            <IconButton icon="open_in_new" size="sm" label="打开市场网页" onPress={() => openMarketExternalUrl(catalog.siteUrl)} />
          )}
        </div>
      </header>

      {busy && <ProgressBar label={marketState.refreshing ? '正在刷新市场目录' : '正在读取市场目录'} className="market-progress" />}

      {marketState.refreshError && (
        <div className="market-refresh-banner" role="alert">
          <Icon name="warning" />
          <span>{marketState.refreshError}（已保留上次可浏览的目录）</span>
          <span className="spacer" />
          <Button variant="text" size="sm" onPress={refresh}>重试</Button>
          <IconButton icon="close" size="sm" label="关闭提示" onPress={() => market.clearRefreshError()} />
        </div>
      )}

      <div ref={scrollRef} className="market-scroll" onScroll={saveScroll}>
        <div className="market-container">
          {noCompatiblePackages && (
            <div className="market-inline-banner" role="status">
              <Icon name="info" />
              <span>当前市场源暂无适用于本版本的效果包（SDK {MARKET_SDK_MINOR}.x）。仍可浏览和收藏，市场更新后请刷新目录。</span>
            </div>
          )}
          {!catalog && marketState.status === 'failed' ? (
            <div className="market-error-state">
              <ReadError error={marketState.error ?? '无法连接市场源。'} onRetry={refresh} />
              <div className="market-empty-actions">
                <Button variant="tonal" icon="settings" onPress={onManageSources}>管理市场源</Button>
              </div>
            </div>
          ) : !catalog ? (
            <div className="market-empty">
              <Icon name="storefront" />
              <h3>正在连接 {currentSource?.name ?? '效果市场'}…</h3>
              <p>首次进入只读取目录索引，不会预拉视频或效果包。</p>
            </div>
          ) : viewState.tab === 'discover' ? (
            <MarketDiscoverView
              catalog={catalog}
              useFacets={discoverUseFacets}
              installedMap={installedMap}
              installedAvailable={installedReady}
              savedIds={savedIds}
              collectionIndex={viewState.collectionIndex}
              coordinator={coordinator}
              mediaPaused={Boolean(activeDetailPkg)}
              onCollectionIndexChange={(idx) => updateView({ collectionIndex: idx })}
              onOpenDetail={openDetail}
              onToggleSave={toggleSave}
              onBrowseUse={(useId) => browseWithFilter({ uses: [useId] })}
              onBrowseLook={(lookId) => browseWithFilter({ looks: [lookId] })}
              onBrowseAll={() => {
                saveScroll();
                coordinator.stopAll();
                updateView({ tab: 'all', query: '', filters: createEmptyFilters(), scrollTop: 0 });
              }}
            />
          ) : (
            <MarketBrowseView
              mode={viewState.tab}
              catalog={catalog}
              index={queryIndex}
              result={viewState.tab === 'saved' ? savedQueryResult : allQueryResult}
              query={viewState.query}
              sort={viewState.sort}
              filters={viewState.filters}
              filtersCollapsed={viewState.filtersCollapsed}
              isNarrow={isNarrow}
              savedIds={savedIds}
              delistedSavedCount={delistedSavedCount}
              installedMap={installedMap}
              installedAvailable={installedReady}
              coordinator={coordinator}
              mediaPaused={Boolean(activeDetailPkg)}
              onSortChange={(sort: MarketSortMode) => updateView({ sort })}
              onFiltersChange={(filters: MarketFilterSelection) => updateView({ filters })}
              onToggleCollapse={() => updateView({ filtersCollapsed: !viewState.filtersCollapsed })}
              onClearQuery={() => updateView({ query: '' })}
              onResetFilters={() => updateView({ filters: createEmptyFilters() })}
              onBrowseAll={() => updateView({ tab: 'all', query: '', filters: createEmptyFilters(), scrollTop: 0 })}
              onOpenDetail={openDetail}
              onToggleSave={toggleSave}
              onFilterToggle={toggleFilter}
            />
          )}
        </div>
      </div>

      {catalog && (
        <MarketDetailDialog
          open={Boolean(activeDetailPkg)}
          pkg={activeDetailPkg}
          canGoBack={detailStack.length > 1}
          catalog={catalog}
          market={market}
          marketState={marketState}
          components={components}
          componentsAvailable={componentsAvailable}
          installedMap={installedMap}
          installedReady={installedReady}
          savedIds={savedIds}
          coordinator={coordinator}
          onBack={popDetail}
          onClose={closeDetail}
          onOpenSimilar={openSimilarDetail}
          onToggleSave={toggleSave}
          onFilterUse={(useId) => {
            closeDetail();
            browseWithFilter({ uses: [useId] });
          }}
          onFilterLook={(lookId) => {
            closeDetail();
            browseWithFilter({ looks: [lookId] });
          }}
          onViewInstalled={onViewInstalled}
        />
      )}
    </section>
  );
}
