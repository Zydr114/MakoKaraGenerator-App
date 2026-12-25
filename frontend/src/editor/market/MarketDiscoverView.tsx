import { useEffect, useMemo, useRef, useState } from 'react';
import { Button, IconButton } from '../ui/Button';
import { cls } from '../ui/cls';
import { Icon } from '../ui/Icon';
import { MarketCard } from './MarketCard';
import { isSafeHttpUrl } from './market-client';
import { getTermLabel, packageInstallStatus, type FacetOption } from './market-query';
import type { MarketCatalogV1, MarketCollection, MarketPackageSummary } from './market-types';
import type { MarketVideoCoordinator } from './market-view-state';
import type { ScriptConfigurationSummary } from '../../protocol';

export interface MarketDiscoverViewProps {
  catalog: MarketCatalogV1;
  useFacets: readonly FacetOption[];
  installedMap: ReadonlyMap<string, readonly ScriptConfigurationSummary[]>;
  installedAvailable: boolean;
  savedIds: ReadonlySet<string>;
  collectionIndex: number;
  coordinator: MarketVideoCoordinator;
  mediaPaused: boolean;
  onCollectionIndexChange: (index: number) => void;
  onOpenDetail: (pkg: MarketPackageSummary, triggerEl: HTMLElement | null) => void;
  onToggleSave: (pkg: MarketPackageSummary) => void;
  onBrowseUse: (useId: string) => void;
  onBrowseLook: (lookId: string) => void;
  onBrowseAll: () => void;
}

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
    : false;
}

function buildFallbackCollections(catalog: MarketCatalogV1): MarketCollection[] {
  const featured = catalog.packages
    .filter((pkg) => pkg.featured)
    .sort((a, b) => (a.featuredOrder ?? 999) - (b.featuredOrder ?? 999))
    .slice(0, 3)
    .map((pkg) => pkg.slug);
  if (featured.length > 0) {
    return [{
      id: 'fallback-featured',
      title: '精选推荐',
      summary: '当前市场源中标记为精选的效果包。',
      slugs: featured,
    }];
  }
  const firstBatch = catalog.packages.slice(0, 3).map((pkg) => pkg.slug);
  if (firstBatch.length === 0) return [];
  return [{
    id: 'fallback-recent',
    title: catalog.name || '效果推荐',
    summary: catalog.description || '浏览当前市场源收录的效果包。',
    slugs: firstBatch,
  }];
}

export function MarketDiscoverView(props: MarketDiscoverViewProps) {
  const {
    catalog, useFacets, installedMap, installedAvailable, savedIds,
    collectionIndex, coordinator, mediaPaused,
    onCollectionIndexChange, onOpenDetail, onToggleSave, onBrowseUse, onBrowseLook, onBrowseAll,
  } = props;

  const pkgBySlug = useMemo(() => new Map(catalog.packages.map((pkg) => [pkg.slug, pkg])), [catalog.packages]);
  const categoryLabels = useMemo(() => new Map(catalog.categories.map((c) => [c.id, c.shortLabel || c.label])), [catalog.categories]);
  const collections = useMemo(() => {
    const curated = catalog.collections?.filter((c) => c.slugs.some((slug) => pkgBySlug.has(slug))) ?? [];
    return curated.length > 0 ? curated : buildFallbackCollections(catalog);
  }, [catalog, pkgBySlug]);

  const safeIndex = collections.length > 0 ? ((collectionIndex % collections.length) + collections.length) % collections.length : 0;
  const activeCollection = collections[safeIndex];
  const activeMembers = useMemo(
    () => (activeCollection?.slugs ?? []).map((slug) => pkgBySlug.get(slug)).filter((p): p is MarketPackageSummary => Boolean(p)),
    [activeCollection, pkgBySlug],
  );

  const [memberIndex, setMemberIndex] = useState(0);
  const [heroPlaying, setHeroPlaying] = useState(() => !prefersReducedMotion());
  const [heroVideoFailed, setHeroVideoFailed] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const detailTriggerRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    setMemberIndex(0);
    setHeroVideoFailed(false);
  }, [activeCollection?.id]);

  const activePkg = activeMembers[memberIndex] ?? activeMembers[0];
  const heroVideoUrl = activePkg && isSafeHttpUrl(activePkg.media.previewVideoUrl) && !heroVideoFailed
    ? activePkg.media.previewVideoUrl
    : null;
  const heroCoverUrl = activePkg && isSafeHttpUrl(activePkg.media.coverUrl) ? activePkg.media.coverUrl : null;

  useEffect(() => {
    setHeroVideoFailed(false);
  }, [activePkg?.slug]);

  useEffect(() => {
    const el = videoRef.current;
    if (!el || !heroVideoUrl) return;
    const shouldPlay = heroPlaying && !mediaPaused && (typeof document === 'undefined' || document.visibilityState === 'visible');
    if (shouldPlay) {
      coordinator.claim('discover-hero', () => setHeroPlaying(false));
      void el.play().catch(() => {
        // 自动播放被环境策略拦截时保持暂停态，等待用户手动点击播放。
        setHeroPlaying(false);
      });
    } else {
      el.pause();
      coordinator.release('discover-hero');
    }
  }, [heroPlaying, mediaPaused, heroVideoUrl, coordinator]);

  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        videoRef.current?.pause();
        coordinator.release('discover-hero');
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      coordinator.release('discover-hero');
    };
  }, [coordinator]);

  const groupedSections = useMemo(() => {
    const sections: { id: string; title: string; items: MarketPackageSummary[]; useId?: string }[] = [];
    const featured = catalog.packages
      .filter((pkg) => pkg.featured)
      .sort((a, b) => (a.featuredOrder ?? 999) - (b.featuredOrder ?? 999))
      .slice(0, 4);
    if (featured.length > 0) {
      sections.push({ id: 'featured', title: '精选效果', items: featured });
    }
    if (catalog.taxonomy?.uses) {
      for (const useId of Object.keys(catalog.taxonomy.uses)) {
        const items = catalog.packages.filter((pkg) => pkg.uses?.includes(useId)).slice(0, 4);
        if (items.length === 0) continue;
        sections.push({
          id: `use-${useId}`,
          title: getTermLabel(catalog.taxonomy, 'uses', useId),
          items,
          useId,
        });
      }
    }
    if (sections.length === 0 && catalog.packages.length > 0) {
      sections.push({ id: 'all', title: '全部收录', items: catalog.packages.slice(0, 8) });
    }
    return sections;
  }, [catalog]);

  return (
    <div className="market-discover">
      {activeCollection && activePkg && (
        <section className="market-hero stage-zone" aria-label="策划选集">
          <div className="market-hero-stage">
            {heroVideoUrl ? (
              <video
                ref={videoRef}
                key={heroVideoUrl}
                src={heroVideoUrl}
                poster={heroCoverUrl ?? undefined}
                autoPlay={heroPlaying && !mediaPaused}
                loop
                muted
                playsInline
                preload="metadata"
                aria-label={activePkg.name}
                onError={() => setHeroVideoFailed(true)}
              />
            ) : heroCoverUrl ? (
              <img src={heroCoverUrl} alt={activePkg.name} />
            ) : (
              <div className="market-hero-placeholder">
                <Icon name="wand_stars" />
              </div>
            )}
            <div className="market-hero-veil">
              <div className="market-hero-caption">
                <strong title={activePkg.name}>{activePkg.name}</strong>
                <span>{activePkg.author.name} · v{activePkg.version}</span>
              </div>
              <div className="market-hero-controls">
                {heroVideoUrl && (
                  <IconButton
                    icon={heroPlaying ? 'pause' : 'play_arrow'}
                    size="sm"
                    label={heroPlaying ? '暂停预览' : '播放预览'}
                    onPress={() => setHeroPlaying((v) => !v)}
                  />
                )}
                <Button
                  variant="filled"
                  size="sm"
                  className="market-hero-detail-btn"
                  onPress={(e) => {
                    videoRef.current?.pause();
                    coordinator.release('discover-hero');
                    onOpenDetail(activePkg, e.target as HTMLElement);
                  }}
                >
                  查看详情
                </Button>
              </div>
            </div>
          </div>

          <div className="market-hero-info">
            <div className="market-hero-top">
              <span className="market-hero-eyebrow">
                选集 {safeIndex + 1} / {collections.length}
              </span>
              {collections.length > 1 && (
                <div className="market-hero-nav">
                  <IconButton
                    icon="chevron_left"
                    size="sm"
                    label="上一组选集"
                    onPress={() => onCollectionIndexChange((safeIndex - 1 + collections.length) % collections.length)}
                  />
                  <IconButton
                    icon="chevron_right"
                    size="sm"
                    label="下一组选集"
                    onPress={() => onCollectionIndexChange((safeIndex + 1) % collections.length)}
                  />
                </div>
              )}
            </div>
            <h1>{activeCollection.title}</h1>
            <p>{activeCollection.summary}</p>
            <div className="market-hero-tracks" role="list" aria-label="选集成员">
              {activeMembers.map((member, idx) => {
                const isSelected = member.slug === activePkg.slug;
                const primaryUse = member.uses?.[0];
                return (
                  <button
                    key={member.slug}
                    type="button"
                    role="listitem"
                    className={cls('market-track', isSelected && 'on')}
                    aria-current={isSelected ? 'true' : undefined}
                    onClick={() => {
                      setMemberIndex(idx);
                      if (!prefersReducedMotion()) setHeroPlaying(true);
                    }}
                  >
                    <span className="market-track-index">{idx + 1}</span>
                    <span className="market-track-use">
                      {primaryUse ? getTermLabel(catalog.taxonomy, 'uses', primaryUse) : (categoryLabels.get(member.category) ?? member.category)}
                    </span>
                    <strong title={member.name}>{member.name}</strong>
                    {isSelected && <Icon name={heroPlaying ? 'equalizer' : 'play_arrow'} />}
                  </button>
                );
              })}
            </div>
          </div>
        </section>
      )}

      {useFacets.length > 0 && (
        <section className="market-shortcuts" aria-label="按用途浏览">
          {useFacets.map((facet) => (
            <Button
              key={facet.id}
              variant="outlined"
              size="sm"
              className="market-shortcut-btn"
              onPress={() => onBrowseUse(facet.id)}
            >
              <span>{facet.label}</span>
              <small>{facet.count}</small>
            </Button>
          ))}
          <Button variant="text" size="sm" icon="grid_view" onPress={onBrowseAll}>
            全部效果（{catalog.packages.length}）
          </Button>
        </section>
      )}

      {groupedSections.map((section) => (
        <section key={section.id} className="market-group" aria-labelledby={`market-group-${section.id}`}>
          <div className="market-group-head">
            <h2 id={`market-group-${section.id}`}>{section.title}</h2>
            <Button
              variant="text"
              size="sm"
              onPress={() => (section.useId ? onBrowseUse(section.useId) : onBrowseAll())}
            >
              全部
              <Icon name="chevron_right" />
            </Button>
          </div>
          <div className="market-grid">
            {section.items.map((pkg) => (
              <MarketCard
                key={pkg.slug}
                cardId={`discover-${section.id}-${pkg.slug}`}
                pkg={pkg}
                taxonomy={catalog.taxonomy}
                categoryLabel={categoryLabels.get(pkg.category)}
                saved={savedIds.has(pkg.packageId)}
                installStatus={installedAvailable ? packageInstallStatus(pkg, installedMap) : undefined}
                coordinator={coordinator}
                mediaPaused={mediaPaused}
                onOpen={onOpenDetail}
                onToggleSave={onToggleSave}
                onFilterUse={onBrowseUse}
                onFilterLook={onBrowseLook}
              />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
