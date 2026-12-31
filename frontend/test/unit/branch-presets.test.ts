import { describe, expect, it, vi } from 'vitest';
import { branchSettings, createBranch, defaultBranchDraft } from '../../src/editor/lyrics/branch-presets';
import type { EditorSession } from '../../src/editor/session/editor-session';
import type { LyricBranchSummary } from '../../src/protocol';

describe('创建分支预设', () => {
  it.each([
    ['voice', 'custom', 'independent', 'Karaoke'],
    ['harmony', 'custom', 'independent', 'Karaoke'],
    ['translation', 'translation', 'followPrimary', 'Static'],
    ['annotation', 'annotation', 'followPrimary', 'Static'],
    ['custom', 'custom', 'independent', 'Static'],
  ] as const)('%s 使用相应的角色、时间和扫色，不向命令泄漏 UI 字段', (preset, role, timingMode, animationPolicy) => {
    expect(branchSettings({ ...defaultBranchDraft(preset, []), name: ' 轨道 ', language: ' ja ' })).toEqual({
      name: '轨道', language: 'ja', role, timingMode, animationPolicy,
    });
  });

  it('重复创建时建议可区分的名称，允许改时间与扫色', () => {
    const draft = defaultBranchDraft('harmony', [{ name: '和声' }, { name: '和声 2' }] as LyricBranchSummary[]);
    expect(branchSettings({ ...draft, timingMode: 'none', animationPolicy: 'Static' })).toEqual({
      name: '和声 3', language: null, role: 'custom', timingMode: 'none', animationPolicy: 'Static',
    });
  });

  it('旧服务不能把声部悄悄建成翻译，只对明确的翻译调用旧命令', async () => {
    const command = vi.fn();
    const session = { state: { summary: {} }, command,
      supportsCommand: (type: string) => type === 'lyrics.addTranslationBranch' } as unknown as EditorSession;
    await createBranch(session, defaultBranchDraft('voice', []));
    expect(command).not.toHaveBeenCalled();
    await createBranch(session, defaultBranchDraft('translation', []));
    expect(command).toHaveBeenCalledExactlyOnceWith({ type: 'lyrics.addTranslationBranch', name: '翻译', language: null },
      expect.objectContaining({ preserveSelection: true }));
  });
});
