import { ObservableValue } from '../../client/observable';
import type { ComponentLibraryStore } from '../library/component-library-store';
import type { LibraryNotice } from '../library/template-library-store';
import { errorText } from '../session/editor-session';
import { fetchMarketCatalog, fetchMarketPackageDetail, type MarketRequestOptions } from './market-client';
import { installMarketPackage, type MarketInstallResult } from './market-installer';
import { marketSourcesStore, OFFICIAL_MARKET_SOURCE, type MarketSourcesStore } from './market-sources';
import type { MarketCatalogV1, MarketPackageDetailV1, MarketPackageSummary, MarketSource } from './market-types';

export interface MarketState {
  sourceId: string;
  status: 'idle' | 'loading' | 'ready' | 'failed';
  catalog?: MarketCatalogV1 | undefined;
  error?: string | undefined;
  selectedSlug: string | null;
  detail?: MarketPackageDetailV1 | undefined;
  detailLoading: boolean;
  detailError?: string | undefined;
  installingSlugs: ReadonlySet<string>;
  notice?: LibraryNotice | undefined;
}

const SOURCE_KEY = 'mako.market.selected-source.v1';
type SessionStorage = Pick<Storage, 'getItem' | 'setItem'>;

export class MarketStore {
  readonly state$: ObservableValue<MarketState>;
  private readonly storage: SessionStorage | undefined;
  private unsubscribeSources: (() => void) | undefined;
  private catalogSeq = 0;
  private detailSeq = 0;
  private loading: Promise<void> | undefined;
  private readonly details = new Map<string, { revision: string; pending: Promise<MarketPackageDetailV1> }>();
  private installation: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly sources: MarketSourcesStore = marketSourcesStore(),
    private readonly options: Pick<MarketRequestOptions, 'fetchImpl'> & { storage?: SessionStorage } = {},
  ) {
    this.storage = options.storage ?? (typeof window === 'undefined' ? undefined : window.sessionStorage);
    const source = this.sourceFor(this.storage?.getItem(SOURCE_KEY));
    this.state$ = new ObservableValue<MarketState>({
      sourceId: source.id,
      status: 'idle',
      selectedSlug: null,
      detailLoading: false,
      installingSlugs: new Set(),
    });
  }

  get state(): MarketState {
    return this.state$.get();
  }

  dispose(): void {
    this.unsubscribeSources?.();
    this.unsubscribeSources = undefined;
  }

  load(force = false): Promise<void> {
    // 首次打开市场时开始订阅，构造状态时不留下监听器。
    this.unsubscribeSources ??= this.sources.state$.subscribe(() => {
      const source = this.sourceFor(this.state.sourceId);
      if (source.id !== this.state.sourceId) void this.selectSource(source.id);
    });
    const source = this.sourceFor(this.state.sourceId);
    if (source.id !== this.state.sourceId) return this.selectSource(source.id);
    if (!force && this.loading) return this.loading;
    if (!force && this.state.status === 'ready') return Promise.resolve();
    const seq = ++this.catalogSeq;
    this.loading = this.loadCatalog(source, seq).finally(() => {
      if (seq === this.catalogSeq) this.loading = undefined;
    });
    return this.loading;
  }

  selectSource(sourceId: string): Promise<void> {
    const source = this.sourceFor(sourceId);
    if (source.id === this.state.sourceId) return this.load();
    this.storage?.setItem(SOURCE_KEY, source.id);
    this.detailSeq++;
    this.patch({
      sourceId: source.id, status: 'idle', catalog: undefined, error: undefined,
      selectedSlug: null, detail: undefined, detailLoading: false, detailError: undefined,
    });
    return this.load(true);
  }

  async selectPackage(slug: string | null): Promise<void> {
    const seq = ++this.detailSeq;
    const pkg = this.state.catalog?.packages.find((entry) => entry.slug === slug);
    if (!pkg) {
      this.patch({ selectedSlug: null, detail: undefined, detailLoading: false, detailError: undefined });
      return;
    }
    const url = pkg.links.detailApiUrl;
    let cached = this.details.get(url);
    if (cached?.revision !== pkg.revision) {
      cached = { revision: pkg.revision, pending: fetchMarketPackageDetail(url, this.options) };
      this.details.set(url, cached);
    }
    this.patch({ selectedSlug: pkg.slug, detail: undefined, detailLoading: true, detailError: undefined });
    try {
      const detail = await cached.pending;
      if (seq === this.detailSeq) this.patch({ detail, detailLoading: false });
    } catch (error) {
      if (this.details.get(url) === cached) this.details.delete(url);
      if (seq === this.detailSeq) this.patch({ detailLoading: false, detailError: `读取效果包详情失败：${errorText(error)}` });
    }
  }

  async install(pkg: MarketPackageSummary, components: ComponentLibraryStore): Promise<MarketInstallResult | undefined> {
    if (this.state.installingSlugs.has(pkg.slug)) return undefined;
    this.patch({ installingSlugs: new Set([...this.state.installingSlugs, pkg.slug]), notice: undefined });
    // 组件库的写入使用修订号，将市场安装依次交给组件库。
    const pending = this.installation.then(() => installMarketPackage(pkg, components, this.options));
    this.installation = pending.catch(() => undefined);
    try {
      const result = await pending;
      const notice: LibraryNotice = result.createdCount > 0
        ? { level: 'info', message: `已从“${pkg.name}”导入 ${result.createdCount} 个组件。` }
        : { level: 'warning', message: `“${pkg.name}”没有导入任何组件。` };
      this.patch({ notice: components.state.notice ?? notice });
      return result;
    } catch (error) {
      this.patch({ notice: { level: 'error', message: `安装失败：${errorText(error)}` } });
      return undefined;
    } finally {
      const installingSlugs = new Set(this.state.installingSlugs);
      installingSlugs.delete(pkg.slug);
      this.patch({ installingSlugs });
    }
  }

  private sourceFor(id: string | null | undefined): MarketSource {
    return this.sources.state.find((source) => source.id === id) ?? OFFICIAL_MARKET_SOURCE;
  }

  private async loadCatalog(source: MarketSource, seq: number): Promise<void> {
    this.patch({ status: 'loading', error: undefined });
    let catalog: MarketCatalogV1;
    try {
      catalog = await fetchMarketCatalog(source.catalogUrl, this.options);
    } catch (error) {
      if (seq === this.catalogSeq) this.patch({ status: 'failed', error: `读取市场目录失败：${errorText(error)}` });
      return;
    }
    if (seq !== this.catalogSeq) return;

    const selected = catalog.packages.find((pkg) => pkg.slug === this.state.selectedSlug) ?? catalog.packages[0];
    this.patch({ status: 'ready', catalog });
    await this.selectPackage(selected?.slug ?? null);
  }

  private patch(patch: Partial<MarketState>): void {
    this.state$.set({ ...this.state, ...patch });
  }
}
