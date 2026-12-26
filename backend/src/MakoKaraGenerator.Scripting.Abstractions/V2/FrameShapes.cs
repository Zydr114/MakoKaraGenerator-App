using System.Diagnostics.CodeAnalysis;

namespace MakoKaraGenerator.Scripting.V2;

/// <summary>整形单元的真实矢量轮廓查询结果。不使用排版矩形或缺字方框伪造笔画。</summary>
public enum GlyphOutlineStatus
{
    /// <summary>当前范围无此目标，或目标不来自实际字形（例如前奏标记）。</summary>
    Unavailable,
    /// <summary>已提取完整轮廓。</summary>
    Available,
    /// <summary>空白或无墨迹的不可见单元。</summary>
    Whitespace,
    /// <summary>实际绘制使用位图、彩色字或其他非矢量后端。</summary>
    NoVectorOutline,
    /// <summary>至少一个字形缺字。</summary>
    MissingGlyph,
    /// <summary>矢量路径无效、无法读取或超出复杂度限制。</summary>
    ExtractionFailed,
}

internal readonly record struct GlyphOutlineResult(GlyphOutlineStatus Status, GlyphOutline? Outline = null);

/// <summary>本次文字求值可读的原始字簇轮廓。所有点使用与字簇 Geometry 一致的逻辑坐标。</summary>
public readonly ref struct FrameShapes
{
    private readonly TextGeometryIndex _index;
    internal FrameShapes(TextGeometryIndex index) => _index = index;

    /// <summary>按真实绘制单元查询轮廓，不受同帧写入的仿射或网格影响。</summary>
    public bool TryGetOutline(TextClusterTarget target, [NotNullWhen(true)] out GlyphOutline? outline)
    {
        outline = _index.Outline(target);
        return outline is not null;
    }

    /// <summary>以字簇的真实目标查询。传入的几何、文本范围或归属不参与轮廓定位。</summary>
    public bool TryGetOutline(TextClusterGeometrySample cluster, [NotNullWhen(true)] out GlyphOutline? outline)
    {
        ArgumentNullException.ThrowIfNull(cluster);
        return TryGetOutline(cluster.Target, out outline);
    }

    /// <summary>区分无墨迹、无矢量轮廓、缺字、提取失败与范围外的目标。</summary>
    public GlyphOutlineStatus GetStatus(TextClusterTarget target) => _index.Shape(target).Status;
}

public readonly partial struct TextFrame
{
    /// <summary>查询装载与退场副本的真实整形轮廓，需声明 geometry.outline。</summary>
    public FrameShapes Shapes => Source.HasCapability(CapabilityNames.GeometryOutline)
        ? new(GeometryIndex)
        : throw new EffectOutputException("UndeclaredCapability", "包未声明 geometry.outline。");
}
