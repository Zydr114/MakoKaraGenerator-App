import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { defaultJapaneseDictStore } from '../phonetics/dict-store';
import { userDictionaryVersion } from '../phonetics/snapshots';
import { loadUserDictionary } from '../phonetics/user-dictionary';
import { Button } from '../ui/Button';
import { Segmented } from '../ui/choices';
import { Dialog } from '../ui/Dialog';
import { ProgressBar, Tag } from '../ui/indicators';
import { draftRubyRange, planDraftRuby, type DraftRubyScope, type DraftRubyTarget } from './draft-ruby';
import '../theme/draft-ruby.css';

interface DraftRubyProps extends DraftRubyTarget {
  branchName: string;
  onClose: () => void;
  onDictionary: () => void;
  onApply: (newText: string) => void;
}

async function dictionaries() {
  const status = await defaultJapaneseDictStore.getStatus();
  const custom = loadUserDictionary();
  const version = JSON.stringify([
    status.installed, status.version, status.installedAt, status.backend, userDictionaryVersion(custom),
  ]);
  return { installed: status.installed, custom, version };
}

type Request = DraftRubyTarget & { scope: DraftRubyScope };
type Result = { request: Request } & (
  | { problem: string }
  | { plan: Awaited<ReturnType<typeof planDraftRuby>>; version: string }
);

export function DraftRubyDialog(props: DraftRubyProps) {
  const { branchId, branchName, text, from, to, language, languages, lines, singing, onClose, onDictionary } = props;
  const [selectedScope, setScope] = useState<DraftRubyScope>(from === to ? 'branch' : 'selection');
  const scope = selectedScope === 'selection' && from === to ? 'line' : selectedScope;
  const [retry, setRetry] = useState(0);
  // 目标变化后立即禁用旧预览，包括重试或分析期间切换范围的情况。
  const request = useMemo(() => ({ branchId, text, from, to, language, languages, lines, singing, scope }),
    [branchId, text, from, to, language, languages, lines, singing, scope, retry]);
  const [result, setResult] = useState<Result>();
  const current = result?.request === request ? result : undefined;
  const plan = current && 'plan' in current ? current.plan : undefined;
  const [checking, setChecking] = useState(false);
  const live = useRef<Request | null>(null);
  useLayoutEffect(() => {
    live.current = request;
    setChecking(false);
    return () => { live.current = null; };
  }, [request]);

  useEffect(() => {
    let active = true;
    async function analyze() {
      try {
        const { installed, custom, version } = await dictionaries();
        if (!active) return;
        const plan = await planDraftRuby(request, request.scope, custom, installed);
        if (active) setResult({ request, plan, version });
      } catch (error) {
        if (active) setResult({ request, problem: error instanceof Error ? error.message : '无法分析读音，请检查日语词典。' });
      }
    }
    void analyze();
    return () => { active = false; };
  }, [request]);

  const apply = async () => {
    if (checking || !current || !('plan' in current) || !current.plan.count) return;
    setChecking(true);
    try {
      const { version } = await dictionaries();
      if (live.current !== request) return;
      if (current.version !== version) {
        setResult({ request, problem: '词典已变化，请重新预览后再应用。' });
        return;
      }
      props.onApply(current.plan.text);
    } catch {
      if (live.current === request) setResult({ request, problem: '无法确认词典或草稿状态，请重新预览。' });
    } finally {
      if (live.current === request) setChecking(false);
    }
  };

  const range = draftRubyRange(request, scope);
  return (
    <Dialog open className="draft-ruby" title="自动注音" onClose={onClose}
      headerExtra={<Button variant="text" size="sm" onPress={onDictionary} isDisabled={checking}>管理词典</Button>}
      description={<>为<strong>「{branchName}」</strong>补充日语读音。保留已有注音和手工分拍，应用后可在编辑器撤销。</>}
      actions={<>
        <Button variant="text" onPress={onClose}>取消</Button>
        <Button variant="filled" isDisabled={!plan?.count || checking} isPending={checking} onPress={apply}>
          应用到草稿
        </Button>
      </>}>
      <Segmented<DraftRubyScope> stretch label="自动注音范围" value={scope} disabled={checking}
        onChange={setScope} options={[
          { value: 'line', label: '当前行' },
          { value: 'selection', label: '所选行', disabled: from === to },
          { value: 'branch', label: '当前分支' },
        ]} />
      {!current && <ProgressBar label="正在分析读音" showLabel />}
      {current && 'problem' in current && <div className="draft-ruby-warning">
        <span role="alert">{current.problem}</span>
        <Button variant="text" size="sm" onPress={() => setRetry(n => n + 1)}>重新预览</Button>
      </div>}
      {plan && <>
        <div className="draft-ruby-summary" role="status">
          <span className="small">第 {range.first + 1}{range.first !== range.last && ' – ' + (range.last + 1)} 行</span>
          <Tag tone="accent">新增 {plan.count} 处</Tag>
          {!!plan.protectedCount && <Tag>保留 {plan.protectedCount} 处</Tag>}
          {!!plan.ambiguousLines && <Tag tone="warn">{plan.ambiguousLines} 行含语言待确认的汉字</Tag>}
        </div>
        {!!plan.ambiguousLines && <span className="small faint">
          中日共用汉字缺少上下文时会跳过。如果本分支是日语，可在「管理分支」中将语言设为 ja 后重试。
        </span>}
        {plan.needsDictionary && <div className="draft-ruby-warning small" role="alert">
          尚未安装日语词典，目前只能应用用户词典中的读音。可打开「管理词典」安装，也可在编辑器里按 F2 手工注音。
        </div>}
        {plan.count > 0 ? <ol className="draft-ruby-lines" aria-label={branchName + '的新增注音'}>
          {plan.changes.map(row => (
            <li key={row.line}>
              <span className="draft-ruby-number">{row.line}</span>
              <span lang="ja">{row.parts.map((part, i) => typeof part === 'string' ? part :
                <mark key={i} data-check={part.check || undefined}>{part.markup}{part.check && <small>待核对</small>}</mark>)}</span>
            </li>
          ))}
        </ol> : !plan.needsDictionary && <span className="faint">此范围内没有可补充的日语读音。</span>}
      </>}
    </Dialog>
  );
}
