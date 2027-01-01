import { useLayoutEffect, useState } from 'react';
import type { ReviewNoteDto, ReviewPreviewDto, ReviewRoundDto, Revision } from '../../protocol';
import { client, renderDevice } from '../connection';
import { resolveProjectPreviewDevice } from '../model/render-device';
import { TIME_GEOMETRY } from '../orchestration/scene-measurement';
import { fitPreviewSize } from '../preview/preview-controller';
import type { EditorSession } from '../session/editor-session';
import type { PausedFrame } from './AnnotationPreview';
import { frameTimeUs, reviewLineAt, type VideoPoint } from './review-geometry';
import { matchesReviewSource, type ReviewStore } from './review-store';

interface Candidate {
  roundId: string;
  preview: ReviewPreviewDto;
  revision: Revision;
  note: ReviewNoteDto;
  point: VideoPoint | undefined;
}

function unchanged(candidate: Candidate, note: ReviewNoteDto | undefined) {
  return note?.annotationId === candidate.note.annotationId && note.region === candidate.note.region &&
    note.frameIndex === candidate.note.frameIndex && note.scope === 'region' && !note.clipId && !note.nodeId;
}

/** 先写入区域再按需测量，不阻塞输入。每次只补全仍在编辑的原批注，不追写已经保存的草稿。 */
export function useReviewLineMatch(session: EditorSession, store: ReviewStore | undefined, round: ReviewRoundDto | undefined,
  paused: PausedFrame | undefined, selected: ReviewNoteDto | undefined) {
  const [match, setMatch] = useState<Candidate>();
  const active = !!match && round?.roundId === match.roundId && round.preview?.artifactId === match.preview.artifactId
    && session.latestRevision === match.revision && unchanged(match, selected);
  useLayoutEffect(() => {
    if (!match) return;
    const { roundId, preview, revision } = match;
    const { annotationId, region, frameIndex } = match.note;
    if (!active || !store || !region || frameIndex === undefined || paused?.frame !== frameIndex ||
        !paused.stillCurrent() || !session.supports(TIME_GEOMETRY)) {
      setMatch(undefined);
      return;
    }
    const request = new AbortController();
    const { preference, backends } = renderDevice.state;
    const { renderBackend } = resolveProjectPreviewDevice(preference, backends,
      !!window.makoDesktopPreview && session.supports('preview.gpu-streams'));
    const timeUs = String(frameTimeUs(preview, frameIndex));
    const read = async () => {
      const response = await client.projects.measureScene(session.projectSessionId, {
        mode: 'time', timeUs, expectedRevision: revision, geometryOnly: true, alphaMode: 'opaque',
        ...fitPreviewSize(preview.width, preview.height, { width: 320, height: 180 }),
        ...(renderBackend && { renderBackend }),
      }, request.signal);
      if (request.signal.aborted || !paused.stillCurrent() || session.latestRevision !== revision ||
          response.projectSessionId !== session.projectSessionId || response.projectRevision !== revision ||
          response.measurement.timeUs !== timeUs || response.measurement.samplingProfile !== 'time-geometry-v1') return;
      const hit = reviewLineAt(response.measurement, region, match.point);
      if (!hit) return;
      const state = store.state$.get();
      const head = state.data?.rounds[0];
      if (!head || head.roundId !== roundId || head.preview?.artifactId !== preview.artifactId ||
          head.state !== 'pending' || !matchesReviewSource(head, revision)) return;
      const draft = state.drafts.get(head.roundId);
      if (!draft || draft.base !== head.reviewRevision) return;
      const note = draft.notes.find(n => n.annotationId === annotationId);
      if (!unchanged(match, note)) return;
      store.edit(head, { ...draft, notes: draft.notes.map(n => n === note ? { ...n, ...hit, scope: 'line' } : n) });
    };
    // 测量不可用时保留纯区域意见，用户仍能手动关联。
    const resumeSave = store.waitForLineMatch(roundId);
    void read().catch(() => {}).finally(() => {
      resumeSave();
      if (!request.signal.aborted) setMatch(undefined);
    });
    return () => { request.abort(); resumeSave(); };
  }, [match, active, paused, session, store]);
  const findLine = (note: ReviewNoteDto, point?: VideoPoint) => {
    if (round?.preview) setMatch({ note, point, roundId: round.roundId, preview: round.preview, revision: session.latestRevision });
  };
  return { matchingId: match?.note.annotationId, findLine };
}
