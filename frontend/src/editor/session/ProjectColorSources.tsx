import { useMemo, type ReactNode } from 'react';
import type { MakoClient } from '../../client';
import { projectPalette } from '../model/color-palette';
import { formatColor } from '../model/settings';
import { ProjectColors } from '../ui/ColorPalette';
import { useObservableShallow } from '../ui/hooks';
import type { EditorSession } from './editor-session';

export function ProjectColorSources({ client, session, children }: {
  client: MakoClient; session: EditorSession | null; children: ReactNode;
}) {
  return session ? <ConnectedColors client={client} session={session}>{children}</ConnectedColors> : children;
}

function ConnectedColors({ client, session, children }: {
  client: MakoClient; session: EditorSession; children: ReactNode;
}) {
  const { revision, performers } = useObservableShallow(session.state$, state => ({
    revision: state.summary.projectRevision, performers: state.performers,
  }));
  const sources = useMemo(() => ({
    identity: JSON.stringify([session.projectSessionId, revision]),
    performers: performers.map(p => ({ name: p.name, hex: formatColor(p.color) })),
    ...(session.supports('project-sessions.colors.read') && {
      project: projectPalette(session.projectSessionId, revision, signal => client.projects.colors(session.projectSessionId, revision, signal)),
    }),
  }), [session, client, revision, performers]);
  return <ProjectColors value={sources}>{children}</ProjectColors>;
}
