using System.Collections.Immutable;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Scripting.Projection;

namespace MakoKaraGenerator.Scripting.Execution;

internal sealed partial class FrameEffectHost
{
    // 只属于一次正式采样；锚点补算和历史查询都不能写入或读取这组呈现。
    internal sealed class VisualInputs
    {
        internal ReplacementTransaction Replacements { get; } = new();
        private Dictionary<EffectInstanceId, (SceneFrame Scene, FramePresentations Values)>? _presentations;

        internal void Remember(EffectInstanceId owner, SceneFrame scene, FramePresentations values)
            => (_presentations ??= []).Add(owner, (scene, values));

        internal FramePresentations? For(EffectInstanceId owner, SceneFrame hierarchy)
            => _presentations is not null && _presentations.TryGetValue(owner, out var entry)
                && ReferenceEquals(entry.Scene, hierarchy) ? entry.Values : null;
    }

    private FramePresentations ProjectPresentations(SceneFrame scene, EffectBinding binding)
    {
        FrameBindingScope scope = new(scene);
        var lines = FrameProjection.Lines(scene, _project.Scene);
        return new()
        {
            TokensInBinding = [.. FrameProjection.Tokens(scene).Where(token => scope.ContainsToken(binding, token))],
            LinesInBinding = [.. lines.Where(line => scope.ContainsLine(binding, line))],
            MarksInBinding = scene.TextMarks.IsEmpty ? [] : [.. FrameProjection.MarksFromLines(scene, lines).Where(mark => scope.ContainsMark(binding, mark))],
            Groups = FrameProjection.Groups(scene),
        };
    }

    private FinalSceneGeometry FinalGeometryFor(ActiveEffect active, PreparedRenderFrame frame, FramePresentations? presentations = null)
    {
        var scene = frame.HierarchyScene; var binding = active.Definition.Binding;
        presentations ??= ProjectPresentations(scene, binding);
        var tokenTargets = presentations.TokensInBinding.Select(static token => token.WithRuby).ToHashSet();
        var lineTargets = presentations.LinesInBinding.Select(static line => line.Target).ToHashSet();
        var markTargets = presentations.MarksInBinding.Select(static mark => mark.Target).ToHashSet();
        var sourceGroupIds = scene.Elements.Where(static node => node.SourceNodeId is null).Select(static node => node.Id).ToHashSet(StringComparer.Ordinal);
        var groups = frame.FinalGroupGeometry.Where(group => sourceGroupIds.Contains(group.Target.NodeId.Value)).ToImmutableArray();
        bool CursorInBinding(CursorGeometry cursor) => cursor.Identity.TokenId is { } token
            ? tokenTargets.Contains(new(token, cursor.Identity.BindingId))
            : binding is not EffectBinding.Tokens && lineTargets.Contains(new(cursor.Identity.LineId, cursor.Identity.BindingId));
        var playback = LeadInCursorProjection.Playback(frame);
        return new() { TimeUs = frame.TimeUs,
            Presentations = presentations,
            Tokens = [.. frame.FinalGeometry.Where(token => tokenTargets.Contains(token.WithRuby))],
            Lines = [.. frame.FinalLineGeometry.Where(line => lineTargets.Contains(line.Target))],
            Marks = [.. frame.FinalMarkGeometry.Where(mark => markTargets.Contains(mark.Target))],
            Groups = groups,
            Playback = playback.IsAvailable ? new([.. playback.Cursors.Where(CursorInBinding)]) : PlaybackFrame.Unavailable };
    }
}
