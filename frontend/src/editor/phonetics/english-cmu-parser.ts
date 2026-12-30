export type CmuDict = Map<string, string[]>;

/**
 * 解析 CMUdict 文本，按词形保留主发音及 `(2)`、`(3)` 等编号变体，兼容 `#` 行内注释、大小写与常见空白。
 */
export function parseCmu(text: string): CmuDict {
  const dict: CmuDict = new Map();
  for (const rawLine of text.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (!line || line.startsWith(';;;') || line.startsWith('#')) continue;
    const match = /^([a-z'][a-z'\-.]*)(?:\(\d+\))?\s+([A-Z0-2\s]+?)(?:\s+#.*)?$/i.exec(line);
    if (!match) continue;
    const key = match[1]!.toLowerCase();
    const pron = match[2]!.trim().replace(/\s+/g, ' ');
    if (!/[012]/.test(pron)) continue;
    let list = dict.get(key);
    if (!list) {
      list = [];
      dict.set(key, list);
    }
    if (!list.includes(pron)) list.push(pron);
  }
  return dict;
}

export function validateCmuBytes(bytes: Uint8Array): CmuDict {
  const dict = parseCmu(new TextDecoder().decode(bytes));
  if (dict.size < 10000 || !dict.has('music') || !dict.has('beautiful')) {
    throw new Error('请选择完整的 CMUdict 发音词典（cmudict.dict）。');
  }
  return dict;
}
