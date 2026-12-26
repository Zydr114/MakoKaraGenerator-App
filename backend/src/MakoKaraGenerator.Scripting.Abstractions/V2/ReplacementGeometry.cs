using System.Collections.Immutable;

namespace MakoKaraGenerator.Scripting.V2;

// 每个选择的身份是装载 + 真实整形单元。跨 token 连字在整行选择中去重。
// 文字申请、晚期子集检查和准备帧验证使用同一份对应关系。
internal sealed record ReplacementSelection(TextTarget Target, BindingId BindingId, ImmutableArray<DrawUnitId> DrawUnits,
    ImmutableArray<TextClusterTarget> Clusters);

internal sealed class ReplacementGeometry
{
    internal const int MaximumUnits = 65_536;
    internal const int MaximumRequests = 256;
    internal static long Cost(Mesh2D mesh, int units) => 320L + 64L * mesh.Vertices.Length + 8L * mesh.Indices.Length + 96L * units;
    private readonly Dictionary<TextTarget, ReplacementSelection> _targets = [];

    internal ReplacementGeometry(ImmutableArray<LineGeometrySample> lines, ImmutableArray<TokenGeometrySample> tokens)
    {
        var byLine = tokens.ToLookup(t => t.WithRuby.BindingId);
        foreach (var line in lines)
        {
            var families = byLine[line.Target.BindingId];
            Add(line.Target, line.Target.BindingId,
                line.BaseGeometry.DrawUnits.Concat(families.SelectMany(f => f.FamilyGeometry.DrawUnits)),
                families.SelectMany(f => f.Clusters).Select(c => c.Target));
        }
        foreach (var token in tokens)
        {
            if (!token.BaseGeometry.CanTransformIndependently) continue;
            var id = token.WithRuby.BindingId;
            Add(token.WithRuby, id, token.FamilyGeometry.DrawUnits, token.Clusters.Select(c => c.Target));
            Add(token.BaseOnly, id, token.BaseGeometry.DrawUnits, token.Clusters.Where(c => c.Target.RubyId is null).Select(c => c.Target));
            foreach (var cluster in token.Clusters)
                if (cluster.Geometry.CanTransformIndependently)
                    Add(cluster.Target, id, [cluster.Target.DrawUnitId], [cluster.Target]);
        }
    }

    internal ReplacementSelection Get(TextTarget target) => _targets.TryGetValue(target, out var value)
        ? value : throw new EffectOutputException("InvalidReplacementTarget", "本体替换需要当前装载的真实独立绘制单元。");

    internal IEnumerable<ReplacementSelection> Descendants(ReplacementSelection source)
    {
        yield return source;
        if (source.Target is TextTarget.Cluster) yield break;
        if (source.Target is TextTarget.Line)
            foreach (var token in source.Clusters.Select(cluster => cluster.TokenId).Distinct())
                if (_targets.TryGetValue(new TextTarget.Family(new(token, source.BindingId)), out var family))
                    yield return family;
        if (source.Target is TextTarget.Line or TextTarget.Family)
            foreach (var token in source.Clusters.Select(cluster => cluster.TokenId).Distinct())
                if (_targets.TryGetValue(new TextTarget.Base(new(token, source.BindingId)), out var basic))
                    yield return basic;
        foreach (var cluster in source.Clusters)
            if (_targets.TryGetValue(new TextTarget.Cluster(cluster), out var leaf)) yield return leaf;
    }

    private void Add(TextTarget target, BindingId binding, IEnumerable<DrawUnitId> units, IEnumerable<TextClusterTarget> clusters)
    {
        var values = clusters.DistinctBy(c => c.DrawUnitId).ToImmutableArray();
        var ids = units.Concat(values.Select(c => c.DrawUnitId)).Distinct().ToImmutableArray();
        if (!ids.IsEmpty) _targets.TryAdd(target, new(target, binding, ids, values));
    }
}
