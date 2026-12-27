using System.Collections.Immutable;

namespace MakoKaraGenerator.Scripting.V2;

public sealed partial class DeclareContext
{
    private readonly SortedSet<long> _cuts = [];
    private readonly HashSet<long> _historyOffsets = [];
    internal IEnumerable<long> Cuts => _cuts;
    internal bool AllowsHistory(long ageUs) => _historyOffsets.Contains(ageUs);

    /// <summary>声明全局硬切。边界属于新镜头，历史几何和工程快门共用。</summary>
    public void DeclareCut(long timeUs)
    {
        RequireHistoryDeclaration();
        if (timeUs < 0 || ProjectDurationUs is { } end && timeUs >= end)
            throw new ArgumentOutOfRangeException(nameof(timeUs), "切镜必须位于工程半开区间内。");
        if (!_cuts.Contains(timeUs) && _cuts.Count >= 4096)
            throw new EffectOutputException("CutBudgetExceeded", "单个实例切镜超过 4096 个。");
        _cuts.Add(timeUs);
    }

    /// <summary>声明向过去取样的等距时间点。每实例最多 32 个不同偏移，最大回看两秒。</summary>
    public void DeclareHistory(int count, long intervalUs)
    {
        RequireHistoryDeclaration();
        GeometryHistory.ValidateRange(count, intervalUs);
        var offsets = Enumerable.Range(1, count).Select(index => index * intervalUs).ToArray();
        if (_historyOffsets.Union(offsets).Count() > 32)
            throw new EffectOutputException("GeometryHistoryBudgetExceeded", "本实例声明了超过 32 个不同历史偏移。");
        _historyOffsets.UnionWith(offsets);
    }

    private void RequireHistoryDeclaration()
    {
        if (_declarationsClosed) throw new EffectOutputException("InvalidOutputStage", "历史采样和切镜只能在 Declare 声明。");
        if (!HasCapability(CapabilityNames.GeometryHistory))
            throw new EffectOutputException("UndeclaredCapability", "需要声明 geometry.history。");
    }
}

/// <summary>限本次晚期调用使用。历史补算只经过文字阶段，缺失的装载不会被相同歌词的其他装载替代。</summary>
public sealed class GeometryHistory
{
    private readonly DeclareContext _source;
    private readonly FinalSceneGeometry _current;
    private readonly long _start;
    private readonly Dictionary<long, FinalSceneGeometry> _samples = [];
    private Func<long, FinalSceneGeometry>? _read;

    internal GeometryHistory(DeclareContext source, FinalSceneGeometry current, long start, Func<long, FinalSceneGeometry> read)
        => (_source, _current, _start, _read) = (source, current, start, read);

    internal static void ValidateRange(int count, long intervalUs)
    {
        if (count is < 1 or > 32) throw new ArgumentOutOfRangeException(nameof(count));
        if (intervalUs <= 0 || intervalUs > 2_000_000 / count) throw new ArgumentOutOfRangeException(nameof(intervalUs));
    }

    /// <summary>按绝对歌曲时刻取目标最终几何。跨切镜、装载或绘制拓扑时返回空。</summary>
    public GeometrySample? At(long timeUs, TextTarget target)
    {
        ArgumentNullException.ThrowIfNull(target);
        var read = _read ?? throw new EffectOutputException("InvalidOutputStage", "历史几何只能在当前 EvaluateVisuals 中读取。");
        if (timeUs < _start || _source.ProjectDurationUs is { } end && timeUs >= end) return null;
        if (timeUs != _current.TimeUs && !_source.AllowsHistory(_current.TimeUs - timeUs))
            throw new EffectOutputException("UndeclaredHistorySample", "该偏移未在 DeclareHistory 声明。");
        if (Resolve(_current, target) is not { } now) return null;
        if (timeUs == _current.TimeUs) return now;
        if (!_samples.TryGetValue(timeUs, out var frame)) _samples.Add(timeUs, frame = read(timeUs));
        if (Resolve(frame, target) is not { } then || !now.DrawUnits.AsSpan().SequenceEqual(then.DrawUnits.AsSpan()))
            return null;
        return then;
    }

    /// <summary>从最近一份历史到最远，遇到切镜或目标中断即停止，不含当前帧。</summary>
    public ImmutableArray<GeometrySample> SampleHistory(TextTarget target, int count, long intervalUs)
    {
        ValidateRange(count, intervalUs);
        var result = ImmutableArray.CreateBuilder<GeometrySample>(count);
        for (int i = 1; i <= count; i++)
        {
            if (At(_current.TimeUs - i * intervalUs, target) is not { } sample) break;
            result.Add(sample);
        }
        return result.ToImmutable();
    }

    internal void Invalidate()
    {
        _read = null;
        _samples.Clear();
    }

    private static GeometrySample? Resolve(FinalSceneGeometry scene, TextTarget target) => target switch
    {
        TextTarget.Family x => scene.Tokens.FirstOrDefault(t => t.WithRuby == x.Value)?.FamilyGeometry,
        TextTarget.Base x => scene.Tokens.FirstOrDefault(t => t.BaseOnly == x.Value)?.BaseGeometry,
        TextTarget.Line x => scene.Lines.FirstOrDefault(l => l.Target == x.Value)?.BaseGeometry,
        TextTarget.Mark x => scene.Marks.FirstOrDefault(m => m.Target == x.Value)?.Geometry,
        TextTarget.Cluster x => scene.Tokens.SelectMany(t => t.Clusters).FirstOrDefault(c => c.Target == x.Value)?.Geometry,
        _ => throw new EffectOutputException("UnsupportedHistoryTarget", "历史目标必须是带装载身份的文字。"),
    };
}

public readonly partial struct VisualFrame
{

    /// <summary>当前视图范围内的最终文字历史，须预先声明 geometry.history。</summary>
    public GeometryHistory Geometry => History ??
        throw new EffectOutputException("UndeclaredCapability", "需要声明 geometry.history。");
}

public sealed partial class VisualOutput
{
    internal GeometryHistory? History { get; set; }
}
