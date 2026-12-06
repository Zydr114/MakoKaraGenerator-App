import { useMemo, useState } from 'react';
import { formatBytes } from '../../client';
import type { ComponentLibraryStore } from '../library/component-library-store';
import { Button, IconButton } from '../ui/Button';
import { Segmented } from '../ui/choices';
import { List } from '../ui/collections';
import { toast } from '../ui/feedback';
import { Select, TextField } from '../ui/fields';
import { useObservable } from '../ui/hooks';
import { Icon, type IconName } from '../ui/Icon';
import { ProgressBar, Tag } from '../ui/indicators';
import { Group, Note, ReadError } from '../workspace/panel';
import { openMarketExternalUrl } from './market-client';
import type { installedPackagesMap } from './market-installer';
import { marketSourcesStore } from './market-sources';
import type { MarketState, MarketStore } from './market-store';
import type { MarketCategoryId, MarketPackageSummary } from './market-types';
import './market.css';

const CATEGORY_ICONS: Record<MarketCategoryId, IconName> = {
  controller: 'tune',
  graph: 'wand_stars',
  material: 'texture',
  hybrid: 'layers',
};

const PREVIEW_MODES = [
  { value: 'stage', label: '深色舞台' },
  { value: 'transparent', label: '透明通道' },
] as const;

type CategoryFilter = MarketCategoryId | 'all';

export function filterMarketPackages(packages: readonly MarketPackageSummary[], query: string, category: CategoryFilter): MarketPackageSummary[] {
  const needle = query.trim().toLowerCase();
  return packages.filter((pkg) => {
    if (category !== 'all' && pkg.category !== category) return false;
    if (!needle) return true;
    return [pkg.name, pkg.subtitle, pkg.summary, pkg.packageId, pkg.slug, ...pkg.tags].some((text) => text?.toLowerCase().includes(needle));
  });
}

interface MarketPaneProps {
  market: MarketStore;
  state: MarketState;
}

export function MarketListPane(props: MarketPaneProps & {
  installed: ReturnType<typeof installedPackagesMap>;
  onManageSources?: (() => void) | undefined;
}) {
  const { market, state, installed, onManageSources } = props;
  const sources = useObservable(marketSourcesStore().state$);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<CategoryFilter>('all');
  const { catalog } = state;
  const categories = catalog?.categories ?? [];
  const activeCategory = categories.some(({ id }) => id === category) ? category : 'all';
  const shown = useMemo(() => filterMarketPackages(catalog?.packages ?? [], query, activeCategory), [catalog, query, activeCategory]);
  const refresh = () => void market.load(true);

  return (
    <>
      <div className="ltools market-source">
        <Select label="市场源" labelPlacement="none" size="sm" value={state.sourceId} options={sources.map(({ id, name }) => ({ value: id, label: name }))} onChange={(id) => void market.selectSource(id)} />
        {onManageSources && <IconButton icon="settings" size="sm" label="管理市场源" onPress={onManageSources} />}
      </div>
      <div className="ltools">
        <TextField label="搜索效果包" labelPlacement="none" size="sm" icon="search" placeholder="搜索效果包" value={query} onChange={setQuery} className="library-search" />
        <Select<CategoryFilter> label="分类" labelPlacement="none" size="sm" value={activeCategory}
          options={[{ value: 'all', label: '全部' }, ...categories.map(({ id, shortLabel }) => ({ value: id, label: shortLabel }))]}
          onChange={setCategory} className="library-kind" />
      </div>
      {state.status === 'loading' && <ProgressBar label="正在读取市场目录" className="pane-progress" />}
      {state.status === 'failed' && <ReadError error={state.error} onRetry={refresh} />}
      <div className="llist market-list">
        {shown.length > 0 ? (
          <List
            label="市场效果包"
            items={shown.map((pkg) => ({ id: pkg.slug, pkg }))}
            textValue={({ pkg }) => pkg.name}
            selectedKeys={state.selectedSlug ? [state.selectedSlug] : []}
            onSelectionChange={(keys) => {
              const [key] = keys;
              if (typeof key === 'string' && key !== state.selectedSlug) void market.selectPackage(key);
            }}
            rowClassName={() => 'crow'}
          >
            {({ pkg }) => (
              <span className="crow-body">
                <span className="cic"><Icon name={CATEGORY_ICONS[pkg.category]} /></span>
                <span className="crow-text">
                  <b>{pkg.name}</b>
                  <span className="small faint">{pkg.subtitle || categories.find(({ id }) => id === pkg.category)?.shortLabel || pkg.category} · {pkg.version}</span>
                </span>
                {installed.has(pkg.packageId) && <Tag tone="ok">已安装</Tag>}
              </span>
            )}
          </List>
        ) : state.status === 'ready' && (
          <Note className="list-note">{catalog?.packages.length ? '没有符合筛选条件的效果包。' : '这个市场源还没有效果包。'}</Note>
        )}
      </div>
      <div className="listfoot">
        <Button variant="ghost" size="sm" icon="refresh" isDisabled={state.status === 'loading'} onPress={refresh}>刷新</Button>
        <span className="spacer" />
        <IconButton icon="open_in_new" size="sm" label="打开市场网页" isDisabled={!catalog}
          onPress={() => catalog && openMarketExternalUrl(catalog.siteUrl)} />
      </div>
    </>
  );
}

export function MarketPreviewStage({ pkg }: { pkg: MarketPackageSummary | undefined }) {
  const [mode, setMode] = useState<(typeof PREVIEW_MODES)[number]['value']>('stage');
  const media = pkg?.media;
  const hasBoth = !!(media?.previewVideoUrl && media.transparentPreviewVideoUrl);
  const transparent = hasBoth ? mode === 'transparent' : !media?.previewVideoUrl && !!media?.transparentPreviewVideoUrl;
  const activeUrl = transparent ? media?.transparentPreviewVideoUrl : media?.previewVideoUrl;
  return (
    <section className="stage-canvas library-canvas market-stage" aria-label="效果包预览">
      {hasBoth && <Segmented label="预览通道" size="sm" value={mode} options={PREVIEW_MODES} onChange={setMode} />}
      {activeUrl || media?.coverUrl ? (
        <div className="market-stage-media">
          <div className="market-stage-frame" data-transparent={transparent || undefined}>
            {activeUrl ? (
              <video key={activeUrl} src={activeUrl} poster={media?.coverUrl ?? undefined} aria-label={pkg?.name} autoPlay loop muted playsInline controls />
            ) : (
              <img src={media?.coverUrl ?? undefined} alt={pkg?.name ?? ''} />
            )}
          </div>
        </div>
      ) : (
        <p className="library-stage-empty">{pkg ? '这个效果包没有提供预览。' : '从左侧选择一个效果包查看预览与详情。'}</p>
      )}
    </section>
  );
}

export function MarketDetailPane(props: MarketPaneProps & {
  pkg: MarketPackageSummary | undefined;
  components: ComponentLibraryStore;
  componentsAvailable: boolean;
  componentsBusy: boolean;
  installedId: string | undefined;
  onViewInstalled: (id: string) => void;
}) {
  const { market, state, pkg, components, componentsAvailable, componentsBusy, installedId, onViewInstalled } = props;
  if (!pkg) return <Note className="insp-empty">选择一个效果包查看详情。</Note>;

  const { detail } = state;
  const category = state.catalog?.categories.find(({ id }) => id === pkg.category);
  const recommendedFor = detail?.recommendedFor ?? pkg.recommendedFor;
  const installing = state.installingSlugs.has(pkg.slug);
  const install = async () => {
    const result = await market.install(pkg, components);
    if (result?.createdCount) toast(`已从“${pkg.name}”导入 ${result.createdCount} 个效果组件`);
  };
  return (
    <div className="lib-detail market-detail">
      <header className="phead">
        <h2 title={pkg.name}>{pkg.name}</h2>
        <div className="market-tags">
          <Tag icon={CATEGORY_ICONS[pkg.category]}>{category?.label ?? pkg.category}</Tag>
          <Tag tone={pkg.transparentSafe ? 'ok' : 'warn'}>{pkg.transparentSafe ? '透明安全' : '需要不透明背景'}</Tag>
        </div>
        <span className="meta">{pkg.version} · {pkg.author.name} · {formatBytes(pkg.archive.sizeBytes)}</span>
        <div className="market-actions">
          <Button variant="filled" size="sm" icon="download" isDisabled={!installing && (!componentsAvailable || componentsBusy)}
            isPending={installing} onPress={() => void install()}>
            {installedId ? '再次导入' : '安装到效果组件'}
          </Button>
          {installedId && <Button variant="text" size="sm" onPress={() => onViewInstalled(installedId)}>查看已安装</Button>}
        </div>
        {!componentsAvailable && <Note>效果组件库当前不可用。</Note>}
      </header>
      <div className="pbody">
        <Group title="简介">
          <p className="market-description">{pkg.summary}</p>
          {detail?.description && detail.description !== pkg.summary && <p className="market-description">{detail.description}</p>}
        </Group>
        {!!recommendedFor?.length && (
          <Group title="适用场景">
            <ul className="market-items">{recommendedFor.map((use, i) => <li key={i}>{use}</li>)}</ul>
          </Group>
        )}
        {pkg.requires.length > 0 && (
          <Group title="运行能力依赖">
            <div className="market-tags">{pkg.requires.map((requirement) => <Tag key={requirement}>{requirement}</Tag>)}</div>
          </Group>
        )}
        {state.detailLoading && <ProgressBar label="正在读取效果包详情" className="pane-progress" />}
        {state.detailError && <ReadError error={state.detailError} onRetry={() => void market.selectPackage(pkg.slug)} />}
        {!!detail?.parameters.length && (
          <Group title="可调参数">
            <dl className="market-facts market-parameters">
              {detail.parameters.map((parameter) => (
                <div key={parameter.id}>
                  <dt>{parameter.label}</dt>
                  <dd><span className="faint">{parameter.type}</span>{parameter.default !== undefined && <code>{JSON.stringify(parameter.default)}</code>}</dd>
                </div>
              ))}
            </dl>
          </Group>
        )}
        {!!detail?.exports.length && (
          <Group title="导出项">
            <ul className="market-items">{detail.exports.map((entry) => <li key={entry.id}>{entry.name} <span className="faint">· {entry.kind}</span></li>)}</ul>
          </Group>
        )}
      </div>
      <div className="listfoot">
        {pkg.links.detailPageUrl && <Button variant="ghost" size="sm" icon="open_in_new" onPress={() => openMarketExternalUrl(pkg.links.detailPageUrl)}>网页详情</Button>}
        {pkg.links.sourceUrl && <Button variant="ghost" size="sm" icon="code" onPress={() => openMarketExternalUrl(pkg.links.sourceUrl)}>查看源码</Button>}
      </div>
    </div>
  );
}
