// 歌词中常见的日语旧字体。只在日语语境中用于识别与查词，等长替换以保留 UTF-16 坐标。
const MODERN_KANJI: Readonly<Record<string, string>> = {
  燈: '灯', 體: '体', 聲: '声', 戀: '恋', 樂: '楽', 氣: '気', 櫻: '桜', 靈: '霊',
  眞: '真', 變: '変', 會: '会', 歸: '帰', 來: '来', 學: '学', 國: '国', 發: '発',
  靜: '静', 覺: '覚', 觸: '触', 獨: '独', 淚: '涙', 顏: '顔', 繪: '絵', 絲: '糸',
  雙: '双', 兩: '両', 緣: '縁', 寶: '宝', 禮: '礼', 續: '続', 廣: '広', 綠: '緑',
  鐵: '鉄', 驛: '駅', 畫: '画', 讀: '読', 寫: '写', 戰: '戦', 惡: '悪', 蟲: '虫',
  螢: '蛍', 貓: '猫', 獸: '獣', 舊: '旧', 殘: '残', 藥: '薬', 懷: '懐', 盡: '尽',
};
const OLD_KANJI_RE = new RegExp(`[${Object.keys(MODERN_KANJI).join('')}]`, 'gu');

export function modernJapaneseForms(text: string): string {
  return text.replace(OLD_KANJI_RE, (ch) => MODERN_KANJI[ch]!);
}

export function japaneseLookupText(text: string): string {
  // NAIST-jdic 缺少「嗤う」的活用。仅在送假名支持该动词时借用「笑う」的词形。
  return modernJapaneseForms(text).replace(/嗤(?=[わいうえお]|っ[てた])/gu, '笑');
}
