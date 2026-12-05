/// <reference types="vite/client" />

import type { FileAccess, ProjectPathGrantResponse } from './protocol/jobs';

interface DesktopProjectOpenOptions {
  clientId: string;
  access?: FileAccess;
}

interface DesktopProjectFiles {
  pickOpenProject(options: DesktopProjectOpenOptions): Promise<ProjectPathGrantResponse | null>;
  pickOpenProjectDirectory(options: DesktopProjectOpenOptions): Promise<ProjectPathGrantResponse | null>;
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
  revealInFolder(options: { displayPath: string }): Promise<boolean>;
}

declare global {
  interface Window {
    makoDesktopFiles?: DesktopProjectFiles;
  }
}
