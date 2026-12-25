import { useEffect, useRef, useState } from 'react';
import { cls } from '../ui/cls';
import { Icon, type IconName } from '../ui/Icon';
import { Tag } from '../ui/indicators';
import { isSafeHttpUrl } from './market-client';
import { getTermLabel, type InstalledFacetId } from './market-query';
import type { MarketCategoryId, MarketPackageSummary, MarketTaxonomy } from './market-types';
import type { MarketVideoCoordinator } from './market-view-state';

const CATEGORY_ICONS: Record<MarketCategoryId, IconName> = {
  controller: 'tune',
  graph: 'wand_stars',
  material: 'texture',
  hybrid: 'layers',
};

const HOVER_DELAY_MS = 250;

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
    : false;
}

function isTouchDevice(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(hover: none) and (pointer: coarse)').matches
    : false;
}

export interface MarketCardProps {
  pkg: MarketPackageSummary;
  taxonomy: MarketTaxonomy | undefined;
  categoryLabel?: string | undefined;
  saved: boolean;
  installStatus?: InstalledFacetId | undefined;
  coordinator: MarketVideoCoordinator;
  mediaPaused?: boolean;
  cardId: string;
  onOpen: (pkg: MarketPackageSummary, triggerEl: HTMLElement | null) => void;
  onToggleSave: (pkg: MarketPackageSummary) => void;
  onFilterUse: (useId: string) => void;
  onFilterLook: (lookId: string) => void;
  compact?: boolean;
}

export function MarketCard(props: MarketCardProps) {
  const {
    pkg, taxonomy, categoryLabel, saved, installStatus,
    coordinator, mediaPaused, cardId,
    onOpen, onToggleSave, onFilterUse, onFilterLook, compact,
  } = props;

  const coverRef = useRef<HTMLButtonElement | null>(null);
  const timerRef = useRef<number | undefined>(undefined);
  const [videoActive, setVideoActive] = useState(false);
  const [coverFailed, setCoverFailed] = useState(false);
  const [videoFailed, setVideoFailed] = useState(false);

  const coverUrl = isSafeHttpUrl(pkg.media.coverUrl) && !coverFailed ? pkg.media.coverUrl : null;
  const previewUrl = isSafeHttpUrl(pkg.media.previewVideoUrl) && !videoFailed ? pkg.media.previewVideoUrl : null;
  const primaryUse = pkg.uses?.[0];
  const looks = (pkg.looks ?? []).slice(0, compact ? 1 : 2);

  const stopVideo = () => {
    if (timerRef.current !== undefined) {
      window.clearTimeout(timerRef.current);
      timerRef.current = undefined;
    }
    coordinator.release(cardId);
    setVideoActive(false);
  };

  const scheduleVideo = () => {
    if (!previewUrl || mediaPaused || prefersReducedMotion() || isTouchDevice()) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    if (timerRef.current !== undefined) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = undefined;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      coordinator.claim(cardId, () => setVideoActive(false));
      setVideoActive(true);
    }, HOVER_DELAY_MS);
  };

  useEffect(() => {
    if (mediaPaused) stopVideo();
  }, [mediaPaused]);

  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') stopVideo();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      stopVideo();
    };
  }, [cardId, coordinator]);

  useEffect(() => {
    if (!videoActive || typeof IntersectionObserver === 'undefined' || !coverRef.current) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => !entry.isIntersecting)) stopVideo();
    }, { threshold: 0.1 });
    observer.observe(coverRef.current);
    return () => observer.disconnect();
  }, [videoActive]);

  const openDetail = () => {
    stopVideo();
    onOpen(pkg, coverRef.current);
  };

  return (
    <article className={cls('market-card', compact && 'is-compact')} data-slug={pkg.slug}>
      <button
        ref={coverRef}
        type="button"
        className="market-card-cover stage-zone"
        aria-label={`查看详情：${pkg.name}`}
        onClick={openDetail}
        onMouseEnter={scheduleVideo}
        onMouseLeave={stopVideo}
        onFocus={scheduleVideo}
        onBlur={stopVideo}
      >
        {videoActive && previewUrl ? (
          <video
            src={previewUrl}
            poster={coverUrl ?? undefined}
            autoPlay
            loop
            muted
            playsInline
            preload="none"
            aria-hidden="true"
            onError={() => {
              setVideoFailed(true);
              stopVideo();
            }}
          />
        ) : coverUrl ? (
          <img
            src={coverUrl}
            alt=""
            loading="lazy"
            decoding="async"
            onError={() => setCoverFailed(true)}
          />
        ) : (
          <span className="market-card-placeholder" aria-hidden="true">
            <Icon name={CATEGORY_ICONS[pkg.category] ?? 'package_2'} />
          </span>
        )}
        {previewUrl && !videoActive && (
          <span className="market-card-play" aria-hidden="true">
            <Icon name="play_arrow" filled />
          </span>
        )}
        {installStatus && installStatus !== 'none' && (
          <Tag
            tone={installStatus === 'same' ? 'ok' : 'warn'}
            icon="check_circle"
            iconFilled
            className="market-card-status"
          >
            {installStatus === 'same' ? '已安装' : '其他修订'}
          </Tag>
        )}
      </button>

      <div className="market-card-body">
        <div className="market-card-head">
          <button
            type="button"
            className="market-card-title"
            title={pkg.name}
            onClick={openDetail}
          >
            {pkg.name}
          </button>
          <button
            type="button"
            className={cls('market-card-save', saved && 'on')}
            aria-label={saved ? `取消收藏：${pkg.name}` : `收藏：${pkg.name}`}
            aria-pressed={saved}
            onClick={() => onToggleSave(pkg)}
          >
            <Icon name="bookmark" filled={saved} />
          </button>
        </div>

        <div className="market-card-meta">
          {primaryUse ? (
            <button
              type="button"
              className="market-card-tag is-use"
              onClick={() => onFilterUse(primaryUse)}
            >
              {getTermLabel(taxonomy, 'uses', primaryUse)}
            </button>
          ) : (
            <Tag className="market-card-cat">{categoryLabel ?? pkg.category}</Tag>
          )}
          {looks.map((lookId) => (
            <button
              key={lookId}
              type="button"
              className="market-card-tag"
              onClick={() => onFilterLook(lookId)}
            >
              {getTermLabel(taxonomy, 'looks', lookId)}
            </button>
          ))}
        </div>
      </div>
    </article>
  );
}
