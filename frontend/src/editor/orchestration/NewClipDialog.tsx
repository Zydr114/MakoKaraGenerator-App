import { useState } from 'react';
import type { OrchestrationProgram, Revision } from '../../protocol';
import type { EditorLine } from '../model/lyrics';
import { clipCreateBlock, containersOf, defaultClipContainer, linesBetween, nodeName, roleText, type LineRange, type OrchestrationModel } from '../model/orchestration';
import { formatTime } from '../model/time';
import { Button } from '../ui/Button';
import { Select, TextField } from '../ui/fields';
import { FormDialog } from '../ui/FormDialog';
import { Note } from '../workspace/panel';
import type { NewClip } from './orchestration-store';

/** 句号输入：正整数，否则 NaN（linesBetween 判为无效）。 */
export const parseLineNumber = (text: string) => (/^\s*\d+\s*$/.test(text) ? Number(text) : NaN);

/** 句号范围无效时的原因。 */
export const rangeInvalidText = (count: number) => `范围无效：请填 1～${count} 之间的句号，起句不晚于止句。`;

/** 片段的范围：“从第 [a] 句到第 [b] 句”，下面写句数、时间、首尾句文字。新建片段与调整句子（§15.3）共用。 */
export function ClipRangeFields(props: { first: string; last: string; lines: readonly EditorLine[]; onFirst: (value: string) => void; onLast: (value: string) => void }) {
  const { lines } = props;
  const a = parseLineNumber(props.first);
  const b = parseLineNumber(props.last);
  const valid = linesBetween(lines, a, b) !== undefined;
  const firstLine = valid ? lines[a - 1] : undefined;
  const lastLine = valid ? lines[b - 1] : undefined;
  return (
    <>
      <div className="clip-range">
        <TextField label="从第" labelPlacement="side" suffix="句" value={props.first} onChange={props.onFirst} ariaLabel="起句" />
        <TextField label="到第" labelPlacement="side" suffix="句" value={props.last} onChange={props.onLast} ariaLabel="止句" />
        <span className="faint">共 {lines.length} 句</span>
      </div>
      {firstLine && lastLine && (
        <Note className="clip-range-lines">
          {b - a + 1} 句
          {firstLine.startUs !== undefined && lastLine.endUs !== undefined ? ` · ${formatTime(firstLine.startUs)}～${formatTime(lastLine.endUs)}` : ''} · 「{firstLine.text}」
          {b > a ? `～「${lastLine.text}」` : ''}
        </Note>
      )}
    </>
  );
}

/**
 * 新建片段（G19-B，W4 设计 §11.2）：连续几句、目标容器、可选名称。提交前就地写明不能创建的原因；
 * 后端拒绝时原因也写在对话框里，对话框不关闭。
 */
export function NewClipDialog(props: {
  open: boolean;
  picture?: boolean;
  branchName: string;
  revision: Revision;
  model: OrchestrationModel | undefined;
  program: OrchestrationProgram | undefined;
  lines: readonly EditorLine[];
  /** 时间轴上选中的句子，只有连续选区才预填。 */
  range: LineRange | undefined;
  busy: boolean;
  /** 返回后端拒绝的原因；成功时返回 undefined，由调用方关闭对话框。 */
  onCreate: (clip: NewClip, range: { first: number; last: number }) => Promise<string | undefined>;
  onClose: () => void;
}) {
  const { model, program, lines, revision, range } = props;
  const [first, setFirst] = useState('1');
  const [last, setLast] = useState('1');
  const [containerId, setContainerId] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState<string | undefined>();
  // 用打开时的编排和选区校验范围，避免异步刷新后用旧句号选中另一段。
  const [opened, setOpened] = useState<{ revision: Revision; program: typeof program; range: LineRange | undefined }>();
  const disjoint = range && !range.contiguous ? range : undefined;
  const manual = props.picture && !range;
  const containers = model && program ? containersOf(model, program) : [];
  if (props.open !== !!opened) {
    setOpened(props.open ? { revision, program, range } : undefined);
    if (props.open) {
      setFirst(disjoint || manual ? '' : String(range?.first ?? 1));
      setLast(disjoint || manual ? '' : String(range?.last ?? 1));
      // 在画面页建段时沿用所属布局，用户明确更改后才切换容器。
      const current = props.picture && containers.find(n => n.id === program?.defaultContainerId);
      setContainerId((current && current.id) || (model && program && defaultClipContainer(model, program)) || '');
      setName('');
      setError(undefined);
    }
  }

  const a = parseLineNumber(first);
  const b = parseLineNumber(last);
  const lineIds = linesBetween(lines, a, b);
  const stale = !!opened && (
    opened.revision !== revision || opened.program !== program || opened.range?.count !== range?.count ||
    opened.range?.lineIds.some((id, i) => range?.lineIds[i] !== id)
  );
  const block = (() => {
    if (stale) return '工程或选区已变化，请重新打开新建片段，核对最新范围。';
    if (!program) return '这个来源还没有编排程序。';
    if ((manual || disjoint) && (!first || !last)) return undefined;
    return lineIds ? clipCreateBlock(program, lines, lineIds) : rangeInvalidText(lines.length);
  })();
  const container = containers.find((n) => n.id === containerId);

  // 改了输入就去掉上一次后端拒绝的原因。
  const edit = (set: (value: string) => void) => (value: string) => {
    set(value);
    setError(undefined);
  };

  const submit = async () => {
    if (block || !lineIds || !container || props.busy) return;
    setError(undefined);
    const failure = await props.onCreate({ lineIds, containerId: container.id, name }, { first: a, last: b });
    if (failure) setError(failure);
  };

  return (
    <FormDialog
      open={props.open}
      headline={`新建片段 · ${props.branchName}`}
      submitText="创建片段"
      submitDisabled={!!block || !container || !lineIds}
      busy={props.busy}
      onSubmit={() => void submit()}
      onClose={props.onClose}
      className="orch-dialog new-clip"
    >
      {disjoint && !stale && !lineIds && (
        <div className="layout-alert">
          <span>已选 {disjoint.count} 句，片段需要连续段。可手动填写起止句。</span>
          <Button
            variant="text"
            size="sm"
            isDisabled={props.busy}
            onPress={() => {
              setFirst(String(disjoint.first));
              setLast(String(disjoint.last));
              setError(undefined);
            }}
          >
            扩展到第 {disjoint.first}–{disjoint.last} 句，含中间 {disjoint.last - disjoint.first + 1 - disjoint.count} 句
          </Button>
        </div>
      )}
      {manual && !stale && (!first || !last) && <Note>填写起句和止句的行号，选择连续且已有时间的歌词。</Note>}
      <ClipRangeFields first={first} last={last} lines={lines} onFirst={edit(setFirst)} onLast={edit(setLast)} />
      {block && (
        <Note error className="new-clip-block">
          {block}
        </Note>
      )}
      <Select
        label={props.picture ? '片段布局' : '目标容器'}
        value={containerId}
        options={model ? containers.map((n) => ({ value: n.id, label: `${nodeName(model, n)} · ${roleText(model, n)}${n.id === program?.defaultContainerId ? (props.picture ? '（当前默认）' : '（默认容器）') : ''}` })) : []}
        onChange={edit(setContainerId)}
      />
      {props.picture ? <Note>
        {container?.id === program?.defaultContainerId ? '保留当前默认布局，可在创建后单独调整片段样式。' : '此片段会改用选定的布局。'}
      </Note> : <Note>
        {container && container.id === program?.defaultContainerId
          ? '这几句单独成段，仍在默认容器显示。'
          : '这几句改在目标容器里显示。'}
        需要新容器时，可在画面结构里新建或用“快速布局…”。
      </Note>}
      <TextField label="名称" value={name} onChange={setName} placeholder="可以不填，显示为“片段 N”" onEnter={() => void submit()} />
      {error && (
        <Note error className="new-clip-error">
          {error}
        </Note>
      )}
    </FormDialog>
  );
}
