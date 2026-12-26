import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { evalTokenWipe, getLineTimingPlan } from '../lyrics/stage-wipe-engine';
import { computeMonotonicStrikeUs, resolveTimingKeyAction, timingKeyLabels } from '../lyrics/timing-keymap';
import type { EditorLine } from '../model/lyrics';
import { loadTimingPreferences } from '../phonetics/timing-preferences';
import { Button } from '../ui/Button';
import { isImeKey } from '../ui/is-editing';
import { Icon } from '../ui/Icon';
import './line-practice.css';

const WORDS = Array.from('星落指尖');

/** 只用本次按下的四个起点和收尾时刻回放，不建立工程或模拟成片。 */
function practiceLine(marks: readonly number[]): EditorLine {
  return {
    branchId: 'practice', id: 'line', text: WORDS.join(''), ruby: [],
    startUs: 0, endUs: marks[WORDS.length]!,
    tokens: WORDS.map((text, i) => ({
      id: String(i), lineId: 'line', text, startUs: marks[i]!, endUs: marks[i + 1]!,
    })),
  };
}

export function LinePractice({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const [marks, setMarks] = useState<number[]>([]);
  const [replaying, setReplaying] = useState(false);
  const [keys] = useState(() => loadTimingPreferences().keymapOverrides);
  const lastTap = useRef(0);
  const stage = useRef<HTMLDivElement>(null);
  const actions = useRef<HTMLDivElement>(null);
  const next = WORDS[marks.length];
  const finished = marks.length > WORDS.length;

  // 与打轴画布共用扫色算法。每帧只更新歌词绘制，不重渲染首页。
  useEffect(() => {
    if (!replaying || !stage.current) return;
    const line = practiceLine(marks);
    const plan = getLineTimingPlan(line);
    const cells = stage.current.querySelectorAll<HTMLElement>('.practice-beat');
    const started = performance.now();
    let frame = 0;
    const paint = () => {
      const timeUs = (performance.now() - started) * 1000;
      cells.forEach((cell, i) => {
        const progress = evalTokenWipe(line, plan, i, timeUs);
        cell.style.setProperty('--wipe', `${100 * progress}%`);
        cell.toggleAttribute('data-playing', progress > 0 && progress < 1);
      });
      if (timeUs < plan.lineEndUs) frame = requestAnimationFrame(paint);
      else setReplaying(false);
    };
    paint();
    return () => {
      cancelAnimationFrame(frame);
      cells.forEach(cell => {
        cell.style.removeProperty('--wipe');
        cell.removeAttribute('data-playing');
      });
    };
  }, [marks, replaying]);

  function reset(active: boolean) {
    setMarks([]);
    setReplaying(false);
    onOpenChange(active);
    actions.current?.querySelector('button')?.focus();
  }

  function tap() {
    const now = performance.now();
    const previous = marks.at(-1);
    const time = previous === undefined ? 0 : previous + Math.round((now - lastTap.current) * 1000);
    lastTap.current = now;
    setMarks([...marks, computeMonotonicStrikeUs(time, 0, previous ?? null)]);
  }

  function undoBeat() {
    // 收尾和最后一个字属于同一拍，纠错停留不计入上一拍。
    lastTap.current = performance.now();
    setMarks(marks.slice(0, finished ? -2 : -1));
    actions.current?.querySelector('button')?.focus();
  }

  // 键位仅作用于练习区内有焦点的控件，外部搜索、弹窗及输入法均不受影响。
  function handleKey(event: KeyboardEvent<HTMLElement>) {
    if (!open || event.defaultPrevented || isImeKey(event.nativeEvent) || event.repeat) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      reset(false);
      return;
    }
    if (replaying) return;
    const intent = resolveTimingKeyAction(event, 'timing', keys)?.kind;
    if (intent === 'undoBeat' && marks.length) undoBeat();
    else if ((intent === 'strikeBeat' && next) || (intent === 'closeBeat' && !next && !finished)) tap();
    else return;
    event.preventDefault();
    event.stopPropagation();
  }

  const prompt = !open ? '按自己的节奏，每个字打一拍。录完回放，看看歌词怎样逐字变色。'
    : replaying ? '正在按你刚才的节奏回放。'
    : finished ? '四拍已录好。回放看看每个字变色的时机。'
    : next ? `第 ${marks.length + 1} 拍，点击下方按钮记录「${next}」，也可按 ${timingKeyLabels('strikeBeat', keys).join(' 或 ')}。`
    : `「${WORDS.at(-1)}」唱完时点击“收尾”，也可按 ${timingKeyLabels('closeBeat', keys).join(' 或 ')}。`;
  return (
    <section className="detail line-practice" aria-label="离线打轴练习" onKeyDownCapture={handleKey}>
      <div className="detail-frame practice-stage" ref={stage} role="img" aria-label={`练习歌词，${WORDS.join('')}`}>
        {WORDS.map((word, i) => (
          <span className="practice-beat" key={word}
            data-next={open && i === marks.length || undefined}
            data-recorded={i < marks.length || undefined}>
            <span className="practice-word">{word}</span>
            <span className="practice-index">{i < marks.length && !replaying ? <Icon name="check" /> : i + 1}</span>
          </span>
        ))}
      </div>
      <div className="detail-title">
        <h2>四拍打轴练习</h2>
        <span className="spacer" />
        {open && <Button size="sm" variant="ghost" icon="close" onPress={() => reset(false)}>退出练习</Button>}
      </div>
      <p className="practice-prompt" role="status">{prompt}</p>
      <div className="detail-actions" ref={actions}>
        <Button variant={open ? 'filled' : 'tonal'} size="lg" className="grow"
          icon={replaying ? 'pause' : finished ? 'play_arrow' : 'ads_click'}
          onPress={() => !open ? reset(true) : finished ? setReplaying(!replaying) : tap()}>
          {!open ? '试做一句' : replaying ? '停止回放' : finished ? '回放这一句' : next ? `打「${next}」` : '收尾'}
        </Button>
        {open && <Button icon="undo" isDisabled={!marks.length || replaying} onPress={undoBeat}>撤回一拍</Button>}
      </div>
      {open && <div className="detail-actions">
        <span className="detail-note">{timingKeyLabels('undoBeat', keys).join(' 或 ')} 撤回一拍</span>
        <span className="spacer" />
        <Button variant="text" size="sm" onPress={() => reset(true)}>重新练习</Button>
      </div>}
      <p className="detail-note">离线练习，无需音频。不会创建工程，退出后清空。</p>
    </section>
  );
}
