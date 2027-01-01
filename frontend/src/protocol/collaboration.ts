import type { IsoDateTime, RequestMetadata } from './common';
import type { Micros, Revision } from './int64';

/** 相对于审片成片的归一化坐标。 */
export interface ReviewRegionDto {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ReviewNoteDto {
  annotationId: string;
  text: string;
  intent: 'change' | 'approve';
  scope: 'project' | 'line' | 'region' | 'application';
  frameIndex?: number;
  /** 闭区间的最后一帧。单帧批注不传。 */
  endFrameIndex?: number;
  region?: ReviewRegionDto;
  branchId?: string;
  lineId?: string;
  applicationId?: string;
  recipeId?: string;
  nodeId?: string;
  tokenId?: string;
  clipId?: string;
}

export interface ReviewReplyDto {
  annotationId: string;
  text: string;
  evidence?: string;
}

export interface ReviewFilmDto {
  artifactId: string;
  mimeType: 'video/mp4' | 'video/webm';
  width: number;
  height: number;
  fpsNumerator: number;
  fpsDenominator: number;
  frameCount: number;
  durationUs: Micros;
  sizeBytes: string;
  sha256: string;
  hasAudio: boolean;
}

export interface ReviewPreviewDto {
  artifactId: string;
  width: number;
  height: number;
  fpsNumerator: number;
  fpsDenominator: number;
  frameCount: number;
  durationUs: Micros;
  sourceSha256: string;
  hasAudio: boolean;
}

export interface ReviewRoundDto {
  roundId: string;
  projectRevision: Revision;
  reviewRevision: Revision;
  state: 'rendering' | 'failed' | 'pending' | 'submitted' | 'approved';
  summary: string;
  createdAtUtc: IsoDateTime;
  notes: ReviewNoteDto[];
  replies: ReviewReplyDto[];
  film?: ReviewFilmDto;
  preview?: ReviewPreviewDto;
  parentRoundId?: string;
  feedback?: string;
  error?: string;
  alignedRevision?: Revision;
  evidence?: string;
}

export interface CollaborationResponse {
  projectSessionId: string;
  projectRevision: Revision;
  rounds: ReviewRoundDto[];
  protocolVersion: '1';
}

/** HTTP 请求的可选字段允许显式 null，响应则省略。 */
export type ReviewNoteDtoInput = {
  [K in keyof ReviewNoteDto]: undefined extends ReviewNoteDto[K] ? ReviewNoteDto[K] | null : ReviewNoteDto[K];
};

export interface ReviewChangeRequest {
  roundId: string;
  expectedReviewRevision: Revision;
  action: 'start' | 'draft' | 'submit' | 'approve' | 'align' | 'reopen';
  metadata: RequestMetadata;
  notes?: ReviewNoteDtoInput[] | null;
  feedback?: string | null;
  expectedRevision?: Revision | null;
}
