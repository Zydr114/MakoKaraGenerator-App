/// <reference types="vite/client" />

import type { FileAccess, ProjectPathGrantResponse } from './protocol/jobs';
import type { MarketDeepLinkInstallRequest } from './editor/market/market-types';

interface DesktopProjectOpenOptions {
  clientId: string;
  access?: FileAccess;
}

interface DesktopDataDirectories {
  current: string;
  previous: string;
  overlap: boolean;
}

interface DesktopProjectFiles {
  dataDirectories?(): Promise<DesktopDataDirectories>;
  pickOpenProject(options: DesktopProjectOpenOptions): Promise<ProjectPathGrantResponse | null>;
  pickOpenProjectDirectory(options: DesktopProjectOpenOptions): Promise<ProjectPathGrantResponse | null>;
  pickMcpImportDirectory(options: { clientId: string }): Promise<Pick<ProjectPathGrantResponse, 'handleId' | 'displayPath'> | null>;
  pickSaveProject(options: {
    clientId: string;
    defaultName?: string;
    currentPath?: string;
    title?: string;
  }): Promise<ProjectPathGrantResponse | null>;
  suggestSaveLocation(options: { defaultName?: string }): Promise<{ directory: string; filePath: string }>;
  grantInAuthorizedDirectory(options: {
    clientId: string;
    directory: string;
    fileName: string;
  }): Promise<ProjectPathGrantResponse>;
  grantDroppedProject(file: File, options: DesktopProjectOpenOptions): Promise<ProjectPathGrantResponse>;
  pickExportDirectory(): Promise<{ id: string; displayPath: string } | null>;
  writeExportFiles(options: { directoryId: string; jobId: string; clientId: string; authorization: string; projectName: string }):
    Promise<{ displayPath: string; fileCount: number }>;
  revealInFolder(options: { displayPath: string }): Promise<boolean>;
}

export interface DesktopMarketDeepLink extends MarketDeepLinkInstallRequest {}

export interface DesktopMarketProtocolStatus {
  scheme: 'makokara';
  platform: string;
  registered: boolean;
  canRegister: boolean;
  targetPath: string | null;
  detail: string;
}

export interface DesktopMarketBridge {
  consumePendingDeepLink(): Promise<DesktopMarketDeepLink | null>;
  onDeepLink(listener: (link: DesktopMarketDeepLink) => void): () => void;
  getProtocolStatus(): Promise<DesktopMarketProtocolStatus>;
  registerProtocol(): Promise<DesktopMarketProtocolStatus>;
  openExternal(url: string): Promise<void>;
}

export interface DesktopLocaleSyncPayload {
  preference: 'auto' | 'zh-CN' | 'en' | 'ja';
  locale: 'zh-CN' | 'en' | 'ja';
}

export interface DesktopLocaleBridge {
  syncLocale(payload: DesktopLocaleSyncPayload): Promise<void>;
  getLocale?(): Promise<DesktopLocaleSyncPayload | null>;
}

declare global {
  interface Window {
    makoDesktopFiles?: DesktopProjectFiles;
    makoDesktopMarket?: DesktopMarketBridge;
    makoDesktopLocale?: DesktopLocaleBridge;
  }
}
