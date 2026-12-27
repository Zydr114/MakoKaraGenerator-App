// 文本单元拆分规则：新建工程用数字（规范 §5），导入和整来源重切用字符串名（§6.8、§6.9）。

import type { SplitRule, TokenSplitRuleName } from '../../protocol';

export interface SplitRuleOption {
  name: TokenSplitRuleName;
  code: SplitRule;
  label: string;
}

function splitRules(recommended: 'mixed' | 'none'): readonly SplitRuleOption[] {
  return [
    { name: 'mixed', code: 1, label: `混合${recommended === 'mixed' ? '（推荐）' : ''}：中日文逐字，英文按词` },
    { name: 'perTextElement', code: 2, label: '逐字：英文也逐字母' },
    { name: 'latinWords', code: 3, label: '按词：连续中日文算一个元素' },
    { name: 'byPunctuation', code: 4, label: '按标点' },
    { name: 'byWhitespace', code: 5, label: '按空白' },
    { name: 'none', code: 0, label: `不拆分${recommended === 'none' ? '（推荐）' : ''}：保持文件原有粒度` },
  ];
}

export const SPLIT_RULES = splitRules('mixed');
const KEEP_ORIGINAL = splitRules('none');

export function importSplitChoices(recommended: TokenSplitRuleName) {
  return (recommended === 'none' ? KEEP_ORIGINAL : SPLIT_RULES).map((r) => ({ value: r.name, label: r.label }));
}
