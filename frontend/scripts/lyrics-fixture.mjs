// 多来源时间轴验收共用的工程 TTML，包含注音、跟随译文、独立计时译文和未打轴行。
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { resolveBackendRepo } from './backend-launcher.mjs';

const LYRICS_SCHEMA = /CurrentSchemaVersion\s*=\s*(\d+);/.exec(
  readFileSync(join(resolveBackendRepo(), 'src/MakoKaraGenerator.Core/Lyrics/LyricsDocument.cs'), 'utf8'),
)?.[1];
if (!LYRICS_SCHEMA) throw new Error('读不到后端歌词 schema 版本（LyricsDocument.CurrentSchemaVersion）。');
const TRANSLATION_ID = 'translation-1ae2eeb00b374e00a36a579eab6635d9';
const ENGLISH_ID = 'translation-2b7d0c1e9f8a4b3c8d6e5f4a3b2c1d0e';
export const PROJECT_TTML = [
  '<?xml version="1.0" encoding="utf-8"?>',
  `<tt xmlns:tts="http://www.w3.org/ns/ttml#styling" xmlns:itunes="http://music.apple.com/lyric-ttml-internal" xmlns:mkg="urn:makokara:ttml" mkg:profile="ttml.project" mkg:version="1" mkg:timing-profile="ttml2-media" mkg:primary-branch-id="primary" mkg:lyrics-schema="${LYRICS_SCHEMA}" xmlns="http://www.w3.org/ns/ttml">`,
  '<head><metadata format="ttml.project" /></head><body>',
  '<div mkg:branch-id="primary" mkg:branch-name="主歌词" mkg:branch-role="Primary" mkg:timing-mode="Independent">',
  '<p begin="0.2s" end="1.6s" mkg:line-id="line-0001" mkg:line-text="朝の光" mkg:timing-status="Imported" mkg:start-us="200000" mkg:end-us="1600000" itunes:key="line-0001">',
  '<span mkg:token-id="token-0001" mkg:timing-status="Imported" mkg:start-us="200000" mkg:end-us="600000"><span tts:ruby="container" mkg:ruby-id="ruby-0001" mkg:base-token-id="token-0001" mkg:scale="0.5" mkg:gap="2" mkg:alignment="Center">',
  '<span tts:ruby="base" begin="0s" end="0.4s">朝</span><span tts:ruby="textContainer">',
  '<span tts:ruby="text" mkg:segment-id="ruby-0001-segment-1" mkg:timing-status="Missing">あ</span><span tts:ruby="text" mkg:segment-id="ruby-0001-segment-2" mkg:timing-status="Missing">さ</span>',
  '</span></span></span>',
  '<span begin="0.4s" end="0.8s" mkg:token-id="token-0002" mkg:timing-status="Imported" mkg:start-us="600000" mkg:end-us="1000000">の</span>',
  '<span begin="0.8s" end="1.4s" mkg:token-id="token-0003" mkg:timing-status="Imported" mkg:start-us="1000000" mkg:end-us="1600000">光</span></p>',
  '<p begin="1.6s" end="3.2s" mkg:line-id="line-0002" mkg:line-text="風声" mkg:timing-status="Imported" mkg:start-us="1600000" mkg:end-us="3200000" itunes:key="line-0002">',
  '<span begin="0s" end="0.6s" mkg:token-id="token-0004" mkg:timing-status="Imported" mkg:start-us="1600000" mkg:end-us="2200000">風</span>',
  '<span begin="0.6s" end="1.6s" mkg:token-id="token-0005" mkg:timing-status="Imported" mkg:start-us="2200000" mkg:end-us="3200000">声</span></p>',
  '<p mkg:line-id="line-0003" mkg:line-text="未打轴行" mkg:timing-status="Missing" itunes:key="line-0003">',
  '<span mkg:token-id="token-0006" mkg:timing-status="Missing">未</span>',
  '<span mkg:token-id="token-0007" mkg:timing-status="Missing">打</span>',
  '<span mkg:token-id="token-0008" mkg:timing-status="Missing">轴</span>',
  '<span mkg:token-id="token-0009" mkg:timing-status="Missing">行</span></p>',
  '</div>',
  `<div mkg:branch-id="${TRANSLATION_ID}" mkg:branch-name="中文" mkg:branch-role="Translation" mkg:timing-mode="FollowPrimary">`,
  '<p mkg:line-id="line-1000" mkg:line-text="晨光" mkg:primary-line-id="line-0001" mkg:timing-status="Missing" itunes:key="line-1000"><span mkg:token-id="token-1000" mkg:timing-status="Missing">晨</span><span mkg:token-id="token-1001" mkg:timing-status="Missing">光</span></p>',
  '<p mkg:line-id="line-1001" mkg:line-text="风声" mkg:primary-line-id="line-0002" mkg:timing-status="Missing" itunes:key="line-1001"><span mkg:token-id="token-1002" mkg:timing-status="Missing">风</span><span mkg:token-id="token-1003" mkg:timing-status="Missing">声</span></p>',
  '</div>',
  `<div mkg:branch-id="${ENGLISH_ID}" mkg:branch-name="英文" mkg:branch-role="Translation" mkg:timing-mode="Independent">`,
  '<p begin="0.3s" end="1.5s" mkg:line-id="line-2000" mkg:line-text="Morning" mkg:primary-line-id="line-0001" mkg:timing-status="Imported" mkg:start-us="300000" mkg:end-us="1500000" itunes:key="line-2000"><span mkg:token-id="token-2000" mkg:timing-status="Missing">Morning</span></p>',
  '<p begin="1.7s" end="3s" mkg:line-id="line-2001" mkg:line-text="Wind" mkg:primary-line-id="line-0002" mkg:timing-status="Imported" mkg:start-us="1700000" mkg:end-us="3000000" itunes:key="line-2001"><span mkg:token-id="token-2001" mkg:timing-status="Missing">Wind</span></p>',
  '</div></body></tt>',
].join('');

// 每秒一个衰减脉冲，便于对照整秒刻度、播放头与缩放后的波形。
export function makeWav(seconds = 8, sampleRate = 22050) {
  const samples = seconds * sampleRate;
  const buffer = Buffer.alloc(44 + samples * 2);
  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(36 + samples * 2, 4);
  buffer.write('WAVEfmt ', 8, 'ascii');
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36, 'ascii');
  buffer.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) {
    const t = i / sampleRate;
    buffer.writeInt16LE(Math.round(Math.sin(2 * Math.PI * 330 * t) * 10000 * Math.exp(-(t % 1) * 4)), 44 + i * 2);
  }
  return buffer;
}
