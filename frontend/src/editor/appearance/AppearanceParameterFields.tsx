import { useEffect, useState } from 'react';
import { BackendError } from '../../client';
import type { EffectPackageSchema } from '../../protocol';
import { ParameterFields } from '../library/ParameterFields';
import { parametersIssues } from '../model/effect-params';
import { withEntry } from '../model/json-text';
import { Note } from '../workspace/panel';
import { changedParameter } from './appearance-parameters';

/** 读取参数 Schema 或配方：同步缓存立即命中，换修订或换目标时保留上一份数据防止面板闪动；409 留待同步。 */
export function useParameterRead<T>(load: () => Promise<T>, initial?: T) {
  const [attempt, retry] = useState(0);
  const [read, setRead] = useState<{ load: typeof load; attempt: number; data?: T; error?: string }>();
  useEffect(() => {
    let active = true;
    load().then(data => {
      if (active) setRead({ load, attempt, data });
    }, error => {
      if (active && !(error instanceof BackendError && error.code === 'revisionConflict')) {
        setRead({ load, attempt, error: error instanceof Error ? error.message : String(error) });
      }
    });
    return () => { active = false; };
  }, [load, attempt]);
  const current = read?.load === load && read.attempt === attempt;
  return {
    data: current ? read.data : (initial ?? read?.data),
    error: current ? read.error : undefined,
    retry: () => retry(n => n + 1),
  };
}

export function AppearanceParameterFields(props: {
  pkg: EffectPackageSchema;
  exportId: string;
  parametersJson: string;
  disabled: boolean;
  onCommit: (next: string, change: { id: string; raw: string | undefined }) => Promise<boolean>;
}) {
  const [invalid, setInvalid] = useState<string>();
  const [reset, setReset] = useState(0);
  const shown = invalid ?? props.parametersJson;
  if (!props.pkg.exports.some(e => e.id === props.exportId)) return <Note error>效果包中缺少导出 {props.exportId}。</Note>;
  const issues = parametersIssues(shown, props.pkg, props.exportId);
  return <>
    <ParameterFields key={reset} panel="appearance" pkg={props.pkg} exportId={props.exportId} disabled={props.disabled} parametersJson={shown} issues={issues.map(i => ({ parameterId: i.id, message: i.message }))}
      onChange={next => {
        const change = changedParameter(shown, next);
        if (!change) return;
        // 另一个控件提交时，以工程参数为底，避免把上一次未通过校验的草稿一同写入。
        const candidate = withEntry(props.parametersJson, change.id, change.raw);
        if (parametersIssues(candidate, props.pkg, props.exportId).length) {
          setInvalid(candidate);
          return;
        }
        setInvalid(undefined);
        if (changedParameter(props.parametersJson, candidate)) {
          void props.onCommit(candidate, change).then(ok => { if (!ok) setReset(n => n + 1); });
        }
      }} />
    {issues.filter(i => !i.id).map(i => <Note key={i.message} error>{i.message}</Note>)}
  </>;
}
