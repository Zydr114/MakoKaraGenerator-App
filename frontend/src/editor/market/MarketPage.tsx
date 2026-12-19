import type { ComponentLibraryStore } from '../library/component-library-store';
import type { MarketStore } from './market-store';

export interface MarketPageProps {
  market: MarketStore;
  components: ComponentLibraryStore;
  componentsAvailable: boolean;
  onManageSources: () => void;
  onViewInstalled: (configurationId: string) => void;
  onBack?: () => void;
}

export function MarketPage(_props: MarketPageProps) {
  return <section className="market-page" aria-label="效果市场" />;
}
