import type { MarketFilterSelection, MarketSortMode } from './market-query';

export type MarketTab = 'discover' | 'all' | 'saved';

export interface MarketSourceViewState {
  tab: MarketTab;
  query: string;
  sort: MarketSortMode;
  filters: MarketFilterSelection;
  collectionIndex: number;
  filtersCollapsed: boolean;
  scrollTop: number;
}

export function createEmptyViewFilters(): MarketFilterSelection {
  return {
    uses: [],
    looks: [],
    format: [],
    transparentSafe: [],
    exp: [],
    req: [],
    installed: [],
  };
}

export function createDefaultSourceViewState(): MarketSourceViewState {
  return {
    tab: 'discover',
    query: '',
    sort: 'auto',
    filters: createEmptyViewFilters(),
    collectionIndex: 0,
    filtersCollapsed: false,
    scrollTop: 0,
  };
}

/** 按规范化目录 URL 隔离的会话内市场视图状态。 */
export class MarketViewStateStore {
  private readonly states = new Map<string, MarketSourceViewState>();

  get(catalogUrl: string): MarketSourceViewState {
    let state = this.states.get(catalogUrl);
    if (!state) {
      state = createDefaultSourceViewState();
      this.states.set(catalogUrl, state);
    }
    return state;
  }

  patch(catalogUrl: string, update: Partial<MarketSourceViewState>): MarketSourceViewState {
    const next = { ...this.get(catalogUrl), ...update };
    this.states.set(catalogUrl, next);
    return next;
  }
}

/** 确保整页同一时刻最多只有一段市场预览视频在播放。 */
export class MarketVideoCoordinator {
  private activeId: string | null = null;
  private stopActive: (() => void) | null = null;

  claim(id: string, stop: () => void): void {
    if (this.activeId && this.activeId !== id) {
      const previousStop = this.stopActive;
      this.activeId = null;
      this.stopActive = null;
      previousStop?.();
    }
    this.activeId = id;
    this.stopActive = stop;
  }

  release(id: string): void {
    if (this.activeId === id) {
      this.activeId = null;
      this.stopActive = null;
    }
  }

  stopAll(): void {
    const previousStop = this.stopActive;
    this.activeId = null;
    this.stopActive = null;
    previousStop?.();
  }
}
