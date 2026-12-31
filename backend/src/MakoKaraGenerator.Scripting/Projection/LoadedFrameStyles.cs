using System.Collections.Immutable;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Rendering;

namespace MakoKaraGenerator.Scripting.Projection;

/// <summary>串行帧会话只保留最近一组已解析的装载外观，不保留场景、时间或几何提供方。</summary>
internal sealed class LoadedFrameStyles(PreviewProjectionCache.SessionStyles session)
{
    // 前奏隐藏后，所属行仍可能影响前奏合成字的源外观。
    private readonly HashSet<string> _cueLines = session.Snapshot.LyricPresentation.Programs
        .SelectMany(program => program.LeadIns.Where(cue => cue.Enabled && cue.ResolveStyle(program).Effects.ParticipateInTextEffects))
        .Select(static cue => cue.TargetLineId).ToHashSet(StringComparer.Ordinal);

    private sealed record Entry((TextLineContent Content, string? BindingId)[] Loads, ImmutableDictionary<NodeId, LyricStyle> Marks,
        ImmutableDictionary<TokenFamilyTarget, LyricStyle> Tokens, BaselineStyles Baseline)
    {
        internal bool Matches(SceneFrame scene, ImmutableDictionary<NodeId, LyricStyle> marks)
        {
            if (!ReferenceEquals(Marks, marks) || Loads.Length != scene.Lines.Length) return false;
            for (int i = 0; i < Loads.Length; i++)
            {
                var line = scene.Lines[i];
                if (line.ExitReplica is not null || line.LeadIn is not null || line.BindingId != Loads[i].BindingId
                    || !ReferenceEquals(line.Content, Loads[i].Content)) return false;
            }
            return true;
        }
    }

    private Entry? _last;

    internal (ImmutableDictionary<TokenFamilyTarget, LyricStyle> Tokens, BaselineStyles Baseline) Resolve(
        SceneFrame scene, ImmutableDictionary<NodeId, LyricStyle> marks)
    {
        if (_last is { } prior && prior.Matches(scene, marks)) return (prior.Tokens, prior.Baseline);
        var tokens = StaticStyleProjection.LoadedSourceStyles(session.Snapshot, scene);
        var baseline = StaticStyleProjection.CreateFrameBaseline(session.Baseline, session.Snapshot, session.Materials, scene, marks, tokens);
        // Resolution 非空时 LyricsForBinding 只读该内容对象，不再从实际父链取值。
        // 有退出副本、前奏或尚未投影的行仍走每帧原始解析。
        if (scene.Lines.All(line => line.Content.Resolution is not null && line.ExitReplica is null && line.LeadIn is null
            && !_cueLines.Contains(line.Content.Id)))
            _last = new([.. scene.Lines.Select(static line => (line.Content, line.BindingId))], marks, tokens, baseline);
        return (tokens, baseline);
    }
}
