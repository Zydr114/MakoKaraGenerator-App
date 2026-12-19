import { useMemo, useState } from 'react';
import type { ScriptConfigurationSummary } from '../../protocol';
import { Button } from '../ui/Button';
import { Checkbox } from '../ui/choices';
import { cls } from '../ui/cls';
import { Sheet } from '../ui/Dialog';
import { Select } from '../ui/fields';
import { Icon } from '../ui/Icon';
import { MarketCard } from './MarketCard';
import {
  activeFilterCount,
  createEmptyFilters,
  hasActiveFilters,
  packageInstallStatus,
  QUERY_FILTER_KEYS,
  runMarketQuery,
  type FacetOption,
  type FilterGroupKey,
  type MarketFilterSelection,
  type MarketQueryIndex,
  type MarketQueryResult,
  type MarketSortMode,
  type QueryablePackage,
} from './market-query';
import type { MarketCatalogV1, MarketPackageSummary } from './market-types';
import type { MarketVideoCoordinator } from './market-view-state';

const SORT_OPTIONS: readonly { value: MarketSortMode; label: string }[] = [
  { value: 'auto', label: '智能排序' },
  { value: 'recommended', label: '目录推荐序' },
  { value: 'name', label: '按名称' },
];

const GROUP_TITLES: Record<FilterGroupKey, string> = {
  uses: '用途',
  looks: '视觉特征',
  installed: '安装状态',
  format: '预览通道',
  transparentSafe: '透明导出',
  exp: '导出类型',
  req: '运行依赖',
};

export interface MarketBrowseViewProps {
  mode: 'all' | 'saved';
  catalog: MarketCatalogV1;
  index: MarketQueryIndex<QueryablePackage & { source: MarketPackageSummary }>;
  result: MarketQueryResult<QueryablePackage & { source: MarketPackageSummary }>;
  query: string;
  sort: MarketSortMode;
  filters: MarketFilterSelection;
  filtersCollapsed: boolean;
  isNarrow: boolean;
  savedIds: ReadonlySet<string>;
  delistedSavedCount: number;
  installedMap: ReadonlyMap<string, readonly ScriptConfigurationSummary[]>;
  installedAvailable: boolean;
  coordinator: MarketVideoCoordinator;
  mediaPaused: boolean;
  onSortChange: (sort: MarketSortMode) => void;
  onFiltersChange: (filters: MarketFilterSelection) => void;
  onToggleCollapse: () => void;
  onClearQuery: () => void;
  onResetFilters: () => void;
  onBrowseAll: () => void;
  onOpenDetail: (pkg: MarketPackageSummary, triggerEl: HTMLElement | null) => void;
  onToggleSave: (pkg: MarketPackageSummary) => void;
  onFilterToggle: (group: FilterGroupKey, id: string) => void;
}

function toggleValue(filters: MarketFilterSelection, group: FilterGroupKey, id: string): MarketFilterSelection {
  const current = filters[group];
  const exists = current.includes(id);
  const nextGroup = exists ? current.filter((v) => v !== id) : [...current, id];
  return { ...filters, [group]: nextGroup };
}

function FilterGroupsPanel(props: {
  facets: Record<FilterGroupKey, FacetOption[]>;
  onToggle: (group: FilterGroupKey, id: string) => void;
  installedAvailable: boolean;
}) {
  const { facets, onToggle, installedAvailable } = props;
  const [showAllLooks, setShowAllLooks] = useState(false);

  const visibleLooks = useMemo(() => {
    const all = facets.looks;
    if (showAllLooks || all.length <= 12) return all;
    const head = all.slice(0, 12);
    const extraSelected = all.slice(12).filter((opt) => opt.selected);
    return [...head, ...extraSelected];
  }, [facets.looks, showAllLooks]);

  const hasMoreConditions =
    facets.format.length > 0 ||
    facets.transparentSafe.length > 0 ||
    facets.exp.length > 0 ||
    facets.req.length > 0;

  return (
    <div className="market-filters-body">
      {facets.uses.length > 0 && (
        <section className="market-filter-group">
          <h4>{GROUP_TITLES.uses}</h4>
          <div className="market-filter-list">
            {facets.uses.map((opt) => (
              <button
                key={opt.id}
                type="button"
                className={cls('market-filter-option', opt.selected && 'on')}
                aria-pressed={opt.selected}
                onClick={() => onToggle('uses', opt.id)}
              >
                <span>{opt.label}</span>
                <small>{opt.count}</small>
              </button>
            ))}
          </div>
        </section>
      )}

      {installedAvailable && facets.installed.length > 0 && (
        <section className="market-filter-group">
          <h4>{GROUP_TITLES.installed}</h4>
          <div className="market-filter-list">
            {facets.installed.map((opt) => (
              <button
                key={opt.id}
                type="button"
                className={cls('market-filter-option', opt.selected && 'on')}
                aria-pressed={opt.selected}
                onClick={() => onToggle('installed', opt.id)}
              >
                <span>{opt.label}</span>
                <small>{opt.count}</small>
              </button>
            ))}
          </div>
        </section>
      )}

      {facets.looks.length > 0 && (
        <section className="market-filter-group">
          <div className="market-filter-head">
            <h4>{GROUP_TITLES.looks}</h4>
            {facets.looks.length > 12 && (
              <button type="button" className="market-filter-more-btn" onClick={() => setShowAllLooks((v) => !v)}>
                {showAllLooks ? '收起' : `展开（${facets.looks.length}）`}
              </button>
            )}
          </div>
          <div className="market-chip-grid">
            {visibleLooks.map((opt) => (
              <button
                key={opt.id}
                type="button"
                className={cls('market-facet-chip', opt.selected && 'on')}
                aria-pressed={opt.selected}
                onClick={() => onToggle('looks', opt.id)}
              >
                <span>{opt.label}</span>
                <small>{opt.count}</small>
              </button>
            ))}
          </div>
        </section>
      )}

      {hasMoreConditions && (
        <details className="market-filter-details" open={
          facets.format.some((o) => o.selected) ||
          facets.transparentSafe.some((o) => o.selected) ||
          facets.exp.some((o) => o.selected) ||
          facets.req.some((o) => o.selected)
        }>
          <summary>更多条件</summary>
          {(['format', 'transparentSafe', 'exp', 'req'] as const).map((key) => {
            const opts = facets[key];
            if (opts.length === 0) return null;
            return (
              <section key={key} className="market-filter-subgroup">
                <h5>{GROUP_TITLES[key]}</h5>
                {opts.map((opt) => (
                  <Checkbox
                    key={opt.id}
                    className="market-filter-check"
                    checked={opt.selected}
                    onChange={() => onToggle(key, opt.id)}
                    label={(
                      <span className="market-filter-check-label">
                        <span>{opt.label}</span>
                        <small>{opt.count}</small>
                      </span>
                    )}
                  />
                ))}
              </section>
            );
          })}
        </details>
      )}
    </div>
  );
}

export function MarketBrowseView(props: MarketBrowseViewProps) {
  const {
    mode, catalog, index, result, query, sort, filters, filtersCollapsed, isNarrow,
    savedIds, delistedSavedCount, installedMap, installedAvailable, coordinator, mediaPaused,
    onSortChange, onFiltersChange, onToggleCollapse, onClearQuery, onResetFilters, onBrowseAll,
    onOpenDetail, onToggleSave, onFilterToggle,
  } = props;

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [draftFilters, setDraftFilters] = useState<MarketFilterSelection>(filters);
  const categoryLabels = useMemo(() => new Map(catalog.categories.map((c) => [c.id, c.shortLabel || c.label])), [catalog.categories]);

  const activeChips = useMemo(() => {
    const chips: { group: FilterGroupKey; id: string; label: string }[] = [];
    for (const key of QUERY_FILTER_KEYS) {
      if (key === 'installed' && !installedAvailable) continue;
      for (const id of filters[key]) {
        const option = result.facets[key].find((opt) => opt.id === id);
        chips.push({ group: key, id, label: option?.label ?? index.facetLabels[key].get(id) ?? id });
      }
    }
    return chips;
  }, [filters, result.facets, index.facetLabels, installedAvailable]);

  const filterCount = activeFilterCount(filters);
  const hasFilters = hasActiveFilters(filters);
  const hasQuery = query.trim().length > 0;
  const savedEmpty = mode === 'saved' && savedIds.size === 0;
  const savedAllDelisted = mode === 'saved' && savedIds.size > 0 && delistedSavedCount === savedIds.size;

  const draftResult = useMemo(() => {
    if (!drawerOpen) return result;
    return runMarketQuery(index, {
      query,
      sort,
      filters: draftFilters,
      allowedPackageIds: mode === 'saved' ? savedIds : null,
    });
  }, [drawerOpen, index, query, sort, draftFilters, mode, savedIds, result]);

  const openDrawer = () => {
    setDraftFilters(filters);
    setDrawerOpen(true);
  };

  const applyDrawer = () => {
    onFiltersChange(draftFilters);
    setDrawerOpen(false);
  };

  return (
    <div className={cls('market-browse', filtersCollapsed && !isNarrow && 'is-collapsed')}>
      <div className="market-results-bar">
        <div className="market-results-title">
          <h2>{mode === 'saved' ? '收藏的效果' : '全部效果'}</h2>
          <span className="market-results-count">
            {result.items.length} 款
          </span>
        </div>

        <div className="market-results-actions">
          <Button
            variant="tonal"
            size="sm"
            icon="filter_list"
            onPress={() => (isNarrow ? openDrawer() : onToggleCollapse())}
          >
            {isNarrow ? `筛选${filterCount ? `（${filterCount}）` : ''}` : (filtersCollapsed ? `展开筛选${filterCount ? `（${filterCount}）` : ''}` : '收起筛选')}
          </Button>
          <Select<MarketSortMode>
            label="排序"
            labelPlacement="none"
            size="sm"
            value={sort}
            options={SORT_OPTIONS}
            onChange={onSortChange}
            className="market-sort-select"
          />
        </div>
      </div>

      {mode === 'saved' && delistedSavedCount > 0 && (
        <div className="market-inline-banner" role="status">
          <Icon name="info" />
          <span>有 {delistedSavedCount} 个已收藏的效果包在当前市场目录中已下架或未收录。</span>
        </div>
      )}

      {(activeChips.length > 0 || hasQuery) && (
        <div className="market-active-bar" role="region" aria-label="已选筛选条件">
          {hasQuery && (
            <button type="button" className="market-active-chip" onClick={onClearQuery}>
              <span>搜索：{query.trim()}</span>
              <Icon name="close" />
            </button>
          )}
          {activeChips.map((chip) => (
            <button
              key={`${chip.group}:${chip.id}`}
              type="button"
              className="market-active-chip"
              aria-label={`移除条件：${chip.label}`}
              onClick={() => onFilterToggle(chip.group, chip.id)}
            >
              <span>{chip.label}</span>
              <Icon name="close" />
            </button>
          ))}
          <span className="spacer" />
          {hasQuery && (
            <Button variant="text" size="sm" onPress={onClearQuery}>清空搜索</Button>
          )}
          {hasFilters && (
            <Button variant="text" size="sm" onPress={onResetFilters}>重置筛选</Button>
          )}
          {hasQuery && hasFilters && (
            <Button variant="text" size="sm" onPress={onBrowseAll}>浏览全部</Button>
          )}
        </div>
      )}

      <div className="market-browse-layout">
        {!isNarrow && !filtersCollapsed && (
          <aside className="market-filter-rail" aria-label="筛选条件">
            <div className="market-filter-rail-head">
              <h3>筛选条件</h3>
              {hasFilters && (
                <Button variant="text" size="sm" onPress={onResetFilters}>重置</Button>
              )}
            </div>
            <FilterGroupsPanel
              facets={result.facets}
              installedAvailable={installedAvailable}
              onToggle={onFilterToggle}
            />
          </aside>
        )}

        <div className="market-results-pane">
          {result.items.length > 0 ? (
            <div className="market-grid">
              {result.items.map(({ pkg }) => (
                <MarketCard
                  key={pkg.source.slug}
                  cardId={`${mode}-${pkg.source.slug}`}
                  pkg={pkg.source}
                  taxonomy={catalog.taxonomy}
                  categoryLabel={categoryLabels.get(pkg.source.category)}
                  saved={savedIds.has(pkg.source.packageId)}
                  installStatus={installedAvailable ? packageInstallStatus(pkg.source, installedMap) : undefined}
                  coordinator={coordinator}
                  mediaPaused={mediaPaused}
                  onOpen={onOpenDetail}
                  onToggleSave={onToggleSave}
                  onFilterUse={(useId) => onFilterToggle('uses', useId)}
                  onFilterLook={(lookId) => onFilterToggle('looks', lookId)}
                />
              ))}
            </div>
          ) : savedEmpty ? (
            <div className="market-empty">
              <Icon name="bookmark" />
              <h3>还没有收藏效果</h3>
              <p>点击任意效果卡片右上角的书签图标，就可以在这里快速找回。</p>
              <Button variant="filled" onPress={onBrowseAll}>浏览全部效果</Button>
            </div>
          ) : savedAllDelisted ? (
            <div className="market-empty">
              <Icon name="warning" />
              <h3>收藏的效果已下架</h3>
              <p>当前市场源的目录里已找不到你收藏的 {delistedSavedCount} 个效果包。</p>
              <Button variant="tonal" onPress={onBrowseAll}>浏览全部效果</Button>
            </div>
          ) : catalog.packages.length === 0 ? (
            <div className="market-empty">
              <Icon name="storefront" />
              <h3>这个市场源还没有效果包</h3>
              <p>你可以切换其他市场源，或稍后再刷新查看。</p>
            </div>
          ) : (
            <div className="market-empty">
              <Icon name="search" />
              <h3>没有找到符合条件的效果</h3>
              <p>试试减少筛选条件或更换关键词。</p>
              <div className="market-empty-actions">
                {hasQuery && <Button variant="tonal" onPress={onClearQuery}>清空搜索</Button>}
                {hasFilters && <Button variant="tonal" onPress={onResetFilters}>重置筛选</Button>}
                <Button variant="filled" onPress={onBrowseAll}>浏览全部</Button>
              </div>
            </div>
          )}
        </div>
      </div>

      <Sheet
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        title="筛选条件"
        closeLabel="取消筛选"
        headerActions={
          <Button variant="text" size="sm" onPress={() => setDraftFilters(createEmptyFilters())}>
            清空
          </Button>
        }
        className="market-filter-sheet"
      >
        <FilterGroupsPanel
          facets={draftResult.facets}
          installedAvailable={installedAvailable}
          onToggle={(group, id) => setDraftFilters((current) => toggleValue(current, group, id))}
        />
        <div className="market-sheet-footer">
          <Button variant="text" onPress={() => setDrawerOpen(false)}>取消</Button>
          <span className="spacer" />
          <Button variant="filled" onPress={applyDrawer}>
            显示 {draftResult.items.length} 款结果
          </Button>
        </div>
      </Sheet>
    </div>
  );
}
