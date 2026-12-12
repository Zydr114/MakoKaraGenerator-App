import { useEffect, useRef, useState } from 'react';
import { estimateOffset, heardTime, period, recordSample } from '../audio/tap-clock';
import type { TimingPreferences } from '../phonetics/timing-preferences';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { NumberField, TextField } from '../ui/fields';

function click(ctx: AudioContext, time: number, hz: number) {
  const source = ctx.createOscillator();
  const gain = ctx.createGain();
  source.frequency.value = hz;
  gain.gain.setValueAtTime(.18, time);
  gain.gain.exponentialRampToValueAtTime(.0001, time + .07);
  source.connect(gain).connect(ctx.destination);
  source.start(time);
  source.stop(time + .08);
}

export function TimingCalibration({ prefs, close, save }: {
  prefs: TimingPreferences; close: () => void; save: (patch: Partial<TimingPreferences>) => void;
}) {
  const [ms, setMs] = useState(prefs.tagOffsetMs);
  const [profiles, setProfiles] = useState(prefs.offsets);
  const [name, setName] = useState('');
  const [beat, setBeat] = useState<number>();
  const [result, setResult] = useState<ReturnType<typeof estimateOffset>>();
  const [message, setMessage] = useState('');
  const stop = useRef(() => {});
  useEffect(() => () => stop.current(), []);

  async function start(preview: boolean) {
    stop.current();
    setMessage('');
    try {
      const ctx = new AudioContext({ latencyHint: 'interactive' });
      let frame = 0;
      let cancelled = false;
      const samples = new Map<number,number>();
      let zero = 0;
      const key = (e: KeyboardEvent) => {
        if (!/^[jk]$/i.test(e.key) || e.ctrlKey || e.metaKey || e.altKey) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        if (!e.repeat) recordSample(samples, (heardTime(ctx, e.timeStamp) - zero) * 1000);
      };
      stop.current = () => {
        if (cancelled) return;
        cancelled = true;
        window.removeEventListener('keydown', key, true);
        cancelAnimationFrame(frame);
        void ctx.close().catch(() => {});
      };
      await ctx.resume();
      if (cancelled) return;
      zero = ctx.currentTime + (preview ? .6 : .3);
      for (let i = 0; i < (preview ? 4 : 20); i++) {
        const time = zero + i * period / 1000;
        click(ctx, time, i % 4 ? 880 : 1320);
        if (preview) click(ctx, time + ms / 1000, 440);
      }
      if (preview) return;
      window.addEventListener('keydown', key, true);
      setResult(undefined);
      const update = () => {
        const n = Math.floor((heardTime(ctx, performance.now()) - zero) * 1000 / period);
        if (n < 20) {
          setBeat(n);
          frame = requestAnimationFrame(update);
          return;
        }
        stop.current();
        setBeat(undefined);
        const estimate = estimateOffset(samples);
        if (!estimate) setMessage('有效拍数不足，请重测。');
        else {
          setResult(estimate);
          setMs(estimate.offset);
        }
      };
      update();
    } catch {
      stop.current();
      setBeat(undefined);
      setMessage('音频输出不可用，仍可手动调整。');
    }
  }

  const unique = name.trim() && !profiles.some(p => p.name === name.trim());
  return <Dialog open title="按键延迟校准" onClose={close} actions={<>
    <Button variant="text" onPress={close}>取消</Button>
    {beat === undefined && <Button onPress={() => { save({ tagOffsetMs: ms, offsets: profiles }); close(); }}>应用</Button>}
  </>}>
    <div className="timing-calibration">
      {beat !== undefined ? <>
        <strong>{beat < 4 ? `预热 ${beat+1} / 4` : `跟拍 ${beat-3} / 16`} · J / K</strong>
        <div className="calibration-meter">{Array.from({length: 4}, (_,i) => <span key={i} data-lit={i === beat % 4} />)}</div>
        <progress max={16} value={Math.max(0,beat-3)} />
      </> : <>
        {result && <output>建议 {result.offset} ms · 有效 {result.count} 拍 · 中位绝对偏差 {result.spread} ms</output>}
        <NumberField label="当前偏移" integer suffix="ms" value={ms} min={-500} max={500} onCommit={setMs} />
        <div className="lt-fs-presets">
          <Button icon="schedule" onPress={() => void start(false)}>{result || message ? '重新校准' : '开始校准'}</Button>
          <Button variant="tonal" onPress={() => void start(true)}>试听偏移</Button>
        </div>
        {message && <p role="alert">{message}</p>}
        <details><summary>更多</summary>
          <details><summary>校准方案</summary>
            <TextField label="方案名称" value={name} onChange={setName} />
            <Button size="sm" isDisabled={!unique} onPress={() => { setProfiles([...profiles, { name:name.trim(), ms }]); setName(''); }}>保存当前偏移</Button>
            {profiles.map((p,i) => <div className="lt-fs-presets" key={p.name}>
              <Button variant="tonal" size="sm" onPress={() => setMs(p.ms)}>{p.name} · {p.ms} ms</Button>
              <Button size="sm" variant="text" isDisabled={!unique} onPress={() => {
                setProfiles(profiles.map((q,j) => j === i ? { ...p, name:name.trim() } : q)); setName('');
              }}>重命名</Button>
              <Button size="sm" variant="text" onPress={() => setProfiles(profiles.filter(q => q !== p))}>删除</Button>
            </div>)}
          </details>
        </details>
      </>}
    </div>
  </Dialog>;
}
