import { useEffect, useRef } from 'react';
import type { ReviewNoteDto, ReviewRoundDto } from '../../protocol';
import type { EditorSession } from '../session/editor-session';
import { Button, IconButton } from '../ui/Button';
import { Segmented } from '../ui/choices';
import { TextField } from '../ui/fields';
import { useObservableSelector } from '../ui/hooks';
import { Tag } from '../ui/indicators';
import type { ReviewContent } from './review-store';

const scopeLabels = { project: '工程', line: '歌词行', application: '效果', region: '区域' } as const;
type Scope = ReviewNoteDto['scope'];
type TargetKey = 'branchId' | 'lineId' | 'applicationId' | 'recipeId';
const targetLabels: Record<TargetKey, string> = {
  branchId: '来源 ID', lineId: '歌词行 ID', applicationId: '效果应用 ID', recipeId: '配方 ID（选填）',
};

function NoteEditor({ note, onChange, session, round }: {
  note: ReviewNoteDto; onChange: (next: ReviewNoteDto) => void; session: EditorSession; round: ReviewRoundDto;
}) {
  const line = useObservableSelector(session.state$, s => s.summary.projectRevision === round.projectRevision &&
    s.linesRevision === round.projectRevision ? s.selection?.lineId : undefined);
  const setScope = (scope: Scope) => {
    const adjusted = { ...note, scope };
    if (scope !== 'line') { delete adjusted.branchId; delete adjusted.lineId; }
    if (scope !== 'application') { delete adjusted.applicationId; delete adjusted.recipeId; }
    onChange(adjusted);
  };
  const target = (key: TargetKey) => (
    <TextField key={key} label={targetLabels[key]} value={note[key] ?? ''} onChange={value => {
      const next = { ...note };
      if (value) next[key] = value;
      else delete next[key];
      onChange(next);
    }} />
  );
  return (
    <div className="review-note-fields">
      <Segmented<ReviewNoteDto['intent']> label="批注意图" value={note.intent} size="sm" stretch
        options={[{ value: 'change', label: '需修改' }, { value: 'approve', label: '保留' }]}
        onChange={intent => onChange({ ...note, intent })} />
      <TextField label="批注内容" rows={3} value={note.text} autoFocus={!note.text} placeholder="说明要改哪里，或希望保留的效果"
        onChange={text => onChange({ ...note, text })} />
      <Segmented<Scope> label="修改范围" value={note.scope} size="sm" stretch onChange={setScope}
        options={(Object.keys(scopeLabels) as Scope[]).filter(key => key !== 'region' || note.region)
          .map(value => ({ value, label: scopeLabels[value] }))} />
      {note.scope === 'line' && <>
        {line && <Button size="sm" variant="ghost" onPress={() => onChange({ ...note, branchId: session.state.branchId, lineId: line })}>
          使用工程中选中的歌词行
        </Button>}
        {target('branchId')}{target('lineId')}
      </>}
      {note.scope === 'application' && <>{target('applicationId')}{target('recipeId')}</>}
    </div>
  );
}

export function ReviewNotes({ session, round, content, editable, selectedId, onSelect, onChange, onAdd }: {
  session: EditorSession; round: ReviewRoundDto; content: ReviewContent; editable: boolean;
  selectedId: string | undefined; onSelect: (id: string | undefined, frame?: number) => void;
  onChange: (next: ReviewContent) => void; onAdd: () => void;
}) {
  const { notes, feedback } = content;
  const active = useRef<HTMLElement>(null);
  useEffect(() => { active.current?.scrollIntoView?.({ block: 'nearest' }); }, [selectedId]);
  return (
    <div className="review-notes">
      {editable ? <TextField label="本轮总体意见" rows={3} value={feedback} onChange={feedback => onChange({ ...content, feedback })}
        placeholder="整体风格、节奏、布局或下一轮的制作方式" /> : feedback && <div><strong>总体意见</strong><p>{feedback}</p></div>}
      <div className="mcp-row">
        <strong>批注 · {notes.length}</strong>
        <span className="spacer" />
        {editable && <Button size="sm" icon="add" variant="ghost" isDisabled={notes.length >= 100} onPress={onAdd}>添加批注</Button>}
      </div>
      {notes.map((note, i) => {
        const selected = note.annotationId === selectedId;
        const replies = round.replies.filter(r => r.annotationId === note.annotationId);
        return (
          <article className="review-note" ref={selected ? active : undefined} data-selected={selected || undefined} key={note.annotationId}>
            <div className="mcp-row">
              <Button size="sm" variant={selected ? 'tonal' : 'ghost'} icon={note.frameIndex === undefined ? 'edit' : 'my_location'}
                onPress={() => onSelect(note.annotationId, note.frameIndex)}>
                {i + 1} · {note.frameIndex === undefined ? scopeLabels[note.scope] : '帧 ' + note.frameIndex}
              </Button>
              <Tag tone={note.intent === 'change' ? 'warn' : 'ok'}>{note.intent === 'change' ? '需修改' : '保留'}</Tag>
              <span className="spacer" />
              {editable && <IconButton size="sm" icon="delete" label={'删除批注 ' + (i + 1)} onPress={() => {
                onChange({ ...content, notes: notes.filter(n => n !== note) });
                if (selected) onSelect(undefined);
              }} />}
            </div>
            {selected && editable ? <NoteEditor session={session} round={round} note={note} onChange={next => {
              onChange({ ...content, notes: notes.map(n => n === note ? next : n) });
            }} /> : <>
              <p>{note.text || '待填写'}</p>
              <small>{[scopeLabels[note.scope], note.branchId, note.lineId, note.applicationId, note.recipeId].filter(Boolean).join(' · ')}</small>
            </>}
            {replies.map((reply, n) => <div className="review-reply" key={n}>
              <strong>Agent 回复</strong><p>{reply.text}</p>{reply.evidence && <p>依据 · {reply.evidence}</p>}
            </div>)}
          </article>
        );
      })}
    </div>
  );
}
