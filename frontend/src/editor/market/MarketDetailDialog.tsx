import { useEffect, useMemo, useState } from 'react';
import { formatBytes } from '../../client';
import type { ScriptConfigurationSummary } from '../../protocol';
import type { ComponentLibraryStore } from '../library/component-library-store';
import { Button, IconButton } from '../ui/Button';
import { Segmented } from '../ui/choices';
import { Dialog } from '../ui/Dialog';
import { toast } from '../ui/feedback';
import { Icon } from '../ui/Icon';
import { ProgressBar, Tag } from '../ui/indicators';
import { Group, Note, ReadError } from '../workspace/panel';
import { MarketInstallNotice } from './MarketInstallNotice';
import { marketPackageIncompatibility } from './market-compatibility';
import { MarketCard } from './MarketCard';
import { isSafeHttpUrl, openMarketExternalUrl } from './market-client';
import { formatRequireFacetLabel, getSimilarPackages, getTermLabel, packageInstallStatus } from './market-query';
import { isOfficialCatalogUrl } from './market-sources';
import type { MarketState, MarketStore } from './market-store';
import type { MarketCatalogV1, MarketPackageSummary } from './market-types';
import type { MarketVideoCoordinator } from './market-view-state';

const PREVIEW_MODES = [
  { value: 'stage', label: '深色舞台' },
  { value: 'transparent', label: '透明通道' },
] as const;

export function MarketDetailPreview({ pkg }: { pkg: MarketPackageSummary }) {
  const [mode, setMode] = useState<(typeof PREVIEW_MODES)[number]['value']>('stage');
  const [videoFailed, setVideoFailed] = useState(false);
  const [coverFailed, setCoverFailed] = useState(false);

  const stageUrl = isSafeHttpUrl(pkg.media.previewVideoUrl) ? pkg.media.previewVideoUrl : null;
  const alphaUrl = isSafeHttpUrl(pkg.media.transparentPreviewVideoUrl) ? pkg.media.transparentPreviewVideoUrl : null;
  const coverUrl = isSafeHttpUrl(pkg.media.coverUrl) && !coverFailed ? pkg.media.coverUrl : null;

  const hasBoth = Boolean(stageUrl && alphaUrl);
  const transparent = hasBoth ? mode === 'transparent' : !stageUrl && Boolean(alphaUrl);
  const activeUrl = videoFailed ? null : (transparent ? alphaUrl : stageUrl);

  useEffect(() => {
    setVideoFailed(false);
    setCoverFailed(false);
  }, [pkg.slug, mode]);

  return (
    <div className="market-detail-media">
      {hasBoth && (
        <Segmented label="预览通道" size="sm" value={mode} options={PREVIEW_MODES} onChange={setMode} />
      )}
      <div className="market-detail-stage stage-zone">
        <div className="market-detail-frame" data-transparent={transparent || undefined}>
          {activeUrl ? (
            <video
              key={activeUrl}
              src={activeUrl}
              poster={coverUrl ?? undefined}
              aria-label={pkg.name}
              autoPlay
              loop
              muted
              playsInline
              controls
              onError={() => setVideoFailed(true)}
            />
          ) : coverUrl ? (
            <img src={coverUrl} alt={pkg.name} onError={() => setCoverFailed(true)} />
          ) : (
            <div className="market-hero-placeholder">
              <Icon name="wand_stars" />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export interface MarketDetailDialogProps {
  open: boolean;
  pkg: MarketPackageSummary | null;
  canGoBack: boolean;
  catalog: MarketCatalogV1;
  market: MarketStore;
  marketState: MarketState;
  components: ComponentLibraryStore;
  componentsAvailable: boolean | undefined;
  installedMap: ReadonlyMap<string, readonly ScriptConfigurationSummary[]>;
  installedReady: boolean;
  savedIds: ReadonlySet<string>;
  coordinator: MarketVideoCoordinator;
  onBack: () => void;
  onClose: () => void;
  onOpenSimilar: (pkg: MarketPackageSummary) => void;
  onToggleSave: (pkg: MarketPackageSummary) => void;
  onFilterUse: (useId: string) => void;
  onFilterLook: (lookId: string) => void;
  onViewInstalled: (configurationId: string) => void;
}

export function MarketDetailSpecs(props: {
  detail: MarketState['detail'];
  defaultOpen?: boolean;
}) {
  const { detail, defaultOpen = false } = props;
  const [open, setOpen] = useState(defaultOpen);

  useEffect(() => {
    setOpen(defaultOpen);
  }, [detail?.slug, defaultOpen]);

  if (!detail || (detail.exports.length === 0 && detail.parameters.length === 0)) return null;

  const summaryParts: string[] = [];
  if (detail.exports.length > 0) summaryParts.push(`导出项 ${detail.exports.length}`);
  if (detail.parameters.length > 0) summaryParts.push(`可调参数 ${detail.parameters.length}`);

  return (
    <section className="market-detail-specs" aria-label="详情参数与导出项">
      <button
        type="button"
        className="market-detail-specs-toggle"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <Icon name={open ? 'keyboard_arrow_up' : 'keyboard_arrow_down'} />
        <span className="market-detail-specs-title">详情参数与导出项</span>
        <span className="market-detail-specs-meta">{summaryParts.join(' · ')}</span>
      </button>
      {open && (
        <div className="market-detail-extra">
          {detail.exports.length > 0 && (
            <Group title={`导出项（${detail.exports.length}）`}>
              <ul className="market-items">
                {detail.exports.map((entry) => (
                  <li key={entry.id}>
                    {entry.name} <span className="faint">· {entry.kind}</span>
                  </li>
                ))}
              </ul>
            </Group>
          )}
          {detail.parameters.length > 0 && (
            <Group title={`可调参数（${detail.parameters.length}）`}>
              <dl className="market-facts market-parameters">
                {detail.parameters.map((param) => (
                  <div key={param.id}>
                    <dt>{param.label}</dt>
                    <dd>
                      <span className="faint">{param.type}</span>
                      {param.default !== undefined && <code>{JSON.stringify(param.default)}</code>}
                    </dd>
                  </div>
                ))}
              </dl>
            </Group>
          )}
        </div>
      )}
    </section>
  );
}

export function MarketDetailDialog(props: MarketDetailDialogProps) {
  const {
    open, pkg, canGoBack, catalog, market, marketState,
    components, componentsAvailable,
    installedMap, installedReady, savedIds, coordinator,
    onBack, onClose, onOpenSimilar, onToggleSave, onFilterUse, onFilterLook, onViewInstalled,
  } = props;

  const similar = useMemo(
    () => (pkg ? getSimilarPackages(pkg, catalog.packages, 3) : []),
    [pkg, catalog.packages],
  );
  const categoryLabels = useMemo(
    () => new Map(catalog.categories.map((c) => [c.id, c.label || c.shortLabel])),
    [catalog.categories],
  );

  if (!open || !pkg) return null;

  const detail = marketState.selectedSlug === pkg.slug ? marketState.detail : undefined;
  const detailLoading = marketState.selectedSlug === pkg.slug && marketState.detailLoading;
  const detailError = marketState.selectedSlug === pkg.slug ? marketState.detailError : undefined;

  const isOfficialSource = isOfficialCatalogUrl(marketState.catalogUrl);
  const installing = marketState.installingSlugs.has(pkg.slug);
  const incompatibility = marketPackageIncompatibility(pkg);
  const saved = savedIds.has(pkg.packageId);
  const installedList = installedMap.get(pkg.packageId);
  const installedId = installedList?.[0]?.configurationId;
  const installStatus = installedReady ? packageInstallStatus(pkg, installedMap) : undefined;
  const recommendedFor = detail?.recommendedFor ?? pkg.recommendedFor ?? [];
  const uses = detail?.uses ?? pkg.uses ?? [];
  const looks = detail?.looks ?? pkg.looks ?? [];
  const detailPageUrl = isSafeHttpUrl(pkg.links.detailPageUrl) ? pkg.links.detailPageUrl : null;
  const sourceUrl = isSafeHttpUrl(pkg.links.sourceUrl) ? pkg.links.sourceUrl : null;

  const install = async () => {
    const result = await market.install(pkg, components);
    if (result?.createdCount) {
      toast(`已从“${pkg.name}”导入 ${result.createdCount} 个效果组件`);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      dismissable={!installing}
      title={(
        <span className="market-detail-title">
          {canGoBack && <IconButton icon="arrow_back" size="sm" label="返回上一项" onPress={onBack} />}
          <span>{pkg.name}</span>
        </span>
      )}
      headerExtra={(
        <div className="market-toolbar-right">
          <IconButton
            icon="bookmark"
            size="sm"
            label={saved ? '取消收藏' : '收藏'}
            {...(saved ? { className: 'on' } : {})}
            onPress={() => onToggleSave(pkg)}
          />
          <IconButton icon="close" size="sm" label="关闭详情" isDisabled={installing} onPress={onClose} />
        </div>
      )}
      className="market-detail-dialog"
      actions={(
        <>
          {detailPageUrl && (
            <Button variant="ghost" size="sm" icon="open_in_new" onPress={() => openMarketExternalUrl(detailPageUrl)}>
              网页详情
            </Button>
          )}
          {sourceUrl && (
            <Button variant="ghost" size="sm" icon="code" onPress={() => openMarketExternalUrl(sourceUrl)}>
              查看源码
            </Button>
          )}
          <span className="spacer" />
          <Button variant="text" isDisabled={installing} onPress={onClose}>关闭</Button>
        </>
      )}
    >
      <div className="market-detail-grid">
        <MarketDetailPreview pkg={pkg} />

        <div className="market-detail-info">
          <div className="market-tags">
            <Tag tone={isOfficialSource ? 'accent' : 'warn'}>
              {isOfficialSource ? '官方市场源' : '第三方市场源'}
            </Tag>
            {pkg.verified && (
              <Tag icon="verified" title="该标记来自市场目录的人工验收信息，不等同于文件级密码学验签">
                人工验收
              </Tag>
            )}
            <Tag tone={pkg.transparentSafe ? 'ok' : 'warn'}>
              {pkg.transparentSafe ? '支持透明导出' : '仅不透明背景'}
            </Tag>
            {installStatus && installStatus !== 'none' && (
              <Tag tone={installStatus === 'same' ? 'ok' : 'warn'}>
                {installStatus === 'same' ? '已安装（同修订）' : '已安装（其他修订）'}
              </Tag>
            )}
          </div>

          <div className="market-detail-meta">
            <span>{categoryLabels.get(pkg.category) ?? pkg.category}</span>
            {' · '}
            <span>v{pkg.version}</span>
            {' · '}
            <span>{pkg.author.name}</span>
            {' · '}
            <span>{formatBytes(pkg.archive.sizeBytes)}</span>
          </div>

          <div className="market-actions">
            <Button
              variant="filled"
              icon="download"
              isPending={installing}
              isDisabled={!installing && (!installedReady || components.state.busy || !!incompatibility)}
              onPress={() => void install()}
            >
              {installedId ? '再次导入' : '安装到效果组件'}
            </Button>
            {installedId && (
              <Button variant="tonal" onPress={() => { onClose(); onViewInstalled(installedId); }}>
                查看已安装
              </Button>
            )}
          </div>

          {!installing && <MarketInstallNotice components={components} available={componentsAvailable}
            incompatibility={incompatibility} busy={components.state.busy} />}
          {marketState.notice?.level === 'error' && (
            <Note error>{marketState.notice.message}</Note>
          )}

          {(uses.length > 0 || looks.length > 0) && (
            <div className="market-card-meta">
              {uses.map((useId) => (
                <button key={`use:${useId}`} type="button" className="market-card-tag is-use" onClick={() => onFilterUse(useId)}>
                  {getTermLabel(catalog.taxonomy, 'uses', useId)}
                </button>
              ))}
              {looks.map((lookId) => (
                <button key={`look:${lookId}`} type="button" className="market-card-tag" onClick={() => onFilterLook(lookId)}>
                  {getTermLabel(catalog.taxonomy, 'looks', lookId)}
                </button>
              ))}
            </div>
          )}

          <p>{pkg.summary}</p>
          {detail?.description && detail.description !== pkg.summary && <p>{detail.description}</p>}

          {recommendedFor.length > 0 && (
            <Group title="适用场景">
              <ul className="market-items">
                {recommendedFor.map((item, idx) => <li key={idx}>{item}</li>)}
              </ul>
            </Group>
          )}

          {pkg.requires.length > 0 && (
            <Group title="运行能力依赖">
              <div className="market-tags">
                {pkg.requires.map((req) => <Tag key={req}>{formatRequireFacetLabel(req)}</Tag>)}
              </div>
            </Group>
          )}

          <Group title="包标识">
            <dl className="market-facts">
              <div><dt>packageId</dt><dd><code>{pkg.packageId}</code></dd></div>
              <div><dt>SHA-256</dt><dd><code title={pkg.archive.sha256}>{pkg.archive.sha256.slice(0, 16)}…</code></dd></div>
            </dl>
          </Group>
        </div>
      </div>

      {detailLoading && <ProgressBar label="正在读取效果包详情" />}
      {detailError && <ReadError error={detailError} onRetry={() => void market.selectPackage(pkg.slug)} />}

      <MarketDetailSpecs detail={detail} />

      {similar.length > 0 && (
        <section className="market-detail-similar" aria-label="相似效果">
          <h3>相似效果</h3>
          <div className="market-grid">
            {similar.map((item) => (
              <MarketCard
                key={item.slug}
                cardId={`similar-${pkg.slug}-${item.slug}`}
                pkg={item}
                taxonomy={catalog.taxonomy}
                categoryLabel={categoryLabels.get(item.category)}
                saved={savedIds.has(item.packageId)}
                installStatus={installedReady ? packageInstallStatus(item, installedMap) : undefined}
                coordinator={coordinator}
                compact
                onOpen={(next) => onOpenSimilar(next)}
                onToggleSave={onToggleSave}
                onFilterUse={onFilterUse}
                onFilterLook={onFilterLook}
              />
            ))}
          </div>
        </section>
      )}
    </Dialog>
  );
}
