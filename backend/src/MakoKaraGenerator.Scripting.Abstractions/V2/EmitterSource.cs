namespace MakoKaraGenerator.Scripting.V2;

/// <summary>SDK 2.7 的封闭粒子来源。</summary>
public enum EmitterSourceKind
{
    /// <summary>真实节拍。</summary>
    AudioBeat,
    /// <summary>真实起音。</summary>
    AudioOnset,
    /// <summary>按弧长采样轮廓。</summary>
    GlyphOutline,
    /// <summary>填充区域。</summary>
    GlyphInterior,
    /// <summary>当前扫字纵线上的真实笔画。</summary>
    SweepInk,
    /// <summary>作者的有限路径。</summary>
    Path,
    /// <summary>作者的三角形网格。</summary>
    Mesh,
}

/// <summary>声明时固定来源。音频事件只由宿主从已授权的主音轨解析。</summary>
public sealed partial class EmitterSource
{
    private EmitterSource(EmitterSourceKind kind) => Kind = kind;

    /// <summary>固定来源种类。</summary>
    public EmitterSourceKind Kind { get; }
    internal Point2 Origin { get; private init; }
    internal int Count { get; private init; }
    internal bool IsRhythm => Kind is EmitterSourceKind.AudioBeat or EmitterSourceKind.AudioOnset;

    /// <summary>在画布固定位置按主音轨的真实节拍发射。每拍可产生多个独立序号。</summary>
    public static EmitterSource AudioBeat(Point2 origin, int count = 1) => Audio(EmitterSourceKind.AudioBeat, origin, count);

    /// <summary>在画布固定位置按主音轨的真实起音发射，包含未形成稳定节拍的孤立起音。</summary>
    public static EmitterSource AudioOnset(Point2 origin, int count = 1) => Audio(EmitterSourceKind.AudioOnset, origin, count);

    private static EmitterSource Audio(EmitterSourceKind kind, Point2 origin, int count)
    {
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(count);
        ArgumentOutOfRangeException.ThrowIfGreaterThan(count, ParticleLimits.MaximumBirths);
        return new(kind) { Origin = origin, Count = count };
    }
}

/// <summary>清单声明为 burst 的节奏发射器。缺少分析轨或没有节奏事件时不产生出生。</summary>
public sealed record RhythmEmissionPlan(EmitterId Id, EmitterSource Source, ParticleSpec Particle);
