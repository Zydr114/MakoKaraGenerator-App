import type { IsoDateTime, RequestMetadata } from './common';
import type { Revision } from './int64';

/** GUI 管理的工程授权摘要。凭证只在创建回执中返回。 */
export interface McpGrantDto {
  grantId: string;
  projectSessionId: string;
  allowEdit: boolean;
  attached: boolean;
  expiresAtUtc: IsoDateTime;
  checkpointCount: number;
  paused: boolean;
  /** 最近一次由此授权实际改变的工程修订。 */
  lastEditRevision?: Revision;
  local: boolean;
  allowLibrary: boolean;
  allowSave: boolean;
  allowNetwork: boolean;
  allowImportDirectory: boolean;
  endpoint?: string;
  activeRoundId?: string;
  pendingRequest?: McpUserRequestDto;
}

export type McpUserAction = 'new' | 'open' | 'recover' | 'recent' | 'close' | 'shareDraft';
export interface McpUserRequestDto {
  requestId: string;
  projectRevision: Revision;
  action: McpUserAction;
}

export interface McpUserResponseRequest {
  pendingRequestId: string;
  accept: boolean;
  metadata: RequestMetadata;
  draftId?: string | null;
  expectedDraftRevision?: string | null;
}

export interface McpStatusResponse {
  grants: McpGrantDto[];
  port: number;
  protocolVersion: '1';
}

export interface McpCreateGrantRequest {
  projectSessionId: string;
  allowEdit: boolean;
  metadata: RequestMetadata;
  local?: boolean;
  allowLibrary?: boolean;
  allowSave?: boolean;
  allowNetwork?: boolean;
  saveTargetHandleId?: string | null;
  importDirectoryHandleId?: string | null;
  port?: number | null;
}

export interface McpPauseRequest {
  paused: boolean;
  metadata: RequestMetadata;
}

export interface McpCreateGrantResponse {
  grant: McpGrantDto;
  /** 仅用于 endpoint，禁止记录或持久化到工程。本机免令牌授权返回空字符串。 */
  token: string;
  endpoint: string;
  protocolVersion: '1';
}
