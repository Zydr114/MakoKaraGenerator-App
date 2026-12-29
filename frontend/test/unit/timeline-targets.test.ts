import { describe, expect, it } from 'vitest';
import { lineTarget, targetKey, tokenTarget } from '../../src/editor/model/appearance-targets';
import { boxTimelineTargets, pickTimelineTargets } from '../../src/editor/model/timeline-targets';
import { LINES } from '../support/appearance';

describe('波形选区限定在同一歌词来源', () => {
  const main = LINES.map(lineTarget);
  const translated = LINES.map(line => ({ ...line, branchId: 'zh' }));
  const previous = { targets: [main[0]!], anchor: targetKey(main[0]!) };

  it('不同来源即使行号相同，Ctrl、Shift 和框选也不带入旧选区', () => {
    const target = lineTarget(translated[3]!);
    for (const extend of [true, false]) {
      expect(pickTimelineTargets(previous, target, { additive: true, extend }, translated, undefined, 10))
        .toEqual({ targets: [target] });
    }
    expect(boxTimelineTargets(previous, 'zh', ['l4'], true, 10)).toEqual({ targets: [target] });
  });

  it('Shift 按歌词顺序连续扩展并保留锚点，同来源 Ctrl 框选只补新行', () => {
    const range = pickTimelineTargets(previous, main[2]!, { additive: true, extend: true }, LINES, undefined, 10);
    expect(range).toEqual({ targets: main.slice(0, 3), anchor: previous.anchor });
    expect(boxTimelineTargets(previous, 'main', ['l1', 'l4'], true, 10))
      .toEqual({ targets: [main[0], main[3]], anchor: previous.anchor });
    expect(boxTimelineTargets(previous, 'main', ['l1', 'l4'], true, 1)).toEqual(previous);
  });

  it('逐字连选可跨行，切换来源则从一个字重新开始', () => {
    const first = tokenTarget(LINES[0]!, 'l1-t0');
    const start = { targets: [first], anchor: targetKey(first) };
    const second = tokenTarget(LINES[1]!, 'l2-t0');
    const options = { additive: true, extend: true };
    expect(pickTimelineTargets(start, second, options, LINES, undefined, 10).targets)
      .toEqual([first, tokenTarget(LINES[0]!, 'l1-t1'), second]);
    const word = tokenTarget(translated[1]!, 'l2-t0');
    expect(pickTimelineTargets(start, word, options, translated, undefined, 10).targets).toEqual([word]);
  });
});
