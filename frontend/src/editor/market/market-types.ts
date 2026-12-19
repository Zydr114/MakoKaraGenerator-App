export type MarketCategoryId = 'controller' | 'graph' | 'material' | 'hybrid';

export interface MarketCategoryMeta {
  id: MarketCategoryId;
  label: string;
  shortLabel: string;
  description: string;
}

export interface MarketTaxonomyTerm {
  label: string;
  aliases: string[];
}

export interface MarketTaxonomy {
  uses: Record<string, MarketTaxonomyTerm>;
  looks: Record<string, MarketTaxonomyTerm>;
}

export interface MarketCollection {
  id: string;
  title: string;
  summary: string;
  slugs: string[];
}

export interface MarketAuthor {
  name: string;
  url?: string;
}

export interface MarketParameter {
  id: string;
  label: string;
  type: string;
  default?: unknown;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  values?: { value: string; label: string }[];
  description?: string;
}

export interface MarketExport {
  id: string;
  kind: 'controller' | 'graph' | 'material' | 'unknown';
  name: string;
  entryType?: string;
  graph?: string;
  bindingKinds?: string[];
  regions?: string[];
  coverageMode?: string;
  parameters?: string[];
  outputs?: { id: string; kind: string; target: string; requires?: string[] }[];
}

export interface MarketEmitter {
  id: string;
  kind: string;
  maxLifetimeUs: number;
}

export interface MarketFile {
  path: string;
  role: string;
  sizeBytes: number;
  sha256: string;
}

export interface MarketPackageSummary {
  slug: string;
  packageId: string;
  name: string;
  subtitle?: string | null;
  summary: string;
  version: string;
  revision: string;
  packageVersion: number;
  sdkVersion: string;
  shaderProfile: string;
  category: MarketCategoryId;
  tags: string[];
  uses?: string[];
  looks?: string[];
  author: MarketAuthor;
  license: string;
  featured?: boolean;
  featuredOrder?: number;
  verified: boolean;
  verifiedAt?: string | null;
  transparentSafe: boolean;
  requires: string[];
  exportKinds: string[];
  parameterCount: number;
  lineExitDurationUs?: number;
  recommendedFor?: string[];
  media: {
    coverUrl: string | null;
    previewVideoUrl: string | null;
    transparentPreviewVideoUrl: string | null;
  };
  archive: {
    fileName: string;
    url: string;
    sizeBytes: number;
    sha256: string;
  };
  links: {
    detailPageUrl: string;
    detailApiUrl: string;
    sourceUrl: string;
    installUri: string;
  };
}

export interface MarketCatalogV1 {
  schemaVersion: 1;
  marketId: string;
  name: string;
  description: string;
  generatedAt: string;
  siteUrl: string;
  apiBaseUrl: string;
  repositoryUrl: string;
  sdkCompatibility: { packageVersion: number; minSdkVersion: string };
  categories: MarketCategoryMeta[];
  taxonomy?: MarketTaxonomy;
  collections?: MarketCollection[];
  totalCount: number;
  packages: MarketPackageSummary[];
}

export interface MarketPackageDetailV1 extends MarketPackageSummary {
  schemaVersion: 1;
  description: string | null;
  previewNotes: string | null;
  emitters: MarketEmitter[];
  exports: MarketExport[];
  parameters: MarketParameter[];
  files: MarketFile[];
  readmeMarkdown: string | null;
}

export interface MarketSource {
  id: string;
  name: string;
  catalogUrl: string;
  official: boolean;
}

export interface MarketDeepLinkInstallRequest {
  kind: 'market-install';
  catalogUrl: string;
  packageId: string;
  slug: string;
}
