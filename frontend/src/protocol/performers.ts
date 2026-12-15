import type { StyleColor } from './style';

export interface PerformerDto {
  id: string;
  name: string;
  color: StyleColor;
}

export interface PerformersReadModel {
  /** JSON Int64 number. 匹配请求中精确的 expectedRevision。 */
  revision: number;
  performers: PerformerDto[];
}

export type PerformerTarget =
  | { kind: 'branch'; branchId: string }
  | { kind: 'line'; branchId: string; lineId: string }
  | { kind: 'token'; branchId: string; lineId: string; tokenId: string };

export type PerformerCommand =
  | { type: 'performers.add'; id?: string; name: string; color: StyleColor }
  | ({ type: 'performers.update'; performerId: string } & (
    | { name: string; color?: StyleColor }
    | { name?: string; color: StyleColor }
  ))
  | { type: 'performers.reorder'; performerIds: string[] }
  | { type: 'performers.remove'; performerId: string };

export type SetLyricPerformersCommand = { type: 'lyrics.setPerformers'; targets: PerformerTarget[] } & (
  | { mode: 'inherit' | 'clear'; performerIds?: never }
  | { mode: 'set' | 'add' | 'remove' | 'toggle'; performerIds: string[] }
);
