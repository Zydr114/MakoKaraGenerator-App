namespace MakoKaraGenerator.Scripting.V2;

public sealed partial class TextOutput
{
    /// <summary>在目标最终网格之后、局部仿射之前依次追加变形。不会被 SetWarp 清空。</summary>
    public void AppendDeformer(TextTarget target, TextGeometryMapping.Deformer value)
    {
        RequireOpen();
        ArgumentNullException.ThrowIfNull(target);
        ArgumentNullException.ThrowIfNull(value);
        if (target is not (TextTarget.Family or TextTarget.Base or TextTarget.Cluster or TextTarget.Mark))
            throw Unsupported();
        Require(target, CapabilityNames.GeometryDeformer);
        if (!_tokenGeometry.TryGetValue(target, out var geometry))
            throw new EffectOutputException("InvalidWarpTarget", "变形需要当前帧的真实文字几何。");
        if (!geometry.CanTransformIndependently)
            throw new EffectOutputException(geometry.DiagnosticCode ?? "UnsupportedGlyphPartition", "共享字形不能独立变形。");
        _writes.Add(new TextWrite.Deform(target, value.Place(geometry.AdvanceBounds)));
    }
}

public abstract partial record TextWrite
{
    /// <summary>已经定位到真实目标的解析变形，保持本实例写入顺序。</summary>
    public sealed record Deform : TextWrite
    {
        internal Deform(TextTarget target, TextGeometryMapping.Deformer value) : base(target) { Value = value; }
        /// <summary>不可变变形步骤。</summary>
        public TextGeometryMapping.Deformer Value { get; }
    }
}
