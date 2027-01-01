import { useEffect, useRef } from 'react';
import type { ReviewNoteDto, ReviewRoundDto } from '../../protocol';
import type { AppearanceTarget } from '../model/appearance-targets';
import type { EditorSession } from '../session/editor-session';
import { Button, IconButton } from '../ui/Button';
import { Segmented } from '../ui/choices';
import { TextField } from '../ui/fields';
import { Tag } from '../ui/indicators';
import type { PausedFrame } from './AnnotationPreview';
import { matchesReviewSource, type ReviewContent } from './review-store';

const scopeLabels = { project: '工程', line: '歌词行', application: '效果', region: '区域' } as const;

/** 只绑定唯一的明确选择。来源与歌词行始终成对，片段、节点由各自的对象标识定位。 */
export function bindNote(note: ReviewNoteDto, target: AppearanceTarget | undefined): ReviewNoteDto {
  const { annotationId, text, intent, frameIndex, endFrameIndex, region } = note;
  const base: ReviewNoteDto = {
    annotationId, text, intent, scope: region ? 'region' : 'project',
    ...(frameIndex !== undefined && { frameIndex }), ...(endFrameIndex !== undefined && { endFrameIndex }), ...(region && { region }),
  };
  switch (target?.kind) {
    case 'line':
    case 'token':
      return { ...base, scope: 'line', branchId: target.branchId, lineId: target.lineId,
        ...(target.kind === 'token' && { tokenId: target.tokenId }) };
    case 'clip': return { ...base, clipId: target.clipId };
    case 'node': return { ...base, nodeId: target.nodeId };
    default: return base;
  }
}

function targetLabel(session: EditorSession, note: ReviewNoteDto, current: boolean) {
  if (note.nodeId) return '编排对象';
  if (note.clipId) return '片段';
  if (note.lineId && note.branchId) {
    const line = current && session.linesOf(note.branchId).find(l => l.id === note.lineId);
    const text = line && (note.tokenId ? line.tokens.find(t => t.id === note.tokenId)?.text : line.text);
    return (note.tokenId ? '歌词字' : '歌词行') + (text ? ' · ' + text : '');
  }
  return scopeLabels[note.scope];
}

export function ReviewNotes({ session, target, round, content, current, editable, selectedId, matchingId, pausedFrame, onSelect, onChange, onAdd }: {
  session: EditorSession; target: AppearanceTarget | undefined; round: ReviewRoundDto; content: ReviewContent; current: boolean; editable: boolean;
  pausedFrame: PausedFrame | undefined;
  matchingId: string | undefined;
  selectedId: string | undefined; onSelect: (id: string | undefined, frame?: number) => void;
  onChange: (next: ReviewContent) => void; onAdd?: (() => void) | undefined;
}) {
  const { notes, feedback } = content;
  const active = useRef<HTMLElement>(null);
  useEffect(() => { active.current?.scrollIntoView?.({ block: 'nearest' }); }, [selectedId]);
  return (
    <div className="review-notes">
      {editable ? <TextField label="总体意见" rows={2} value={feedback} onChange={feedback => onChange({ ...content, feedback })}
        placeholder="风格、节奏或下一轮的制作方式" /> : feedback && <div><strong>总体意见</strong><p>{feedback}</p></div>}
      <div className="mcp-row">
        <strong>批注 · {notes.length}</strong>
        <span className="spacer" />
        {onAdd && <Button size="sm" icon="add" variant="ghost" isDisabled={notes.length >= 100} onPress={onAdd}>添加批注</Button>}
      </div>
      {notes.map((note, i) => {
        const selected = note.annotationId === selectedId;
        const replies = round.replies.filter(r => r.annotationId === note.annotationId);
        const update = (next: ReviewNoteDto) => onChange({ ...content, notes: notes.map(n => n === note ? next : n) });
        const associated = note.lineId || note.clipId || note.nodeId || note.applicationId;
        return (
          <article className="review-note" ref={selected ? active : undefined} data-selected={selected || undefined} key={note.annotationId}>
            <div className="mcp-row">
              <Button size="sm" variant={selected ? 'tonal' : 'ghost'} icon={note.frameIndex === undefined ? 'edit' : 'my_location'}
                {...(note.endFrameIndex !== undefined && { 'aria-label': '定位起点' })}
                onPress={() => onSelect(note.annotationId, note.frameIndex)}>
                {i + 1} · {note.frameIndex === undefined ? '批注' : '帧 ' + note.frameIndex}
              </Button>
              {note.endFrameIndex !== undefined && <Button size="sm" variant={selected ? 'tonal' : 'ghost'}
                aria-label="定位终点" onPress={() => onSelect(note.annotationId, note.endFrameIndex)}>
                至帧 {note.endFrameIndex}
              </Button>}
              {(!selected || !editable) && <Tag tone={note.intent === 'change' ? 'warn' : 'ok'}>{note.intent === 'change' ? '需修改' : '保留'}</Tag>}
              <span className="spacer" />
              {editable && <IconButton size="sm" icon="delete" label={'删除批注 ' + (i + 1)} onPress={() => {
                onChange({ ...content, notes: notes.filter(n => n !== note) });
                if (selected) onSelect(undefined);
              }} />}
            </div>
            <small aria-live={selected ? 'polite' : undefined}>{matchingId === note.annotationId ? '正在识别歌词行…'
              : !associated && note.region ? '区域 · 未关联歌词' : targetLabel(session, note, current)}</small>
            {selected && editable ? <>
              <TextField label="批注内容" rows={3} value={note.text} autoFocus={!note.text} placeholder="哪里需要调整或保留？"
                onChange={text => update({ ...note, text })} />
              {current && <NoteRange note={note} paused={pausedFrame} update={update} />}
              <Segmented<ReviewNoteDto['intent']> label="批注意图" value={note.intent} size="sm" stretch
                options={[{ value: 'change', label: '需修改' }, { value: 'approve', label: '保留' }]}
                onChange={intent => update({ ...note, intent })} />
              <div className="mcp-row">
                {target && target.kind !== 'project' && target.kind !== 'branch' && current &&
                  <Button size="sm" variant="ghost" onPress={() => {
                    if (matchesReviewSource(round, session.latestRevision)) update(bindNote(note, target));
                  }}>关联选中项</Button>}
                {associated && <Button size="sm" variant="ghost" onPress={() => update(bindNote(note, undefined))}>取消关联</Button>}
              </div>
            </> : <p>{note.text || '待填写'}</p>}
            {replies.map((reply, n) => <div className="review-reply" key={n}>
              <strong>Agent 回复</strong><p>{reply.text}</p>
            </div>)}
          </article>
        );
      })}
    </div>
  );
}

function NoteRange({ note, paused, update }: {
  note: ReviewNoteDto; paused: PausedFrame | undefined; update: (next: ReviewNoteDto) => void;
}) {
  const start = note.frameIndex, end = note.endFrameIndex;
  return <div className="mcp-row" role="group" aria-label="用暂停画面调整批注范围">
    <Button size="sm" isDisabled={!paused || paused.frame === start || (end !== undefined && paused.frame >= end)}
      onPress={() => {
        // 起点已改变，原帧命中的歌词不一定仍在此处。保留区域和文字，可重新关联选中项。
        if (paused?.stillCurrent()) update(bindNote({ ...note, frameIndex: paused.frame }, undefined));
      }}>设为起点</Button>
    <Button size="sm" isDisabled={!paused || start === undefined || paused.frame <= start || paused.frame === end}
      onPress={() => { if (paused?.stillCurrent()) update({ ...note, endFrameIndex: paused.frame }); }}>设为终点</Button>
    {end !== undefined && <Button size="sm" variant="ghost" isDisabled={!paused}
      onPress={() => {
        if (!paused?.stillCurrent()) return;
        const next = { ...note };
        delete next.endFrameIndex;
        update(next);
      }}>恢复单帧</Button>}
  </div>;
}
