// @vitest-environment happy-dom
import { STYLE } from '../support/appearance';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { createBlock, createRow, draftFields, fieldSpan, textSpan } from '../../src/editor/text-blocks/draft';
import { InlineTextEditor } from '../../src/editor/text-blocks/InlineTextEditor';
import type { InlineSelection } from '../../src/editor/text-blocks/edit-history';
import { mergeText, splitText, typeText } from '../../src/editor/text-blocks/inline-edit';
import type { TextBlockRow } from '../../src/protocol';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLElement;
let result: { rows: TextBlockRow[]; selection: InlineSelection; group?: string | undefined };

async function mount(...rows: TextBlockRow[]) {
  const draft = createBlock('blank', 1080).textBlock;
  let restore: (() => void) | undefined;
  function Editor() {
    const [block, change] = useState({ ...draft, rows });
    const [selection, select] = useState<InlineSelection>({});
    return <div onKeyDown={e => { if (e.ctrlKey && e.key === 'z') restore?.(); }}>
      <InlineTextEditor base={STYLE} block={block} selection={selection} fields={draftFields([])} onSelect={select}
      onChange={(next, selection, group) => {
        result = { rows: next, selection, group };
        restore = () => { change(block); select({ rowId: rows[0]!.id, spanId: rows[0]!.spans[0]!.id }); };
        change({ ...draft, rows: next });
        select(selection);
      }} />
    </div>;
  }
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  result = { rows, selection: {} };
  await act(async () => root.render(<Editor />));
}

function input(index = 0) {
  return host.querySelectorAll<HTMLTextAreaElement>('.it-text')[index]!;
}
function gap(index: number) {
  return host.querySelectorAll<HTMLTextAreaElement>('.it-gap-input')[index]!;
}
function button(text: string) {
  return [...host.querySelectorAll('button')].find(item => item.textContent === text || item.getAttribute('aria-label') === text)!;
}
const click = (text: string) => act(async () => button(text).click());
const caret = (index: number, from: number, to = from) => act(async () => {
  const el = input(index);
  el.focus();
  el.setSelectionRange(from, to);
  document.dispatchEvent(new Event('selectionchange'));
});
const type = (text: string, el = input()) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(el, text);
  el.setSelectionRange(text.length, text.length);
  el.dispatchEvent(new Event('input', { bubbles: true }));
});
const key = (value: string, options: KeyboardEventInit = {}) => act(async () => {
  document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true, ...options }));
});

describe('行内文字编辑器', () => {
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  it('空白直接输入，普通符号原样保留，组合输入不拆行，Ctrl+Enter 在同行新增', async () => {
    const row = createRow();
    await mount(row);
    expect(document.activeElement).toBe(input());
    await type('**LIVE** {{标题}}');
    expect(result.rows[0]?.spans[0]).toMatchObject({ id: row.spans[0]?.id, text: '**LIVE** {{标题}}' });
    expect(result.group).toBe('type:' + row.spans[0]!.id);
    await key('Enter', { isComposing: true });
    expect(result.rows).toHaveLength(1);
    await key('Enter', { ctrlKey: true });
    expect(result.rows[0]!.spans).toHaveLength(2);
    expect(document.activeElement).toBe(input(1));
    await key('Backspace');
    expect(result.rows[0]!.spans).toEqual([{ ...row.spans[0], text: '**LIVE** {{标题}}' }]);
    expect(input().selectionStart).toBe(input().value.length);
  });

  it('多块或多行模板初次打开时聚焦第一个空白输入框', async () => {
    await mount(createRow(textSpan(), textSpan(' / '), textSpan()), createRow(textSpan('演唱：'), textSpan()));
    expect(document.activeElement === input()).toBe(true);
    await type('歌名');
    expect(result.rows[0]!.spans.map(part => part.text)).toEqual(['歌名', ' / ', '']);
    expect(result.selection.spanId).toBe(result.rows[0]!.spans[0]!.id);
  });

  it('工具栏删除选中块，行尾删除对应整行，最后一行删掉后可直接添加', async () => {
    const first = createRow(textSpan('风'), textSpan(' / '), textSpan('雨'));
    const second = createRow(textSpan('演唱：'), fieldSpan('artist'));
    await mount(first, second);
    expect(button('删除当前块').disabled).toBe(true);
    await caret(1, 1);
    await click('删除当前块');
    expect(result.rows[0]!.spans.map(part => part.text)).toEqual(['风', '雨']);
    expect(document.activeElement).toBe(input());
    await click('删除第 2 行');
    expect(result.rows).toHaveLength(1);
    expect(document.activeElement).toBe(button('第 1 行外观'));
    expect(button('删除当前块').disabled).toBe(true);
    await click('删除第 1 行');
    expect(result.rows).toEqual([]);
    expect(document.activeElement).toBe(button('添加一行'));
    await click('添加一行');
    expect(document.activeElement).toBe(input());
    expect(button('删除当前块').disabled).toBe(true);
  });

  it.each(['Backspace', 'Delete'])('%s 删除行号对应的行，按住不连删，撤销恢复内容', async keyName => {
    const rows = [createRow(textSpan('甲')), createRow(textSpan('乙')), createRow(textSpan('丙'))];
    await mount(...rows);
    await act(async () => button('第 2 行外观').focus());
    await click('第 2 行外观');
    await key(keyName);
    expect(result.rows).toEqual([rows[0], rows[2]]);
    expect(document.activeElement).toBe(button(keyName === 'Delete' ? '第 2 行外观' : '第 1 行外观'));
    await key(keyName, { repeat: true });
    expect(result.rows).toHaveLength(2);
    await key('z', { ctrlKey: true });
    expect(host.querySelectorAll('.it-row')).toHaveLength(3);
    expect(input(1).value).toBe('乙');
  });

  it.each(['Backspace', 'Delete'])('%s 删除空块和引用，光标优先移到对应方向的块', async keyName => {
    const row = createRow(textSpan('前文'), textSpan(), fieldSpan('title'), textSpan('后文'));
    await mount(row);
    await caret(1, 0);
    await key(keyName, { isComposing: true });
    await key(keyName, { ctrlKey: true });
    await key(keyName, { repeat: true });
    expect(result.rows).toEqual([row]);
    await key(keyName);
    expect(result.rows[0]!.spans.map(part => part.text)).toEqual(['前文', undefined, '后文']);
    const link = button('第 1 行第 2 块字段 歌名');
    expect(document.activeElement).toBe(keyName === 'Delete' ? link : input());
    await act(async () => link.focus());
    await key(keyName);
    expect(result.rows[0]!.spans.map(part => part.text)).toEqual(['前文', '后文']);
    const target = input(keyName === 'Delete' ? 1 : 0);
    expect(document.activeElement).toBe(target);
    expect(target.selectionStart).toBe(keyName === 'Delete' ? 0 : 2);
  });

  it('有文字或选区时，退格和 Delete 交给原生输入框处理', async () => {
    const row = createRow(textSpan('甲乙'), textSpan('丙'));
    await mount(row);
    for (const [start, end] of [[1, 1], [0, 2]] as const) {
      await caret(0, start, end);
      for (const key of ['Delete', 'Backspace']) {
        const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
        await act(async () => input().dispatchEvent(event));
        expect(event.defaultPrevented).toBe(false);
      }
    }
    expect(result.rows).toEqual([row]);
  });

  it('点行尾或正文下方的留白进入块外，输入前不产生额外的文字块', async () => {
    const rows = [createRow(textSpan('演唱：'), textSpan('林汐')), createRow(textSpan('晚风'))];
    await mount(...rows);
    const press = (selector: string) => act(async () => {
      const element = host.querySelector(selector)!;
      for (const type of ['mousedown', 'mouseup']) {
        element.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0, cancelable: true }));
      }
    });
    await press('.it-pieces');
    expect(document.activeElement).toBe(gap(2));
    await act(async () => gap(1).focus());
    await key('Delete');
    expect(host.querySelector('.it-piece[data-marked=true]')).toBeTruthy();
    await press('.it-pieces');
    expect(host.querySelector('.it-piece[data-marked=true]')).toBeNull();
    expect(document.activeElement).toBe(gap(2));
    await press('.it-lines');
    expect(document.activeElement).toBe(gap(4));
    expect(result.rows).toEqual(rows);
    await type('电台', gap(4));
    expect(result.rows[1]!.spans.map(part => part.text)).toEqual(['晚风', '电台']);
    expect(document.activeElement).toBe(input(3));
    expect(input(3).selectionStart).toBe(2);
  });

  it('方向键在文字与引用之间经过块外光标，连续打字留在同一个新块', async () => {
    const row = createRow(textSpan('甲'), fieldSpan('title'));
    await mount(row);
    await caret(0, 1);
    await key('ArrowRight');
    expect(document.activeElement).toBe(gap(1));
    expect(button('删除当前块').disabled).toBe(true);
    await key('ArrowRight');
    expect(document.activeElement).toBe(button('第 1 行第 2 块字段 歌名'));
    await key('ArrowLeft');
    expect(document.activeElement).toBe(gap(1));
    expect(result.rows).toEqual([row]);
    await type('乙', gap(1));
    expect(document.activeElement).toBe(input(1));
    expect(input(1).selectionStart).toBe(1);
    const group = result.group;
    await type('乙丙', input(1));
    expect(result.group).toBe(group);
    expect(result.rows[0]!.spans).toMatchObject([row.spans[0], { text: '乙丙', style: [] }, row.spans[1]]);
  });

  it('块外组字只在确认后写入，取消组字不会创建空块', async () => {
    const row = createRow(textSpan('电台'));
    await mount(row);
    const start = gap(0);
    await act(async () => start.focus());
    const composition = (name: string) => act(async () => start.dispatchEvent(new Event(name, { bubbles: true })));
    await composition('compositionstart');
    await type('wan', start);
    await key('Enter');
    expect(result.rows).toEqual([row]);
    await type('', start);
    await composition('compositionend');
    expect(result.rows).toEqual([row]);
    await composition('compositionstart');
    await type('晚风', start);
    await composition('compositionend');
    expect(result.rows[0]!.spans.map(span => span.text)).toEqual(['晚风', '电台']);
    expect(document.activeElement).toBe(input());
  });

  it.each(['Backspace', 'Delete'])('块外 %s 首次只选中相邻块，长按不删除，第二次才删除', async keyName => {
    const row = createRow(textSpan('甲'), fieldSpan('title'));
    await mount(row);
    await act(async () => gap(1).focus());
    await key(keyName);
    const index = keyName === 'Backspace' ? 0 : 1;
    expect(host.querySelectorAll('.it-piece')[index]?.getAttribute('data-marked')).toBe('true');
    await key(keyName, { repeat: true });
    expect(result.rows).toEqual([row]);
    await key('Escape');
    expect(host.querySelector('.it-piece[data-marked=true]')).toBeNull();
    expect(document.activeElement).toBe(gap(1));
    await key(keyName);
    await key(keyName);
    expect(result.rows[0]!.spans).toEqual([row.spans[1 - index]]);
    expect(document.activeElement).toBe(gap(index));
  });

  it('复制和剪切选择的整块使用纯文本，可在原处粘贴多行', async () => {
    await mount(createRow(textSpan('甲'), textSpan(' / '), textSpan('乙'), textSpan('丙')));
    await act(async () => gap(1).focus());
    await key('ArrowRight', { shiftKey: true });
    await key('ArrowRight', { shiftKey: true });
    for (const kind of ['copy', 'cut']) {
      const clipboardData = new DataTransfer();
      const event = Object.assign(new Event(kind, { bubbles: true, cancelable: true }), { clipboardData });
      await act(async () => document.activeElement!.dispatchEvent(event));
      expect(event.defaultPrevented).toBe(true);
      expect(clipboardData.getData('text/plain')).toBe(' / 乙');
      if (kind === 'copy') expect(result.rows[0]!.spans).toHaveLength(4);
    }
    expect(result.rows[0]!.spans.map(span => span.text)).toEqual(['甲', '丙']);
    expect(document.activeElement).toBe(gap(1));
    await type(' / 乙\n丁', gap(1));
    expect(result.rows.map(row => row.spans.map(span => span.text))).toEqual([['甲', ' / 乙'], ['丁', '丙']]);
    expect(document.activeElement).toBe(input(2));
    expect(input(2).selectionStart).toBe(1);
  });

  it('Shift 加方向键扩选整块，输入一次替换选区，回车将右侧内容移到下一行', async () => {
    await mount(createRow(textSpan('甲'), textSpan('乙'), textSpan('丙')));
    await act(async () => gap(0).focus());
    await key('ArrowRight', { shiftKey: true });
    await key('ArrowRight', { shiftKey: true });
    expect(host.querySelectorAll('.it-piece[data-marked=true]')).toHaveLength(2);
    await type('新', gap(2));
    expect(result.rows[0]!.spans.map(span => span.text)).toEqual(['新', '丙']);
    await key('ArrowRight');
    await key('Enter');
    expect(result.rows.map(row => row.spans.map(span => span.text))).toEqual([['新'], ['丙']]);
    expect(document.activeElement).toBe(gap(2));
  });

  it('候选拼音不写入历史，中文上屏后一次提交，保留更重的粗体', async () => {
    const row = createRow();
    row.style = [{ property: 'typography.isBold', value: true }, { property: 'typography.fontWeight', value: 900 }];
    await mount(row);
    expect(host.querySelector<HTMLElement>('.it-piece')!.style.fontWeight).toBe('900');
    await act(async () => input().dispatchEvent(new Event('compositionstart', { bubbles: true })));
    await type('pin');
    await key('Enter');
    expect(result.rows).toEqual([row]);
    await type('拼');
    await act(async () => input().dispatchEvent(new Event('compositionend', { bubbles: true })));
    expect(result.rows[0]!.spans[0]!.text).toBe('拼');
    expect(result.rows).toHaveLength(1);
  });

  it('键盘撤销结构编辑后把原生焦点还给被恢复的文字', async () => {
    await mount(createRow(textSpan('前后')));
    await caret(0, 1);
    await key('Enter');
    expect(document.activeElement).toBe(input(1));
    await key('z', { ctrlKey: true });
    expect(input().value).toBe('前后');
    expect(document.activeElement).toBe(input());
  });

  it('选字不产生新样式，独立成块后只选中间块并能逐个向左合并', async () => {
    const row = createRow(textSpan('演唱：林汐。'));
    row.spans[0]!.style = [{ property: 'typography.isItalic', value: true }];
    await mount(row);
    await caret(0, 3, 5);
    expect(host.querySelectorAll('.it-piece')).toHaveLength(1);
    await click('独立成块');
    const pieces = result.rows[0]!.spans;
    expect(pieces.map(part => part.text)).toEqual(['演唱：', '林汐', '。']);
    expect(pieces[0]?.id).toBe(row.spans[0]!.id);
    expect(new Set(pieces.map(part => part.id)).size).toBe(3);
    expect(pieces.every(part => part.style === row.spans[0]?.style)).toBe(true);
    expect(result.selection).toEqual({ rowId: row.id, spanId: pieces[1]!.id });
    expect(host.querySelector('.it-piece[data-selected=true] textarea')).toBe(input(1));
    await click('向左合并');
    expect(result.rows[0]!.spans.map(part => part.text)).toEqual(['演唱：林汐', '。']);
    expect(input().selectionStart).toBe(3);
    await caret(0, 5);
    await key('ArrowRight');
    expect(document.activeElement).toBe(gap(1));
    await key('ArrowRight');
    expect(document.activeElement).toBe(input(1));
    await click('向左合并');
    expect(result.rows).toEqual([row]);
  });

  it('光标拆分、行中回车、新增文字都保持编辑焦点，原有引用不受影响', async () => {
    const linked = fieldSpan('artist');
    const row = createRow(textSpan('晚风电台'), linked);
    await mount(row);
    await caret(0, 2);
    await click('在此拆分');
    expect(result.rows[0]!.spans.map(p => p.text)).toEqual(['晚风', '电台', undefined]);
    expect(input(1).selectionStart).toBe(0);
    await caret(1, 1);
    await key('Enter');
    expect(result.rows.map(r => r.spans.map(s => s.text))).toEqual([['晚风', '电'], ['台', undefined]]);
    expect(result.rows[1]!.spans.at(-1)).toBe(linked);
    await click('第 2 行第 2 块字段 演唱');
    expect(button('向左合并').disabled).toBe(true);
    await click('添加一块');
    expect(result.rows[1]!.spans.at(-1)?.text).toBe('');
    expect(document.activeElement).toBe(input(3));
  });

  it('多行粘贴保留空行、前缀和行样式，超过限制拒绝整次操作', async () => {
    const row = createRow(textSpan(), fieldSpan('album'));
    row.style = [{ property: 'typography.fontSizePx', value: 52 }];
    await mount(row);
    await caret(0, 0);
    await type(' A  | B\n\n  C');
    expect(result.rows.map(r => r.spans[0]!.text)).toEqual([' A  | B', '', '  C']);
    expect(result.rows.at(-1)?.spans.at(-1)).toBe(row.spans[1]);
    expect(result.rows.every(r => r.style === row.style)).toBe(true);
    expect(input(2).selectionStart).toBe(3);
    await caret(0, 0);
    await type('x'.repeat(4097));
    expect(host.querySelector('[role=alert]')?.textContent).toContain('4096');
    expect(input().value).toBe(' A  | B');
  });

  it('空行和无行草稿都能再次添加内容', async () => {
    await mount();
    await click('添加一行');
    expect(result.rows).toHaveLength(1);
    expect(document.activeElement).toBe(input());
  });

  it('在空白块中插入引用时沿用标识和样式，字段不可与普通文字合并', async () => {
    const row = createRow();
    const blank = row.spans[0]!;
    blank.style = [{ property: 'typography.fontSizePx', value: 31 }];
    await mount(row);
    await click('插入歌曲信息');
    await act(async () => document.querySelector<HTMLElement>('[role="menuitem"][data-key="title"]')!.click());
    expect(result.rows[0]!.spans).toEqual([{ id: blank.id, fieldId: 'title', style: blank.style }]);
    expect(result.selection.spanId).toBe(blank.id);
    expect(host.querySelector('.it-link')?.textContent).toContain('歌名（空）');
    await click('添加一块');
    expect(button('向左合并').disabled).toBe(true);
  });

  it('拖动行号仅调整行序，关联信息与样式不变', async () => {
    const first = createRow(textSpan('演唱：'), fieldSpan('artist'));
    const second = createRow(textSpan('🎙️ Live'));
    await mount(first, second);
    const transfer = new DataTransfer();
    const drag = (target: Element, kind: string) => act(async () => {
      target.dispatchEvent(Object.assign(new Event(kind, { bubbles: true }), { dataTransfer: transfer }));
    });
    await drag(button('第 1 行外观'), 'dragstart');
    await drag(host.querySelectorAll('.it-row')[1]!, 'drop');
    expect(result.rows).toEqual([second, first]);
    expect(result.selection.rowId).toBe(first.id);
  });
});

describe('行内编辑约束', () => {
  it('不会拆分字素、拆解引用、合并跨引用的样式或超限', () => {
    const row = createRow(textSpan('e\u0301字'), fieldSpan('title'));
    expect(splitText([row], 0, 0, 1, 1)).toContain('一个字');
    expect(splitText([createRow(textSpan('🧑‍🎤歌手'))], 0, 0, 2, 2)).toContain('一个字');
    expect(splitText([row], 0, 1, 1, 1)).toContain('普通文字');
    expect(mergeText([row], 0, 1)).toContain('普通文字');
    expect(mergeText([createRow(textSpan('a'.repeat(4096)), textSpan('b'))], 0, 1)).toContain('4096');
    expect(typeText([row], 0, 0, 'A\0B', 3)).toContain('空字符');
    expect(typeText([row], 0, 0, '\n'.repeat(256), 256)).toContain('256');
    const full = createRow(...Array.from({ length: 127 }, () => textSpan('ABC')));
    expect(splitText([full], 0, 0, 1, 2)).toContain('128');
    expect(splitText([full], 0, 0, 1, 1)).toMatchObject({ piece: 1, caret: 0 });
    expect(full.spans).toHaveLength(127);
  });
});
