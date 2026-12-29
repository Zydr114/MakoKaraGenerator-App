import { useMemo, useRef, type ReactNode } from 'react';
import type { MakoClient } from '../../client';
import type { AudioController } from '../audio/audio-controller';
import { renderDevice } from '../connection';
import { captureFrame, FrameSource, type FrameInput } from '../preview/frame-source';
import { previewTimeUs } from '../preview/PreviewPanel';
import { fitPreviewSize } from '../preview/preview-controller';
import { projectPalette } from '../model/color-palette';
import { formatColor } from '../model/settings';
import { ProjectColors } from '../ui/ColorPalette';
import { useObservableShallow } from '../ui/hooks';
import type { EditorSession } from './editor-session';

export function ProjectColorSources({ client, session, audio, children }: {
  client: MakoClient; audio: AudioController | null; session: EditorSession | null; children: ReactNode;
}) {
  return session ? <ConnectedColors client={client} session={session} audio={audio}>{children}</ConnectedColors> : children;
}

function ConnectedColors({ client, session, audio, children }: {
  client: MakoClient; audio: AudioController | null; session: EditorSession; children: ReactNode;
}) {
  const { revision, performers } = useObservableShallow(session.state$, state => ({
    revision: state.summary.projectRevision, performers: state.performers,
  }));
  const source = useRef<FrameInput | null>(null);
  const sources = useMemo(() => ({
    identity: JSON.stringify([session.projectSessionId, revision]),
    capture: captureFrame(client, session, () => source.current, () => ({
      timeUs: previewTimeUs(audio), backend: renderDevice.choice().request,
      size: fitPreviewSize(session.state.settings?.canvasWidth, session.state.settings?.canvasHeight),
    })),
    performers: performers.map(p => ({ name: p.name, hex: formatColor(p.color) })),
    ...(session.supports('project-sessions.colors.read') && {
      project: projectPalette(session.projectSessionId, revision, signal => client.projects.colors(session.projectSessionId, revision, signal)),
    }),
  }), [session, client, audio, revision, performers]);
  return <FrameSource value={source}><ProjectColors value={sources}>{children}</ProjectColors></FrameSource>;
}
