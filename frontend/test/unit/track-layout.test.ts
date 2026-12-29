import { describe, expect, it } from 'vitest';
import { markBands, packContent, referenceCapacity, stageLyrics, trackPage } from '../../src/editor/timeline/track-layout';
import type { ContentTrack } from '../../src/editor/model/unified-tracks';

const text: ContentTrack = {
  id: 'textBlock', kind: 'textBlock', name: '文本块', empty: '',
  bands: [[0,8],[0,3],[2,4],[4,6]].map(([a,b], i) => ({
    id: 'ABCD'[i]!, label: '角标', selected: false, startUs: a!, endUs: b!, color: 1,
  })),
};
const follow: ContentTrack = {
  id: 'branch:zh', name: '中文', kind: 'branch', empty: '', bands: [],
  lines: [{id:'a', branchId:'zh', text: '示例', startUs: 30, endUs: 40, tokens: [], ruby: []}],
  branch: {
    branchId: 'zh', name: '中文', role:'translation', timingMode:'followPrimary', isPrimary:false, editable:false,
    empty: '', hasTimedTokens:false, hasTimedRuby:false,
    lines: [{lineId:'a', text:'示例', startUs: 1, endUs: 2, follow: true, tokens: [], ruby: []}],
  },
};

describe('当前轨与参考轨使用同一份分行', () => {
  it('跟随来源屏蔽自身旧时间和逐字，未计时来源不画旧区间', () => {
    expect(stageLyrics(follow).lines[0]?.startUs).toBeUndefined();
    expect(stageLyrics(follow).followSpans?.get('a')).toMatchObject({ startUs: 1, endUs: 2 });
    expect(stageLyrics({ ...follow, branch: { ...follow.branch!, timingMode: 'none' } }).lines).toHaveLength(0);
  });
  it('只为其余轨预留空间，重叠文本块在不同画布高度下定位到正确分组', () => {
    const content = packContent([text, follow], 0);
    expect(referenceCapacity(content, new Set())).toBe(3);
    expect(referenceCapacity(content.slice(0, 1), new Set())).toBe(0);
    expect(trackPage(content[0], 'C', 2, 1, false)).toBe(1);
    expect(trackPage(content[0], 'C', 4, 1, false)).toBe(0);
    expect(trackPage(content[1], 'a', 1, 2, true)).toBe(1);
    const highlighted = markBands(content, { trackId: 'textBlock', ids: ['C'] });
    expect(highlighted[0]!.bandRows[2]![0]).toMatchObject({id:'C', selected:true});
    expect(highlighted[1]).toBe(content[1]);
    expect(text.bands[2]!.selected).toBe(false);
  });
});
