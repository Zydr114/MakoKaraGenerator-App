using System.Collections.Immutable;
using MakoKaraGenerator.Core.Projects;
using Fx = MakoKaraGenerator.Scripting;

namespace MakoKaraGenerator.Rendering;

/// <summary>根据同一固定字形及运行父树聚合组墨迹，不使用容器参考框伪造墨迹。</summary>
public static class GroupInkProjection
{
    /// <summary>聚合基础或最终族／标记墨迹；最终族须完整覆盖固定单元，否则保留完整行依据。</summary>
    public static ImmutableArray<Fx.GroupGeometrySample> Create(SceneFrame frame,
        ImmutableArray<Fx.TokenGeometrySample> finalTokens = default, ImmutableArray<Fx.TextMarkGeometrySample> finalMarks = default)
    {
        ArgumentNullException.ThrowIfNull(frame);
        if (frame.GroupGeometries.IsEmpty) return [];
        var marks = finalMarks.IsDefault ? frame.MarkGeometries : finalMarks;
        var parents = frame.Elements.ToDictionary(static element => element.Id, static element => element.ParentId, StringComparer.Ordinal);
        var sources = frame.Elements.Where(static element => element.SourceNodeId is not null)
            .ToDictionary(static element => element.Id, static element => element.SourceNodeId!, StringComparer.Ordinal);
        var corners = frame.GroupGeometries.ToDictionary(static group => group.Target.NodeId.Value, static _ => new List<Fx.Point2>(), StringComparer.Ordinal);
        void Add(string? current, ImmutableArray<Fx.Point2> ink)
        {
            HashSet<string> visited = new(StringComparer.Ordinal);
            while (current is not null)
            {
                if (!visited.Add(current)) throw new PreparedFrameException("InvalidSceneTransform", "运行父树不能循环聚合墨迹。");
                if (corners.TryGetValue(current, out var group)) group.AddRange(ink);
                if (sources.TryGetValue(current, out var source) && corners.TryGetValue(source, out var sourceGroup)) sourceGroup.AddRange(ink);
                current = parents.GetValueOrDefault(current);
            }
        }
        foreach (var (sample, ink) in Lines(frame, finalTokens)) Add(sample.ElementId, ink);
        foreach (var mark in marks) Add(mark.Target.NodeId.Value, mark.Geometry.WorldInkCorners);
        return [.. frame.GroupGeometries.Select(group => group with { WorldInkCorners = [.. corners[group.Target.NodeId.Value]] })];
    }

    /// <summary>组与编辑测量共用的行墨迹。组和整行仿射已在父层合成，仅局部墨迹变化的装载需要展开字族。</summary>
    public static IEnumerable<(SceneLineSample Line, ImmutableArray<Fx.Point2> Ink)> Lines(SceneFrame frame,
        ImmutableArray<Fx.TokenGeometrySample> finalTokens = default)
    {
        var lines = frame.Lines.ToDictionary(static line => line.BindingId!, StringComparer.Ordinal);
        var tokens = finalTokens.IsDefault ? frame.TokenGeometries : finalTokens;
        var byBinding = tokens.ToLookup(static token => token.WithRuby.BindingId);
        var basis = tokens == frame.TokenGeometries ? null
            : frame.TokenGeometries.ToDictionary(static token => token.WithRuby, static token => token.FamilyGeometry);
        foreach (var line in frame.LineGeometries)
        {
            var sample = lines[line.Target.BindingId.Value];
            var families = byBinding[line.Target.BindingId];
            if (basis is not null && families.Any(token => basis.GetValueOrDefault(token.WithRuby) != token.FamilyGeometry))
            {
                var units = families.SelectMany(static token => token.BaseGeometry.DrawUnits).ToHashSet();
                if (line.BaseGeometry.DrawUnits.All(units.Contains))
                {
                    var ink = ImmutableArray.CreateBuilder<Fx.Point2>();
                    foreach (var family in families) ink.AddRange(family.FamilyGeometry.WorldInkCorners);
                    if (sample.LeadIn is { Style.Effects.ParticipateInTextEffects: false, Geometry: { } lead } && sample.Geometry is { } geometry)
                    {
                        void Corner(double x, double y)
                        {
                            var mapped = geometry.Transform(new(x, y));
                            ink.Add(new(mapped.X, mapped.Y));
                        }
                        Corner(lead.GroupLeft, lead.GroupTop);
                        Corner(lead.GroupRight, lead.GroupTop);
                        Corner(lead.GroupRight, lead.GroupBottom);
                        Corner(lead.GroupLeft, lead.GroupBottom);
                    }
                    yield return (sample, ink.DrainToImmutable());
                    continue;
                }
            }
            var full = line.BaseGeometry.WorldInkCorners;
            ImmutableArray<Fx.Point2>.Builder? annotated = null;
            foreach (var family in families)
                foreach (var ruby in family.Ruby) (annotated ??= full.ToBuilder()).AddRange(ruby.Geometry.WorldInkCorners);
            yield return (sample, annotated?.DrainToImmutable() ?? full);
        }
    }
}
