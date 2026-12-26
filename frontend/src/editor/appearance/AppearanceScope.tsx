import { useEffect, useRef } from 'react';
import type { AudioController } from '../audio/audio-controller';
import { branchName, lineTarget, targetKey, tokenTarget, type AppearanceTarget } from '../model/appearance-targets';
import { isTimed } from '../model/lyrics';
import type { EditorState } from '../session/editor-session';
import { Button } from '../ui/Button';
import { Icon } from '../ui/Icon';
import { InspectorHead } from '../workspace/panel';

interface ScopeProps {
  head: { crumbs: string[]; title: string; kind?: string };
  state: EditorState;
  targets: readonly AppearanceTarget[];
  audio: AudioController | null;
  onPick: (target: AppearanceTarget) => void;
}

/** 左侧树保留完整层级。这里仅展示同一来源中已经选过的行和它的文本单元。 */
export function AppearanceScope({ state, head, targets, audio, onPick }: ScopeProps) {
  const first = targets.length === 1 ? targets[0] : undefined;
  const tokens = useRef<HTMLDivElement>(null);
  const key = first && targetKey(first);
  useEffect(() => {
    const rail = tokens.current;
    const selected = rail?.querySelector<HTMLElement>('[aria-pressed=true]');
    if (!rail || !selected) return;
    const left = selected.offsetLeft;
    if (left < rail.scrollLeft || left + selected.offsetWidth > rail.scrollLeft + rail.clientWidth) {
      rail.scrollLeft = Math.max(0, left - (rail.clientWidth - selected.offsetWidth) / 2);
    }
  }, [key]);
  if (!first || !['branch', 'line', 'token'].includes(first.kind) || !('branchId' in first)) {
    return <InspectorHead {...head} />;
  }
  const branchId = first.branchId;
  const name = branchName(branchId, state.branches);
  const lineId = 'lineId' in first ? first.lineId : state.branchId === branchId ? state.selection?.lineId : undefined;
  const lines = state.linesByBranch[branchId] ?? [];
  const index = lines.findIndex(line => line.id === lineId);
  const line = lines[index];
  if (!line) return <InspectorHead {...head} />;
  const token = first.kind === 'token' ? line.tokens.find(t => t.id === first.tokenId) : undefined;
  const sample = token && isTimed(token) ? token : line;
  const label = first.kind === 'branch' ? `整轨 · ${lines.length} 句` : token ? `只改「${token.text}」` : '只改本句';
  const canLocate = audio && isTimed(sample) && sample.endUs > sample.startUs && sample.startUs < audio.state.durationUs;
  return (
    <header className="ihead appearance-scope" data-path={[...head.crumbs, head.title].join(' / ')}>
      <div role="group" aria-label="外观调整范围" className="as-path">
        <Button size="sm" variant={first.kind === 'branch' ? 'tonal' : 'text'} aria-pressed={first.kind === 'branch'}
          aria-label={`调整整条${name}，共 ${lines.length} 句`} onPress={() => onPick({ kind: 'branch', branchId })}>
          <span title={name}>{name}</span>
        </Button>
        <Icon name="chevron_right" />
        <Button size="sm" variant={first.kind === 'line' ? 'tonal' : 'text'} aria-pressed={first.kind === 'line'}
          aria-label={`调整第 ${index + 1} 句「${line.text}」`} onPress={() => onPick(lineTarget(line))}>
          第 {index + 1} 句
        </Button>
        {canLocate && <Button aria-label={token ? `在预览中定位「${token.text}」` : `在预览中定位第 ${index + 1} 句`}
          icon="my_location" size="sm" variant="text" onPress={() => {
            audio.pause();
            const end = Math.min(sample.endUs, audio.state.durationUs);
            audio.seek(Math.floor(sample.startUs + (end - sample.startUs) * .8));
          }}>{token ? '定位到字' : '定位本句'}</Button>}
      </div>
      <div className="as-title"><h2 className="as-line-name" title={line.text}>{line.text || '（空行）'}</h2>
        <span className="as-scope-name" title={label}>{label}</span>
      </div>
      {line.tokens.length > 0 && <div ref={tokens} className="as-words" role="group" aria-label={`第 ${index + 1} 句的文本单元`}>
        {line.tokens.map((word, n) => {
          const chosen = token?.id === word.id;
          const text = word.text.trim() || '空格';
          return <Button key={word.id} size="sm" variant={chosen ? 'filled' : 'ghost'}
            aria-pressed={chosen} aria-label={`只改「${text}」，第 ${n + 1} 个文本单元`}
            onPress={() => onPick(tokenTarget(line, word.id))}>{word.text.trim() || '␣'}</Button>;
        })}
      </div>}
    </header>
  );
}
