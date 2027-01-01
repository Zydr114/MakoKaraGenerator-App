import type { IsoDateTime, RequestMetadata } from './common';

/** GUI 管理的工程授权摘要。凭证只在创建回执中返回。 */
export interface McpGrantDto {
  grantId: string;
  projectSessionId: string;
  allowEdit: boolean;
  attached: boolean;
  expiresAtUtc: IsoDateTime;
  checkpointCount: number;
}

export interface McpStatusResponse {
  grants: McpGrantDto[];
  protocolVersion: '1';
}

export interface McpCreateGrantRequest {
  projectSessionId: string;
  allowEdit: boolean;
  metadata: RequestMetadata;
}

export interface McpCreateGrantResponse {
  grant: McpGrantDto;
  /** 仅用于 endpoint，禁止记录或持久化到工程。 */
  token: string;
  endpoint: string;
  protocolVersion: '1';
}
