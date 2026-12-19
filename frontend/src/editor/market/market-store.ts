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
  catalogUrl: string;
  status: 'idle' | 'loading' | 'ready' | 'failed';
  refreshing: boolean;
  catalog?: MarketCatalogV1 | undefined;
  error?: string | undefined;
  refreshError?: string | undefined;
  selectedSlug: string | null;
  detail?: MarketPackageDetailV1 | undefined;
  detailLoading: boolean;
  detailError?: string | undefined;
  installingSlugs: ReadonlySet<string>;
  notice?: LibraryNotice | undefined;
}

const SOURCE_KEY = 'mako.market.selected-source.v1';
type SessionStorage = Pick<Storage, 'getItem' | 'setItem'>;

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException
    ? error.name === 'AbortError'
    : error instanceof Error && error.name === 'AbortError';
}

export class MarketStore {
  readonly state$: ObservableValue<MarketState>;
  private readonly storage: SessionStorage | undefined;
  private unsubscribeSources: (() => void) | undefined;
  private catalogSeq = 0;
  private detailSeq = 0;
  private catalogAbort: AbortController | undefined;
  private detailAbort: AbortController | undefined;
  private loading: Promise<void> | undefined;
  private readonly details = new Map<string, { revision: string; pending: Promise<MarketPackageDetailV1> }>();
  private readonly installingBySource = new Map<string, Set<string>>();
  private installation: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly sources: MarketSourcesStore = marketSourcesStore(),
    private readonly options: Pick<MarketRequestOptions, 'fetchImpl'> & { storage?: SessionStorage } = {},
  ) {
    this.storage = options.storage ?? (typeof window === 'undefined' ? undefined : window.sessionStorage);
    const source = this.sourceFor(this.storage?.getItem(SOURCE_KEY));
    this.state$ = new ObservableValue<MarketState>({
      sourceId: source.id,
      catalogUrl: source.catalogUrl,
      status: 'idle',
      refreshing: false,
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
    this.catalogAbort?.abort();
    this.catalogAbort = undefined;
    this.detailAbort?.abort();
    this.detailAbort = undefined;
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

    this.catalogAbort?.abort();
    const controller = new AbortController();
    this.catalogAbort = controller;
    const seq = ++this.catalogSeq;
    const promise = this.loadCatalog(source, seq, force, controller.signal).finally(() => {
      if (seq === this.catalogSeq) {
        this.loading = undefined;
        this.catalogAbort = undefined;
      }
    });
    this.loading = promise;
    return promise;
  }

  selectSource(sourceId: string): Promise<void> {
    const source = this.sourceFor(sourceId);
    if (source.id === this.state.sourceId) return this.load();
    try {
      this.storage?.setItem(SOURCE_KEY, source.id);
    } catch {
      // 会话存储不可用时仍允许在内存内切源。
    }
    this.catalogAbort?.abort();
    this.catalogAbort = undefined;
    this.detailAbort?.abort();
    this.detailAbort = undefined;
    this.catalogSeq++;
    this.detailSeq++;
    this.loading = undefined;
    this.details.clear();
    this.patch({
      sourceId: source.id,
      catalogUrl: source.catalogUrl,
      status: 'idle',
      refreshing: false,
      catalog: undefined,
      error: undefined,
      refreshError: undefined,
      selectedSlug: null,
      detail: undefined,
      detailLoading: false,
      detailError: undefined,
      installingSlugs: this.installingSetFor(source.id),
      notice: undefined,
    });
    return this.load(true);
  }

  async selectPackage(slug: string | null): Promise<void> {
    const seq = ++this.detailSeq;
    this.detailAbort?.abort();
    this.detailAbort = undefined;

    const pkg = slug ? this.state.catalog?.packages.find((entry) => entry.slug === slug) : undefined;
    if (!pkg) {
      this.patch({ selectedSlug: null, detail: undefined, detailLoading: false, detailError: undefined });
      return;
    }

    const url = pkg.links.detailApiUrl;
    const expectedSourceId = this.state.sourceId;
    let cached = this.details.get(url);
    if (cached?.revision !== pkg.revision) {
      const controller = new AbortController();
      this.detailAbort = controller;
      const pending = fetchMarketPackageDetail(url, { ...this.options, signal: controller.signal });
      cached = { revision: pkg.revision, pending };
      this.details.set(url, cached);
    }

    this.patch({ selectedSlug: pkg.slug, detail: undefined, detailLoading: true, detailError: undefined });
    try {
      const detail = await cached.pending;
      if (seq === this.detailSeq && this.state.sourceId === expectedSourceId) {
        this.patch({ detail, detailLoading: false });
      }
    } catch (error) {
      if (this.details.get(url) === cached) this.details.delete(url);
      if (isAbortError(error) || seq !== this.detailSeq || this.state.sourceId !== expectedSourceId) return;
      this.patch({ detailLoading: false, detailError: `读取效果包详情失败：${errorText(error)}` });
    } finally {
      if (seq === this.detailSeq) this.detailAbort = undefined;
    }
  }

  async install(pkg: MarketPackageSummary, components: ComponentLibraryStore): Promise<MarketInstallResult | undefined> {
    const originSourceId = this.state.sourceId;
    const snapshot: MarketPackageSummary = { ...pkg, archive: { ...pkg.archive }, media: { ...pkg.media }, links: { ...pkg.links } };
    const sourceSet = this.getOrCreateInstallingSet(originSourceId);
    if (sourceSet.has(snapshot.slug)) return undefined;
    sourceSet.add(snapshot.slug);
    if (this.state.sourceId === originSourceId) {
      this.patch({ installingSlugs: new Set(sourceSet), notice: undefined });
    }

    // 组件库的写入使用修订号，将市场安装依次交给组件库。
    const pending = this.installation.then(() => installMarketPackage(snapshot, components, this.options));
    this.installation = pending.catch(() => undefined);
    try {
      const result = await pending;
      if (this.state.sourceId === originSourceId) {
        const notice: LibraryNotice = result.createdCount > 0
          ? { level: 'info', message: `已从“${snapshot.name}”导入 ${result.createdCount} 个组件。` }
          : { level: 'warning', message: `“${snapshot.name}”没有导入任何组件。` };
        this.patch({ notice: components.state.notice ?? notice });
      }
      return result;
    } catch (error) {
      if (this.state.sourceId === originSourceId) {
        this.patch({ notice: { level: 'error', message: `安装失败：${errorText(error)}` } });
      }
      return undefined;
    } finally {
      sourceSet.delete(snapshot.slug);
      if (sourceSet.size === 0) this.installingBySource.delete(originSourceId);
      if (this.state.sourceId === originSourceId) {
        this.patch({ installingSlugs: this.installingSetFor(originSourceId) });
      }
    }
  }

  clearRefreshError(): void {
    if (this.state.refreshError) this.patch({ refreshError: undefined });
  }

  private sourceFor(id: string | null | undefined): MarketSource {
    return this.sources.state.find((source) => source.id === id) ?? OFFICIAL_MARKET_SOURCE;
  }

  private installingSetFor(sourceId: string): ReadonlySet<string> {
    const active = this.installingBySource.get(sourceId);
    return active ? new Set(active) : new Set();
  }

  private getOrCreateInstallingSet(sourceId: string): Set<string> {
    let set = this.installingBySource.get(sourceId);
    if (!set) {
      set = new Set();
      this.installingBySource.set(sourceId, set);
    }
    return set;
  }

  private async loadCatalog(source: MarketSource, seq: number, force: boolean, signal: AbortSignal): Promise<void> {
    const hasExisting = this.state.catalog !== undefined && this.state.sourceId === source.id;
    this.patch(
      hasExisting
        ? { refreshing: true, refreshError: undefined }
        : { status: 'loading', refreshing: false, error: undefined, refreshError: undefined },
    );
    let catalog: MarketCatalogV1;
    try {
      catalog = await fetchMarketCatalog(source.catalogUrl, { ...this.options, signal });
    } catch (error) {
      if (isAbortError(error) || seq !== this.catalogSeq) return;
      const message = `读取市场目录失败：${errorText(error)}`;
      if (hasExisting) {
        this.patch({ refreshing: false, refreshError: message });
      } else {
        this.patch({ status: 'failed', refreshing: false, error: message });
      }
      return;
    }
    if (seq !== this.catalogSeq || this.state.sourceId !== source.id) return;

    if (force) {
      this.details.clear();
    }

    const previousSlug = this.state.selectedSlug;
    const stillPresent = previousSlug ? catalog.packages.some((pkg) => pkg.slug === previousSlug) : false;
    this.patch({
      status: 'ready',
      refreshing: false,
      catalog,
      error: undefined,
      refreshError: undefined,
      ...(!stillPresent ? { selectedSlug: null, detail: undefined, detailLoading: false, detailError: undefined } : {}),
    });

    // 仅在详情已打开且包仍存在时刷新当前详情，不再默认自动选择首包。
    if (stillPresent && previousSlug) {
      await this.selectPackage(previousSlug);
    }
  }

  private patch(patch: Partial<MarketState>): void {
    this.state$.set({ ...this.state, ...patch });
  }
}
