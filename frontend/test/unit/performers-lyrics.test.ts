import { describe, expect, it } from 'vitest';
import { resolveTimingKeyAction, type KeyEventLike } from '../../src/editor/lyrics/timing-keymap';
import type { EditorLine } from '../../src/editor/model/lyrics';
import {
  nextDefaultPerformerColor,
  resolveEffectivePerformerIds,
  resolvePerformerList,
  summarizePerformerAssignment,
} from '../../src/editor/model/performers';
import { parseColor } from '../../src/editor/model/settings';
import type { LyricBranchSummary, PerformerDto, PerformerTarget } from '../../src/protocol';

const chorus = ['p1', 'p2'];
const lead = ['p1'];
const inherited = {};
const silent = { performerIds: [] };
const solo = { performerIds: lead };
const duet = { performerIds: chorus };

describe('歌词演唱者继承', () => {
  it('来源支持省略、显式无演唱者和合唱', () => {
    expect(resolveEffectivePerformerIds()).toEqual([]);
    expect(resolveEffectivePerformerIds(inherited)).toEqual([]);
    expect(resolveEffectivePerformerIds(silent, inherited, inherited)).toEqual([]);
    expect(resolveEffectivePerformerIds(duet, inherited, inherited)).toEqual(chorus);
  });

  it('行级省略继承来源，显式空阻断来源，合唱可覆盖来源', () => {
    expect(resolveEffectivePerformerIds(duet, inherited)).toEqual(chorus);
    expect(resolveEffectivePerformerIds(duet, silent, inherited)).toEqual([]);
    expect(resolveEffectivePerformerIds(solo, duet, inherited)).toEqual(chorus);
    expect(resolveEffectivePerformerIds(silent, duet, inherited)).toEqual(chorus);
  });

  it('词元省略继承最近的标注，显式空和合唱均可覆盖上层', () => {
    expect(resolveEffectivePerformerIds(duet, solo, inherited)).toEqual(lead);
    expect(resolveEffectivePerformerIds(duet, solo, silent)).toEqual([]);
    expect(resolveEffectivePerformerIds(duet, inherited, silent)).toEqual([]);
    expect(resolveEffectivePerformerIds(solo, silent, duet)).toEqual(chorus);
    expect(resolveEffectivePerformerIds(solo, solo, duet)).toEqual(chorus);
  });

  it('解析名册时跳过已删除 ID，并保持标注顺序', () => {
    const first: PerformerDto = { id: 'p1', name: '主唱', color: { red: 255, green: 102, blue: 170, alpha: 255 } };
    const second: PerformerDto = { id: 'p2', name: '和声', color: { red: 76, green: 141, blue: 255, alpha: 255 } };
    expect(resolvePerformerList([first, second], ['deleted', 'p2', 'removed', 'p1'])).toEqual([second, first]);
  });
});

describe('演唱者分配汇总', () => {
  const branch: LyricBranchSummary = {
    id: 'main', name: '主歌词', role: 'primary', timingMode: 'independent', lineCount: 2, ...duet,
  };
  const branchTarget = { kind: 'branch', branchId: branch.id } satisfies PerformerTarget;
  const line1 = { kind: 'line', branchId: branch.id, lineId: 'l1' } satisfies PerformerTarget;
  const line2 = { kind: 'line', branchId: branch.id, lineId: 'l2' } satisfies PerformerTarget;
  const token = { ...line1, kind: 'token', tokenId: 't1' } satisfies PerformerTarget;
  const lines: EditorLine[] = [
    { id: 'l1', branchId: branch.id, text: '朝', ruby: [], tokens: [{ id: 't1', lineId: 'l1', text: '朝' }] },
    { id: 'l2', branchId: branch.id, text: '空', ruby: [], tokens: [] },
  ];

  it('单个来源目标显示其显式合唱', () => {
    const summary = summarizePerformerAssignment([branchTarget], branch, lines);
    expect(summary).toMatchObject({ kind: 'set', count: 1, checkedIds: chorus });
    expect(summary.checked('p1')).toBe(true);
    expect(summary.indeterminate('p2')).toBe(false);
    expect(summary.checked('p3')).toBe(false);
    expect(summary.indeterminate('p3')).toBe(false);
  });

  it('所有目标显式分配一致时，全部演唱者均为勾选态', () => {
    const assigned = lines.map(line => ({ ...line, performerIds: ['p2', 'p1'] }));
    const summary = summarizePerformerAssignment([line1, line2], branch, assigned);
    expect(summary).toMatchObject({ kind: 'set', count: 2, checkedIds: ['p2', 'p1'] });
    expect(summary.indeterminate('p1')).toBe(false);
  });

  it('多目标有效分配不同时，交集勾选且仅部分目标包含的演唱者呈半选', () => {
    const assigned = [{ ...lines[0]!, ...duet }, { ...lines[1]!, ...solo }];
    const summary = summarizePerformerAssignment([line1, line2], branch, assigned);
    expect(summary).toMatchObject({ kind: 'mixed', count: 2, checkedIds: lead });
    expect(summary.checked('p1')).toBe(true);
    expect(summary.indeterminate('p1')).toBe(false);
    expect(summary.checked('p2')).toBe(false);
    expect(summary.indeterminate('p2')).toBe(true);
  });

  it('所有目标都省略本层标注时，汇总为继承并显示有效分配', () => {
    const summary = summarizePerformerAssignment([token, line2], branch, lines);
    expect(summary).toMatchObject({ kind: 'inherit', count: 2, checkedIds: chorus });
  });

  it('行和词元都可显式清空，汇总不勾选上层演唱者', () => {
    const assigned = [{ ...lines[0]!, tokens: [{ ...lines[0]!.tokens[0]!, ...silent }] }, { ...lines[1]!, ...silent }];
    const summary = summarizePerformerAssignment([token, line2], branch, assigned);
    expect(summary).toMatchObject({ kind: 'clear', count: 2, checkedIds: [] });
    expect(summary.indeterminate('p1')).toBe(false);
  });

  it('有效分配相同的继承与显式分配仍汇总为混合态', () => {
    const summary = summarizePerformerAssignment([token, line2], branch, [lines[0]!, { ...lines[1]!, ...duet }]);
    expect(summary).toMatchObject({ kind: 'mixed', count: 2, checkedIds: chorus });
    expect(summary.indeterminate('p1')).toBe(false);
    expect(summary.indeterminate('p2')).toBe(false);
  });

  it('继承、显式空和显式分配同时出现时，混合态保留半选状态', () => {
    const summary = summarizePerformerAssignment([branchTarget, token, line2], branch, [lines[0]!, { ...lines[1]!, ...silent }]);
    expect(summary).toMatchObject({ kind: 'mixed', count: 3, checkedIds: [] });
    expect(summary.indeterminate('p1')).toBe(true);
    expect(summary.indeterminate('p2')).toBe(true);
  });
});

describe('默认演唱者颜色', () => {
  it('依次选用预设颜色，预设用完后仍分配未使用的颜色', () => {
    const palette = ['#FF66AA', '#4C8DFF', '#3DDC97', '#FFB84D', '#B388FF', '#FF6B6B', '#26C6DA', '#AED581'];
    const roster: PerformerDto[] = [];
    const chosen = new Set<string>();
    for (let index = 0; index < palette.length + 2; index++) {
      const hex = nextDefaultPerformerColor(roster);
      if (index < palette.length) expect(hex).toBe(palette[index]);
      expect(hex).toMatch(/^#[0-9A-F]{6}$/);
      expect(chosen.has(hex)).toBe(false);
      const parsed = parseColor(hex);
      if (!parsed.ok) throw new Error(parsed.error);
      chosen.add(hex);
      roster.push({ id: `p${index + 1}`, name: `演唱者 ${index + 1}`, color: parsed.value });
    }
  });

  it('已使用的 RGB 即使带透明度也会被跳过', () => {
    const custom = { id: 'p1', name: '主唱', color: { red: 255, green: 102, blue: 170, alpha: 128 } };
    expect(nextDefaultPerformerColor([custom])).toBe('#4C8DFF');
  });
});

const shiftedDigits = ')!@#$%^&*(';
const digits = [1, 2, 3, 4, 5, 6, 7, 8, 9];

function digitKey(digit: number, shiftKey = false, modifiers: Partial<KeyEventLike> = {}): KeyEventLike {
  return {
    code: `Digit${digit}`,
    key: shiftKey ? shiftedDigits.charAt(digit) : String(digit),
    shiftKey,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    repeat: false,
    ...modifiers,
  };
}

describe.each(['timing', 'edit'] as const)('%s 模式演唱者快捷键', mode => {
  it.each(digits)('Digit%i 单人直设，Shift 组合键切换合唱', digit => {
    expect(resolveTimingKeyAction(digitKey(digit), mode)).toEqual({ kind: 'assignPerformer', digit, toggle: false });
    expect(resolveTimingKeyAction(digitKey(digit, true), mode)).toEqual({ kind: 'assignPerformer', digit, toggle: true });
  });

  it('Digit0 恢复继承，Shift+Digit0 不触发快捷键', () => {
    expect(resolveTimingKeyAction(digitKey(0), mode)).toEqual({ kind: 'assignPerformer', digit: 0, toggle: false });
    expect(resolveTimingKeyAction(digitKey(0, true), mode)).toBeNull();
  });

  it.each(['ctrlKey', 'metaKey', 'altKey', 'repeat'] as const)('%s 时忽略演唱者快捷键', modifier => {
    for (const digit of [0, ...digits]) {
      expect(resolveTimingKeyAction(digitKey(digit, false, { [modifier]: true }), mode), `Digit${digit}`).toBeNull();
      expect(resolveTimingKeyAction(digitKey(digit, true, { [modifier]: true }), mode), `Shift+Digit${digit}`).toBeNull();
    }
  });
});

it('quickEdit 模式忽略演唱者数字键及其 Shift 组合键', () => {
  for (const digit of [0, ...digits]) {
    expect(resolveTimingKeyAction(digitKey(digit), 'quickEdit'), `Digit${digit}`).toBeNull();
    expect(resolveTimingKeyAction(digitKey(digit, true), 'quickEdit'), `Shift+Digit${digit}`).toBeNull();
  }
});
