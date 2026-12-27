import { Fragment, useEffect, useRef, useState } from 'react';
import { estimateOffset, heardTime, period, recordSample } from '../audio/tap-clock';
import type { TimingPreferences } from '../phonetics/timing-preferences';
import { Button, IconButton } from '../ui/Button';
import { isImeKey } from '../ui/is-editing';
import { cls } from '../ui/cls';
import { Dialog } from '../ui/Dialog';
import { NumberField, TextField } from '../ui/fields';
import { Icon } from '../ui/Icon';
import { ProgressBar, Tag } from '../ui/indicators';
import { resolveTimingKeyAction, timingKeyLabel, timingKeyLabels } from './timing-keymap';
import './timing-calibration.css';

function click(ctx: AudioContext, time: number, hz: number) {
  const source = ctx.createOscillator();
  const gain = ctx.createGain();
  source.frequency.value = hz;
  gain.gain.setValueAtTime(0.18, time);
  gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.07);
  source.connect(gain).connect(ctx.destination);
  source.start(time);
  source.stop(time + 0.08);
}

export function TimingCalibration({ prefs, close, save }: {
  prefs: TimingPreferences; close: () => void; save: (patch: Partial<TimingPreferences>) => void;
}) {
  const [ms, setMs] = useState(prefs.tagOffsetMs);
  const [profiles, setProfiles] = useState(prefs.offsets);
  const [name, setName] = useState('');
  const [renamingIndex, setRenamingIndex] = useState<number | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [beat, setBeat] = useState<number>();
  const [previewBeat, setPreviewBeat] = useState<number>();
  const [sampleCount, setSampleCount] = useState(0);
  const strikeKeys = timingKeyLabels('strikeBeat', prefs.keymapOverrides);
  const [lastKey, setLastKey] = useState<string>();
  const [result, setResult] = useState<ReturnType<typeof estimateOffset>>();
  const [message, setMessage] = useState('');
  const stop = useRef(() => {});
  const keyTimer = useRef<number | undefined>(undefined);

  useEffect(() => () => {
    stop.current();
    if (keyTimer.current !== undefined) window.clearTimeout(keyTimer.current);
  }, []);

  function cancelSession() {
    stop.current();
    if (keyTimer.current !== undefined) {
      window.clearTimeout(keyTimer.current);
      keyTimer.current = undefined;
    }
    setBeat(undefined);
    setPreviewBeat(undefined);
    setSampleCount(0);
    setLastKey(undefined);
  }

  function handleClose() {
    cancelSession();
    close();
  }

  function handleApply() {
    cancelSession();
    save({ tagOffsetMs: ms, offsets: profiles });
    close();
  }

  async function start(preview: boolean) {
    cancelSession();
    setMessage('');
    if (!preview) {
      setResult(undefined);
      setRenamingIndex(null);
      setRenameDraft('');
    }
    try {
      const ctx = new AudioContext({ latencyHint: 'interactive' });
      let frame = 0;
      let cancelled = false;
      const samples = new Map<number, number>();
      let zero = 0;
      const key = (e: KeyboardEvent) => {
        if (e.defaultPrevented || isImeKey(e) || e.repeat) return;
        if (e.target instanceof Element && e.target.closest('input,textarea,select,[contenteditable],[role="textbox"]')) return;
        if (resolveTimingKeyAction(e, 'timing', prefs.keymapOverrides)?.kind !== 'strikeBeat') return;
        e.preventDefault();
        e.stopImmediatePropagation();
        const pressed = [timingKeyLabel(e.key), timingKeyLabel(e.code || e.key)];
        setLastKey(strikeKeys.find(key => pressed.includes(key)));
        if (keyTimer.current !== undefined) window.clearTimeout(keyTimer.current);
        keyTimer.current = window.setTimeout(() => {
          setLastKey(undefined);
          keyTimer.current = undefined;
        }, 120);
        const before = samples.size;
        recordSample(samples, (heardTime(ctx, e.timeStamp) - zero) * 1000);
        if (samples.size > before) setSampleCount(samples.size);
      };
      stop.current = () => {
        if (cancelled) return;
        cancelled = true;
        window.removeEventListener('keydown', key, true);
        cancelAnimationFrame(frame);
        if (keyTimer.current !== undefined) {
          window.clearTimeout(keyTimer.current);
          keyTimer.current = undefined;
        }
        void ctx.close().catch(() => {});
      };
      await ctx.resume();
      if (cancelled) return;

      const clampedMs = Math.max(-500, Math.min(500, ms));
      zero = ctx.currentTime + (preview ? Math.max(0.6, Math.max(0, -clampedMs / 1000) + 0.1) : 0.3);
      for (let i = 0; i < (preview ? 4 : 20); i++) {
        const time = zero + (i * period) / 1000;
        click(ctx, time, i % 4 ? 880 : 1320);
        if (preview) click(ctx, time + clampedMs / 1000, 440);
      }

      if (preview) {
        const previewEndSec = Math.max((4 * period) / 1000, (3 * period) / 1000 + Math.max(0, clampedMs / 1000) + 0.15);
        setPreviewBeat(-1);
        const updatePreview = () => {
          if (cancelled) return;
          const elapsedSec = heardTime(ctx, performance.now()) - zero;
          if (elapsedSec < previewEndSec) {
            const n = Math.floor((elapsedSec * 1000) / period);
            setPreviewBeat(n < 0 ? -1 : n < 4 ? n : 4);
            frame = requestAnimationFrame(updatePreview);
            return;
          }
          stop.current();
          setPreviewBeat(undefined);
        };
        updatePreview();
        return;
      }

      window.addEventListener('keydown', key, true);
      const update = () => {
        if (cancelled) return;
        const n = Math.floor(((heardTime(ctx, performance.now()) - zero) * 1000) / period);
        if (n < 20) {
          setBeat(n);
          frame = requestAnimationFrame(update);
          return;
        }
        stop.current();
        setBeat(undefined);
        setSampleCount(0);
        setLastKey(undefined);
        const estimate = estimateOffset(samples);
        if (!estimate) setMessage('有效拍数不足，请重测。');
        else {
          setResult(estimate);
          setMs(estimate.offset);
        }
      };
      update();
    } catch {
      cancelSession();
      setMessage('音频输出不可用，仍可手动调整。');
    }
  }

  const trimmedName = name.trim();
  const addDuplicate = trimmedName.length > 0 && profiles.some((p) => p.name === trimmedName);
  const canAdd = trimmedName.length > 0 && !addDuplicate;

  function addProfile() {
    const trimmed = name.trim();
    if (!trimmed || profiles.some((p) => p.name === trimmed)) return;
    setProfiles([...profiles, { name: trimmed, ms }]);
    setName('');
  }

  function applyProfile(nextMs: number) {
    if (previewBeat !== undefined) cancelSession();
    setMs(nextMs);
  }

  function beginRename(index: number, currentName: string) {
    setRenamingIndex(index);
    setRenameDraft(currentName);
  }

  function cancelRename() {
    setRenamingIndex(null);
    setRenameDraft('');
  }

  const trimmedRename = renameDraft.trim();
  const renameDuplicate =
    renamingIndex !== null &&
    trimmedRename.length > 0 &&
    profiles.some((p, j) => j !== renamingIndex && p.name === trimmedRename);
  const canConfirmRename = renamingIndex !== null && trimmedRename.length > 0 && !renameDuplicate;

  function confirmRename() {
    if (renamingIndex === null) return;
    const trimmed = renameDraft.trim();
    if (!trimmed || profiles.some((p, j) => j !== renamingIndex && p.name === trimmed)) return;
    setProfiles(profiles.map((p, j) => (j === renamingIndex ? { ...p, name: trimmed } : p)));
    cancelRename();
  }

  function deleteProfile(index: number) {
    setProfiles(profiles.filter((_, j) => j !== index));
    setRenamingIndex((prev) => {
      if (prev === null) return null;
      if (prev === index) {
        setRenameDraft('');
        return null;
      }
      return prev > index ? prev - 1 : prev;
    });
  }

  const isCalibrating = beat !== undefined;
  const isPreviewing = previewBeat !== undefined;

  return (
    <Dialog
      open
      title="按键延迟校准"
      description={`跟着节拍按 ${strikeKeys.join(' 或 ')}，自动测出你的按键与音频输出延迟。前 4 拍预热，后 16 拍正式采样。`}
      className="tc-dialog"
      onClose={handleClose}
      actions={
        isCalibrating ? (
          <Button variant="text" onPress={handleClose}>关闭</Button>
        ) : (
          <>
            <Button variant="text" onPress={handleClose}>取消</Button>
            <Button variant="filled" onPress={handleApply}>应用</Button>
          </>
        )
      }
    >
      <div className="timing-calibration tc-root">
        {isCalibrating ? (
          <section className="tc-stage" aria-label="校准进行中">
            <div className="tc-stage-head">
              <div className="tc-stage-phase">
                <Tag tone={beat < 4 ? 'warn' : 'accent'}>
                  {beat < 0 ? '准备' : beat < 4 ? '预热' : '正式采样'}
                </Tag>
                <strong className="tc-stage-counter tnum">
                  {beat < 0 ? '即将开始…' : beat < 4 ? `第 ${beat + 1} / 4 拍` : `第 ${beat - 3} / 16 拍`}
                </strong>
              </div>
              <div className="tc-keys" aria-hidden>
                {strikeKeys.map((key, i) => (
                  <Fragment key={key}>
                    {i > 0 && <span className="tc-key-sep">/</span>}
                    <kbd className={cls('tc-kbd', lastKey === key && 'is-hit')}>{key}</kbd>
                  </Fragment>
                ))}
              </div>
            </div>

            <p className="tc-live-hint" role="status" aria-live="polite">
              {beat < 4 ? '前 4 拍只听不按，从第 5 拍开始跟着按' : '请跟着节拍按'} {strikeKeys.join(' 或 ')}
            </p>

            <div className="calibration-meter tc-meter" data-phase={beat < 4 ? 'warmup' : 'sample'} aria-hidden>
              {Array.from({ length: 4 }, (_, i) => (
                <span key={i} data-lit={beat >= 0 && i === beat % 4}>
                  {i + 1}
                </span>
              ))}
            </div>

            <div className="tc-progress-wrap">
              <ProgressBar
                label="校准采样进度"
                value={beat < 4 ? 0 : Math.min(100, Math.round(((beat - 3) / 16) * 100))}
              />
              <div className="tc-progress-meta tnum">
                <span>{beat < 4 ? '预热结束后自动开始采样' : `已采 ${sampleCount} 拍`}</span>
                <span>{Math.max(0, beat - 3)} / 16</span>
              </div>
            </div>

            <div className="tc-stage-actions">
              <Button variant="outlined" size="sm" icon="close" onPress={cancelSession}>
                取消校准
              </Button>
            </div>
          </section>
        ) : (
          <>
            {result && (
              <output className="tc-result" data-quality={result.spread <= 20 ? 'good' : 'noisy'}>
                <div className="tc-result-head">
                  <span className="tc-result-offset">
                    建议偏移 <strong className="tnum">{result.offset} ms</strong>
                  </span>
                  {result.spread <= 20 ? (
                    <Tag tone="ok" icon="check_circle">稳定</Tag>
                  ) : (
                    <Tag tone="warn" icon="warning">波动偏大，建议重测</Tag>
                  )}
                </div>
                <span className="tc-result-meta tnum">
                  有效 {result.count}/16 拍 · 稳定度 ±{result.spread} ms
                </span>
              </output>
            )}

            {message && (
              <div className="banner warn tc-alert" role="alert">
                <Icon name="warning" />
                <span>{message}</span>
              </div>
            )}

            <NumberField
              label="当前偏移"
              integer
              suffix="ms"
              value={ms}
              min={-500}
              max={500}
              helper="正数表示落点提前补偿（抵消人手与耳机延迟），负数表示延后；蓝牙耳机通常在 80~250 ms。"
              onCommit={(next) => {
                if (isPreviewing) cancelSession();
                setMs(next);
              }}
            />

            <div className="tc-actions-block">
              <div className="tc-actions">
                <Button variant="tonal" icon="schedule" onPress={() => void start(false)}>
                  {result || message ? '重新校准' : '开始校准'}
                </Button>
                {isPreviewing ? (
                  <Button variant="outlined" icon="pause" onPress={cancelSession}>
                    停止试听
                  </Button>
                ) : (
                  <Button variant="outlined" icon="play_arrow" onPress={() => void start(true)}>
                    试听偏移
                  </Button>
                )}
              </div>
              <p className="tc-preview-note">
                试听会连续播 4 拍：高音是节拍基准，低音是应用当前偏移后的位置；两声重合即最准。
              </p>
              {isPreviewing && (
                <div className="tc-preview-stage" role="status" aria-live="polite">
                  <div className="tc-preview-head">
                    <span>
                      {previewBeat < 0 ? '准备试听…' : previewBeat < 4 ? `试听中 · 第 ${previewBeat + 1} / 4 拍` : '试听即将结束…'}
                    </span>
                    <span className="tnum muted">{ms} ms</span>
                  </div>
                  <div className="calibration-meter tc-meter tc-meter-compact" data-phase="preview" aria-hidden>
                    {Array.from({ length: 4 }, (_, i) => (
                      <span key={i} data-lit={previewBeat >= 0 && previewBeat < 4 && i === previewBeat}>
                        {i + 1}
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>

            <details className="tc-profiles">
              <summary className="tc-profiles-summary">
                <Icon name="keyboard_arrow_down" className="tc-profiles-chevron" />
                <span>设备方案（如扬声器 / 蓝牙耳机）{profiles.length > 0 ? ` · ${profiles.length}` : ''}</span>
              </summary>
              <div className="tc-profiles-body">
                <div className="tc-add-section">
                  <div className="tc-add-row">
                    <TextField
                      label="新方案名称"
                      size="sm"
                      value={name}
                      placeholder="蓝牙耳机 / 外放"
                      onChange={setName}
                      onEnter={addProfile}
                    />
                    <Button size="sm" variant="tonal" icon="save" isDisabled={!canAdd} onPress={addProfile}>
                      保存当前偏移
                    </Button>
                  </div>
                  {addDuplicate && <span className="help err">已存在同名方案，请换一个名称。</span>}
                </div>

                {profiles.length === 0 ? (
                  <p className="tc-profiles-empty">
                    尚未保存设备方案，可为扬声器、蓝牙耳机等不同设备分别记录偏移值。
                  </p>
                ) : (
                  <ul className="tc-profile-list">
                    {profiles.map((p, i) => {
                      const isEditing = renamingIndex === i;
                      const isActive = p.ms === ms;
                      return (
                        <li key={`${p.name}-${i}`} className={cls('tc-profile-item', isEditing && 'is-editing')}>
                          {isEditing ? (
                            <div
                              className="tc-profile-edit"
                              onKeyDown={(e) => {
                                if (e.key === 'Escape' && !isImeKey(e.nativeEvent)) {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  cancelRename();
                                }
                              }}
                            >
                              <div className="tc-profile-edit-row">
                                <TextField
                                  label="重命名方案"
                                  labelPlacement="none"
                                  size="sm"
                                  autoFocus
                                  value={renameDraft}
                                  placeholder="输入方案名称"
                                  onChange={setRenameDraft}
                                  onEnter={confirmRename}
                                  onEscape={cancelRename}
                                />
                                <IconButton
                                  icon="check"
                                  size="sm"
                                  variant="tonal"
                                  label="确认重命名"
                                  isDisabled={!canConfirmRename}
                                  onPress={confirmRename}
                                />
                                <IconButton
                                  icon="close"
                                  size="sm"
                                  label="取消重命名"
                                  onPress={cancelRename}
                                />
                              </div>
                              {renameDuplicate && <span className="help err">已存在同名方案。</span>}
                            </div>
                          ) : (
                            <div className="tc-profile-row">
                              <Button
                                variant={isActive ? 'tonal' : 'outlined'}
                                size="sm"
                                className={cls('tc-profile-chip', isActive && 'is-active')}
                                onPress={() => applyProfile(p.ms)}
                              >
                                <span className="tc-profile-name">{p.name}</span>
                                <span className="tc-profile-ms tnum"> · {p.ms} ms</span>
                              </Button>
                              <IconButton
                                icon="edit"
                                size="sm"
                                label={`重命名「${p.name}」`}
                                tooltip="重命名"
                                onPress={() => beginRename(i, p.name)}
                              />
                              <IconButton
                                icon="delete"
                                size="sm"
                                label={`删除「${p.name}」`}
                                tooltip="删除"
                                className="tc-profile-delete"
                                onPress={() => deleteProfile(i)}
                              />
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            </details>
          </>
        )}
      </div>
    </Dialog>
  );
}
