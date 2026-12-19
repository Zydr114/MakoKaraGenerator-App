import { ObservableValue } from '../../client/observable';
import { normalizeCatalogUrl } from './market-sources';

const STORAGE_KEY = 'mako.market.favorites.v1';

interface StoredFavoritesV1 {
  schemaVersion: 1;
  items: Record<string, string[]>;
}

type FavoriteStorage = Pick<Storage, 'getItem' | 'setItem'>;

function keyOf(catalogUrl: string): string {
  try {
    return normalizeCatalogUrl(catalogUrl);
  } catch {
    return catalogUrl.trim();
  }
}

function readFavorites(storage: FavoriteStorage | undefined): Record<string, string[]> {
  try {
    const raw = storage?.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Partial<StoredFavoritesV1> | null;
    if (parsed?.schemaVersion !== 1 || !parsed.items || typeof parsed.items !== 'object' || Array.isArray(parsed.items)) {
      return {};
    }
    const items: Record<string, string[]> = {};
    for (const [catalogUrl, ids] of Object.entries(parsed.items)) {
      if (!Array.isArray(ids)) continue;
      const clean = Array.from(new Set(ids.filter((id): id is string => typeof id === 'string' && id.length > 0)));
      if (clean.length > 0) items[keyOf(catalogUrl)] = clean;
    }
    return items;
  } catch {
    return {};
  }
}

export class MarketFavoritesStore {
  readonly state$: ObservableValue<Readonly<Record<string, readonly string[]>>>;
  private storageWritable = true;

  constructor(private readonly storage: FavoriteStorage | undefined = typeof window === 'undefined' ? undefined : window.localStorage) {
    this.state$ = new ObservableValue<Readonly<Record<string, readonly string[]>>>(readFavorites(storage));
  }

  get state(): Readonly<Record<string, readonly string[]>> {
    return this.state$.get();
  }

  get canPersist(): boolean {
    return this.storage !== undefined && this.storageWritable;
  }

  listForSource(catalogUrl: string): readonly string[] {
    return this.state[keyOf(catalogUrl)] ?? [];
  }

  setForSource(catalogUrl: string): Set<string> {
    return new Set(this.listForSource(catalogUrl));
  }

  isSaved(catalogUrl: string, packageId: string): boolean {
    return this.listForSource(catalogUrl).includes(packageId);
  }

  toggle(catalogUrl: string, packageId: string): boolean {
    const sourceKey = keyOf(catalogUrl);
    const current = this.state[sourceKey] ?? [];
    const exists = current.includes(packageId);
    const nextList = exists ? current.filter((id) => id !== packageId) : [packageId, ...current];
    const next: Record<string, readonly string[]> = { ...this.state };
    if (nextList.length > 0) next[sourceKey] = nextList;
    else delete next[sourceKey];
    this.save(next);
    return !exists;
  }

  removeSource(catalogUrl: string): void {
    const sourceKey = keyOf(catalogUrl);
    if (!(sourceKey in this.state)) return;
    const next: Record<string, readonly string[]> = { ...this.state };
    delete next[sourceKey];
    this.save(next);
  }

  private save(items: Record<string, readonly string[]>): void {
    this.state$.set(items);
    if (!this.storage) return;
    try {
      const payload: StoredFavoritesV1 = {
        schemaVersion: 1,
        items: Object.fromEntries(Object.entries(items).map(([key, list]) => [key, [...list]])),
      };
      this.storage.setItem(STORAGE_KEY, JSON.stringify(payload));
      this.storageWritable = true;
    } catch {
      this.storageWritable = false;
    }
  }
}

let sharedFavorites: MarketFavoritesStore | undefined;

export function marketFavoritesStore(): MarketFavoritesStore {
  return sharedFavorites ??= new MarketFavoritesStore();
}
