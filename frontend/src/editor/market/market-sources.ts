import { ObservableValue } from '../../client/observable';
import type { MarketSource } from './market-types';

export const OFFICIAL_MARKET_SITE_URL = 'https://mkfx.talium.site';
export const OFFICIAL_MARKET_CATALOG_URL = `${OFFICIAL_MARKET_SITE_URL}/api/v1/catalog.json`;
export const OFFICIAL_MARKET_SOURCE: MarketSource = {
  id: 'official',
  name: '官方 MKFX 市场',
  catalogUrl: OFFICIAL_MARKET_CATALOG_URL,
  official: true,
};

const STORAGE_KEY = 'mako.market.sources.v1';
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

export function normalizeCatalogUrl(input: string): string {
  const raw = input.trim();
  if (!raw || /^[/?#\\]/.test(raw)) throw new Error('请输入有效的市场地址。');

  const hostWithPort = /^(?:localhost|[^/?#:]+\.[^/?#:]+):\d+(?:[/?#]|$)/i.test(raw);
  const hasScheme = !hostWithPort && /^[a-z][a-z\d+.-]*:/i.test(raw);
  const bareLoopback = /^(?:localhost|127\.0\.0\.1|\[::1\])(?:[:/?#]|$)/i.test(raw);
  let url: URL;
  try {
    url = new URL(hasScheme ? raw : `${bareLoopback ? 'http' : 'https'}://${raw}`);
  } catch {
    throw new Error('请输入有效的市场地址。');
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname))) {
    throw new Error('市场地址须使用 HTTPS，本机回环地址可以使用 HTTP。');
  }
  if (url.username || url.password) throw new Error('市场地址不能包含用户名或密码。');
  if (!url.pathname.endsWith('.json')) {
    url.pathname = `${url.pathname.replace(/\/+$/, '')}/api/v1/catalog.json`;
  }
  return url.href;
}

export function isOfficialCatalogUrl(catalogUrl: string): boolean {
  try {
    return normalizeCatalogUrl(catalogUrl) === OFFICIAL_MARKET_CATALOG_URL;
  } catch {
    return false;
  }
}

type SourceStorage = Pick<Storage, 'getItem' | 'setItem'>;

function readCustomSources(storage: SourceStorage | undefined): MarketSource[] {
  try {
    const saved = JSON.parse(storage?.getItem(STORAGE_KEY) ?? '[]') as MarketSource[];
    return Array.isArray(saved) ? saved.filter((source) => source?.official === false && source.id !== OFFICIAL_MARKET_SOURCE.id) : [];
  } catch {
    return [];
  }
}

export class MarketSourcesStore {
  readonly state$: ObservableValue<readonly MarketSource[]>;

  constructor(private readonly storage: SourceStorage | undefined = typeof window === 'undefined' ? undefined : window.localStorage) {
    this.state$ = new ObservableValue<readonly MarketSource[]>([OFFICIAL_MARKET_SOURCE, ...readCustomSources(storage)]);
  }

  get state(): readonly MarketSource[] {
    return this.state$.get();
  }

  add(inputUrl: string, customName?: string): MarketSource {
    const catalogUrl = normalizeCatalogUrl(inputUrl);
    if (this.state.some((source) => source.catalogUrl === catalogUrl)) throw new Error('该市场源已存在。');
    const source: MarketSource = {
      id: crypto.randomUUID(),
      name: customName?.trim() || new URL(catalogUrl).hostname,
      catalogUrl,
      official: false,
    };
    this.save([...this.state, source]);
    return source;
  }

  remove(id: string): void {
    const next = this.state.filter((source) => source.official || source.id !== id);
    if (next.length !== this.state.length) this.save(next);
  }

  private save(sources: readonly MarketSource[]): void {
    this.storage?.setItem(STORAGE_KEY, JSON.stringify(sources.slice(1)));
    this.state$.set(sources);
  }
}

let installed: MarketSourcesStore | undefined;

export function marketSourcesStore(): MarketSourcesStore {
  return installed ??= new MarketSourcesStore();
}
